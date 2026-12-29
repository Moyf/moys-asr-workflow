import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { loadEditorModule } from './helpers/editor-module-loader.mjs';
import { runtimeProject } from './helpers/runtime-project.mjs';
import { createProjectHarness } from './helpers/track-golden.mjs';
import { initModuleSource, plainModuleSource } from './helpers/init-module-source.mjs';
import { exposeWindowGlobals } from './helpers/vm-window-globals.mjs';
const context = { window: {} };
loadEditorModule(context, 'shared/editor-utils.js');
const h = context.window.AsrEditorUtils;
const plain = value => JSON.parse(JSON.stringify(value));
const main = [{ start: 0, end: 2000, text: 'Plain **bold** _under_ //comment//', color: { name: 'red' }, speaker: 'Alice' },
  { start: 2500, end: 4000, text: 'Second\nline' }];

test('unpositioned legacy and multi-track exports match original a34d502 bytes', () => {
  // Pin the historical input colors and layout: this protects positioning/export bytes
  // independently of intentional changes to defaults for new projects.
  const colorStyles = [{ name: 'yellow', value: '#c4a019' }];
  const fixtures = [{ colorStyles }, { colorStyles, assStyle: { fontSize: 64, alignment: 8, marginV: 88 }, assProfile: { animations: {
    move: { enabled: true, x1: 400, y1: 150, x2: 800, y2: 200, t1: 0, t2: 1000 },
    t: { enabled: true, tags: String.raw`\fs96\bord3` } } }, assExtensionStyle: { fontSize: 36, primaryColor: '#eac953', outline: 2, marginV: 36 },
    extensionSegments: [{ start: 500, end: 1500, text: 'Translation' }], overlaySegments: [{ start: 1000, end: 3000, text: 'Overlay' }] }];
  const expected = ['a84bafdfbb8599b8b060c63b20b703bb70b9850d7af1a1749f12976f02d91341',
    '1488098ff538ae0dcfd7c16335f140b3fe2ee089343ace2a4b901fc151f625bf'];
  fixtures.forEach((options, index) => {
    // MASS grammar changed, so keep the same subdued run in ASS mode while
    // preserving the historical literal // text in the non-ASS fixture.
    const segments = options.assProfile
      ? main.map(segment => ({ ...segment, text: segment.text.replace('//comment//', '%%comment%%') })) : main;
    assert.equal(createHash('sha256').update(h.buildAssPayload(segments, options)).digest('hex'), expected[index]);
  });
});

test('new builtin layout defaults are independent of saved library values and historical fixtures', () => {
  const library = h.normalizeAssStyleLibrary();
  assert.deepEqual(plain(library.styles.map(({ id, fontSize, outline, shadow, marginV }) =>
    ({ id, fontSize, outline, shadow, marginV }))), [
    { id: 'default', fontSize: 80, outline: 6, shadow: 2, marginV: 124 },
    { id: 'ass', fontSize: 86, outline: 6, shadow: 0, marginV: 180 },
    { id: 'ass-extension', fontSize: 64, outline: 4, shadow: 0, marginV: 100 },
  ]);
  const saved = { ...library, styles: library.styles.map(style => ({ ...style,
    fontSize: 51, outline: 3, shadow: 1, marginV: 67 })) };
  assert.deepEqual(plain(h.normalizeAssStyleLibrary(saved)), plain(saved));
});

test('strict override normalization rejects coercion and returns independent canonical copies', () => {
  for (const bad of [null, [], 1, { an: 2 }, { an: 0 }, { an: 10 }, { an: 1.5 }, { an: '2' }, { an: true },
    { scale: null }, { scale: true }, { scale: '1.2' }, { scale: NaN }, { scale: Infinity }, { scale: 0.09 }, { scale: 5.01 },
    { pos: {} }, { pos: { x: '1', y: 2 } }, { pos: { x: Infinity, y: 2 } }, { pos: { x: 1, y: NaN } }]) {
    assert.throws(() => h.normalizeAssOverride(bad), /assOverride/);
  }
  assert.equal(h.normalizeAssOverride({}), undefined);
  assert.equal(h.normalizeAssOverride(undefined), undefined);
  assert.equal(h.normalizeAssOverride({ scale: 1 }), undefined);
  assert.deepEqual(plain(h.normalizeAssOverride({ scale: 1.225 })), { scale: 1.23 });
  assert.deepEqual(plain(h.normalizeAssOverride({ scale: 1.125 })), { scale: 1.13 });
  assert.deepEqual(plain(h.normalizeAssOverride({ scale: 2.675 })), { scale: 2.67 });
  assert.equal(h.normalizeAssOverride({ scale: 1.005 }), undefined);
  assert.deepEqual(plain(h.normalizeAssOverride({ scale: 1.22, pos: { x: 331.5, y: -161.5 } })),
    { scale: 1.22, pos: { x: 331.5, y: -161.5 } }, 'normalization preserves imported fractional coordinates');
  const original = { pos: { x: -42.125, y: 1200 } };
  const copy = h.normalizeAssOverride(original);
  assert.deepEqual(plain(copy), original);
  copy.pos.x = 1;
  assert.equal(original.pos.x, -42.125);
  const project = runtimeProject([{ start: 0, end: 1000, text: 'old' }, { start: 1000, end: 2000, text: 'empty', assOverride: {} }]);
  h.normalizeMultiSubtitleProject(project);
  assert.ok(h.getMainTrack(project).segments.every(segment => h.normalizeAssOverride(segment.assOverride) === undefined));
});

test('scale-only overrides keep the global anchor and remain in automatic layout', () => {
  const measure = (style, fontSize, run, text) => ({ width: [...text].length * fontSize / 2,
    ascent: fontSize * 0.8, descent: fontSize * 0.2 });
  const profile = { animations: {} };
  const makePlan = scale => {
    let plan;
    h.buildAssPayload([{ id: 'scaled', start: 0, end: 2000, text: 'MAIN', assOverride: { scale } }], {
      assProfile: profile, assStyle: { fontSize: 72 }, overlaySegments: [{ id: 'overlay', start: 0, end: 2000, text: 'OVERLAY' }],
      measureAssRun: measure, onAssPlan: value => { plan = value; },
    });
    return plan;
  };
  const base = makePlan(1);
  const scaled = makePlan(1.22);
  const cue = scaled.slices[0].items.find(item => item.segment.id === 'scaled');
  const frame = h.assStackFrame(scaled, 1000).items.find(item => item.segment.id === 'scaled');
  const baseFrame = h.assStackFrame(base, 1000).items.find(item => item.segment.id === 'scaled');
  const baseRect = base.slices[0].items.find(item => item.segment.id === 'scaled').rect;
  assert.equal(cue.manual, false);
  assert.equal(cue.cueScale, 1.22);
  assert.ok(cue.rect.right - cue.rect.left > baseRect.right - baseRect.left);
  assert.equal(frame.scale, scaled.slices[0].scale);
  assert.deepEqual(plain(frame.anchor), plain(baseFrame.anchor));

  const output = h.buildAssPayload([{ id: 'scaled', start: 0, end: 2000, text: 'MAIN', assOverride: { scale: 1.22 } }], {
    assProfile: {}, assStyle: { fontSize: 72 },
  });
  assert.match(output, /\\fs87\.84/);
  assert.doesNotMatch(output, /\\pos\(/, 'scale alone does not create a per-cue position');
});

test('scaled automatic stack export keeps measured offsets at group scale', () => {
  const measure = (style, fontSize, run, text) => ({ width: [...text].length * fontSize / 2,
    ascent: fontSize * 0.8, descent: fontSize * 0.2 });
  const segments = [
    { id: 'base', start: 0, end: 2000, text: Array(10).fill('BASE').join('\n') },
    { id: 'scaled', start: 0, end: 2000, text: Array(10).fill('SCALED').join('\n'), assOverride: { scale: 0.62 } },
  ];
  let plan;
  const output = h.buildAssPayload(segments, { assProfile: {}, assStyle: { fontSize: 150, alignment: 2, marginV: 40 },
    playResX: 640, playResY: 360,
    measureAssRun: measure, onAssPlan: value => { plan = value; } });
  const slice = plan.slices[0];
  const item = slice.items.find(entry => entry.segment.id === 'scaled');
  const frameItem = h.assStackFrame(plan, 500).items.find(entry => entry.segment.id === 'scaled');
  const line = output.split('\n').find(entry => entry.startsWith('Dialogue: 0,') && entry.includes('SCALED'));
  const position = line.match(/\\pos\(([-\d.]+),([-\d.]+)\)/);
  assert.equal(slice.legacy, false);
  assert.ok(slice.scale < 1, 'fixture exercises both group fitting and per-cue scale');
  assert.ok(Math.abs(item.offset.y) > 1, 'automatic stack gives the cue a measured nonzero offset');
  assert.ok(position, 'automatic stacked cue uses an explicit exported position');
  for (const [index, axis] of ['x', 'y'].entries()) {
    assert.ok(Math.abs(Number(position[index + 1]) - frameItem.anchor[axis]) < 0.0001,
      `${axis} offset agrees with the shared preview layout`);
  }
  assert.match(line, /\\fs[\d.]+/, 'the cue scale still applies to emitted text');
});

test('global alignments and explicit anchors override profile move without losing fade or transform', () => {
  for (let an = 1; an <= 9; an++) {
    let plan;
    const output = h.buildAssPayload([{ id: 'main', start: 0, end: 2000, text: '**Cue**', assOverride: { pos: { x: 300.25, y: 200.5 } } }], {
      assStyle: { fontSize: 64, alignment: an }, assProfile: { animations: {
        move: { enabled: true, x1: 10, y1: 20, x2: 500, y2: 700 },
        fad: { enabled: true, inMs: 250, outMs: 250 }, t: { enabled: true, startMs: 0, endMs: 1000, tags: String.raw`\fs96\bord3` },
      } }, onAssPlan: value => { plan = value; },
    });
    const line = output.split('\n').find(line => line.startsWith('Dialogue:'));
    assert.ok(line.includes(`\\an${an}`));
    assert.equal((line.match(/\\(?:pos|move)\(/g) || []).length, 1);
    assert.ok(line.includes(String.raw`\pos(300.25,200.5)`));
    assert.ok(line.includes(String.raw`\fad(250,250)`));
    assert.ok(line.includes(String.raw`\t(0,1000,1,\fs96\bord3)`));
    for (const time of [0, 500, 1500, 1999]) {
      const cue = h.assStackFrame(plan, time).items[0];
      assert.equal(cue.alignment, an);
      assert.deepEqual(plain(cue.anchor), { x: 300.25, y: 200.5 });
      assert.equal(cue.scale, 1);
    }
  }
});

test('manual cues do not move, shrink or obstruct automatic main/overlay and fixed extension', () => {
  const options = { assProfile: {}, assStyle: { fontSize: 96 }, assExtensionStyle: { fontSize: 36 },
    extensionSegments: [{ start: 0, end: 2000, text: 'Ext' }],
    overlaySegments: [{ start: 0, end: 2000, text: Array(8).fill('Overlay').join('\n') }] };
  const auto = { id: 'auto', start: 0, end: 2000, text: Array(8).fill('Main').join('\n') };
  const manual = { id: 'manual', start: 0, end: 2000, text: Array(30).fill('Manual').join('\n'), assOverride: { pos: { x: -100.5, y: 1200.5 } } };
  let before, after;
  h.buildAssPayload([auto], { ...options, onAssPlan: value => { before = value; } });
  const output = h.buildAssPayload([auto, manual], { ...options, onAssPlan: value => { after = value; } });
  const oldFrame = h.assStackFrame(before, 500).items;
  const frame = h.assStackFrame(after, 500).items;
  for (const cue of oldFrame) {
    const actual = frame.find(item => item.role === cue.role && item.index === cue.index);
    assert.deepEqual(plain(actual.anchor), plain(cue.anchor));
    assert.equal(actual.scale, cue.scale);
  }
  const positioned = frame.find(item => item.segment.id === 'manual');
  assert.equal(positioned.scale, 1);
  assert.deepEqual(plain(positioned.anchor), manual.assOverride.pos);
  assert.ok(output.includes(String.raw`\pos(-100.5,1200.5)`));
  assert.ok(frame.find(item => item.role === 'extension').scale === 1);
});

test('secondary tracks render positioning metadata and track swaps retain it', () => {
  const override = { pos: { x: 123, y: 456 } };
  const project = runtimeProject([{ id: 'a', start: 0, end: 1000, text: 'Main', assOverride: override }],
    { extensions: [{ id: 'e', segments: [{ id: 'e1', start: 0, end: 1000, text: 'Ext' }] }] });
  h.normalizeMultiSubtitleProject(project);
  h.swapMainAndExtensionSubtitle(project, 'e');
  assert.deepEqual(plain(h.getExtensionTrack(project).segments[0].assOverride), override);
  h.swapMainAndExtensionSubtitle(project);
  assert.deepEqual(plain(h.getMainTrack(project).segments[0].assOverride), override);
  let plan;
  h.buildAssPayload([], { assProfile: {}, assExtensionStyle: {}, extensionSegments: [{ start: 0, end: 1000, text: 'Ext', assOverride: override }], onAssPlan: value => { plan = value; } });
  assert.equal(plan.slices[0].items[0].manual, true);
  assert.deepEqual(plain(h.assStackFrame(plan, 500).items[0].anchor), override.pos);
});

test('secondary manual position and scale are independent of automatic main/overlay and export above them', () => {
  const main = [{ id: 'm', start: 0, end: 2000, text: 'Main' }];
  const overlay = [{ id: 'o', start: 0, end: 2000, text: 'Overlay' }];
  const extension = { id: 'e', start: 0, end: 2000, text: 'Translation', assOverride: { pos: { x: 321, y: 234 }, scale: 1.5 } };
  const options = { assProfile: {}, assStyle: { fontSize: 72 }, assExtensionStyle: { fontSize: 36 }, overlaySegments: overlay };
  let before, after;
  h.buildAssPayload(main, { ...options, onAssPlan: plan => { before = plan; } });
  const output = h.buildAssPayload(main, { ...options, extensionSegments: [extension], onAssPlan: plan => { after = plan; } });
  const initial = h.assStackFrame(before, 500).items;
  const actual = h.assStackFrame(after, 500).items;
  for (const cue of initial) {
    const result = actual.find(item => item.role === cue.role && item.index === cue.index);
    assert.deepEqual(plain(result.anchor), plain(cue.anchor));
    assert.equal(result.scale, cue.scale);
  }
  const fixed = actual.find(item => item.role === 'extension');
  assert.equal(fixed.manual, true);
  assert.equal(fixed.cueScale, 1.5);
  assert.deepEqual(plain(fixed.anchor), extension.assOverride.pos);
  const line = output.split('\n').find(value => value.startsWith('Dialogue: 4,') && value.includes('Translation'));
  assert.ok(line?.includes(String.raw`\pos(321,234)`));
  assert.ok(line?.includes(String.raw`\fs54`));
  assert.ok(output.split('\n').some(value => value.startsWith('Dialogue: 2,') && value.includes('Overlay')));
});

test('secondary scale without a position keeps its fixed automatic placement', () => {
  const main = [{ start: 0, end: 2000, text: 'Main' }];
  const extension = { start: 0, end: 2000, text: 'Translation', assOverride: { scale: 1.5 } };
  const options = { assProfile: {}, assStyle: { fontSize: 72 }, assExtensionStyle: { fontSize: 36 } };
  let auto, scaled;
  h.buildAssPayload(main, { ...options, extensionSegments: [{ ...extension, assOverride: undefined }], onAssPlan: plan => { auto = plan; } });
  const output = h.buildAssPayload(main, { ...options, extensionSegments: [extension], onAssPlan: plan => { scaled = plan; } });
  const original = h.assStackFrame(auto, 500).items.find(item => item.role === 'extension');
  const changed = h.assStackFrame(scaled, 500).items.find(item => item.role === 'extension');
  assert.equal(changed.manual, false);
  assert.equal(changed.cueScale, 1.5);
  assert.deepEqual(plain(changed.anchor), plain(original.anchor));
  assert.ok(output.split('\n').find(value => value.startsWith('Dialogue: 1,') && value.includes('Translation'))?.includes(String.raw`\fs54`));
});

test('copy split makes independent overrides and merge preserves the leftmost value', () => {
  const original = { id: 'a', start: 0, end: 2000, text: 'AB', assOverride: { pos: { x: 100, y: 200 } } };
  const splitContext = { window: { AsrEditorUtils: h }, AsrEditorUtils: h, MULTI_SUBTITLE_UTILS: h,
    MaweBoot: { DATA: runtimeProject([original]) }, MaweMultiSubtitleCore: { SUBTITLE_MIN_DURATION_MS: 100 } };
  vm.runInNewContext(initModuleSource('editor/cues/editor-split-core.js'), exposeWindowGlobals(splitContext));
  const parts = splitContext.window.MaweSplitCore.buildSplitPair(original, 1, 1000, 'a', false, 'continuous', { headIndex: 0, duplicateText: true });
  parts.left.assOverride.pos.x = 111;
  assert.equal(parts.right.assOverride.pos.x, 100);
  assert.equal(original.assOverride.pos.x, 100);
  const segs = [parts.left, parts.right];
  const mergeProject = runtimeProject(segs);
  const mergeContext = { window: { AsrEditorUtils: h }, AsrEditorUtils: h, MaweBoot: { DATA: mergeProject },
    MaweMultiSubtitleCore: { getMultiSubtitleState: () => mergeProject, multiSubtitleVisible: () => false,
      getMainSubtitleSplitMode: () => 'continuous', mergeJoinSeparatorForMode: () => '', removeBindingsForSegmentIds() {} },
    MaweTextCleanup: { syncTimelineGroupRanges() {} },
    MaweSettings: { EDITOR_SETTINGS: { assSpecialSymbolRule: 'both' } } };
  vm.runInNewContext(initModuleSource('editor/cues/editor-segment-ops.js'), exposeWindowGlobals(mergeContext));
  const merged = mergeContext.window.MaweSegmentOps.mergeContiguousIndices([0, 1]);
  assert.deepEqual(plain(merged.assOverride), plain(parts.left.assOverride));
  merged.assOverride.pos.x = 333;
  assert.equal(parts.left.assOverride.pos.x, 111);
});


test('manual-only main does not make fixed extension the overlay placement root', () => {
  let plan;
  const options = { assProfile: {}, assStyle: { fontSize: 72, marginV: 160 }, assExtensionStyle: { fontSize: 36, marginV: 60 },
    extensionSegments: [{ start: 0, end: 2000, text: 'Ext' }], overlaySegments: [{ start: 0, end: 2000, text: 'Overlay' }],
    onAssPlan: value => { plan = value; } };
  h.buildAssPayload([{ start: 0, end: 2000, text: 'Main', assOverride: { pos: { x: 300, y: 100 } } }], options);
  const frame = h.assStackFrame(plan, 500).items;
  assert.equal(plan.slices[0].root.role, 'overlay');
  assert.equal(frame.find(item => item.role === 'extension').anchor.y, 1020);
  assert.equal(frame.find(item => item.role === 'overlay').anchor.y, 1080 - 160 - Math.round(1.2 * 72));
});

const measure = (style, fontSize, run, text) => ({ width: [...text].length * fontSize / 2,
  ascent: fontSize * 0.8, descent: fontSize * 0.2 });

test('overlay cues consume per-cue pos as a fixed event without joining the automatic group', () => {
  const options = { assProfile: {}, assStyle: { fontSize: 72 }, measureAssRun: measure };
  let before, after;
  const beforeOutput = h.buildAssPayload([{ id: 'main', start: 0, end: 2000, text: 'MAIN' }],
    { ...options, onAssPlan: value => { before = value; } });
  const output = h.buildAssPayload([{ id: 'main', start: 0, end: 2000, text: 'MAIN' }], { ...options,
    overlaySegments: [{ id: 'overlay', start: 0, end: 2000, text: 'OVERLAY', assOverride: { pos: { x: -40.5, y: 1300.25 } } }],
    onAssPlan: value => { after = value; } });
  const positioned = after.slices[0].items.find(item => item.segment.id === 'overlay');
  assert.equal(positioned.manual, true);
  assert.equal(positioned.absolute, true);
  assert.deepEqual(plain(positioned.offset), { x: -40.5, y: 1300.25 });
  // 手动叠加句不改变主字幕：主字幕 Dialogue 行逐字节保持原样。
  const mainLine = output.split('\n').find(line => line.startsWith('Dialogue: 0,'));
  assert.equal(mainLine, beforeOutput.split('\n').find(line => line.startsWith('Dialogue: 0,')));
  assert.ok(!mainLine.includes('\\pos('), 'solo main keeps its legacy no-pos semantics');
  const overlayLine = output.split('\n').find(line => line.startsWith('Dialogue: 5,'));
  assert.ok(overlayLine.includes(String.raw`\pos(-40.5,1300.25)`));
  assert.ok(overlayLine.includes(String.raw`\q2`));
  assert.ok(!overlayLine.includes('\\move('), 'overlay manual cues never emit move');
});

test('overlay scale-only stays in the automatic stack and scales the exported font', () => {
  let plan;
  const make = scale => {
    let current;
    const output = h.buildAssPayload([{ id: 'main', start: 0, end: 2000, text: 'MAIN' }], {
      assProfile: {}, assStyle: { fontSize: 72 }, measureAssRun: measure,
      overlaySegments: [{ id: 'overlay', start: 0, end: 2000, text: 'OVERLAY', ...(scale === 1 ? {} : { assOverride: { scale } }) }],
      onAssPlan: value => { current = value; },
    });
    return { plan: current, output };
  };
  const base = make(1);
  const scaled = make(1.22);
  plan = scaled.plan;
  const cue = plan.slices[0].items.find(item => item.segment.id === 'overlay');
  const baseCue = base.plan.slices[0].items.find(item => item.segment.id === 'overlay');
  assert.equal(cue.manual, false);
  assert.equal(cue.cueScale, 1.22);
  assert.ok(cue.rect.right - cue.rect.left > baseCue.rect.right - baseCue.rect.left,
    'scaled overlay participates in layout with its measured size');
  const frame = h.assStackFrame(plan, 500).items.find(item => item.segment.id === 'overlay');
  const line = scaled.output.split('\n').find(entry => entry.startsWith('Dialogue: 2,'));
  const position = line.match(/\\pos\(([-\d.]+),([-\d.]+)\)/);
  assert.ok(position, 'stacked overlay exports an explicit position');
  for (const [index, axis] of ['x', 'y'].entries()) {
    assert.ok(Math.abs(Number(position[index + 1]) - frame.anchor[axis]) < 0.0001,
      `${axis} export agrees with the shared preview layout`);
  }
  assert.ok(line.includes(String.raw`\fs87.84`));
  assert.doesNotMatch(line, /\\move\(/);
});

test('overlay pos and scale compose into one fixed scaled event', () => {
  const output = h.buildAssPayload([{ id: 'main', start: 0, end: 2000, text: 'MAIN' }], {
    assProfile: {}, assStyle: { fontSize: 72 },
    overlaySegments: [{ id: 'overlay', start: 0, end: 2000, text: 'BIG', assOverride: { scale: 1.5, pos: { x: 480, y: 320 } } }],
    measureAssRun: measure,
  });
  const line = output.split('\n').find(entry => entry.startsWith('Dialogue: 5,'));
  assert.ok(line.includes(String.raw`\pos(480,320)`));
  assert.ok(line.includes(String.raw`\an2\q2`));
  assert.ok(line.includes(String.raw`\fs108`), '72 × 1.5 with group scale 1');
  assert.ok(line.includes(String.raw`\bord${Number((6 * 1.5).toFixed(4))}`), 'outline follows the cue scale');
});

test('overlay overrides normalize strictly and invalid values are rejected', () => {
  assert.throws(() => h.buildAssPayload([], { assProfile: {},
    overlaySegments: [{ start: 0, end: 1000, text: 'O', assOverride: { scale: 9 } }] }), /assOverride/);
  assert.throws(() => h.buildAssPayload([], { assProfile: {},
    overlaySegments: [{ start: 0, end: 1000, text: 'O', assOverride: { pos: { x: 1 } } }] }), /assOverride/);
  const project = runtimeProject([], { overlay: { enabled: true, segments: [
    { id: 'overlay-001', start: 0, end: 1000, text: 'O', assOverride: {} },
    { id: 'overlay-002', start: 1000, end: 2000, text: 'O', assOverride: { scale: 1.22, pos: { x: 12.5, y: -3 } } }] } });
  const before = plain(project);
  h.normalizeMultiSubtitleProject(project);
  assert.equal(h.normalizeAssOverride(h.getOverlayTrack(project).segments[0].assOverride), undefined, 'empty override renders as absence');
  assert.deepEqual(plain(h.normalizeAssOverride(h.getOverlayTrack(project).segments[1].assOverride)), { scale: 1.22, pos: { x: 12.5, y: -3 } });
  assert.deepEqual(plain(project), before, 'canonical runtime normalization must preserve imported payloads');
});

test('overlay merge keeps the leftmost override and split copies it to both halves', () => {
  const original = { id: 'o1', start: 0, end: 2000, text: 'AB', assOverride: { scale: 1.22, pos: { x: 100, y: 200 } } };
  const splitContext = { window: { AsrEditorUtils: h }, AsrEditorUtils: h, MULTI_SUBTITLE_UTILS: h,
    MaweBoot: { DATA: runtimeProject([], { overlay: { segments: [original] } }) },
    MaweMultiSubtitleCore: { SUBTITLE_MIN_DURATION_MS: 100 } };
  vm.runInNewContext(initModuleSource('editor/cues/editor-split-core.js'), exposeWindowGlobals(splitContext));
  const parts = splitContext.window.MaweSplitCore.buildSplitPair(original, 1, 1000, 'o1', false, 'continuous', { headIndex: 0, duplicateText: true });
  assert.deepEqual(plain(parts.left.assOverride), plain(original.assOverride));
  assert.deepEqual(plain(parts.right.assOverride), plain(original.assOverride));
  parts.left.assOverride.pos.x = 111;
  assert.equal(parts.right.assOverride.pos.x, 100);
});


test('real overlay merge retains only leftmost override as an independent copy', () => {
  for (const override of [{ scale: 1.22, pos: { x: 100, y: 200 } }, undefined]) {
    const left = { id: 'overlay-left', start: 0, end: 1000, text: 'A', ...(override ? { assOverride: override } : {}) };
    const right = { id: 'overlay-right', start: 1000, end: 2000, text: 'B', assOverride: { scale: 2, pos: { x: 900, y: 800 } } };
    const project = runtimeProject([], { overlay: { segments: [left, right] } });
    const track = h.getOverlayTrack(project);
    const context = { window: { AsrEditorUtils: h }, AsrEditorUtils: h, MaweBoot: { DATA: project }, MULTI_SUBTITLE_UTILS: h, getOverlayTrack: () => track,
      MaweCoreState: { container: { querySelector: () => null } },
      MaweCueListAnchor: { captureVisibleCueListVisualAnchor: () => null },
      MaweMultiSubtitleCore: { getMultiSubtitleState: () => ({}), getMainSubtitleSplitMode: () => 'continuous', mergeJoinSeparatorForMode: () => '' },
      MaweSettings: { EDITOR_SETTINGS: { assSpecialSymbolRule: 'both', mergeForgeEffect: false } },
      MaweSelection: { clearSelection() {} }, MaweCommands: { run: (label, fn) => fn({ commit() {} }) },
      MaweState: { selection: { clear() {}, add() {} } }, MaweCuePanel: { setCuePanelTarget() {} },
      MaweViewUpdates: { invalidate() {} }, MaweHint: { flashHint() {} } };
    // Overlay merges use the real group-splitting helper with the overlay array.
    vm.runInNewContext(initModuleSource('editor/cues/editor-segment-ops.js'), exposeWindowGlobals(context));
    context.MaweSegmentOps = context.window.MaweSegmentOps;
    vm.runInNewContext(plainModuleSource('editor/ui/editor-forge.js'), exposeWindowGlobals(context));
    vm.runInNewContext(plainModuleSource('editor/cues/overlay-track.js'), exposeWindowGlobals(context));
    vm.runInNewContext(initModuleSource('editor/cues/editor-wiring-overlay-split-merge.js'), exposeWindowGlobals(context));
    assert.equal(context.mergeOverlaySegments([1, 0]), true);
    assert.equal(track.segments.length, 1);
    const merged = track.segments[0];
    assert.equal(merged.text, 'AB');
    assert.deepEqual(plain(merged.assOverride ?? null), plain(override ?? null));
    if (override) {
      merged.assOverride.pos.x = 333;
      assert.equal(left.assOverride.pos.x, 100);
      assert.equal(right.assOverride.pos.x, 900);
    }
  }
});

function mergeOverlayForSpeakerTest(segments, colors = [], projectFields = {}) {
  const project = runtimeProject([], { ...projectFields, overlay: { enabled: true, segments } });
  const track = h.getOverlayTrack(project);
  for (const color of new Set(colors)) {
    h.assignSubtitleGroup(project, segments, colors.flatMap((value, index) => value === color ? [index] : []), 'color', { name: color });
  }
  let history = 0;
  const hints = [];
  const context = { window: { AsrEditorUtils: h }, AsrEditorUtils: h, MaweBoot: { DATA: project },
    MaweCoreState: { container: { querySelector: () => null } },
    MaweCueListAnchor: { captureVisibleCueListVisualAnchor: () => null },
    MaweMultiSubtitleCore: { getMultiSubtitleState: () => project, getMainSubtitleSplitMode: () => 'continuous', mergeJoinSeparatorForMode: () => '' },
    MaweSettings: { EDITOR_SETTINGS: { assSpecialSymbolRule: 'both' } },
    MaweSelection: { clearSelection() {} }, MaweCommands: { run: (_label, fn) => { history++; return fn({ commit() {} }); } },
    MaweState: { selection: { clear() {}, add() {} }, markProjectDirty() {} }, MaweCuePanel: { setCuePanelTarget() {} },
    MaweSegmentOps: { splitGroupsAtCutPoints: (indexes, kind, _ref, target) => h.clearSubtitleGroupMembers(project, target, indexes, kind) },
    MaweViewUpdates: { invalidate() {} }, MaweHint: { flashHint(text) { hints.push(text); } } };
  vm.runInNewContext(plainModuleSource('editor/ui/editor-forge.js'), exposeWindowGlobals(context));
  vm.runInNewContext(plainModuleSource('editor/cues/overlay-track.js'), exposeWindowGlobals(context));
  const before = plain(project);
  const result = context.mergeOverlaySegments([1, 0]);
  if ((segments[0].speaker ?? null) !== (segments[1]?.speaker ?? null) && !result) {
    assert.equal(result, false);
    assert.deepEqual(plain(project), before);
    assert.equal(history, 0);
    assert.deepEqual(hints, ['不同说话人的字幕不能合并，请先统一归属']);
  } else {
    assert.equal(result, true);
    assert.equal(track.segments.length, 1);
  }
  return { context, project, merged: result ? track.segments[0] : null };
}

for (const { name, speakers, colors, expected } of [
  { name: 'same speaker, different colors', speakers: ['Alice', 'Alice'], colors: ['red', 'blue'], expected: 'Alice' },
  { name: 'different speakers, same color', speakers: ['Alice', 'Bob'], colors: ['red', 'red'] },
  { name: 'second speaker missing', speakers: ['Alice', undefined], colors: ['red', 'red'] },
  { name: 'first speaker missing', speakers: [undefined, 'Bob'], colors: ['red', 'red'] },
  { name: 'both speakers missing', speakers: [undefined, undefined], colors: ['red', 'red'] },
  { name: 'both speakers null', speakers: [null, null], colors: ['red', 'red'] },
  { name: 'second speaker null', speakers: ['Alice', null], colors: ['red', 'red'] },
]) {
  test(`overlay merge speaker: ${name}`, () => {
    const items = [
      { text: 'A', start: 0, end: 1000, speaker: 'Alice' },
      { text: 'B', start: 1000, end: 2000, speaker: 'Bob' },
    ];
    const segments = items.map((item, index) => ({ id: `overlay-${index}`, start: item.start, end: item.end,
      text: item.text, items: [{ ...item }], ...(speakers[index] === undefined ? {} : { speaker: speakers[index] }) }));
    const { merged } = mergeOverlayForSpeakerTest(segments, colors);
    if ((speakers[0] ?? null) !== (speakers[1] ?? null)) {
      assert.equal(merged, null);
      return;
    }
    assert.equal(merged.speaker, expected);
    assert.equal(Object.hasOwn(merged, 'speaker'), expected !== undefined);
    assert.deepEqual(plain(merged.items), items);
  });
}

test('rejected mixed overlay merge preserves identities through save, reopen, and transfer', () => {
  const segments = [
    { id: 'overlay-0', start: 0, end: 1000, text: 'A', speaker: 'Alice',
      items: [{ text: 'A', start: 0, end: 1000 }] },
    { id: 'overlay-1', start: 1000, end: 2000, text: 'B', speaker: 'Bob',
      items: [{ text: 'B', start: 1000, end: 2000 }] },
  ];
  const { context, project, merged } = mergeOverlayForSpeakerTest(segments, ['red', 'red'], {
    speakers: [{ id: 'Alice', name: 'Same name', color: '#f9ca1f' }, { id: 'Bob', name: 'Same name', color: '#f9ca1f' }],
    annotation_mode: 'speaker', palette_size: 5, speaker_shortcuts: {},
  });
  assert.equal(merged, null);
  const saved = createProjectHarness(project).save();
  assert.deepEqual(plain(h.getOverlayTrack(saved).segments.map(cue => cue.speaker)), ['Alice', 'Bob']);
  const reopened = h.importProject(plain(saved)).project;
  const reopenedCue = h.getOverlayTrack(reopened).segments[0];
  assert.equal(reopenedCue.speaker, 'Alice');
  assert.equal(Object.hasOwn(reopenedCue.items[0], 'speaker'), false);
  context.MaweBoot.DATA = reopened;
  assert.equal(context.moveOverlaySegmentToMainTrack(0), 0);
  const main = h.getMainTrack(reopened).segments[0];
  assert.equal(main.speaker, 'Alice');
  assert.equal(h.getOverlayTrack(reopened).segments[0].speaker, 'Bob');
});


test('overlay scale field resets when selecting an unscaled cue or clearing scale', () => {
  const source = initModuleSource('editor/styles/editor-wiring-ass-cue-position.js');
  const start = source.indexOf('  function syncValues(');
  const end = source.indexOf('  for (const [input, axis]', start);
  let current = { kind: 'overlay', segment: { assOverride: { scale: 1.5 } } };
  const input = () => ({ value: '', setCustomValidity() {} });
  const scaleInput = input(), element = { setAttribute() {} };
  const context = { target: () => current, enabled: () => true, scaleWheel: null, drag: null, scaleDrag: null, selectGesture: null,
    panel: element, positionControls: {}, scaleControls: {}, scaleInput, xInput: input(), yInput: input(), roundPosition: Math.round,
    assCueScope: () => ({ segments: [current.segment], batch: false }),
    anchorFor: () => ({ x: 0, y: 0 }), currentScale: segment => segment.assOverride?.scale || 1,
    translated: text => text, trackLabel: () => 'overlay', boxes: new Map(), handles: new Map(),
    MaweAssCanvas: {}, MaweDom: { overlayToggle: { checked: false } },
    document: { activeElement: null, getElementById: () => element } };
  vm.runInNewContext(source.slice(start, end), context);
  context.sync(); assert.equal(scaleInput.value, '1.50');
  current = { kind: 'overlay', segment: {} };
  context.sync(); assert.equal(scaleInput.value, '1.00');
  current.segment.assOverride = { scale: 2 };
  context.sync(); assert.equal(scaleInput.value, '2.00');
  delete current.segment.assOverride;
  context.sync(); assert.equal(scaleInput.value, '1.00');
});

test('batch ASS geometry skips only blank cues without explicit positions', () => {
  const source = initModuleSource('editor/styles/editor-wiring-ass-cue-position.js');
  const blank = { text: '  ' };
  const explicitBlank = { text: '', assOverride: { pos: { x: 120, y: 145 } } };
  const visible = { text: 'Show this cue' };
  const missingAnchor = { text: 'This cue should render' };
  let segments = [blank, explicitBlank, visible];
  const calls = [], warnings = [], anchorCalls = [];
  const context = {
    target: () => ({ kind: 'main' }),
    enabled: () => true, scaleWheel: null, drag: null, scaleDrag: null,
    anchorFor: segment => {
      anchorCalls.push(segment);
      return segment.assOverride?.pos || (segment === visible ? { x: 100, y: 200 } : null);
    },
    write: (segment, value) => { segment.assOverride = value; },
    sync() {}, syncValues() {},
    MaweHint: { flashHint: message => warnings.push(message) },
    AsrEditorUtils: h,
    commitCuePanelEdit() {},
    assCueScope: () => ({ batch: true, segments, skipped: 1 }),
    editAssCues: (_label, property, edit, _invalidate, scope) => {
      calls.push([property, scope.segments.filter(edit).length, scope.skipped]);
    },
  };
  vm.runInNewContext(source.slice(source.indexOf('  function edit('), source.indexOf('  function nudge(')), context);
  context.edit('Scale', '大小', previous => ({ ...previous, scale: 1.25 }));
  assert.deepEqual(anchorCalls, [], 'scale does not require a position');
  assert.deepEqual(calls[0], ['大小', 3, 1]);

  context.editPosition('Position', anchor => ({ ...anchor, x: 320 }));
  assert.deepEqual(anchorCalls, [explicitBlank, visible]);
  assert.deepEqual(calls[1], ['位置', 2, 2]);
  assert.deepEqual(plain(blank.assOverride), { scale: 1.25 });
  assert.deepEqual(plain(explicitBlank.assOverride), { scale: 1.25, pos: { x: 320, y: 145 } });
  assert.deepEqual(plain(visible.assOverride), { scale: 1.25, pos: { x: 320, y: 200 } });
  assert.deepEqual(warnings, []);

  segments = [blank];
  context.editPosition('Position', anchor => ({ ...anchor, x: 500 }));
  assert.equal(calls.length, 2, 'a wholly blank scope creates no operation');
  assert.equal(warnings.length, 1);

  segments = [visible, missingAnchor];
  context.editPosition('Position', anchor => ({ ...anchor, x: 500 }));
  assert.equal(calls.length, 2, 'a genuinely unresolved visible cue must not partially apply the operation');
  assert.equal(warnings.length, 2);
  assert.equal(visible.assOverride.pos.x, 320);
  assert.equal(missingAnchor.assOverride, undefined);
});
