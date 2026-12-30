import { loadEditorModule } from './helpers/editor-module-loader.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';


const context = {
  window: {
    navigator: { language: 'zh' },
    // 与 maw/colors.py COLOR_PALETTE 一致的最小 fixture（仅测试用）。
    ASR_EDITOR_PALETTE: [
      { name: 'yellow', value: '#c4a019' },
      { name: 'green', value: '#66bb6a' },
      { name: 'red', value: '#f07f6f' },
      { name: 'purple', value: '#bf89e6' },
      { name: 'blue', value: '#61a7fa' },
    ],
  },
  atob: (value) => Buffer.from(value, 'base64').toString('binary'),
  btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
};
loadEditorModule(context, 'editor/media/waveform.js');
// 供 .ReaPeaks 二进制 fixture 使用：必须在沙箱 realm 内创建 ArrayBuffer，
// 否则 decodeReapeaksFile 的 `instanceof ArrayBuffer` 入参校验会拒掉它。
vm.runInNewContext('globalThis.newArrayBuffer = (size) => new ArrayBuffer(size);', context);
const helpers = context.window.AsrWaveform.testing;
const builtinWorkspaces = context.window.AsrWaveform.builtinWorkspaces;

// 失败路径会派发 DOM 事件。waveform.js 跑在 vm 沙箱里，`document` 解析到的是
// context 而不是 globalThis，所以桩必须装进 context；用 t.after 拆卸，断言中途
// 抛错也不会把桩泄漏给后面的用例。浏览器里 document 恒在，产品代码无需防御。
function installSandboxEventStub(t) {
  const previous = { document: context.document, CustomEvent: context.CustomEvent };
  const dispatched = [];
  context.CustomEvent = function FakeCustomEvent(type, options) {
    this.type = type;
    this.detail = options && options.detail;
  };
  context.document = { dispatchEvent: (event) => dispatched.push(event.type) };
  t.after(() => {
    context.document = previous.document;
    context.CustomEvent = previous.CustomEvent;
  });
  return dispatched;
}

function copyToSandboxArrayBuffer(bytes) {
  const buffer = context.newArrayBuffer(bytes.length);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}


test('decodes compact signed min/max peaks', () => {
  const bytes = Buffer.from([0x81, 0x7f, 0xf6, 0x0a]);
  const decoded = helpers.decodePayload({
    schema: 'moy.asr.waveform.v1',
    encoding: 'i8-minmax-base64',
    peaks_per_second: 100,
    peak_count: 2,
    duration_ms: 20,
    data: bytes.toString('base64'),
  });
  assert.deepEqual(Array.from(decoded), [-127, 127, -10, 10]);
});


test('builds a reusable pixel envelope from waveform peaks', () => {
  const envelope = helpers.buildWaveformEnvelope(
    Int8Array.from([-10, 10, -20, 20, -30, 30, -40, 40]),
    2,
    4,
    0,
    2000,
    2,
  );
  assert.deepEqual(Array.from(envelope.low), [-20, -40]);
  assert.deepEqual(Array.from(envelope.high), [20, 40]);
});


test('uses deltaX when macOS remaps Shift+wheel', () => {
  assert.equal(helpers.wheelScrollDelta({ deltaY: 0, deltaX: -120 }), -120);
  assert.equal(helpers.wheelScrollDelta({ deltaY: 0, deltaX: 120 }), 120);
  assert.equal(helpers.wheelScrollDelta({ deltaY: -120, deltaX: 0 }), -120);
});


test('remaps word timestamps when a cue edge changes', () => {
  const items = [
    { text: 'A', start: 100, end: 300 },
    { text: 'B', start: 300, end: 500 },
  ];
  const remapped = helpers.remapItems(items, 100, 500, 200, 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(remapped)), [
    { text: 'A', start: 200, end: 600 },
    { text: 'B', start: 600, end: 1000 },
  ]);
});


test('keeps remapped items inside the cue and never zero-length', () => {
  const items = [
    { text: 'A', start: -50, end: 60 },
    { text: 'B', start: 60, end: 1050 },
  ];
  // 波形 remap 按 10ms 网格取整；越界值钳回段内
  const remapped = helpers.remapItems(items, 0, 1000, 0, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(remapped)), [
    { text: 'A', start: 0, end: 10 },
    { text: 'B', start: 10, end: 100 },
  ]);
  // 极端压缩到 1ms 段时，词块仍保持 end > start
  const squeezed = helpers.remapItems(
    [{ text: 'A', start: 0, end: 500 }, { text: 'B', start: 500, end: 1000 }],
    0, 1000, 0, 1,
  );
  squeezed.forEach((item) => assert.ok(item.end > item.start));
});


test('clamps straddling items into their split side', () => {
  const segment = {
    start: 0,
    end: 1000,
    text: 'AB',
    items: [
      { text: 'A', start: 0, end: 480 },
      { text: 'B', start: 480, end: 1000 },
    ],
  };
  const result = helpers.splitSegmentAtTime(segment, 500);
  assert.ok(result);
  assert.deepEqual(JSON.parse(JSON.stringify(result.left.items)), [
    { text: 'A', start: 0, end: 480 },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(result.right.items)), [
    { text: 'B', start: 480, end: 1000 },
  ]);
  // 单个跨切点的词：归入左段时 end 钳到切点，归入右段时 start 钳到切点
  const single = { start: 0, end: 1000, text: 'AB', items: [{ text: 'AB', start: 0, end: 1000 }] };
  const leftSide = helpers.splitSegmentAtTime(single, 499);
  assert.ok(leftSide);
  assert.deepEqual(JSON.parse(JSON.stringify(leftSide.left.items)), [
    { text: 'AB', start: 0, end: 499 },
  ]);
  assert.equal(leftSide.right.items, null);
  const rightSide = helpers.splitSegmentAtTime(single, 501);
  assert.ok(rightSide);
  assert.equal(rightSide.left.items, null);
  assert.deepEqual(JSON.parse(JSON.stringify(rightSide.right.items)), [
    { text: 'AB', start: 501, end: 1000 },
  ]);
});


test('uses browser-compatible media signatures', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.sourceForFile({ name: 'x.wav', size: 42, lastModified: 1234 }))),
    { name: 'x.wav', size: 42, modified_ms: 1234 },
  );
});


test('uses display defaults for each built-in workspace preset', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(builtinWorkspaces.classic.editorDisplay)), {
    cueListShowIndex: true,
    cueListShowTime: true,
    cueListShowSticker: true,
    cueListShowCharcount: true,
    cueEditorShowNavigation: true,
    cueEditorShowTimeActions: true,
    cueEditorShowSticker: true,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(builtinWorkspaces.cinema.editorDisplay)), {
    cueListShowIndex: true,
    cueListShowTime: true,
    cueListShowSticker: true,
    cueListShowCharcount: true,
    cueEditorShowNavigation: false,
    cueEditorShowTimeActions: true,
    cueEditorShowSticker: false,
  });
  assert.equal(builtinWorkspaces['wave-right'].editorDisplay.cueEditorShowTimeActions, false);
});

test('captures and clamps semantic waveform top-edge anchors', () => {
  assert.equal(helpers.waveformTopEdgeMs({ mode: 'basic', basicWindowStartMs: 1234 }), 1234);
  assert.equal(helpers.waveformTopEdgeMs({ mode: 'basic', basicWindowStartMs: -4 }), 0);
  assert.equal(helpers.waveformTopEdgeMs({ mode: 'multi', scrollTop: 265, rowHeight: 120, rowGap: 10, secondsPerRow: 10 }), 20000);
  assert.equal(helpers.waveformTopEdgeMs({ mode: 'multi', scrollTop: 0, rowHeight: 120, rowGap: 10, secondsPerRow: 10 }), 0);
});

test('restores semantic waveform anchors without accepting malformed values', () => {
  assert.equal(helpers.restoreWaveformTopEdgeMs({ mode: 'basic', durationMs: 60000, visibleSeconds: 10 }, 55000), 50000);
  assert.equal(helpers.restoreWaveformTopEdgeMs({ mode: 'basic', durationMs: 60000, visibleSeconds: 10 }, -1), 0);
  assert.equal(helpers.restoreWaveformTopEdgeMs({ mode: 'basic', durationMs: 60000, visibleSeconds: 10 }, 1.5), null);
  assert.equal(helpers.restoreWaveformTopEdgeMs({ mode: 'multi', durationMs: 60000, secondsPerRow: 10 }, 25500), 20000);
  assert.equal(helpers.restoreWaveformTopEdgeMs({ mode: 'multi', durationMs: 60000, secondsPerRow: 10 }, 'bad'), null);
});


test('registers the three-fold built-in workspace from the example layout', () => {
  const workspace = builtinWorkspaces['three-fold'];
  assert.equal(workspace.preset, 'custom');
  assert.equal(workspace.waveformMode, 'multi');
  assert.deepEqual(JSON.parse(JSON.stringify(workspace.rows)), [42, 16, 42]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.collectLayoutModules(workspace.tree))), [
    'panel', 'player', 'cues', 'wave',
  ]);
  assert.equal(workspace.tree.ratio, 28.32664152704568);
  assert.equal(workspace.tree.children[0].ratio, 29.702416354679702);
  assert.equal(workspace.tree.children[1].ratio, 34.57890198332854);
  assert.equal(workspace.waveformSettings.waveformScale, 4);
  assert.equal(workspace.editorDisplay.cueListShowTime, false);
  assert.equal(workspace.editorDisplay.cueEditorShowNavigation, true);
  assert.equal(workspace.editorDisplay.cueEditorShowTimeActions, true);
  assert.equal(workspace.editorDisplay.cueEditorShowSticker, true);
});


test('registers the cinema built-in workspace from the example layout', () => {
  const workspace = builtinWorkspaces.cinema;
  assert.equal(workspace.preset, 'custom');
  assert.equal(workspace.waveformMode, 'basic');
  assert.deepEqual(JSON.parse(JSON.stringify(workspace.rows)), [42, 18, 40]);
  assert.deepEqual(JSON.parse(JSON.stringify(helpers.collectLayoutModules(workspace.tree))), [
    'player', 'panel', 'cues', 'wave',
  ]);
  assert.equal(workspace.tree.ratio, 72.711956653046);
  assert.equal(workspace.tree.children[0].ratio, 55.207499921561244);
  assert.equal(workspace.tree.children[0].children[1].ratio, 20);
  assert.equal(workspace.waveformSettings.waveformScale, 5.5);
  assert.equal(workspace.editorDisplay.cueListShowTime, true);
  assert.equal(workspace.editorDisplay.cueEditorShowNavigation, false);
  assert.equal(workspace.editorDisplay.cueEditorShowTimeActions, true);
  assert.equal(workspace.editorDisplay.cueEditorShowSticker, false);
});


test('keeps color and sticker group badges independent for overlapping groups', () => {
  const badges = helpers.computeGroupBadges([
    { color: { name: 'red' } },
    { color_ref: { headIdx: 0 }, sticker: { name: 'haha' } },
    { color_ref: { headIdx: 0 }, sticker_ref: { headIdx: 1 } },
    { sticker_ref: { headIdx: 1 } },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(badges.get(1))), [
    { type: 'color', ordinal: 2, total: 3 },
    { type: 'sticker', ordinal: 1, total: 3 },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(badges.get(2))), [
    { type: 'color', ordinal: 3, total: 3 },
    { type: 'sticker', ordinal: 2, total: 3 },
  ]);
});

test('shows a sticker badge even when the sticker has no group members', () => {
  const badges = helpers.computeGroupBadges([
    { sticker: { name: 'solo' } },
    { color: { name: 'red' } },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(badges.get(0))), [
    { type: 'sticker', ordinal: 1, total: 1 },
  ]);
  assert.equal(badges.has(1), false);
});


test('moves one shared boundary while preserving both cue durations', () => {
  const segments = [
    { start: 0, end: 1000 },
    { start: 1000, end: 2200 },
  ];
  const changed = helpers.applySharedBoundary(segments, 0, 1300, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(changed)), [
    { start: 0, end: 1300 },
    { start: 1300, end: 2200 },
  ]);
});


test('finds the active cue in a gap and prefers the cue at a shared boundary', () => {
  const segments = [
    { start: 0, end: 1000 },
    { start: 2000, end: 3000 },
    { start: 3000, end: 4200 },
  ];
  assert.equal(helpers.findActiveCueIndex(segments, 1500), 0);
  assert.equal(helpers.findActiveCueIndex(segments, 3000), 2);
  assert.equal(helpers.findActiveCueIndex(segments, 5000), 2);
});


test('skips disabled cues while finding the active waveform cue', () => {
  const segments = [
    { start: 0, end: 1000 },
    { start: 1000, end: 2000, disabled: true },
    { start: 3000, end: 4000 },
  ];
  assert.equal(helpers.findActiveCueIndex(segments, 1500), 0);
  assert.equal(helpers.findActiveCueIndex(segments, 2500), 0);
  assert.equal(helpers.findActiveCueIndex(segments, 3000), 2);
  assert.equal(helpers.findActiveCueIndex(segments, 1500, false), 1);
});


test('follows a multi-row playhead using the actual viewport comfort zone', () => {
  // 390px 视口的上下舒适区各为 78px；第二行仍在虚拟化缓冲内，
  // 但已经超出实际可视舒适区，播放时应触发跟随。
  assert.equal(helpers.isMultiRowInComfortZone(1, 0, 390, 120), true);
  assert.equal(helpers.isMultiRowInComfortZone(2, 0, 390, 120), false);
  assert.equal(helpers.isMultiRowInComfortZone(1, 100, 390, 120), false);
});


test('locates the first cue overlapping a waveform row without scanning earlier cues', () => {
  const segments = [
    { start: 0, end: 900 },
    { start: 900, end: 1800 },
    { start: 1750, end: 2300 },
    { start: 3000, end: 3600 },
  ];
  assert.equal(helpers.firstCueIndexOverlapping(segments, 1800), 2);
  assert.equal(helpers.firstCueIndexOverlapping(segments, 2300), 3);
  assert.equal(helpers.firstCueIndexOverlapping(segments, 3600), 4);
});


test('marks cue fragments that continue across multi-row boundaries', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.cueBlockContinuationEdges({ start: 9000, end: 12000 }, 10000, 20000))),
    { fromPreviousRow: true, toNextRow: false },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.cueBlockContinuationEdges({ start: 19000, end: 22000 }, 10000, 20000))),
    { fromPreviousRow: false, toNextRow: true },
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.cueBlockContinuationEdges({ start: 10000, end: 20000 }, 10000, 20000))),
    { fromPreviousRow: false, toNextRow: false },
  );
});


test('Alt temporarily reverses the automatic adjacent-cue setting', () => {
  assert.equal(helpers.shouldAdjustAdjacentCuesIndependently(false, false), true);
  assert.equal(helpers.shouldAdjustAdjacentCuesIndependently(true, false), false);
  assert.equal(helpers.shouldAdjustAdjacentCuesIndependently(false, true), false);
  assert.equal(helpers.shouldAdjustAdjacentCuesIndependently(true, true), true);
});


test('dual boundary mode keeps shared-boundary handles independent; classic falls back to Alt reversal', () => {
  // dual（新默认，达芬奇式）：相接边界手柄始终独立调整，联动交给中缝拖动区。
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(false, true, 'dual'), true);
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(true, true, 'dual'), true);
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(false, false, 'dual'), true);
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(true, false, 'dual'), true);
  // classic（传统）：完全沿用“联动调整相邻字幕”开关 + Alt 临时反转。
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(false, true, 'classic'), false);
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(true, true, 'classic'), true);
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(false, false, 'classic'), true);
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(true, false, 'classic'), false);
  // 未知/缺失模式按 classic 处理，保证旧持久化数据行为不变。
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(false, true, undefined), false);
  assert.equal(helpers.shouldAdjustSharedBoundaryHandleIndependently(true, true, undefined), true);
});


test('Alt-drag moves only the hit side of a shared boundary, leaving the neighbor untouched', () => {
  // 共享边界在 1000：默认拖动会同时改左侧 end 和右侧 start；Alt 独立拖动只改被命中一侧。
  const segments = [
    { start: 0, end: 1000, items: [{ text: 'A', start: 0, end: 1000 }] },
    { start: 1000, end: 2200, items: [{ text: 'B', start: 1000, end: 2200 }] },
  ];
  // 拖动右侧段的 start（左半段 end 不变）
  helpers.applyIndependentEdge(segments, 0, 'start', 1500, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(segments)), [
    { start: 0, end: 1000, items: [{ text: 'A', start: 0, end: 1000 }] },
    { start: 1500, end: 2200, items: [{ text: 'B', start: 1500, end: 2200 }] },
  ]);
  // 拖动左侧段的 end（右侧段 start 不变）
  helpers.applyIndependentEdge(segments, 0, 'end', 800, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(segments)), [
    { start: 0, end: 800, items: [{ text: 'A', start: 0, end: 800 }] },
    { start: 1500, end: 2200, items: [{ text: 'B', start: 1500, end: 2200 }] },
  ]);

  // 独立拉开后，边界仍应允许反向拖回；邻字幕的固定边界是限制，
  // 不能使用“当前值”作为单向上限或下限。
  const reversibleEnd = [
    { start: 0, end: 1000 },
    { start: 1000, end: 2200 },
  ];
  helpers.applyIndependentEdge(reversibleEnd, 0, 'end', 800, 100);
  helpers.applyIndependentEdge(reversibleEnd, 0, 'end', 900, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(reversibleEnd)), [
    { start: 0, end: 900 },
    { start: 1000, end: 2200 },
  ]);

  const reversibleStart = [
    { start: 0, end: 1000 },
    { start: 1000, end: 2200 },
  ];
  helpers.applyIndependentEdge(reversibleStart, 0, 'start', 1200, 100);
  helpers.applyIndependentEdge(reversibleStart, 0, 'start', 1100, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(reversibleStart)), [
    { start: 0, end: 1000 },
    { start: 1100, end: 2200 },
  ]);
});


test('keyboard movement ripples an attached following cue but Alt leaves it fixed', () => {
  const linked = [
    { start: 500, end: 1500, items: [{ text: 'A', start: 500, end: 1500 }] },
    { start: 1500, end: 3000, items: [{ text: 'B', start: 1500, end: 3000 }] },
  ];
  const movedAway = helpers.applyMoveStep(linked, [0], -100, 4000, { sticky: true });
  assert.equal(movedAway.appliedDelta, -100);
  assert.deepEqual(JSON.parse(JSON.stringify(linked)), [
    { start: 400, end: 1400, items: [{ text: 'A', start: 400, end: 1400 }] },
    { start: 1400, end: 3000, items: [{ text: 'B', start: 1400, end: 3000 }] },
  ]);

  const independent = [
    { start: 500, end: 1500 },
    { start: 1500, end: 3000 },
  ];
  helpers.applyMoveStep(independent, [0], -100, 4000, { sticky: false });
  assert.deepEqual(JSON.parse(JSON.stringify(independent)), [
    { start: 400, end: 1400 },
    { start: 1500, end: 3000 },
  ]);
  const compressed = helpers.applyMoveStep(independent, [0], 100, 4000, { sticky: false });
  assert.equal(compressed.appliedDelta, 100);
  assert.deepEqual(JSON.parse(JSON.stringify(independent)), [
    { start: 500, end: 1500 },
    { start: 1500, end: 3000 },
  ]);
  const blocked = helpers.applyMoveStep(independent, [0], 100, 4000, { sticky: false });
  assert.equal(blocked.changed, false);
});


test('snaps pointer time only when frame snapping is enabled', () => {
  const frameTiming = helpers.resolveTiming({
    unit: 'frames',
    fromMs: (value) => Math.round(Number(value) * 30 / 1000),
    toMs: (value) => Math.round(Number(value) * 1000 / 30),
  });
  assert.equal(helpers.snapPointerTimeToTimingGrid(716, frameTiming, true), 700);
  assert.equal(helpers.snapPointerTimeToTimingGrid(716, frameTiming, false), 716);
  assert.equal(helpers.snapPointerTimeToTimingGrid(716, { unit: 'milliseconds' }, true), 716);
});


test('uses 100ms or current-FPS spacing for the two-second waveform grid', () => {
  assert.equal(helpers.waveformGridStepMs({ unit: 'milliseconds' }), 100);
  assert.equal(helpers.waveformGridStepMs({ unit: 'frames', fps: 25 }), 40);
  assert.equal(helpers.waveformGridStepMs({ unit: 'frames', fps: 29.97 }), 1000 / 29.97);
});


test('runs cue movement and boundary remapping on an independent frame timeline', () => {
  const frameTiming = helpers.resolveTiming({
    unit: 'frames',
    minDuration: 3,
    snapThreshold: 2,
    round: Math.round,
    getStart: (segment) => segment.start_frame,
    getEnd: (segment) => segment.end_frame,
    setStart: (segment, value) => { segment.start_frame = Math.round(value); },
    setEnd: (segment, value) => { segment.end_frame = Math.round(value); },
    getItemStart: (item) => item.start_frame,
    getItemEnd: (item) => item.end_frame,
    setItemStart: (item, value) => { item.start_frame = Math.round(value); },
    setItemEnd: (item, value) => { item.end_frame = Math.round(value); },
    fromMs: (value) => Math.round(Number(value) * 30 / 1000),
    toMs: (value) => Math.round(Number(value) * 1000 / 30),
    format: (value) => `${value}F`,
  });
  assert.equal(frameTiming.unit, 'frames');

  const moved = [
    {
      start: 0, end: 1000, start_frame: 0, end_frame: 30,
      items: [{ text: 'A', start: 0, end: 1000, start_frame: 0, end_frame: 30 }],
    },
    {
      start: 1000, end: 2000, start_frame: 30, end_frame: 60,
      items: [{ text: 'B', start: 1000, end: 2000, start_frame: 30, end_frame: 60 }],
    },
  ];
  const move = helpers.applyMoveStep(moved, [0], 1, 90, {
    sticky: true,
    minDuration: 3,
    timing: frameTiming,
  });
  assert.equal(move.appliedDelta, 1);
  assert.equal(moved[0].start_frame, 1);
  assert.equal(moved[0].end_frame, 31);
  assert.equal(moved[1].start_frame, 31);
  assert.equal(moved[1].end_frame, 60);
  assert.equal(moved[0].items[0].start_frame, 1);
  assert.equal(moved[1].items[0].start_frame, 31);

  const boundary = [
    {
      start: 0, end: 1000, start_frame: 0, end_frame: 30,
      items: [{ text: 'A', start: 0, end: 1000, start_frame: 0, end_frame: 30 }],
    },
    {
      start: 1000, end: 2000, start_frame: 30, end_frame: 60,
      items: [{ text: 'B', start: 1000, end: 2000, start_frame: 30, end_frame: 60 }],
    },
  ];
  helpers.applyBoundaryStep(boundary, 0, 'end', 2, 90, {
    sticky: true,
    minDuration: 3,
    timing: frameTiming,
  });
  assert.equal(boundary[0].end_frame, 32);
  assert.equal(boundary[1].start_frame, 32);
  assert.equal(boundary[0].items[0].end_frame, 32);
  assert.equal(boundary[1].items[0].start_frame, 32);
});


test('keyboard movement ripples an attached preceding cue when moving left', () => {
  const segments = [
    { start: 500, end: 1500, items: [{ text: 'A', start: 500, end: 1500 }] },
    { start: 1500, end: 3000, items: [{ text: 'B', start: 1500, end: 3000 }] },
  ];
  const moved = helpers.applyMoveStep(segments, [1], -100, 4000, { sticky: true });
  assert.equal(moved.appliedDelta, -100);
  assert.deepEqual(JSON.parse(JSON.stringify(segments)), [
    { start: 500, end: 1400, items: [{ text: 'A', start: 500, end: 1400 }] },
    { start: 1400, end: 2900, items: [{ text: 'B', start: 1400, end: 2900 }] },
  ]);
});


test('keyboard boundary adjustment follows the shared boundary and Alt isolates the target', () => {
  const linked = [
    { start: 0, end: 1000, items: [{ text: 'A', start: 0, end: 1000 }] },
    { start: 1000, end: 2200, items: [{ text: 'B', start: 1000, end: 2200 }] },
  ];
  helpers.applyBoundaryStep(linked, 0, 'end', 100, 3000, { sticky: true });
  assert.deepEqual(JSON.parse(JSON.stringify(linked)), [
    { start: 0, end: 1100, items: [{ text: 'A', start: 0, end: 1100 }] },
    { start: 1100, end: 2200, items: [{ text: 'B', start: 1100, end: 2200 }] },
  ]);

  const independent = [
    { start: 0, end: 1000 },
    { start: 1000, end: 2200 },
  ];
  const plan = helpers.applyBoundaryStep(independent, 0, 'end', 100, 3000, { sticky: false });
  assert.equal(plan.changed, false);
  assert.deepEqual(JSON.parse(JSON.stringify(independent)), [
    { start: 0, end: 1000 },
    { start: 1000, end: 2200 },
  ]);
});


test('razor split snaps to the nearest item boundary and refuses 100ms edges', () => {
  const segment = {
    start: 1000, end: 5000, text: 'ABCD',
    items: [
      { text: 'A', start: 1000, end: 2000 },
      { text: 'B', start: 2000, end: 3000 },
      { text: 'C', start: 3000, end: 4000 },
      { text: 'D', start: 4000, end: 5000 },
    ],
  };
  // 指针在两个 item 边界正中时，选择后一个边界。
  const splitMid = helpers.splitSegmentAtTime(segment, 2500);
  assert.equal(splitMid.splitMs, 3000);
  assert.deepEqual(JSON.parse(JSON.stringify(splitMid.left.items)), [
    { text: 'A', start: 1000, end: 2000 },
    { text: 'B', start: 2000, end: 3000 },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(splitMid.right.items)), [
    { text: 'C', start: 3000, end: 4000 },
    { text: 'D', start: 4000, end: 5000 },
  ]);
  assert.equal(splitMid.left.end, 3000);
  assert.equal(splitMid.right.start, 3000);
  assert.equal(splitMid.left._dirty, true);
  assert.equal(splitMid.right._dirty, true);

  // 有 item 时间码时，边缘点击会吸附到最近的合法 item 边界。
  const splitEdge = helpers.splitSegmentAtTime(segment, 1050);
  assert.equal(splitEdge.splitMs, 2000);

  // 过短段（< 200ms）直接拒绝
  const tooShort = { start: 0, end: 150, text: 'X', items: [] };
  assert.equal(helpers.splitSegmentAtTime(tooShort, 75), null);
});


test('razor split without items falls back to the integer millisecond nearest the pointer', () => {
  const segment = { start: 1000, end: 4000, text: 'hello', items: [] };
  const split = helpers.splitSegmentAtTime(segment, 2300);
  assert.equal(split.splitMs, 2300);
  assert.equal(split.left.end, 2300);
  assert.equal(split.right.start, 2300);
  assert.equal(split.left.items, null);
  assert.equal(split.right.items, null);
});


test('clamps a new cue to the available gap and minimum duration', () => {
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.normalizeNewCueRange(4500, 6200, 10000, 4000, 7000, 100))),
    { start: 4500, end: 6200 },
  );
  assert.deepEqual(
    helpers.normalizeNewCueRange(3900, 4050, 10000, 4000, 4100, 100),
    null,
  );
});


test('keeps waveform amplitude scale in a usable range', () => {
  assert.equal(helpers.clampWaveformScale(0.1), 0.25);
  assert.equal(helpers.clampWaveformScale(1.25), 1.25);
  assert.equal(helpers.clampWaveformScale(7), 6);
  // 振幅 >= 1 时步进 0.5
  assert.equal(helpers.waveformScaleAfterStep(1, 1), 1.5);
  assert.equal(helpers.waveformScaleAfterStep(1.5, -1), 1);
  assert.equal(helpers.waveformScaleAfterStep(5.8, 1), 6);
  // 振幅 < 1 时步进 0.25，可停在 0.25 / 0.5 / 0.75
  assert.equal(helpers.waveformScaleAfterStep(1, -1), 0.5);
  assert.equal(helpers.waveformScaleAfterStep(0.75, -1), 0.5);
  assert.equal(helpers.waveformScaleAfterStep(0.5, -1), 0.25);
  assert.equal(helpers.waveformScaleAfterStep(0.25, -1), 0.25); // 已到最小，不再下降
  assert.equal(helpers.waveformScaleAfterStep(0.25, 1), 0.5);
  assert.ok(helpers.waveformAmplitude(100, 2) > helpers.waveformAmplitude(100, 1.1));
  assert.ok(helpers.waveformAmplitude(100, 6) > helpers.waveformAmplitude(100, 3));
});


test('normalizes independent workspace data and preserves the right-column preset', () => {
  const normalized = JSON.parse(JSON.stringify(helpers.normalizeLayoutData({
    schema: 'moy.asr.editor.workspace.v1',
    preset: 'custom',
    splitPercent: 64,
    columnPercent: 68,
    rows: [45, 25, 30],
  })));
  assert.equal(normalized.schema, 'moy.asr.editor.workspace.v1');
  assert.equal(normalized.preset, 'custom');
  assert.equal(normalized.splitPercent, 64);
  assert.equal(normalized.columnPercent, 68);
  assert.deepEqual(normalized.rows, [45, 25, 30]);
  assert.equal(normalized.tree.type, 'split');
  // 未知或旧版渲染器值（如 free / wave-bottom）一律回退到默认 wave-right
  assert.equal(helpers.normalizeLayoutData({ preset: 'free' }).preset, 'wave-right');
  assert.equal(helpers.normalizeLayoutData({ preset: 'wave-bottom' }).preset, 'wave-right');
});


test('defaults the right-column layout to a seventy-percent waveform pane', () => {
  const normalized = helpers.normalizeLayoutData({ preset: 'wave-right' });
  assert.equal(normalized.columnPercent, 30);
});

test('normalizes waveform display settings carried by a layout', () => {
  const normalized = helpers.normalizeLayoutData({
    preset: 'custom',
    waveformMode: 'basic',
    waveformSettings: {
      visibleSeconds: 30, secondsPerRow: 20, rowHeight: 144, waveformScale: 9,
      side: 'right', disabledDisplay: 'hidden', showGroupBadges: false, dragPlayhead: false,
    },
  });
  assert.equal(normalized.waveformMode, 'basic');
  assert.deepEqual(JSON.parse(JSON.stringify(normalized.waveformSettings)), {
    visibleSeconds: 30, secondsPerRow: 20, rowHeight: 144, waveformScale: 6,
    waveformScaleAuto: true,
    side: 'right', disabledDisplay: 'hidden', showGroupBadges: false, dragPlayhead: true,
  });
  // waveformScaleAuto 必须恒被显式产出：applyLayoutData 用 Object.assign 增量
  // 合并，缺字段会让上一个工程的 false 残留到新媒体上（反过来就是静默不缩放）。
  assert.equal(
    helpers.normalizeLayoutData({
      preset: 'custom',
      waveformSettings: { waveformScale: 2, waveformScaleAuto: false },
    }).waveformSettings.waveformScaleAuto,
    false,
    '用户手调过振幅 → 显式 false',
  );
  assert.equal(
    helpers.normalizeLayoutData({
      preset: 'custom',
      waveformSettings: { waveformScale: 2 },
    }).waveformSettings.waveformScaleAuto,
    true,
    '老工程没有这个字段 → 升级后仍走自动缩放',
  );
});


test('preserves stored row ratios without legacy default migration', () => {
  const preserved = helpers.normalizeLayoutData({
    preset: 'wave-right',
    rows: [42, 27, 31],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(preserved.rows)), [42, 27, 31]);
});


test('allows the current cue row to shrink below the old eighteen-percent limit', () => {
  const compact = helpers.normalizeLayoutData({
    preset: 'wave-right',
    rows: [52, 6, 42],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(compact.rows)), [52, 6, 42]);
});


test('swaps custom docking slots without mutating the source order', () => {
  const order = ['player', 'panel', 'cues', 'wave'];
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.swapLayoutModuleOrder(order, 'wave', 'panel'))),
    ['player', 'wave', 'cues', 'panel'],
  );
  assert.deepEqual(order, ['player', 'panel', 'cues', 'wave']);
});


test('inserts a module at an edge without losing the existing layout tree', () => {
  const base = helpers.normalizeLayoutData({ preset: 'custom' });
  const insertedRight = helpers.insertLayoutModuleAtEdge(base.tree, 'wave', 'player', 'right');
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.collectLayoutModules(insertedRight))),
    ['player', 'wave', 'panel', 'cues'],
  );
  const insertedBottom = helpers.insertLayoutModuleAtEdge(base.tree, 'panel', 'wave', 'bottom');
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.collectLayoutModules(insertedBottom))),
    ['player', 'cues', 'wave', 'panel'],
  );
});


test('docks a module outside the whole layout tree at a window edge', () => {
  const base = helpers.normalizeLayoutData({ preset: 'custom' });
  const dockedLeft = helpers.insertLayoutModuleAtRootEdge(base.tree, 'wave', 'left');
  assert.equal(dockedLeft.direction, 'row');
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.collectLayoutModules(dockedLeft.children[0]))),
    ['wave'],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.collectLayoutModules(dockedLeft.children[1]))),
    ['player', 'panel', 'cues'],
  );

  const dockedBottom = helpers.insertLayoutModuleAtRootEdge(base.tree, 'panel', 'bottom');
  assert.equal(dockedBottom.direction, 'column');
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.collectLayoutModules(dockedBottom.children[0]))),
    ['player', 'cues', 'wave'],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.collectLayoutModules(dockedBottom.children[1]))),
    ['panel'],
  );
});


test('uses center drops for swaps and edge drops for insertion', () => {
  const rect = { left: 10, top: 20, width: 200, height: 100 };
  const intent = (x, y) => JSON.parse(JSON.stringify(helpers.layoutDropIntent(rect, x, y)));
  assert.deepEqual(intent(110, 70), { mode: 'swap' });
  assert.deepEqual(intent(20, 70), { mode: 'insert', direction: 'left' });
  assert.deepEqual(intent(110, 115), { mode: 'insert', direction: 'bottom' });
});


test('reserves only the outermost workspace strip for whole-window docking', () => {
  const rect = { left: 10, top: 20, width: 1000, height: 600 };
  const intent = (x, y) => {
    const result = helpers.layoutRootDropIntent(rect, x, y);
    return result && JSON.parse(JSON.stringify(result));
  };
  assert.deepEqual(intent(30, 320), { mode: 'root-insert', direction: 'left' });
  assert.deepEqual(intent(990, 320), { mode: 'root-insert', direction: 'right' });
  assert.deepEqual(intent(510, 40), { mode: 'root-insert', direction: 'top' });
  assert.deepEqual(intent(510, 600), { mode: 'root-insert', direction: 'bottom' });
  assert.equal(intent(70, 320), null);
});


test('matches insertion previews to the narrow drop hit areas', () => {
  const moduleRect = { left: 100, top: 50, width: 400, height: 200 };
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.layoutDropPreviewRect(
      moduleRect,
      { mode: 'insert', direction: 'right' },
    ))),
    { left: 404, top: 50, width: 96, height: 200 },
  );

  const workspaceRect = { left: 10, top: 20, width: 1000, height: 600 };
  assert.deepEqual(
    JSON.parse(JSON.stringify(helpers.layoutDropPreviewRect(
      workspaceRect,
      { mode: 'root-insert', direction: 'left' },
    ))),
    { left: 10, top: 20, width: 48, height: 600 },
  );
});


test('interpolates neighboring waveform peaks for maximum zoom rendering', () => {
  const peaks = new Int8Array([-100, 80, -40, 20]);
  assert.deepEqual(
    Array.from(helpers.sampleInterpolatedPeak(peaks, 0.5, 2)),
    [-70, 50],
  );
  assert.deepEqual(
    Array.from(helpers.sampleInterpolatedPeak(peaks, 99, 2)),
    [-40, 20],
  );
});


function encodeSpectralPayload(samples) {
  const bytes = Buffer.alloc(samples.length * 4);
  samples.forEach(([freq, density], i) => {
    bytes.writeUInt16LE(freq, i * 4);
    bytes.writeUInt16LE(density, i * 4 + 2);
  });
  return {
    schema: 'moy.asr.spectral.v1',
    encoding: 'u16-freq-density-base64',
    sample_rate: 8000,
    division: 80,
    peak_count: samples.length,
    data: bytes.toString('base64'),
  };
}


test('decodes spectral freq/density payload as u16 pairs', () => {
  const decoded = helpers.decodeSpectralPayload(encodeSpectralPayload([[300, 16383], [5000, 100]]));
  assert.ok(decoded);
  assert.deepEqual(Array.from(decoded.freq), [300, 5000]);
  assert.deepEqual(Array.from(decoded.density), [16383, 100]);
  assert.equal(decoded.sample_rate, 8000);
  assert.equal(decoded.division, 80);
  assert.equal(decoded.densityMax, 16383);
});


test('rejects unknown or malformed spectral payloads', () => {
  assert.equal(helpers.decodeSpectralPayload(null), null);
  assert.equal(helpers.decodeSpectralPayload({}), null);
  assert.equal(helpers.decodeSpectralPayload({ schema: 'moy.asr.spectral.v1' }), null);
  const mangled = encodeSpectralPayload([[1, 2]]);
  mangled.data = 'AAAA'; // 4 bytes, but peak_count=2 needs 4*2=8 bytes
  mangled.peak_count = 2; // length mismatch
  assert.equal(helpers.decodeSpectralPayload(mangled), null);
  const wrongSchema = encodeSpectralPayload([[1, 2]]);
  wrongSchema.schema = 'moy.asr.waveform.v1';
  assert.equal(helpers.decodeSpectralPayload(wrongSchema), null);
});


test('disables spectral colors when spectral data is unavailable', () => {
  const toggle = {
    disabled: false,
    checked: true,
    attributes: {},
    setAttribute(name, value) { this.attributes[name] = value; },
  };

  helpers.syncSpectralColorToggle(toggle, false, true);
  assert.equal(toggle.disabled, true);
  assert.equal(toggle.checked, false);
  assert.equal(toggle.attributes['aria-disabled'], 'true');

  helpers.syncSpectralColorToggle(toggle, true, true);
  assert.equal(toggle.disabled, false);
  assert.equal(toggle.checked, true);
  assert.equal(toggle.attributes['aria-disabled'], 'false');
  assert.equal(toggle.attributes['aria-busy'], 'false');

  helpers.syncSpectralColorToggle(toggle, true, true, true);
  assert.equal(toggle.disabled, true);
  assert.equal(toggle.checked, true);
  assert.equal(toggle.attributes['aria-disabled'], 'true');
  assert.equal(toggle.attributes['aria-busy'], 'true');
});


test('maps spectral freq/density to a valid hsl color', () => {
  const low = helpers.freqColor(50, 16383, 16383);
  assert.match(low, /^hsl\([\d.]+, [\d.]+%, [\d.]+%\)$/);
  const high = helpers.freqColor(5000, 100, 16383);
  assert.match(high, /^hsl\(/);
  // 噪声（density=0）饱和度最低
  const noisy = helpers.freqColor(1000, 0, 16383);
  const tonal = helpers.freqColor(1000, 16383, 16383);
  assert.ok(parseFloat(tonal.match(/hsl\([^,]+, ([\d.]+)%/)[1]) > parseFloat(noisy.match(/hsl\([^,]+, ([\d.]+)%/)[1]));
});


// ---- 波形时间轴契约 ----------------------------------------------------
// 回归：.ReaPeaks 的 bin 率是 sample_rate / division，多数采样率下是分数。
// 一旦把它 round 成整数当刻度用，整条时间轴被按比例缩放，错位随时长线性累积。

function buildReapeaksBuffer({ sampleRate, division, peaks, channels = 1, channelAmplitudes = null }) {
  // ArrayBuffer 必须在被测代码所在的 realm 里创建：decodeReapeaksFile 用
  // `instanceof ArrayBuffer` 做入参校验，跨 realm 的 buffer 会被直接拒掉。
  const amplitudes = channelAmplitudes || Array.from({ length: channels }, () => 500);
  const bytesPerPeak = 18 + 8 + peaks * channels * 4;
  const buffer = context.newArrayBuffer(bytesPerPeak);
  const view = new DataView(buffer);
  const writeChars = (offset, text) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeChars(0, 'RPKN');
  view.setUint8(4, channels);       // channels
  view.setUint8(5, 1);              // mipmap count（只放一个 wave 层）
  view.setInt32(6, sampleRate, true);
  view.setInt32(10, 1700000000, true);
  view.setInt32(14, 1234, true);
  view.setInt32(18, division, true);
  view.setInt32(22, peaks, true);
  let at = 26;
  for (let i = 0; i < peaks; i++) {
    for (let c = 0; c < channels; c++) {
      // 最后一个峰放大，作为"合并/取单声道"的判别标记
      const amplitude = (i === peaks - 1 ? amplitudes[c] * 24 : amplitudes[c]);
      view.setInt16(at, amplitude, true);   // max
      at += 2;
      view.setInt16(at, -amplitude, true);  // min
      at += 2;
    }
  }
  return buffer;
}


test('publishes the fractional reapeaks bin rate instead of rounding it away', () => {
  const { waveform } = helpers.decodeReapeaksFile(
    buildReapeaksBuffer({ sampleRate: 16000, division: 53, peaks: 9057 }),
    { name: 'a.wav', size: 1234, modified_ms: 1700000000000 },
  );
  assert.equal(waveform.sample_rate, 16000);
  assert.equal(waveform.division, 53);
  assert.equal(waveform.peak_count, 9057);
  // 16000 / 53 = 301.886792…，绝不能被取整成 302
  assert.notEqual(waveform.peaks_per_second, 302);
  assert.ok(Math.abs(waveform.peaks_per_second - 16000 / 53) < 1e-6);
  assert.equal(helpers.peaksRateOf(waveform), 16000 / 53);
});

test('keeps an integer rate as an integer when the division is exact', () => {
  assert.equal(helpers.publishPeakRate(48000, 160), 300);
  assert.equal(helpers.publishPeakRate(8000, 80), 100);
  assert.ok(Number.isInteger(helpers.publishPeakRate(8000, 80)));
  const { waveform } = helpers.decodeReapeaksFile(
    buildReapeaksBuffer({ sampleRate: 8000, division: 80, peaks: 3 }),
  );
  assert.equal(waveform.peaks_per_second, 100);
});

test('peaksRateOf falls back to peaks_per_second for legacy payloads', () => {
  assert.equal(helpers.peaksRateOf({ peaks_per_second: 100 }), 100);
  assert.equal(helpers.peaksRateOf({ sample_rate: 16000, division: 53, peaks_per_second: 302 }), 16000 / 53);
  // 半个精确率字段（缺失或非法）视为无刻度，不退回近似值
  assert.equal(helpers.peaksRateOf({ sample_rate: 16000, division: 0, peaks_per_second: 100 }), 0);
  assert.equal(helpers.peaksRateOf({ sample_rate: 16000, peaks_per_second: 100 }), 0);
  assert.equal(helpers.peaksRateOf({}), 0);
  assert.equal(helpers.peaksRateOf(null), 0);
});

test('a peak index maps back to its own sample position without drift', () => {
  const { waveform } = helpers.decodeReapeaksFile(
    buildReapeaksBuffer({ sampleRate: 16000, division: 53, peaks: 9057 }),
  );
  const rate = helpers.peaksRateOf(waveform);
  const last = waveform.peak_count - 1;
  const trueMs = (last * waveform.division / waveform.sample_rate) * 1000;
  assert.ok(Math.abs(last / rate * 1000 - trueMs) <= 1000 / rate);
  // 钉住取整的代价：用整数 302 当刻度，30 s 处已经偏 10 ms 以上
  assert.ok(Math.abs(last / 302 * 1000 - trueMs) > 10);
});

test('decodePayload scales by the exact-rate pair when one is present', () => {
  const base = {
    schema: 'moy.asr.waveform.v1',
    encoding: 'i8-minmax-base64',
    peak_count: 1,
    duration_ms: 10,
    data: Buffer.from([0xf6, 0x0a]).toString('base64'),
  };
  assert.ok(helpers.decodePayload({ ...base, peaks_per_second: 100 }));
  assert.ok(helpers.decodePayload({ ...base, peaks_per_second: 301.886792, sample_rate: 16000, division: 53 }));
  // 精确率在场时就是刻度，近似值只是后备
  assert.ok(helpers.decodePayload({ ...base, peaks_per_second: 0, sample_rate: 16000, division: 53 }));
  assert.equal(helpers.decodePayload({ ...base, peaks_per_second: 0 }), null);
  assert.equal(helpers.decodePayload({ ...base, peaks_per_second: 0, sample_rate: 16000 }), null);
  assert.equal(helpers.decodePayload({ ...base, peaks_per_second: 100, sample_rate: 16000, division: 0 }), null);
});

test('decodes a stereo .ReaPeaks by merging channels, not by picking one', () => {
  // 广播/游戏音频里常见的"双单声道"：人声只在右声道。只取某一声道会画出一条直线。
  const decoded = helpers.decodeReapeaksFile(
    buildReapeaksBuffer({
      sampleRate: 48000, division: 160, peaks: 4, channels: 2, channelAmplitudes: [0, 500],
    }),
  );
  assert.ok(decoded, 'stereo .ReaPeaks 应可解析');
  const peaks = helpers.decodePayload(decoded.waveform);
  assert.ok(peaks, '合并后的载荷必须能通过校验');
  // 峰 0：左声道静默、右声道 500 → 合并后仍有能量（取单声道时会是 0）
  assert.ok(peaks[1] > 0, `右声道内容必须被合并进来，峰 0 max=${peaks[1]}`);
  // 峰 3（放大 24 倍）应比峰 0 更强
  assert.ok(peaks[7] > peaks[1]);
});

test('decodes the real QPK1 self-wave fixtures', () => {
  for (const name of ['tone_selfwave.wav.quapeaks', 'tone_stereo_selfwave.wav.quapeaks']) {
    const bytes = fs.readFileSync(new URL(`test_data/${name}`, import.meta.url));
    const decoded = helpers.decodeReapeaksFile(copyToSandboxArrayBuffer(bytes));
    assert.ok(decoded?.waveform, `${name} should expose a waveform`);
    assert.ok(helpers.decodePayload(decoded.waveform), `${name} waveform payload should validate`);
  }
});

test('validates a truncated unused mip after the selected waveform', () => {
  const buffer = context.newArrayBuffer(18 + 16 + 4);
  const view = new DataView(buffer);
  new Uint8Array(buffer).set([82, 80, 75, 78, 1, 2]); // RPKN, mono, two mips
  view.setInt32(6, 16000, true);
  view.setInt32(18, 160, true);
  view.setInt32(22, 1, true);
  view.setInt32(26, 1600, true);
  view.setInt32(30, 1, true);
  assert.equal(helpers.decodeReapeaksFile(buffer), null);
});


test('rejects an unknown QPK container version', () => {
  const bytes = fs.readFileSync(new URL('test_data/tone_selfwave.wav.quapeaks', import.meta.url));
  const unknown = Buffer.from(bytes);
  unknown[3] = '2'.charCodeAt(0);
  assert.equal(helpers.decodeReapeaksFile(copyToSandboxArrayBuffer(unknown)), null);
});

test('activeWaveShape follows the drawn shape so detection uses the same envelope', () => {
  const shape = helpers.activeWaveShape;
  const ownPayload = { peaks_per_second: 100, peak_count: 10, duration_ms: 100 };
  const rpPayload = { sample_rate: 16000, division: 53, peaks_per_second: 301.886792, peak_count: 9057, duration_ms: 30003 };
  const ownPeaks = new Int8Array(20);
  const rpPeaks = new Int8Array(18114);
  const stub = (over) => ({
    options: { getWaveShapeSource: () => over.source },
    payload: over.payload,
    peaks: over.peaks,
    reapeaksPayload: over.rpPayload,
    reapeaksPeaks: over.rpPeaks,
  });
  // 默认用 reapeaks 形状：刻度跟着切成 301.8868，检测也读同一份峰
  const a = shape.call(stub({ source: 'reapeaks', payload: ownPayload, peaks: ownPeaks, rpPayload, rpPeaks }));
  assert.equal(a.payload, rpPayload);
  assert.equal(a.peaks, rpPeaks);
  assert.equal(a.peaksPerSecond, 16000 / 53);
  assert.equal(a.peakCount, 9057);
  // 切回自研：10 ms 一格
  const b = shape.call(stub({ source: 'builtin', payload: ownPayload, peaks: ownPeaks, rpPayload, rpPeaks }));
  assert.equal(b.payload, ownPayload);
  assert.equal(b.peaksPerSecond, 100);
  // 没有 .ReaPeaks 时自动回退，不能返回 null 让面板空掉
  const c = shape.call(stub({ source: 'reapeaks', payload: ownPayload, peaks: ownPeaks, rpPayload: null, rpPeaks: null }));
  assert.equal(c.payload, ownPayload);
  assert.equal(c.peaks, ownPeaks);
  // 什么都没有 → null（调用方据此跳过绘制/检测）
  assert.equal(shape.call(stub({ source: 'reapeaks', payload: null, peaks: null })), null);
});

test('waveformScaleFromLoudness clamps the predicted peak to full scale', () => {
  const fit = helpers.waveformScaleFromLoudness;
  const stats = (p95) => ({ schema: helpers.loudnessSchema, p95 });
  const round2 = (value) => Number(value.toFixed(2));
  // 0.77 的 RMS 乘上波峰因子 2 会得到 1.54，而峰值不可能超过满量程 1.0。
  // 不钳住就会把响素材的「预测峰值」算大、振幅画得偏小 —— 这条钳制是本功能
  // 与直觉相反的地方，钉死它。
  assert.equal(round2(fit(stats(0.7696), 120)), 1.05);
  // 中等响度：约 ×1.56，仍远小于历史上预设里写死的 4 / 5.5
  assert.equal(round2(fit(stats(0.3357), 120)), 1.56);
  // 安静素材一路放大到振幅上限为止，不无限放大
  assert.equal(fit(stats(0.02), 120), 6);
  // 行高不同 → 可用上半高不同，标尺要跟着变（64px 行比 120px 行略小）
  assert.equal(round2(fit(stats(0.3357), 64)), 1.51);
  // 全静音与缺数据一律不猜：返回 null 让调用方保持原振幅
  for (const bad of [0, -1, Number.NaN, undefined, null]) {
    assert.equal(fit(stats(bad), 120), null, `p95=${bad} 必须返回 null`);
  }
  assert.equal(fit(stats(0.3357), 0), null);
  assert.equal(fit(null, 120), null);
});

test('loudness auto-fit never overrides an amplitude the user already set', (t) => {
  const setLoudnessStats = helpers.setLoudnessStats;
  const fitWaveformScaleToLoudness = helpers.fitWaveformScaleToLoudness;
  const dispatched = installSandboxEventStub(t);
  const stats = { schema: helpers.loudnessSchema, p95: 0.3357, max: 0.3357, bin_count: 81 };
  const make = (auto, scale = 1) => {
    const self = {
      loudnessStats: null,
      settings: { waveformScaleAuto: auto, waveformScale: scale, rowHeight: 120 },
      labelRenders: 0,
      redraws: 0,
      renderWaveformScaleLabel() { self.labelRenders += 1; },
      redrawWaveformCanvases() { self.redraws += 1; },
      setStatus() {},
      // 按钮走的是 this.setLoudnessStats，桩上得有一个真实现
      setLoudnessStats: (stats) => setLoudnessStats.call(self, stats),
    };
    return self;
  };

  // 未定过振幅 → 自动拟合，且只改视图、不写全局（saveSettings 不在这条路径上）
  const fresh = make(true);
  assert.equal(setLoudnessStats.call(fresh, stats), true);
  assert.equal(Number(fresh.settings.waveformScale.toFixed(2)), 1.56);
  assert.equal(fresh.redraws, 1);

  // 用户手调过 → 一个字节都不许改
  const manual = make(false, 4);
  assert.equal(setLoudnessStats.call(manual, stats), false);
  assert.equal(manual.settings.waveformScale, 4);
  assert.equal(manual.redraws, 0);
  // 但统计量本身要存下来，否则「响度适配」按钮无数据可用
  assert.ok(manual.loudnessStats, '即使不应用，也要缓存响度统计供按钮使用');

  // schema 不匹配的载荷必须整个拒绝，不能拿半截数据去缩放
  const wrong = make(true);
  assert.equal(setLoudnessStats.call(wrong, { schema: 'moy.asr.loudness.v2', p95: 0.5 }), false);
  assert.equal(wrong.loudnessStats, null);

  // 按钮：把手调状态翻回自动并重新拟合。先走一遍真实的到达顺序 —— 响度数据在
  // 手调状态下也会先被缓存下来（上面 manual 那条），按钮才有数据可用。
  const refit = make(false, 4);
  assert.equal(setLoudnessStats.call(refit, stats), false);
  assert.equal(fitWaveformScaleToLoudness.call(refit), true);
  assert.equal(refit.settings.waveformScaleAuto, true);
  assert.equal(Number(refit.settings.waveformScale.toFixed(2)), 1.56);

  // 没有响度缓存时按钮必须整个失败，并且把标志还原 —— 否则标签会谎称「自动」
  // 却显示着用户的手调值。
  const empty = make(false, 4);
  empty.loudnessStats = null;
  assert.equal(fitWaveformScaleToLoudness.call(empty), false);
  assert.equal(empty.settings.waveformScale, 4);
  assert.equal(empty.settings.waveformScaleAuto, false);
  // 只有失败那一次该通知编辑器弹提示
  assert.deepEqual(dispatched, ['asr:waveform-loudness-unavailable']);
});

test('the amplitude label marks the value as auto-derived', () => {
  const render = helpers.renderWaveformScaleLabel;
  const label = (auto, scale) => {
    const self = { waveformScaleLabel: { textContent: '' }, settings: { waveformScale: scale, waveformScaleAuto: auto } };
    render.call(self);
    return self.waveformScaleLabel.textContent;
  };
  assert.equal(label(true, 1.5598), '×1.56 自动');
  assert.equal(label(false, 4), '×4');
});

test('row height changes refit the active loudness auto-fit', () => {
  const setRowHeight = helpers.setRowHeight;
  const setLoudnessStats = helpers.setLoudnessStats;
  const stats = { schema: helpers.loudnessSchema, p95: 0.3357 };
  const make = (auto) => {
    const self = {
      loudnessStats: null,
      settings: { rowHeight: 120, waveformScale: 1, waveformScaleAuto: auto },
      payload: {},
      renders: 0,
      labelRenders: 0,
      redraws: 0,
      isMultiMode() { return true; },
      render() { self.renders += 1; },
      renderWaveformScaleLabel() { self.labelRenders += 1; },
      redrawWaveformCanvases() { self.redraws += 1; },
      setLoudnessStats: (s, options) => setLoudnessStats.call(self, s, options),
    };
    return self;
  };

  // 自动模式：行高 120 → 64，可用上半高变小，标尺必须按新行高重算（×1.56 → ×1.51）。
  // render:false 只算标尺，重绘仍走 setRowHeight 自己的布局路径。
  const auto = make(true);
  assert.equal(setLoudnessStats.call(auto, stats, { render: false }), true);
  assert.equal(Number(auto.settings.waveformScale.toFixed(2)), 1.56);
  assert.equal(setRowHeight.call(auto, 64), true);
  assert.equal(auto.settings.rowHeight, 64);
  assert.equal(Number(auto.settings.waveformScale.toFixed(2)), 1.51);
  assert.equal(auto.renders, 1, '正常行高布局路径不能被重拟合分支跳过');

  // 手动模式：行高变了也不许动用户调的振幅
  const manual = make(false);
  manual.settings.waveformScale = 4;
  assert.equal(setRowHeight.call(manual, 64), true);
  assert.equal(manual.settings.waveformScale, 4);

  // 没有响度统计时行高照常工作，谈不上重拟合
  const noStats = make(true);
  assert.equal(setRowHeight.call(noStats, 64), true);
  assert.equal(noStats.settings.waveformScale, 1);
  assert.equal(noStats.renders, 1);
});

// 字词气泡布局纯函数：候选全量 / 同屏上限 64 / 三行堆叠 / 优先级丢弃 / 底行间距。
const computeWordChipLayout = helpers.computeWordChipLayout;
const WORD_CHIP_OPTIONS = { rowWidth: 6200, rowHeight: 300, stripTopPx: 116, referenceX: 400 };

test('word chip layout treats every visible block as a candidate', () => {
  const blocks = [
    // 账本 #29：候选不再按「文本截断」过滤——放得下的短词也出气泡。
    { text: '短', textWidth: 10, leftPx: 0, widthPx: 200, isPlaying: false, order: 0 },
    { text: '很长的字词文本内容', textWidth: 120, leftPx: 220, widthPx: 80, isPlaying: false, order: 1 },
  ];
  const layout = computeWordChipLayout(blocks, WORD_CHIP_OPTIONS);
  assert.equal(layout.placed.length, 2);
  assert.deepEqual(Array.from(layout.placed).map(chip => chip.text),
    ['短', '很长的字词文本内容']);
  // 长文本 chip 中心对准块中心 220+40=260，宽 132 → x=194；短词 chip 居中于 100。
  const longChip = layout.placed.find(chip => chip.order === 1);
  const shortChip = layout.placed.find(chip => chip.order === 0);
  assert.equal(longChip.x, 194);
  assert.equal(shortChip.x, Math.round(100 - (10 + 12) / 2));
  assert.equal(layout.dropped, 0);
});

test('word chip layout caps chips per screen at 64', () => {
  // 70 个互不重叠的字词块：密度上限 64 生效，距参考点最远的 6 个被丢弃。
  const blocks = Array.from({ length: 70 }, (_, index) => ({
    text: `词-${index}`, textWidth: 80, leftPx: index * 200, widthPx: 60,
    isPlaying: false, order: index,
  }));
  const layout = computeWordChipLayout(blocks, { ...WORD_CHIP_OPTIONS, rowWidth: 15000 });
  assert.equal(layout.placed.length, 64);
  assert.equal(layout.dropped, 6);
  assert.ok(layout.placed.every(chip => chip.row === 0), '互不重叠的气泡都应落在首行');
  // 行 64~69 的块距参考点最远，被上限截掉；保留的是其余 64 个。
  const orders = Array.from(layout.placed).map(chip => chip.order);
  assert.equal(orders.length, new Set(orders).size);
  assert.ok(orders.every(order => order < 64));
  // placed 是绘制序（y,x,order）：同在第 0 行时按 x 递增，即行序 0..63。
  assert.deepEqual(orders.slice(0, 3), [0, 1, 2]);
});

test('word chip layout stacks at most 3 rows and prefers the playing word', () => {
  // 5 个同位置的截断块，只有最后一个在播放：播放字插队拿首行。
  const blocks = Array.from({ length: 5 }, (_, index) => ({
    text: `word-${index}`, textWidth: 120, leftPx: 100, widthPx: 60,
    isPlaying: index === 4, order: index,
  }));
  const layout = computeWordChipLayout(blocks, { ...WORD_CHIP_OPTIONS, rowWidth: 800 });
  assert.equal(layout.placed.length, 3, '最多向上叠 3 行，其余丢弃');
  assert.equal(layout.dropped, 2);
  const playing = layout.placed.find(chip => chip.order === 4);
  assert.ok(playing, '当前播放字必须保留');
  assert.equal(playing.row, 0, '播放字优先占据贴条带的首行');
  assert.deepEqual(Array.from(layout.placed).map(chip => chip.row).sort(), [0, 1, 2]);
  // y 越小越靠上：首行最贴近条带（画布 y 最大），向上逐行递减。
  const rows = layout.placed.slice().sort((a, b) => a.row - b.row);
  assert.ok(rows[0].y > rows[1].y && rows[1].y > rows[2].y);
  // 播放字之外按距播放头/参考点近者优先拿更低的行：order 0 与 1 同距，行序决胜。
  assert.deepEqual(Array.from(rows.slice(1)).map(chip => chip.order), [0, 1]);
});

test('word chip layout leaves a gap between the bottom chip row and the strip', () => {
  // 账本 #29：最底层气泡行与字词条带之间要有 ~6px 间隙，不再紧贴。
  // 默认 stripGap=6：row-0 顶边 y = rowHeight - stripTopPx - 6 - chipHeight = 162。
  const single = computeWordChipLayout(
    [{ text: '词', textWidth: 40, leftPx: 100, widthPx: 60, isPlaying: false, order: 0 }],
    WORD_CHIP_OPTIONS,
  );
  assert.equal(single.placed.length, 1);
  assert.equal(single.placed[0].row, 0);
  assert.equal(single.placed[0].y, 162);
  // 第二行按 chipHeight + rowGap = 18 的行距向上叠：y = 162 - 18 = 144。
  const two = computeWordChipLayout(
    [{ text: '甲乙丙', textWidth: 400, leftPx: 100, widthPx: 60, isPlaying: false, order: 0 },
     { text: '丁戊己', textWidth: 400, leftPx: 100, widthPx: 60, isPlaying: false, order: 1 }],
    WORD_CHIP_OPTIONS,
  );
  assert.deepEqual(Array.from(two.placed).map(chip => chip.y).sort((a, b) => b - a), [162, 144]);
  // 显式传 stripGap 仍可覆盖默认值（y 增大 = 更贴近条带）。
  const tight = computeWordChipLayout(
    [{ text: '词', textWidth: 40, leftPx: 100, widthPx: 60, isPlaying: false, order: 0 }],
    { ...WORD_CHIP_OPTIONS, stripGap: 2 },
  );
  assert.equal(tight.placed[0].y, 166);
});
