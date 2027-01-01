import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { TextDecoder, TextEncoder } from 'node:util';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import { loadEditorModule } from './helpers/editor-module-loader.mjs';
import { fixtureMessages } from './helpers/fixture-messages.mjs';
import { invokedInitModuleSource } from './helpers/init-module-source.mjs';

// Greptile #347 A 组回归测试：AI 文本任务的前端契约与状态机。
// 夹具在无 DOM 的 vm 里装配真实 AsrEditorUtils + 忠实转接的
// MaweMultiSubtitleCore 适配层（绑定语义与 web/editor/state 源码一致），
// 断言对象是修复后的行为；每条测试注明对应的 finding 编号。

const aiTasksSource = invokedInitModuleSource('editor/ai/editor-ai-tasks.js', 'initMaweAiTasks');
const aiTextTasksSource = invokedInitModuleSource('editor/ai/editor-ai-text-tasks.js', 'initMaweAiTextTasks');
const aiStructureTasksSource = invokedInitModuleSource('editor/ai/editor-ai-structure-tasks.js', 'initMaweAiStructureTasks');
const aiSettingsSource = invokedInitModuleSource('editor/ai/editor-ai-settings.js', 'initMaweAiSettings');
const batchSettingsSource = readFileSync(new URL('../web/shared/llm-batches.js', import.meta.url), 'utf8')
  .replace(/^export /gm, '');
const factorySource = (file, tail) => readFileSync(new URL(`../web/editor/ai/${file}`, import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const|let)\b)/gm, '').split(tail)[0];
const operationsSource = factorySource('editor-ai-operations.js', 'const operations = createEditorAiOperations');
const batchSource = factorySource('editor-ai-batch.js', 'const controller = createAiBatchController');
const personalSource = factorySource('editor-personal.js', 'function wirePersonal');

function flush() {
  // 两次 setImmediate：让 vm 内的 async fetch/poll 链走完
  return new Promise((resolve) => setImmediate(() => setImmediate(resolve)));
}

function makeSegment(id, text, start, end) {
  return { id, text, start, end };
}

function makeProject(segments) {
  const project = {
    schema: 2,
    tracks: [{ id: 'track-main', role: 'main', name: '主字幕', enabled: true, language: 'zh', segments }],
    bilingual: { enabled: false, active_track_id: null },
    bindings: [],
  };
  return project;
}

// MaweMultiSubtitleCore 适配层：逐行转接 editor-multi-subtitle-core.js 的
// 对应实现，绑定语义全部落在真实 AsrEditorUtils 上。
function createCoreAdapters(win) {
  const utils = win.AsrEditorUtils;
  const core = {
    getMultiSubtitleState: () => win.MaweBoot.DATA,
    ensureEmptyExtensionTrack: (project = win.MaweBoot.DATA) => utils.ensureExtensionTrack(project),
    getActiveExtensionTrack: () => utils.getExtensionTrack(win.MaweBoot.DATA, win.MaweBoot.DATA.bilingual?.active_track_id),
    addSubtitleBinding(mainSegment, extensionSegment, track = core.getActiveExtensionTrack()) {
      if (!mainSegment || !extensionSegment || !track) return null;
      const multi = core.getMultiSubtitleState();
      utils.removeSubtitleBindings(multi, (binding) =>
        (binding.target?.track_id === track.id && binding.source?.segment_id === mainSegment.id)
        || binding.target?.segment_id === extensionSegment.id);
      const binding = utils.buildSubtitleBinding(mainSegment, extensionSegment, track.id, null, utils.getMainTrack(win.MaweBoot.DATA).id, multi.bindings);
      multi.bindings.push(binding);
      track.enabled = true;
      utils.rebuildBindingOffsets(multi, utils.getMainTrack(win.MaweBoot.DATA).segments);
      return binding;
    },
    markMainSegmentsDirty(segments = utils.getMainTrack(win.MaweBoot.DATA).segments) {
      let marked = false;
      (Array.isArray(segments) ? segments : []).forEach((segment) => {
        if (segment) {
          segment._dirty = true;
          marked = true;
        }
      });
      if (marked) win.MaweState.markProjectDirty();
    },
    markMultiSubtitleDirty() {
      const multi = core.getMultiSubtitleState();
      utils.getTracksByRole(multi, 'secondary').forEach((track) => track.segments.forEach((segment) => { segment._dirty = true; }));
    },
  };
  return core;
}

function createContext({ elements = {}, storedPrompts = null } = {}) {
  const context = {
    performance,
    HTMLSelectElement: class {}, HTMLInputElement: class {},
    TextDecoder, TextEncoder, Uint8Array, AbortController, crypto: webcrypto,
    MAWE_I18N: undefined, MaweProjectMediaInputs: undefined, MaweProjectLoad: undefined,
    MaweDom: undefined, MaweInlineEdit: undefined, MaweCuePanelState: undefined,
    commitCuePanelEdit: () => context.MaweCuePanel?.commitCuePanelEdit(),
  };
  context.window = context; // 与浏览器一致：window 即全局对象
  const state = { hints: [], timers: [], responses: [], fetches: [], beginCalls: [], listeners: {}, internalReview: true, otherReview: false, batchRuns: 0 };
  context.hasAiReview = () => state.otherReview;
  context.aiReviewEnabled = () => state.internalReview;
  context.document = { getElementById: (id) => elements[id] || null,
    addEventListener(type, callback) { state.listeners[type] = callback; } };
  context.MaweState = { markProjectDirty() {} };
  context.MaweSettings = { EDITOR_SETTINGS: {} };
  context.MaweHistory = { updateUndoRedoButtons() {} };
  context.MaweCommands = { run(label, fn, options) { if (options?.aiBatch) state.batchRuns++; fn({ commit() {} }); } };
  context.MaweHint = {
    flashHint(message, tone) { state.hints.push({ message, tone }); },
  };
  context.setInterval = (fn) => { state.timers.push(fn); return state.timers.length; };
  context.clearInterval = () => {};
  context.setTimeout = () => 0;
  context.clearTimeout = () => {};
  const respond = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  context.MaweAiSettings = { ensureServerAvailable() {}, serverAvailable: () => true };
  // 旧的写回守卫测试直接确认所有建议；预览选择本身由浏览器场景验证。
  context.MaweAiPreview = {
    hasPending: () => false,
    present(preview) { state.preview = preview; void preview.apply(preview.rows); return true; },
    close() {}, consume() {},
  };
  loadEditorModule(context, 'shared/editor-utils.js');
  const win = context.window;
  win.MaweBoot = {
    DATA: makeProject([]),
    SERVER_CONFIG: { requestToken: 'test-token', sourceMediaId: 'media-1', bindingGeneration: 3 },
  };
  // host 夹具会注入真实网络层的 MaweHost：模块加载完成后用桩覆盖
  context.MaweHost = {
    storage: { getItem: () => storedPrompts ? JSON.stringify(storedPrompts) : null, setItem() {} },
    server: {
      fetch: async (url, options = {}) => {
        if (url === '/api/ai/settings' && !elements['ai-provider-select']) {
          return respond(200, { ok: true, providerId: 'local', providers: [{ id: 'local', model: 'fixture', personalScope: 'local-model' }] });
        }
        state.fetches.push({ url, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : null });
        const entry = state.responses.shift();
        if (!entry) throw new Error(`未预期的请求：${options.method || 'GET'} ${url}`);
        if (entry.deferred) return entry.promise;
        return respond(entry.status ?? 200, entry.body);
      },
    },
  };
  win.MaweMultiSubtitleCore = createCoreAdapters(win);
  Object.defineProperty(context.MaweState, 'project', { get: () => win.MaweBoot.DATA });
  context.MaweHistory.onAiBatchHistory = () => () => {};
  const createOperations = vm.runInNewContext(`(() => { ${operationsSource}\nreturn createEditorAiOperations; })()`, context);
  const ops = createOperations(() => context.MaweState, () => win.AsrEditorUtils,
    () => ({ boot: {}, colors: {}, root: {}, overlay: {} }));
  context.captureCue = (...args) => { state.captureCalls = (state.captureCalls || 0) + 1; return ops.captureCue(...args); };
  context.createCueReader = () => { state.readerCalls = (state.readerCalls || 0) + 1; return ops.createCueReader(); };
  context.inspectOperation = ops.inspectOperation;
  const createBatch = vm.runInNewContext(`(() => { ${batchSource}\nreturn createAiBatchController; })()`, context);
  const batch = createBatch({ state: () => context.MaweState, history: () => context.MaweHistory,
    commands: () => context.MaweCommands, readCurrentCue: ops.readCurrentCue, inspectOperation: ops.inspectOperation,
    applyOperation: ops.applyOperation, showReview: () => false, closeReview() {}, notify() {} });
  context.submitAiBatch = batch.submitAiBatch;
  state.aiRecords = batch.getAiRecords;
  context.personalRevisions = vm.runInNewContext(`(() => { ${personalSource}\nreturn personalRevisions; })()`, context);
  vm.runInNewContext(aiTasksSource, context, { filename: 'editor-ai-tasks.js' });
  vm.runInNewContext(aiTextTasksSource, context, { filename: 'editor-ai-text-tasks.js' });
  vm.runInNewContext(aiStructureTasksSource, context, { filename: 'editor-ai-structure-tasks.js' });
  vm.runInNewContext(batchSettingsSource, context, { filename: 'llm-batches.js' });
  vm.runInNewContext(aiSettingsSource, context, { filename: 'editor-ai-settings.js' });
  return { win, state };
}

function enableBilingual(win) {
  const project = win.MaweBoot.DATA;
  const track = win.MaweMultiSubtitleCore.ensureEmptyExtensionTrack(project);
  project.bilingual.active_track_id = track.id;
  track.enabled = true;
  return track;
}

// 让 begin 挂起，测试在任务期间改动工程状态后手动放行结果
function stubDeferredBegin(win, state) {
  let resolveBegin;
  const gate = new Promise((resolve) => { resolveBegin = resolve; });
  win.MaweAiTasks = {
    begin: async (...args) => {
      state.beginCalls.push(args);
      return gate;
    },
  };
  return resolveBegin;
}

test('翻译建议分批应用时复用首次创建的副轨', async () => {
  const { win, state } = createContext();
  win.MaweBoot.DATA = makeProject([makeSegment('a', '你好', 0, 1000), makeSegment('b', '世界', 1000, 2000)]);
  win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
  win.MaweAiTasks = { begin: async () => ({ texts: { a: 'Hello', b: 'world' } }) };
  win.MaweAiTextTasks.runTextTask('ai-translate', [0, 1], { targetLanguage: 'en' });
  await flush();
  assert.equal(win.MaweMultiSubtitleCore.getActiveExtensionTrack(), null);
  const first = state.preview.refresh(state.preview.rows).find(row => row.id === 'a');
  assert.deepEqual([...await state.preview.apply([first])], ['a']);
  const track = win.MaweMultiSubtitleCore.getActiveExtensionTrack();
  const second = state.preview.refresh(state.preview.rows).find(row => row.id === 'b');
  assert.equal(second.conflict, false);
  assert.deepEqual([...await state.preview.apply([second])], ['b']);
  assert.deepEqual(Array.from(track.segments, segment => segment.text), ['Hello', 'world']);
  assert.equal(win.MaweBoot.DATA.bindings.length, 2);
});

test('翻译预览默认保留已有译文，之后人工修改会成为冲突', async () => {
  const { win, state } = createContext();
  const main = makeSegment('a', '你好', 0, 1000);
  win.MaweBoot.DATA = makeProject([main]);
  const track = enableBilingual(win);
  const extension = makeSegment('ext', 'Hello', 0, 1000);
  track.segments.push(extension);
  win.MaweMultiSubtitleCore.addSubtitleBinding(main, extension, track);
  win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
  win.MaweAiTasks = { begin: async () => ({ texts: { a: 'Hi' } }) };
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  assert.equal(state.preview.rows[0].checked, false);
  extension.text = '人工译文';
  const row = state.preview.refresh(state.preview.rows)[0];
  assert.match(row.reason, /副字幕或绑定已修改/);
  assert.deepEqual([...await state.preview.apply([row])], []);
  assert.equal(extension.text, '人工译文');
});

test('多条主字幕共享一个副字幕时，不将 AI 译文覆盖到共享目标', async () => {
  const { win, state } = createContext();
  const cues = [makeSegment('a', '你好', 0, 1000), makeSegment('b', '世界', 1000, 2000)];
  win.MaweBoot.DATA = makeProject(cues);
  const track = enableBilingual(win);
  const extension = makeSegment('ext', '原译文', 0, 2000);
  track.segments.push(extension);
  for (const cue of cues) win.MaweBoot.DATA.bindings.push(win.AsrEditorUtils.buildSubtitleBinding(cue, extension, track.id, null, 'track-main', win.MaweBoot.DATA.bindings));
  win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
  win.MaweAiTasks = { begin: async () => ({ texts: { a: 'Hello', b: 'world' } }) };
  win.MaweAiTextTasks.runTextTask('ai-translate', [0, 1]);
  await flush();
  const rows = state.preview.refresh(state.preview.rows);
  assert.ok(rows.every(row => row.conflict));
  assert.deepEqual([...await state.preview.apply(rows)], []);
  assert.equal(extension.text, '原译文');
});

test('独立副字幕占用同一时间范围时保留 AI 译文建议', async () => {
  const { win, state } = createContext();
  win.MaweBoot.DATA = makeProject([makeSegment('a', '你好', 0, 1000)]);
  const track = enableBilingual(win);
  track.segments.push(makeSegment('ext', '已有独立字幕', 500, 1500));
  win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
  win.MaweAiTasks = { begin: async () => ({ texts: { a: 'Hello' } }) };
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  const row = state.preview.refresh(state.preview.rows)[0];
  assert.match(row.reason, /时间范围已占用/);
  assert.deepEqual([...await state.preview.apply([row])], []);
  assert.equal(track.segments.length, 1);
  assert.equal(track.segments[0].text, '已有独立字幕');
});

test('新译文的 ID 避开其他字幕轨的已有字幕', async () => {
  const { win, state } = createContext();
  const main = makeSegment('ext-segment-1', '你好', 0, 1000);
  win.MaweBoot.DATA = makeProject([main]);
  const track = win.AsrEditorUtils.ensureExtensionTrack(win.MaweBoot.DATA, { id: 'ext', enabled: true, segments: [] });
  win.MaweBoot.DATA.bilingual.active_track_id = track.id;
  win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
  win.MaweAiTasks = { begin: async () => ({ texts: { 'ext-segment-1': 'Hello' } }) };
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  await state.preview.apply(state.preview.rows);
  assert.equal(track.segments.length, 1);
  assert.notEqual(track.segments[0].id, main.id);
  assert.equal(track.segments[0].text, 'Hello');
});

test('本地替换媒体后不接受旧媒体的 AI 对齐结果或重新提交旧源', async () => {
  const { win, state } = createContext();
  const segment = makeSegment('a', 'hello', 0, 1000);
  win.MaweBoot.DATA = makeProject([segment]);
  win.MaweProjectMediaInputs = { currentMediaBlobUrl: null };
  win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweAiStructureTasks.runTimecodeItems([0]);
  win.MaweProjectMediaInputs.currentMediaBlobUrl = 'blob:replacement';
  resolveBegin({ items: { a: [{ text: 'hello', start: 0, end: 1000 }] } });
  await flush();
  assert.equal(segment.items, undefined);
  assert.equal(state.preview, undefined);
  win.MaweAiStructureTasks.runTimecodeItems([0]);
  assert.equal(state.beginCalls.length, 1);
});

test('字词对齐提交主轨语言，未设置时保留空语言回退', () => {
  for (const language of ['ja', 'ko', 'fr', '']) {
    const { win, state } = createContext();
    win.MaweBoot.DATA = makeProject([makeSegment('a', '字幕文字', 0, 1000)]);
    win.MaweBoot.DATA.tracks[0].language = language;
    stubDeferredBegin(win, state);
    win.MaweAiStructureTasks.runTimecodeItems([0]);
    assert.equal(state.beginCalls[0][1].lang, language);
  }
});

test('智能合并保留首条 ID 时仍提交 AI 润色', async () => {
  const { win, state } = createContext();
  win.MaweBoot.DATA = makeProject([makeSegment('a', 'Hello', 0, 1000), makeSegment('b', 'world', 1000, 2000)]);
  win.MaweSegmentOps = {
    previewMerge() { return { merged: makeSegment('a', 'Helloworld', 0, 2000), snapshot: 'initial' }; },
    mergeSegments(_idxs, _onMerged, _sourceIndex, review) {
      assert.equal(review.snapshot, 'initial');
      win.AsrEditorUtils.getMainTrack(win.MaweBoot.DATA).segments.splice(0, 2, makeSegment('a', review.text, 0, 2000));
      return true;
    },
  };
  win.MaweAiPreview.present = preview => { state.preview = preview; return true; };
  win.MaweViewUpdates = { invalidate() {} };
  win.AsrEditorUtils.planWordTimingTextSync = () => ({});
  win.MaweAiTasks = { begin: async (...args) => { state.beginCalls.push(args); return { texts: { a: 'Hello world' } }; } };
  win.MaweAiStructureTasks.runSmartMerge([0, 1]);
  await flush();
  assert.equal(state.beginCalls.length, 1);
  assert.equal(win.AsrEditorUtils.getMainTrack(win.MaweBoot.DATA).segments.length, 2);
  assert.equal(state.preview.rows[0].before, 'Hello\nworld');
  await state.preview.apply(state.preview.rows);
  assert.equal(win.AsrEditorUtils.getMainTrack(win.MaweBoot.DATA).segments[0].text, 'Hello world');
});

test('已有 AI 任务时智能合并在写工程前退出', async () => {
  for (const phase of ['running', 'waiting_edit']) {
    const { win, state } = createContext();
    const segments = [makeSegment('a', 'Hello', 0, 1000), makeSegment('b', 'world', 1000, 2000)];
    win.MaweBoot.DATA = makeProject(segments);
    let merged = false;
    win.MaweSegmentOps = { mergeSegments() { merged = true; segments.splice(1, 1); } };
    const active = { id: 'existing', phase };
    win.MaweAiTasks = { active, begin: async (...args) => { state.beginCalls.push(args); return {}; } };
    win.MaweAiStructureTasks.runSmartMerge([0, 1]);
    await flush();
    assert.equal(merged, false);
    assert.equal(segments.length, 2);
    assert.deepEqual(segments.map(segment => segment.text), ['Hello', 'world']);
    assert.equal(state.beginCalls.length, 0);
    assert.equal(win.MaweAiTasks.active, active);
    assert.ok(state.hints.some(({ message }) => message.includes('已有 AI 任务运行中')));
  }
});

test('AI 单条联动拆分保留正在使用的拆分弹窗', async () => {
  for (const occupied of ['pending', 'visible', 'idle']) {
    const { win, state } = createContext();
    const segment = makeSegment('a', 'first line', 0, 1000);
    win.MaweBoot.DATA = makeProject([segment]);
    const track = enableBilingual(win);
    const translation = makeSegment('translated', '已有译文', 0, 1000);
    track.segments.push(translation);
    const binding = win.MaweMultiSubtitleCore.addSubtitleBinding(segment, translation, track);
    win.MaweMultiSubtitleCore.multiSubtitleVisible = () => true;
    win.MaweMultiSubtitleCore.bindingForMainIndex = () => binding;
    const resolveBegin = stubDeferredBegin(win, state);
    let visible = false;
    let built = 0;
    let rendered = 0;
    const existing = { mainOffset: 2, userSelection: 'keep this selection' };
    const suggested = { mainOffset: 6 };
    win.MaweDom = { multiSubtitleSplitModal: { classList: {
      contains: () => visible,
      add: () => { visible = true; },
    } } };
    win.MaweSplitCore = {
      pendingLinkedSplit: null,
      linkedSplitState: () => { built += 1; return suggested; },
      renderLinkedSplitText: () => { rendered += 1; },
    };
    win.MaweAiStructureTasks.runSuggestSplit([0]);
    // The user starts another split while the provider is still running.
    if (occupied === 'pending') win.MaweSplitCore.pendingLinkedSplit = existing;
    if (occupied === 'visible') visible = true;
    resolveBegin({ texts: { a: 'first⎪ line' } });
    await flush();
    assert.equal(segment.text, 'first line');
    assert.equal(track.segments[0], translation);
    assert.equal(win.MaweBoot.DATA.bindings[0], binding);
    if (occupied === 'idle') {
      assert.equal(win.MaweSplitCore.pendingLinkedSplit, suggested);
      assert.equal(visible, true);
      assert.equal(built, 1);
      assert.equal(rendered, 1);
    } else {
      assert.equal(win.MaweSplitCore.pendingLinkedSplit, occupied === 'pending' ? existing : null);
      assert.equal(visible, occupied === 'visible');
      assert.equal(built, 0);
      assert.equal(rendered, 0);
      assert.ok(state.hints.some(({ message }) => message.includes('关闭当前拆分窗口')));
    }
  }
});

test('拆句按 ID 跟随原字幕而非旧下标', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('a', 'other', 0, 1000), makeSegment('b', 'same text', 1000, 2000), makeSegment('c', 'same text', 2000, 3000)];
  win.MaweBoot.DATA = makeProject(segments);
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweSelection = { clearSelection() {}, selectOnly() {} };
  win.MaweViewUpdates = { invalidate() {} };
  win.MaweMultiSubtitleCore.removeBindingsForSegmentIds = () => {};
  win.MaweSplitCore = {
    splitTimeForTextOffset: () => 1500,
    buildSplitPair: (segment) => ({ left: { ...segment, text: 'same' }, right: { ...segment, id: 'new', text: ' text' } }),
    replaceSegmentWithSplit: (list, index, pair) => list.splice(index, 1, pair.left, pair.right),
  };
  win.MaweAiStructureTasks.runSuggestSplit([1]);
  segments.shift();
  resolveBegin({ texts: { b: 'same⎪ text' } });
  await flush();
  assert.deepEqual(segments.map((segment) => segment.id), ['b', 'new', 'c']);
  assert.equal(segments[2].text, 'same text');
});

test('批量拆句保留已绑定字幕，仍处理未绑定字幕', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('a', 'first line', 0, 1000), makeSegment('b', 'second line', 1000, 2000)];
  win.MaweBoot.DATA = makeProject(segments);
  const track = enableBilingual(win);
  const translation = makeSegment('translated', '已有译文', 0, 1000);
  track.segments.push(translation);
  win.MaweMultiSubtitleCore.addSubtitleBinding(segments[0], translation, track);
  win.MaweSelection = { clearSelection() {}, selectOnly() {} };
  win.MaweViewUpdates = { invalidate() {} };
  win.MaweMultiSubtitleCore.removeBindingsForSegmentIds = () => { throw new Error('不应解除已绑定字幕'); };
  win.MaweSplitCore = {
    splitTimeForTextOffset: () => 1500,
    buildSplitPair: (segment) => ({ left: { ...segment, text: 'second' }, right: { ...segment, id: 'new', text: 'line' } }),
    replaceSegmentWithSplit: (list, index, pair) => list.splice(index, 1, pair.left, pair.right),
  };
  win.MaweAiTasks = { begin: async () => ({ texts: { a: 'first⎪ line', b: 'second⎪ line' } }) };
  win.MaweAiStructureTasks.runSuggestSplit([0, 1]);
  await flush();
  assert.deepEqual(segments.map(segment => segment.id), ['a', 'b', 'new']);
  assert.equal(win.MaweBoot.DATA.bindings.length, 1);
  assert.equal(track.segments[0].text, '已有译文');
  assert.match(state.preview.refresh(state.preview.rows).find(row => row.id === 'a').reason, /不能联动拆分/);
});

test('字词对齐期间人工修改时间码时跳过写回', async () => {
  const { win, state } = createContext();
  const segment = { ...makeSegment('a', 'hello', 0, 1000), items: [{ text: 'hello', start: 0, end: 900 }] };
  win.MaweBoot.DATA = makeProject([segment]);
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweAiStructureTasks.runTimecodeItems([0]);
  segment.items[0].end = 800;
  resolveBegin({ items: { a: [{ text: 'hello', start: 0, end: 950 }] } });
  await flush();
  assert.equal(segment.items[0].end, 800);
  assert.match(state.preview.refresh(state.preview.rows)[0].reason, /时间或字词已修改/);
});

test('字词对齐按 ID 写回移动后的原字幕', async () => {
  const { win, state } = createContext();
  const original = makeSegment('b', 'hello', 0, 1000);
  const other = makeSegment('c', 'hello', 0, 1000);
  const segments = [makeSegment('a', 'previous', 0, 1000), original, other];
  win.MaweBoot.DATA = makeProject(segments);
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweAiStructureTasks.runTimecodeItems([1]);
  segments.shift();
  resolveBegin({ items: { b: [{ text: 'hello', start: 0, end: 950 }] } });
  await flush();
  assert.equal(original.items[0].end, 950);
  assert.equal(other.items, undefined);
});

test('重新生成字词时间码需确认，取消时保留原时间码', async () => {
  const { win } = createContext();
  const segment = { ...makeSegment('a', 'hello', 0, 1000), items: [{ text: 'hello', start: 0, end: 800 }] };
  win.MaweBoot.DATA = makeProject([segment]);
  win.MaweAiTasks = { begin: async () => ({ items: { a: [{ text: 'hello', start: 0, end: 950 }] } }) };
  win.confirm = () => false;
  win.MaweAiStructureTasks.runTimecodeItems([0]);
  await flush();
  assert.equal(segment.items[0].end, 800);
  win.confirm = () => true;
  win.MaweAiStructureTasks.runTimecodeItems([0]);
  await flush();
  assert.equal(segment.items[0].end, 950);
});

test('结构任务在工程切换后不修改相同 ID 的新字幕', async () => {
  const { win, state } = createContext();
  win.MaweState.projectLoadGeneration = 1;
  win.MaweBoot.DATA = makeProject([makeSegment('a', 'hello', 0, 1000)]);
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweAiStructureTasks.runTimecodeItems([0]);
  win.MaweState.projectLoadGeneration = 2;
  const next = makeSegment('a', 'hello', 0, 1000);
  win.MaweBoot.DATA = makeProject([next]);
  resolveBegin({ items: { a: [{ text: 'hello', start: 0, end: 950 }] } });
  await flush();
  assert.equal(next.items, undefined);
  assert.ok(state.hints.some(({ message }) => message.includes('已丢弃')));
});

test('打开另一个工程时即使媒体绑定未改变也丢弃 AI 结果', async () => {
  const { win, state } = createContext();
  win.MaweState.projectLoadGeneration = 1;
  win.MaweBoot.DATA = makeProject([makeSegment('a', 'hello', 0, 1000)]);
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweAiTextTasks.runTextTask('ai-bold', [0]);
  win.MaweState.projectLoadGeneration = 2;
  const next = makeSegment('a', 'hello', 0, 1000);
  win.MaweBoot.DATA = makeProject([next]);
  resolveBegin({ texts: { a: '**hello**' } });
  await flush();
  assert.equal(next.text, 'hello');
  assert.ok(state.hints.some(({ message }) => message.includes('已丢弃')));
});

test('只请求当前模型获准的版本，全文校对不附带工程资料时仍可用个人记忆', async () => {
  const { win, state } = createContext();
  win.MaweSettings.EDITOR_SETTINGS.aiEnabled = true;
  win.localStorage = { getItem: () => JSON.stringify({
    memory: { scope: 'local-model', revision: 'approved' },
    hotwords: { scope: 'other-model', revision: 'ignored' },
  }) };
  win.MaweBoot.DATA.ai_context = { topic: 'hidden' };
  state.responses.push(
    { body: { ok: true, task: { id: 'personal', status: 'queued' } } },
    { body: { ok: true, tasks: [{ id: 'personal', status: 'done', result: {} }] } },
  );
  const job = win.MaweAiTasks.begin('ai-proofread', { cues: [] }, '校对', { includeContext: false });
  await flush();
  const payload = state.fetches[0].body.payload;
  assert.deepEqual(payload.personalRevisions, { memory: 'approved' });
  assert.equal(payload.projectContext, undefined);
  state.timers.at(-1)();
  await job;
});

test('begin 接受服务端 {ok, task} 包络并轮询到结果（#1 契约）', async () => {
  const { win, state } = createContext();
  state.responses.push(
    { body: { ok: true, task: { id: 'task-1', kind: 'ai-bold', status: 'queued', stage: 'queued', percent: 0 } } },
    { body: { ok: true, tasks: [{ id: 'task-1', status: 'running', stage: 'waiting_provider', percent: 12 }] } },
    { body: { ok: true, tasks: [{ id: 'task-1', status: 'done', stage: 'done', percent: 100, result: { texts: { a: 'b' } } }] } },
  );
  const promise = win.MaweAiTasks.begin('ai-bold', { cues: [] }, 'AI 加粗关键词');
  await flush();
  state.timers.at(-1)();
  await flush();
  state.timers.at(-1)();
  await flush();
  assert.deepEqual(await promise, { texts: { a: 'b' } });
});

test('结果等待编辑结束时可丢弃，迟到的等待结果不影响新任务', async () => {
  const { win, state } = createContext();
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  state.responses.push(
    { body: { ok: true, task: { id: 'old', status: 'queued' } } },
    { body: { ok: true, tasks: [{ id: 'old', status: 'done', result: { texts: { a: 'old' } } }] } },
  );
  const previous = win.MaweAiTasks.begin('ai-bold', {}, 'AI 加粗关键词', { beforeComplete: async (_current, _result, onWait) => { onWait(); await waiting; return true; } });
  const rejected = assert.rejects(previous, /已取消/);
  await flush();
  state.timers.at(-1)();
  await flush();
  assert.equal(win.MaweAiTasks.active.phase, 'waiting_edit');
  await win.MaweAiTasks.cancelCurrent();
  await rejected;
  state.responses.push(
    { body: { ok: true, task: { id: 'new', status: 'queued' } } },
    { body: { ok: true, tasks: [{ id: 'new', status: 'done', result: { texts: { a: 'new' } } }] } },
  );
  const next = win.MaweAiTasks.begin('ai-bold', {}, 'AI 加粗关键词');
  await flush();
  release();
  await flush();
  assert.equal(win.MaweAiTasks.active.id, 'new');
  state.timers.at(-1)();
  await flush();
  assert.deepEqual(await next, { texts: { a: 'new' } });
});

test('提交阶段取消后，迟到的任务会被取消且不影响新任务', async () => {
  const { win, state } = createContext();
  let release;
  const response = new Promise(resolve => { release = resolve; });
  state.responses.push({ deferred: true, promise: response });
  const previous = win.MaweAiTasks.begin('ai-bold', {}, '旧任务');
  await flush();
  const rejected = assert.rejects(previous, /已取消/);
  await win.MaweAiTasks.cancelCurrent();
  await assert.rejects(win.MaweAiTasks.begin('ai-bold'), /已有 AI 任务/);
  state.responses.push({ body: { ok: true } });
  release({ ok: true, status: 200, json: async () => ({ ok: true, task: { id: 'old', status: 'queued' } }) });
  await flush();
  await rejected;
  assert.equal(state.fetches.at(-1).body.id, 'old');
  state.responses.push({ body: { ok: true, task: { id: 'new', status: 'queued' } } });
  const next = win.MaweAiTasks.begin('ai-bold', {}, '新任务');
  await flush();
  assert.equal(win.MaweAiTasks.active.id, 'new');
  state.responses.push({ body: { ok: true, tasks: [{ id: 'new', status: 'done', result: { texts: { a: 'new' } } }] } });
  state.timers.at(-1)();
  await flush();
  assert.deepEqual(await next, { texts: { a: 'new' } });
});

test('未开启双语时翻译任务在命令内自动建副轨写入（#2）', async () => {
  const { win, state } = createContext();
  win.MaweBoot.DATA = makeProject([makeSegment('seg-1', '你好世界', 0, 1200)]);
  win.MaweAiTasks = { begin: async () => ({ texts: { 'seg-1': 'Hello world' } }) };
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  const project = win.MaweBoot.DATA;
  const secondary = win.AsrEditorUtils.getTracksByRole(project, 'secondary');
  assert.equal(secondary.length, 1);
  const track = secondary[0];
  assert.equal(project.bilingual.active_track_id, track.id);
  assert.equal(track.enabled, true);
  assert.equal(track.segments.length, 1);
  assert.equal(track.segments[0].text, 'Hello world');
  assert.equal(track.segments[0].start, 0);
  assert.equal(track.segments[0].end, 1200);
  assert.ok(track.segments[0].id);
  assert.equal(project.bindings.length, 1);
  assert.equal(project.bindings[0].source.segment_id, 'seg-1');
  assert.equal(project.bindings[0].target.segment_id, track.segments[0].id);
  assert.ok(state.hints.some(({ message }) => message.includes('已自动开启双语字幕')));
});

test('翻译默认使用副轨语言，缺省时中英互译', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('zh', '你好世界', 0, 1000), makeSegment('en', 'Hello world', 1000, 2000)];
  win.MaweBoot.DATA = makeProject(segments);
  win.MaweAiTasks = { begin: async (...args) => { state.beginCalls.push(args); return { texts: {} }; } };
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  win.MaweAiTextTasks.runTextTask('ai-translate', [1]);
  const track = enableBilingual(win);
  track.language = 'zh-CN';
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  assert.deepEqual(state.beginCalls.map((args) => args[1].lang), ['en', 'zh', 'zh']);
});

test('已绑定多条副字幕的主字幕跳过且不拆散原组（#3）', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('seg-1', '你好世界', 0, 1200)];
  win.MaweBoot.DATA = makeProject(segments);
  const track = enableBilingual(win);
  const extA = { id: 'ext-a', start: 0, end: 1200, text: '旧译文A' };
  const extB = { id: 'ext-b', start: 1200, end: 2400, text: '旧译文B' };
  track.segments.push(extA, extB);
  // 1→N 分组在 v2 里是同源多条绑定
  win.MaweMultiSubtitleCore.addSubtitleBinding(segments[0], extA, track);
  win.MaweBoot.DATA.bindings.push(win.AsrEditorUtils.buildSubtitleBinding(
    segments[0], extB, track.id, null, 'track-main', win.MaweBoot.DATA.bindings,
  ));
  assert.equal(win.MaweBoot.DATA.bindings.length, 2);
  win.MaweAiTasks = { begin: async () => ({ texts: { 'seg-1': 'Hello' } }) };
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  assert.equal(track.segments.length, 2);
  assert.equal(extA.text, '旧译文A');
  assert.equal(extB.text, '旧译文B');
  assert.equal(win.MaweBoot.DATA.bindings.length, 2);
  assert.match(state.preview.refresh(state.preview.rows)[0].reason, /绑定不适合/);
});

test('文本回写按稳定 id 定位，任务期间删行不错位（#4）', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('seg-a', 'same text', 0, 1000), makeSegment('seg-b', 'same text', 1000, 2000)];
  win.MaweBoot.DATA = makeProject(segments);
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweAiTextTasks.runTextTask('ai-bold', [1]);
  await flush();
  segments.shift(); // 任务期间删除了第一行：seg-b 从下标 1 变成 0
  resolveBegin({ texts: { 'seg-b': '**same text**' } });
  await flush();
  assert.equal(segments.length, 1);
  assert.equal(segments[0].id, 'seg-b');
  assert.equal(segments[0].text, '**same text**');
});

test('工程或媒体切换后丢弃 AI 文本结果并提示（#4）', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('seg-a', '你好世界', 0, 1000)];
  win.MaweBoot.DATA = makeProject(segments);
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweAiTextTasks.runTextTask('ai-bold', [0]);
  await flush();
  win.MaweBoot.SERVER_CONFIG.sourceMediaId = 'media-2'; // 任务期间切换了工程/媒体
  resolveBegin({ texts: { 'seg-a': '**你好世界**' } });
  await flush();
  assert.equal(segments[0].text, '你好世界');
  assert.ok(state.hints.some(({ message }) => message.includes('已丢弃本次 AI 结果')));
});

test('副字幕在任务期间被人工修改时跳过不覆盖（#5）', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('seg-1', '你好世界', 0, 1200)];
  win.MaweBoot.DATA = makeProject(segments);
  const track = enableBilingual(win);
  const extA = { id: 'ext-a', start: 0, end: 1200, text: '初版译文' };
  track.segments.push(extA);
  win.MaweMultiSubtitleCore.addSubtitleBinding(segments[0], extA, track);
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  extA.text = '人工翻译'; // 任务期间人工改了副字幕
  resolveBegin({ texts: { 'seg-1': 'AI 译文' } });
  await flush();
  assert.equal(extA.text, '人工翻译');
  assert.equal(track.segments.length, 1);
  assert.equal(win.MaweBoot.DATA.bindings.length, 1);
  assert.match(state.preview.refresh(state.preview.rows)[0].reason, /副字幕或绑定已修改/);
});

test('翻译期间切换副轨不会把结果写入新轨', async () => {
  const { win, state } = createContext();
  win.MaweBoot.DATA = makeProject([makeSegment('a', '你好', 0, 1000)]);
  const first = enableBilingual(win);
  const resolveBegin = stubDeferredBegin(win, state);
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  const second = win.AsrEditorUtils.ensureExtensionTrack(win.MaweBoot.DATA, { id: 'other', name: 'Other', segments: [] });
  win.MaweBoot.DATA.bilingual.active_track_id = second.id;
  resolveBegin({ texts: { a: 'Hello' } });
  await flush();
  assert.equal(first.segments.length, 0);
  assert.equal(second.segments.length, 0);
  assert.match(state.preview.refresh(state.preview.rows)[0].reason, /副字幕轨已切换/);
});

test('翻译替换带字词时间码的副字幕前确认，取消保留原文与时间码', async () => {
  const { win } = createContext();
  const segments = [makeSegment('seg-1', '你好世界', 0, 1200)];
  win.MaweBoot.DATA = makeProject(segments);
  const track = enableBilingual(win);
  const extension = { id: 'ext', start: 0, end: 1200, text: 'old translation', items: [{ text: 'old translation', start: 0, end: 1200 }] };
  track.segments.push(extension);
  win.MaweMultiSubtitleCore.addSubtitleBinding(segments[0], extension, track);
  win.MaweAiTasks = { begin: async () => ({ texts: { 'seg-1': 'New translation' } }) };
  win.confirm = () => false;
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  assert.equal(extension.text, 'old translation');
  assert.equal(extension.items[0].text, 'old translation');
  win.confirm = () => true;
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  assert.equal(extension.text, 'New translation');
  assert.equal(extension.items, undefined);
});

test('源字幕保留首尾空白，AI 结果可正常写回', async () => {
  const { win, state } = createContext();
  const segment = makeSegment('a', ' hello ', 0, 1000);
  win.MaweBoot.DATA = makeProject([segment]);
  win.MaweAiTasks = { begin: async (...args) => { state.beginCalls.push(args); return { texts: { a: ' **hello** ' } }; } };
  win.MaweAiTextTasks.runTextTask('ai-bold', [0]);
  await flush();
  assert.equal(state.beginCalls[0][1].cues[0].text, ' hello ');
  assert.equal(segment.text, ' **hello** ');
});

test('默认加粗仅插入标记，自定义提示词仍可改写', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('a', 'keep **old** words', 0, 1000), makeSegment('b', 'original words', 1000, 2000)];
  win.MaweBoot.DATA = makeProject(segments);
  win.MaweAiTasks = { begin: async () => ({ texts: { a: 'keep **old** **words**', b: '**rewritten** words' } }) };
  win.MaweAiTextTasks.runTextTask('ai-bold', [0, 1]);
  await flush();
  assert.equal(segments[0].text, 'keep **old** **words**');
  assert.equal(segments[1].text, 'original words');
  assert.match(state.preview.refresh(state.preview.rows).find(row => row.id === 'b').reason, /格式不符/);

  const custom = createContext({ storedPrompts: { 'ai-bold': '改写语句' } });
  const segment = makeSegment('c', 'original words', 0, 1000);
  custom.win.MaweBoot.DATA = makeProject([segment]);
  custom.win.MaweAiTasks = { begin: async () => ({ texts: { c: 'rewritten words' } }) };
  custom.win.MaweAiTextTasks.runTextTask('ai-bold', [0]);
  await flush();
  assert.equal(segment.text, 'rewritten words');
});

test('默认加粗保留已有强调范围，拒绝重复包裹、嵌套与空标记', async () => {
  const { win } = createContext();
  const original = 'a **bold** word';
  const results = ['a ****bold**** word', 'a **b**ol**d** word', 'a **bold** ****word', 'a **bold** **word**'];
  const segments = results.map((_, index) => makeSegment(String(index), original, index * 1000, (index + 1) * 1000));
  win.MaweBoot.DATA = makeProject(segments);
  win.MaweAiTasks = { begin: async () => ({ texts: Object.fromEntries(results.entries()) }) };
  win.MaweAiTextTasks.runTextTask('ai-bold', [0, 1, 2, 3]);
  await flush();
  assert.deepEqual(segments.map(segment => segment.text), [original, original, original, results[3]]);
});

test('默认 Emoji 保留原文并接受组合表情，拒绝普通文字前缀', async () => {
  const { win } = createContext();
  const segments = ['a', 'b', 'c', 'd'].map((id, index) => makeSegment(id, '原文', index * 1000, (index + 1) * 1000));
  win.MaweBoot.DATA = makeProject(segments);
  win.MaweAiTasks = { begin: async () => ({ texts: { a: '🇨🇳 原文', b: '👩🏽‍💻 原文', c: '1️⃣ 原文', d: 'foo 原文' } }) };
  win.MaweAiTextTasks.runTextTask('ai-emoji', [0, 1, 2, 3]);
  await flush();
  assert.deepEqual(segments.map(segment => segment.text), ['🇨🇳 原文', '👩🏽‍💻 原文', '1️⃣ 原文', '原文']);
});

test('关闭内置核对时超过 100 项经同一批次直接应用并产生回执', async () => {
  const { win, state } = createContext(); state.internalReview = false;
  const segments = Array.from({ length: 125 }, (_, index) => makeSegment(`s${index}`, `word ${index}`, index * 1000, (index + 1) * 1000));
  win.MaweBoot.DATA = makeProject(segments);
  win.MaweAiTasks = { begin: async () => ({ texts: Object.fromEntries(segments.map(s => [s.id, `**${s.text}**`])) }) };
  win.MaweAiTextTasks.runTextTask('ai-bold', segments.map((_, index) => index));
  await flush();
  assert.equal(state.preview, undefined);
  assert.equal(state.batchRuns, 1);
  assert.equal(segments.filter(segment => segment.text.startsWith('**')).length, 125);
  assert.equal(state.aiRecords()[0].results.length, 125);
  assert.equal(state.aiRecords()[0].status, 'applied');
});

test('内置请求发起和返回时任一开启核对都不直接应用', async () => {
  for (const start of [true, false]) {
    const { win, state } = createContext();
    const cue = makeSegment('a', 'word', 0, 1000);
    win.MaweBoot.DATA = makeProject([cue]);
    win.MaweAiPreview = { present(preview) { state.preview = preview; return true; } };
    const resolve = stubDeferredBegin(win, state);
    state.internalReview = start;
    win.MaweAiTextTasks.runTextTask('ai-bold', [0]);
    state.internalReview = !start;
    resolve({ texts: { a: '**word**' } }); await flush();
    assert.ok(state.preview);
    assert.equal(cue.text, 'word');
  }
});

test('内置核对和直接模式逐项排除超长建议与清理冲突', async () => {
  for (const review of [true, false]) {
    const { win, state } = createContext({ storedPrompts: { 'ai-bold': '改写' } });
    const cues = ['a', 'b', 'c'].map((id, i) => makeSegment(id, id, i * 1000, i * 1000 + 900));
    win.MaweBoot.DATA = makeProject(cues);
    win.MaweBoot.DATA.gap_remove = { provenance: { sources: { ai_cleanup: [{ cleanup_scope: { segment_id: 'b' } }] } } };
    state.internalReview = review;
    win.MaweAiPreview = { present(preview) { state.preview = preview; return true; } };
    win.MaweAiTasks = { begin: async () => ({ texts: { a: 'x'.repeat(4001), b: 'bad', c: 'ok' } }) };
    win.MaweAiTextTasks.runTextTask('ai-bold', [0, 1, 2]); await flush();
    if (review) {
      const rows = state.preview.refresh(state.preview.rows);
      assert.match(rows[0].reason, /4000/);
      assert.match(rows[1].reason, /清理/);
      assert.equal(state.preview.refresh([{ ...rows[0], after: 'short' }])[0].conflict, false);
      await state.preview.apply(rows);
    }
    assert.deepEqual(cues.map(cue => cue.text), ['a', 'b', 'ok']);
  }
});

test('内置任务发起时以一个 reader 同步采样所有字幕', () => {
  const { win, state } = createContext();
  const segments = Array.from({ length: 20 }, (_, i) => makeSegment(`s${i}`, 'text', i * 1000, (i + 1) * 1000));
  win.MaweBoot.DATA = makeProject(segments);
  win.MaweAiTasks = { begin: () => new Promise(() => {}) };
  win.MaweAiTextTasks.runTextTask('ai-bold', segments.map((_, i) => i));
  assert.equal(state.captureCalls || 0, 0);
  assert.equal(state.readerCalls || 0, 1);
});

test('旧核对窗确认超过 100 条也只使用一个批次', async () => {
  const { win, state } = createContext();
  const segments = Array.from({ length: 110 }, (_, index) => makeSegment(`s${index}`, `word ${index}`, index * 1000, (index + 1) * 1000));
  win.MaweBoot.DATA = makeProject(segments);
  win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
  win.MaweAiTasks = { begin: async () => ({ texts: Object.fromEntries(segments.map(s => [s.id, `**${s.text}**`])) }) };
  win.MaweAiTextTasks.runTextTask('ai-bold', segments.map((_, index) => index)); await flush();
  assert.equal((await state.preview.apply(state.preview.rows)).length, 110);
  assert.equal(state.batchRuns, 1); assert.equal(state.aiRecords()[0].results.length, 110);
});

test('旧核对窗编辑建议后仅应用选中项，其余建议可继续应用', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('a', 'one', 0, 1000), makeSegment('b', 'two', 1000, 2000)];
  win.MaweBoot.DATA = makeProject(segments);
  win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
  win.MaweAiTasks = { begin: async () => ({ texts: { a: '**one**', b: '**two**' } }) };
  win.MaweAiTextTasks.runTextTask('ai-bold', [0, 1]); await flush();
  const first = { ...state.preview.rows[0], after: 'o**ne**' };
  assert.deepEqual([...await state.preview.apply([first])], ['a']);
  assert.equal(segments[0].text, 'o**ne**'); assert.equal(segments[1].text, 'two');
  assert.deepEqual([...await state.preview.apply([state.preview.rows[1]])], ['b']);
  assert.equal(state.aiRecords().length, 2);
});

function openSuggestionDialog(preview) {
  class Element {
    removeAttribute() {}
    children = [];
    classList = { toggle() {} };
    setAttribute() {}
    addEventListener(type, fn) { this[type] = fn; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.append(node); }
    replaceChildren() { this.children = []; }
    get childElementCount() { return this.children.length; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    find(tag) { return this.tag === tag ? this : this.children.map(node => node.find(tag)).find(Boolean); }
  }
  const elements = new Map();
  const document = {
    getElementById(id) {
      if (!id.startsWith('ai-preview-')) return null;
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement: tag => Object.assign(new Element(), { tag }),
    createTextNode: () => new Element(), addEventListener() {},
  };
  const context = { window: {}, document, hasAiReview: () => false, HTMLDetailsElement: class {},
    addReviewAudio() {}, stopReviewAudio() {}, prepareLocalReview() {},
    reviewTools: { visible: () => true, risk: () => '', attach() {} },
    MAWE_I18N: fixtureMessages('en'), MaweSplitCore: {}, MaweCueElements: {}, AsrEditorUtils: {} };
  vm.runInNewContext(invokedInitModuleSource('editor/ai/editor-ai-preview.js', 'initMaweAiPreview'), context);
  const api = context.window.MaweAiPreview;
  assert.ok(api.present(preview));
  assert.ok(api.open());
  const element = id => document.getElementById('ai-preview-' + id);
  return { api, element, find: tag => element('rows').find(tag) };
}

for (const [kind, suggestion, invalid, valid] of [
  ['ai-bold', 'a **bold** **word**', '**a** bold word', '**a** **bold** word'],
  ['ai-emoji', '🎯 a **bold** word', '🎯🎬 a **bold** word', '👩‍💻 a **bold** word'],
]) {
  test(kind + ' 核对允许修正格式，重开保留草稿与勾选，应用复查原文', async () => {
    const { win, state } = createContext();
    const cue = makeSegment('a', 'a **bold** word', 0, 1000);
    win.MaweBoot.DATA = makeProject([cue]);
    win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
    win.MaweAiTasks = { begin: async () => ({ texts: { a: suggestion } }) };
    win.MaweAiTextTasks.runTextTask(kind, [0]); await flush();
    const { api, find, element } = openSuggestionDialog(state.preview);
    const edit = value => { const editor = find('textarea'); editor.value = value; editor.input(); };
    assert.equal(find('textarea').readOnly, false);
    edit(invalid);
    assert.ok(find('input').disabled && element('apply').disabled);
    api.close(); api.open();
    assert.equal(find('textarea').value, invalid);
    assert.ok(find('input').disabled);
    assert.deepEqual([...await state.preview.apply([{ ...state.preview.rows[0], after: invalid }])], []);
    edit(valid);
    assert.ok(find('input').checked && !element('apply').disabled);
    find('input').checked = false; find('input').change();
    edit('rewritten'); edit(valid);
    api.close(); api.open();
    assert.equal(find('textarea').value, valid);
    assert.equal(find('input').checked, false);
    const original = cue.text;
    cue.text = 'manual';
    edit(suggestion);
    assert.ok(find('input').disabled);
    assert.deepEqual([...await state.preview.apply(state.preview.rows)], []);
    assert.equal(cue.text, 'manual');
    cue.text = original;
    edit(valid);
    assert.equal(find('input').checked, false);
    find('input').checked = true; find('input').change();
    await element('apply').click();
    assert.equal(cue.text, valid);
    assert.equal(api.hasPending(), false);
  });
}

test('面板忙碌时保留内置核对草稿并提示重试', async () => {
  const { element, api, find } = openSuggestionDialog({
    rows: [{ id: 'a', before: 'old', after: 'new', editable: true }],
    apply: () => false,
  });
  await element('apply').click();
  assert.equal(api.hasPending(), true);
  assert.equal(find('textarea').value, 'new');
  assert.match(element('status').textContent, /Finish editing in the panel/);
});

test('结构建议只读，翻译保留编辑能力', () => {
  for (const translation of [false, true]) {
    const { find } = openSuggestionDialog({ rows: [{ id: 'a', before: 'old', after: 'new', translation }], apply() {} });
    assert.equal(find('textarea').readOnly, !translation);
  }
});

test('关闭核对仍拒绝任务期间变化且保留其他有效项', async () => {
  const { win, state } = createContext(); state.internalReview = false;
  const segments = [makeSegment('a', 'one', 0, 1000), makeSegment('b', 'two', 1000, 2000)];
  win.MaweBoot.DATA = makeProject(segments);
  const resolve = stubDeferredBegin(win, state);
  win.MaweAiTextTasks.runTextTask('ai-emoji', [0, 1]);
  segments[0].text = 'human'; resolve({ texts: { a: '😀 one', b: '😀 two' } });
  await flush();
  assert.equal(segments[0].text, 'human'); assert.equal(segments[1].text, '😀 two');
  assert.equal(state.batchRuns, 1);
});

test('内部文字时间码警告不阻止既有加粗行为并提示', async () => {
  const { win, state } = createContext(); state.internalReview = false;
  const segment = makeSegment('a', 'hello world', 0, 1000);
  segment.items = [{ text: 'hello', start: 0, end: 500 }, { text: 'world', start: 500, end: 1000 }];
  win.MaweBoot.DATA = makeProject([segment]);
  win.AsrEditorUtils.planWordTimingTextSync = () => ({ warn: true });
  win.MaweAiTasks = { begin: async () => ({ texts: { a: '**hello world**' } }) };
  win.MaweAiTextTasks.runTextTask('ai-bold', [0]); await flush();
  assert.equal(segment.text, '**hello world**');
  assert.ok(state.hints.some(hint => hint.message.includes('字词时间码')));
});

test('外部建议待核对时拒绝启动内置任务', async () => {
  const { win, state } = createContext(); state.otherReview = true;
  await assert.rejects(win.MaweAiTasks.begin('ai-bold'), /已有的 AI 建议/);
  assert.equal(state.fetches.length, 0);
});

test('旧预览入口拒绝覆盖外部待核对建议', () => {
  const dialog = {};
  const context = { window: {}, hasAiReview: () => true,
    document: { getElementById: id => id === 'ai-preview-dialog' ? dialog : null, addEventListener() {} } };
  vm.runInNewContext(invokedInitModuleSource('editor/ai/editor-ai-preview.js', 'initMaweAiPreview'), context);
  const preview = context.window.MaweAiPreview;
  assert.equal(preview.present({ rows: [{ id: 'a' }], apply() {} }), false);
  assert.equal(preview.hasPending(), false);
  context.hasAiReview = () => false;
  assert.equal(preview.present({ rows: [{ id: 'a' }], apply() {} }), true);
});

test('任务运行期间出现外部核对时等待并保留完成的建议', async () => {
  const { win, state } = createContext();
  win.MaweBoot.DATA = makeProject([makeSegment('a', 'one', 0, 1000)]);
  const resolve = stubDeferredBegin(win, state);
  win.MaweAiPreview = { hasPending: () => false, present(preview) { state.preview = preview; return true; } };
  win.setTimeout = callback => { state.resumeReviewWait = callback; return 1; };
  win.MaweAiTextTasks.runTextTask('ai-bold', [0]); state.otherReview = true;
  resolve({ texts: { a: '**one**' } }); await flush();
  assert.equal(state.preview, undefined); assert.equal(typeof state.resumeReviewWait, 'function');
  state.otherReview = false; state.resumeReviewWait(); await flush();
  assert.equal(state.preview.rows[0].after, '**one**');
});

test('等待外部核对期间取消内置任务不会在后续写入', async () => {
  const { win, state } = createContext(); state.internalReview = false;
  const segment = makeSegment('a', 'one', 0, 1000); win.MaweBoot.DATA = makeProject([segment]);
  let active = true, release;
  const gate = new Promise(resolve => { release = resolve; });
  win.setTimeout = callback => { state.resumeReviewWait = callback; return 1; };
  win.MaweAiTasks = { begin: async (_kind, _payload, _label, options) => {
    await gate;
    const result = { texts: { a: '**one**' } };
    if (!await options.beforeComplete(() => active, result, () => {})) throw Error('cancelled');
    return result;
  } };
  win.MaweAiTextTasks.runTextTask('ai-bold', [0]); state.otherReview = true; release(); await flush();
  active = false; state.otherReview = false; state.resumeReviewWait(); await flush();
  assert.equal(segment.text, 'one'); assert.equal(state.batchRuns, 0);
});

test('原文不变但字词时间码发生并发修改时保留用户内容', async () => {
  const { win, state } = createContext(); state.internalReview = false;
  const segment = makeSegment('a', 'one', 0, 1000);
  segment.items = [{ text: 'one', start: 0, end: 1000 }];
  win.MaweBoot.DATA = makeProject([segment]);
  const resolve = stubDeferredBegin(win, state);
  win.MaweAiTextTasks.runTextTask('ai-bold', [0]);
  segment.items[0].end = 900;
  resolve({ texts: { a: '**one**' } }); await flush();
  assert.equal(segment.text, 'one'); assert.equal(segment.items[0].end, 900);
  assert.equal(state.aiRecords()[0].results[0].status, 'skipped');
});

test('双语关闭但副轨仍在时更新译文并重新启用副轨（#2 边界）', async () => {
  const { win, state } = createContext();
  const segments = [makeSegment('seg-1', '你好世界', 0, 1200)];
  win.MaweBoot.DATA = makeProject(segments);
  const track = enableBilingual(win);
  const extA = { id: 'ext-a', start: 0, end: 1200, text: '旧译文' };
  track.segments.push(extA);
  win.MaweMultiSubtitleCore.addSubtitleBinding(segments[0], extA, track);
  track.enabled = false; // 用户关闭双语：隐藏副轨但保留内容与绑定
  win.MaweAiTasks = { begin: async () => ({ texts: { 'seg-1': 'AI 译文' } }) };
  win.MaweAiTextTasks.runTextTask('ai-translate', [0]);
  await flush();
  assert.equal(track.enabled, true); // 提示声称自动开启，必须真的开启
  assert.equal(extA.text, 'AI 译文');
  assert.equal(track.segments.length, 1);
  assert.equal(win.MaweBoot.DATA.bindings.length, 1);
  assert.ok(state.hints.some(({ message }) => message.includes('已自动开启双语字幕')));
});

test('轮询迟到响应不会终结或污染新任务（#6）', async () => {
  const { win, state } = createContext();
  const respond = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  let releaseHeld;
  const held = {
    deferred: true,
    promise: new Promise((resolve) => {
      releaseHeld = () => resolve(respond(200, {
        ok: true,
        tasks: [{ id: 'task-a', status: 'done', stage: 'done', percent: 100, result: { marker: 'A' } }],
      }));
    }),
  };
  state.responses.push(
    { body: { ok: true, task: { id: 'task-a', kind: 'ai-bold', status: 'queued', stage: 'queued', percent: 0 } } },
    held,
    // 取消 A，然后在迟到响应前启动 B。
    { body: { ok: true } },
    { body: { ok: true, task: { id: 'task-b', kind: 'ai-bold', status: 'queued', stage: 'queued', percent: 0 } } },
    { body: { ok: true, tasks: [{ id: 'task-b', status: 'done', stage: 'done', percent: 100, result: { marker: 'B' } }] } },
  );
  const promiseA = win.MaweAiTasks.begin('ai-bold', {}, '任务A');
  promiseA.catch(() => {}); // 取消路径的 rejection 已预期
  await flush();
  state.timers.at(-1)(); // 第一轮 tick：GET 挂起
  await flush();
  await win.MaweAiTasks.cancelCurrent();
  const promiseB = win.MaweAiTasks.begin('ai-bold', {}, '任务B');
  await flush();
  releaseHeld(); // 释放 A 的迟到 done 响应
  await flush();
  assert.equal(win.MaweAiTasks.active?.id ?? null, 'task-b');
  state.timers.at(-1)(); // B 自己的下一轮 tick
  await flush();
  assert.deepEqual(await promiseB, { marker: 'B' });
});

test('进度查询短暂失败后按 1、2、4 秒重试并恢复原任务', async () => {
  const { win, state } = createContext();
  const timeouts = [];
  win.setTimeout = (fn, delay) => { timeouts.push({ fn, delay }); return timeouts.length; };
  state.responses.push({ body: { ok: true, task: { id: 'task-a', status: 'queued' } } });
  const result = win.MaweAiTasks.begin('ai-bold', {}, '任务A');
  await flush();
  for (const delay of [1000, 2000, 4000]) {
    state.responses.push({ deferred: true, promise: Promise.reject(new Error('offline')) });
    if (delay === 1000) state.timers.at(-1)();
    else timeouts.at(-1).fn();
    await flush();
    assert.equal(timeouts.at(-1).delay, delay);
    assert.equal(win.MaweAiTasks.active.phase, 'retrying');
  }
  state.responses.push({ body: { ok: true, tasks: [{ id: 'task-a', status: 'done', result: { text: 'ok' } }] } });
  timeouts.at(-1).fn();
  await flush();
  assert.equal((await result).text, 'ok');
  assert.equal(state.fetches.filter((entry) => entry.method === 'POST').length, 1);
});

test('重试耗尽后保留任务供手动重新连接和取消', async () => {
  const { win, state } = createContext();
  const timeouts = [];
  win.setTimeout = (fn, delay) => { timeouts.push({ fn, delay }); return timeouts.length; };
  state.responses.push({ body: { ok: true, task: { id: 'task-a', status: 'queued' } } });
  const result = win.MaweAiTasks.begin('ai-bold', {}, '任务A');
  await flush();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    state.responses.push({ deferred: true, promise: Promise.reject(new Error('offline')) });
    if (attempt === 0) state.timers.at(-1)();
    else timeouts.at(-1).fn();
    await flush();
  }
  assert.equal(win.MaweAiTasks.active.phase, 'disconnected');
  assert.equal(win.MaweAiTasks.active.id, 'task-a');
  state.responses.push({ body: { ok: true, tasks: [{ id: 'task-a', status: 'done', result: { text: 'recovered' } }] } });
  win.MaweAiTasks.retryCurrent();
  await flush();
  assert.equal((await result).text, 'recovered');
  assert.equal(state.fetches.filter((entry) => entry.method === 'POST').length, 1);
});

test('断线时取消失败保留任务，连接恢复后可取消', async () => {
  const { win, state } = createContext();
  const timeouts = [];
  win.setTimeout = (fn, delay) => { timeouts.push({ fn, delay }); return timeouts.length; };
  state.responses.push({ body: { ok: true, task: { id: 'task-a', status: 'queued' } } });
  const result = win.MaweAiTasks.begin('ai-bold', {}, '任务A');
  const cancelled = assert.rejects(result, /已取消/);
  await flush();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    state.responses.push({ deferred: true, promise: Promise.reject(new Error('offline')) });
    if (attempt === 0) state.timers.at(-1)();
    else timeouts.at(-1).fn();
    await flush();
  }
  state.responses.push({ deferred: true, promise: Promise.reject(new Error('offline')) });
  await win.MaweAiTasks.cancelCurrent();
  assert.equal(win.MaweAiTasks.active.phase, 'disconnected');
  assert.equal(win.MaweAiTasks.active.id, 'task-a');
  state.responses.push({ body: { ok: true } });
  await win.MaweAiTasks.cancelCurrent();
  await cancelled;
  assert.equal(win.MaweAiTasks.active, null);
  const cancels = state.fetches.filter((entry) => entry.url === '/api/ai/task/cancel');
  assert.equal(cancels.length, 2);
  assert.ok(cancels.every((entry) => entry.body.id === 'task-a'));
});

test('英文界面在断线和手动接管时显示完整英文提示', async () => {
  const classes = { add() {}, remove() {}, toggle() {} };
  const label = { textContent: '' };
  const retry = { hidden: true, textContent: '' };
  const elements = {
    'ai-task-progress': { hidden: true, classList: classes },
    'ai-task-progress-label': label,
    'ai-task-progress-retry': retry,
    'ai-task-progress-bar': { removeAttribute() {}, setAttribute() {} },
    'ai-task-progress-percent': { textContent: '' },
  };
  const { win, state } = createContext({ elements });
  win.MAWE_I18N = fixtureMessages('en');
  const timeouts = [];
  win.setTimeout = (fn, delay) => { timeouts.push({ fn, delay }); return timeouts.length; };
  state.responses.push({ body: { ok: true, task: { id: 'task-a', status: 'queued' } } });
  const result = win.MaweAiTasks.begin('ai-translate', {}, 'AI 翻译为副字幕');
  result.catch(() => {});
  await flush();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    state.responses.push({ deferred: true, promise: Promise.reject(new Error('offline')) });
    if (attempt === 0) state.timers.at(-1)();
    else timeouts.at(-1).fn();
    await flush();
    if (attempt === 0) assert.equal(label.textContent, 'AI translate to secondary subtitles · Connection lost; retrying (1/3)…');
  }
  assert.equal(label.textContent, 'AI translate to secondary subtitles · Connection not restored; please take over');
  assert.equal(retry.hidden, false);
  assert.equal(retry.textContent, 'Reconnect');
  win.MAWE_I18N.language = 'zh';
  state.listeners['mawe:languagechange']();
  assert.equal(label.textContent, 'AI 翻译为副字幕 · 连接未恢复，请手动接管');
  assert.equal(retry.textContent, '重新连接');
});

test('进度请求无响应时超时并重试，不重复发起并行查询', async () => {
  const { win, state } = createContext();
  const timeouts = [];
  win.setTimeout = (fn, delay) => { timeouts.push({ fn, delay }); return timeouts.length; };
  state.responses.push({ body: { ok: true, task: { id: 'task-a', status: 'queued' } } });
  const result = win.MaweAiTasks.begin('ai-bold', {}, '任务A');
  await flush();
  let release;
  state.responses.push({ deferred: true, promise: new Promise((resolve) => { release = resolve; }) });
  state.timers.at(-1)();
  await flush();
  state.timers.at(-1)();
  assert.equal(state.fetches.filter((entry) => entry.method === 'GET').length, 1);
  assert.equal(timeouts.at(-1).delay, 10000);
  timeouts.at(-1).fn();
  await flush();
  assert.equal(win.MaweAiTasks.active.phase, 'retrying');
  assert.equal(timeouts.at(-1).delay, 1000);
  state.responses.push({ body: { ok: true, tasks: [{ id: 'task-a', status: 'done', result: { text: 'recovered' } }] } });
  timeouts.at(-1).fn();
  await flush();
  assert.equal((await result).text, 'recovered');
  release({ ok: true, json: async () => ({ ok: true, tasks: [] }) });
});

test('取消请求无响应时返回手动接管并保留原任务', async () => {
  const { win, state } = createContext();
  const timeouts = [];
  win.setTimeout = (fn, delay) => { timeouts.push({ fn, delay }); return timeouts.length; };
  state.responses.push({ body: { ok: true, task: { id: 'task-a', status: 'queued' } } });
  const result = win.MaweAiTasks.begin('ai-bold', {}, '任务A');
  result.catch(() => {});
  await flush();
  state.responses.push({ deferred: true, promise: new Promise(() => {}) });
  const cancel = win.MaweAiTasks.cancelCurrent();
  assert.equal(win.MaweAiTasks.active.phase, 'cancelling');
  assert.equal(timeouts.at(-1).delay, 10000);
  timeouts.at(-1).fn();
  await cancel;
  assert.equal(win.MaweAiTasks.active.phase, 'disconnected');
  assert.equal(win.MaweAiTasks.active.id, 'task-a');
});

test('切换供应商时清空未提交的密钥输入（#8）', async () => {
  const keyInput = { value: '' };
  const providerSelect = { value: 'provider-b' };
  const { win, state } = createContext({
    elements: { 'ai-api-key-input': keyInput, 'ai-provider-select': providerSelect },
  });
  state.responses.push({ body: { ok: true, providerId: 'provider-a', providers: [
    { id: 'provider-a', label: 'A', hasApiKey: false, apiKeyRequired: true },
    { id: 'provider-b', label: 'B', hasApiKey: false, apiKeyRequired: true },
  ] } });
  await win.MaweAiSettings.fetchSettings();
  win.MaweAiSettings.applyProviderSelection('provider-a');
  keyInput.value = 'sk-provider-a-key'; // 用户为 A 输入了密钥
  win.MaweAiSettings.applyProviderSelection('provider-b'); // 切到 B
  assert.equal(keyInput.value, '');
  const form = win.MaweAiSettings.readFormValues();
  assert.equal(form.apiKey, null); // A 的密钥不得进入 B 的保存负载
  assert.equal(form.providerId, 'provider-b');
});

for (const failure of ['network', 'timeout']) {
  test(`submission cancellation retains late task ID after ${failure} failure`, async () => {
    const label = { textContent: '' };
    const retry = { hidden: true };
    const { win, state } = createContext({ elements: {
      'ai-task-progress': { hidden: true, classList: { add() {}, remove() {}, toggle() {} } },
      'ai-task-progress-label': label,
      'ai-task-progress-retry': retry,
    } });
    const timeouts = [];
    win.setTimeout = (fn, delay) => { timeouts.push({ fn, delay }); return timeouts.length; };
    let submit;
    let failCancel;
    state.responses.push({ deferred: true, promise: new Promise(resolve => { submit = resolve; }) });
    const result = win.MaweAiTasks.begin('ai-bold');
    await flush(); // reach the deferred POST after model preflight
    let settled = false;
    result.then(() => { settled = true; }, () => { settled = true; });
    await win.MaweAiTasks.cancelCurrent();
    await win.MaweAiTasks.cancelCurrent();
    assert.ok(win.MaweAiTasks.active, 'submission remains owned until cancellation is confirmed');
    assert.equal(settled, false);
    assert.match(label.textContent, /等待提交确认/);
    await assert.rejects(win.MaweAiTasks.begin('ai-bold'), /已有 AI 任务/);
    state.responses.push({ deferred: true, promise: new Promise((_, reject) => { failCancel = reject; }) });
    submit({ ok: true, json: async () => ({ ok: true, task: { id: 'late-task', status: 'queued' } }) });
    await flush();
    assert.equal(win.MaweAiTasks.active.id, 'late-task');
    assert.equal(win.MaweAiTasks.active.phase, 'cancelling');
    await win.MaweAiTasks.cancelCurrent();
    assert.equal(state.fetches.filter(entry => entry.url === '/api/ai/task/cancel').length, 1);
    if (failure === 'network') failCancel(new Error('offline'));
    else {
      assert.equal(timeouts.at(-1).delay, 10000);
      timeouts.at(-1).fn();
    }
    await flush();
    assert.equal(win.MaweAiTasks.active.id, 'late-task');
    assert.equal(win.MaweAiTasks.active.phase, 'disconnected');
    assert.equal(settled, false);
    assert.match(label.textContent, /取消失败/);
    assert.equal(retry.hidden, false);
    state.responses.push({ body: { ok: true, tasks: [{ id: 'late-task', status: 'running' }] } });
    win.MaweAiTasks.retryCurrent();
    await flush();
    assert.equal(win.MaweAiTasks.active.phase, 'running');
    state.responses.push({ body: { ok: true } });
    const cancelled = assert.rejects(result, /已取消/);
    await win.MaweAiTasks.cancelCurrent();
    await cancelled;
    assert.equal(win.MaweAiTasks.active, null);
    assert.equal(state.fetches.filter(entry => entry.url === '/api/ai/task').length, 1);
    assert.ok(state.fetches.filter(entry => entry.url === '/api/ai/task/cancel').every(entry => entry.body.id === 'late-task'));
  });
}

test('submission cancellation settles only after late task cancellation succeeds', async () => {
  const { win, state } = createContext();
  let submit;
  state.responses.push({ deferred: true, promise: new Promise(resolve => { submit = resolve; }) });
  const result = win.MaweAiTasks.begin('ai-bold');
  await flush();
  const cancelled = assert.rejects(result, /已取消/);
  await win.MaweAiTasks.cancelCurrent();
  assert.ok(win.MaweAiTasks.active);
  state.responses.push({ body: { ok: true } });
  submit({ ok: true, json: async () => ({ ok: true, task: { id: 'late-task', status: 'queued' } }) });
  await flush();
  await cancelled;
  assert.equal(win.MaweAiTasks.active, null);
  assert.equal(state.timers.length, 0);
});

test('submission failure after cancel intent reports the submission error', async () => {
  const { win, state } = createContext();
  let rejectSubmit;
  state.responses.push({ deferred: true, promise: new Promise((_, reject) => { rejectSubmit = reject; }) });
  const result = win.MaweAiTasks.begin('ai-bold');
  await flush();
  const failed = assert.rejects(result, /submission failed/);
  await win.MaweAiTasks.cancelCurrent();
  rejectSubmit(new Error('submission failed'));
  await failed;
  assert.equal(win.MaweAiTasks.active, null);
  assert.equal(state.fetches.length, 1);
});
