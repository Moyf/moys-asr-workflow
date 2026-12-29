import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createUtilsModule } from '../web/shared/utils/history.js';
import { runtimeProject, projectModel } from './helpers/runtime-project.mjs';

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
const source = path => readFileSync(new URL(`../web/editor/state/${path}`, import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const|let)\b)/gm, '');

function fixture() {
  const project = runtimeProject([{ id: 'one', text: 'before', color: 'red', sticker: { id: 'old' } }],
    { markers: [{ id: 'm', text: 'old' }], gap_remove: { gaps: [] } });
  const changes = { projectImportDirty: false, markersDirty: false, gapRemoveDirty: false };
  const selection = { refs: ['one'] };
  const calls = { marker: 0, gap: 0, playback: 0, renders: 0 };
  const utils = createUtilsModule({ cloneJsonValue: (v, cb) => {
    const json = JSON.stringify(v); cb?.(json); return JSON.parse(json);
  } });
  const context = vm.createContext({ console, queueMicrotask, document: { getElementById: () => null },
    AsrEditorUtils: { ...projectModel, ...utils, refreshSubtitleGroupViews() {}, normalizeMarkers: clone },
    MaweBoot: { DATA: project },
    MaweState: { project, changes, selection: { snapshot: () => clone(selection),
      restore: value => Object.assign(selection, clone(value)), indices: () => new Set() },
      markProjectDirty() {}, onProjectDirtyChange() {}, observeProjectLoad() {},
      rememberSessionHighlights() {}, restoreSessionHighlights() {}, reconcileSegmentsDirty() {} },
    MaweCueListAnchor: { rememberCueListMutation() {}, captureCueListRenderAnchor() {} },
    MaweCuePanelState: { currentCuePanelIdx: -1, currentCuePanelKind: 'main', resetCuePanelEditState() {} },
    MaweMultiSubtitleCore: { multiSubtitleWaveformStructureKey: () => '', normalizeMultiSubtitleState() {} },
    MaweSelection: { selectedIdxs: new Set(), selectedExtensionIdxs: new Set(), clearSelection() {}, pruneHiddenSelections() {}, updateMultiSelectionClasses() {} },
    MaweCoreState: { container: { querySelector: () => null } },
    MaweDom: { selCountEl: {} }, MaweWordTiming: { clearSelection() {} },
    MaweInlineEdit: {}, MaweHint: { flashHint() {} }, MaweProjectLoad: {}, MaweServerSave: {},
    MaweAssCuePosition: { cancelDrag: () => false }, MaweAssManagerWiring: {}, MaweAssFrame: {},
    MaweGapRemoveUi: { updateGapRemoveUi() { calls.gap++; } },
    MaweGapPlayback: { refresh() { calls.playback++; } },
    MawePlaybackLoop: { refreshSubtitlePreview() {} },
    MaweViewUpdates: { invalidate() { calls.renders++; } },
    afterExternalMarkersChange() { calls.marker++; }, renderAll() {}, renderCurrentCuePanel() {},
    createScopedUndoNotice: () => ({ refresh() {}, issue() {} }), getOverlayTrack() {},
  });
  vm.runInContext(`${source('editor-history.js')}\n${source('editor-commands.js')}\ninitMaweHistory(); initMaweCommands();\nglobalThis.fixture = { history: MaweHistory, commands: MaweCommands };`, context);
  return { project, changes, selection, calls, context, views: context.MaweViewUpdates, ...context.fixture };
}

test('panel history and retried AI batch undo and redo independently', () => {
  const f = fixture(); const segments = f.project.tracks[0].segments;
  segments.push({ id: 'two', text: 'old', start: 1000, end: 2000 });
  let busy = true; const events = [];
  const batchSource = readFileSync(new URL('../web/editor/ai/editor-ai-batch.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const|let)\b)/gm, '')
    .split('const controller = createAiBatchController')[0];
  const factory = vm.runInContext(`(() => { ${batchSource}\nreturn createAiBatchController; })()`, f.context);
  const ref = { track_id: 'main', segment_id: 'two' };
  const read = () => ({ ...ref, cue: clone(segments[1]) });
  const batch = factory({ state: () => ({ project: f.project }), panelBusy: () => busy,
    commands: () => f.commands, history: () => f.history, readCurrentCue: read,
    inspectOperation: () => ({ status: 'ok', before: 'old', after: 'new' }),
    applyOperation: () => { segments[1].text = 'new'; return true; }, notify() {} });
  const args = { batchId: 'one', source: 'external', operations: [{ id: 'x', action: 'replace_text', target: ref, text: 'new' }],
    capture: read, allowed: () => true, current: () => true, done: result => events.push(result.status), review: false };
  const manual = f.commands.begin('manual'); segments[0].text = 'manual'; segments[0].end = 800;
  assert.equal(batch.submitAiBatch(args).status, 'busy'); assert.equal(events.length, 0);
  manual.commit(); busy = false; assert.equal(batch.submitAiBatch(args).status, 'applied');
  f.history.performUndo(); assert.deepEqual(segments.map(s => s.text), ['manual', 'old']); assert.equal(segments[0].end, 800);
  assert.equal(batch.getAiRecords()[0].status, 'undone');
  f.history.performUndo(); assert.deepEqual(segments.map(s => s.text), ['before', 'old']); assert.equal(segments[0].end, 1000);
  f.history.performRedo(); assert.deepEqual(segments.map(s => s.text), ['manual', 'old']); assert.equal(segments[0].end, 800);
  f.history.performRedo(); assert.deepEqual(segments.map(s => s.text), ['manual', 'new']); assert.equal(batch.getAiRecords()[0].status, 'redone');
});

test('guard after before-begin listeners blocks capture and refresh', () => {
  const f = fixture(); let busy = false;
  f.commands.onBeforeBegin(() => { busy = true; });
  assert.throws(() => f.commands.run('AI', () => { throw Error('unexpected mutation'); },
    { aiBatch: true, guard: () => !busy }), /ai_panel_busy/);
  assert.equal(f.history.editorHistory.undoLength(), 0); assert.equal(f.calls.renders, 0);
});

test('gesture started by before-begin listener blocks batch without consuming retry', () => {
  const f = fixture(), state = { project: f.project, runtime: { waveformEditor: {} } };
  const code = readFileSync(new URL('../web/editor/ai/editor-ai-batch.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const|let)\b)/gm, '').split('const controller = createAiBatchController')[0];
  const { factory, gesture } = vm.runInContext(`(() => { ${code}\nreturn { factory: createAiBatchController, gesture: isAiGestureBusy }; })()`, f.context);
  const ref = { track_id: 'main', segment_id: 'one' }, read = () => ({ ...ref, cue: clone(f.project.tracks[0].segments[0]) });
  const snapshot = read(), done = [];
  const batch = factory({ state: () => state, gestureBusy: () => gesture(state, false), commands: () => f.commands,
    history: () => f.history, readCurrentCue: read, inspectOperation: op => ({ status: 'ok', after: op.text }),
    applyOperation: op => { f.project.tracks[0].segments[0].text = op.text; return true; }, notify() {} });
  const unsubscribe = f.commands.onBeforeBegin(() => { state.runtime.waveformEditor.wordDrag = {}; });
  const args = { batchId: 'b', source: 'external', operations: [{ id: 'x', action: 'replace_text', target: ref, text: 'new' }],
    capture: () => snapshot, allowed: () => true, current: () => true, done: r => done.push(r), review: false };
  assert.equal(batch.submitAiBatch(args).status, 'busy'); assert.equal(done.length, 0); assert.equal(f.calls.renders, 0);
  unsubscribe(); state.runtime.waveformEditor.wordDrag = null;
  assert.equal(batch.submitAiBatch(args).status, 'applied');
});

for (const commit of [false, true]) test(`word gesture ${commit ? 'commit' : 'cancel'} preserves AI retry and history`, () => {
  const f = fixture(); const segments = f.project.tracks[0].segments;
  segments[0].items = [{ text: 'word', start: 0, end: 500 }];
  segments.push({ id: 'two', text: 'old', start: 1000, end: 2000 });
  const code = readFileSync(new URL('../web/editor/ai/editor-ai-batch.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const|let)\b)/gm, '').split('const controller = createAiBatchController')[0];
  const { factory, gesture } = vm.runInContext(`(() => { ${code}\nreturn { factory: createAiBatchController, gesture: isAiGestureBusy }; })()`, f.context);
  const state = { project: f.project, runtime: { waveformEditor: { wordDrag: {} } } };
  const ref = { track_id: 'main', segment_id: 'two' };
  const read = () => ({ ...ref, cue: clone(segments[1]) }); const original = read();
  const batch = factory({ state: () => state, gestureBusy: () => gesture(state, false),
    commands: () => f.commands, history: () => f.history, readCurrentCue: read,
    inspectOperation: op => ({ status: 'ok', after: op.text }), applyOperation: op => { segments[1].text = op.text; return true; }, notify() {} });
  const receipts = [];
  const args = { batchId: 'b', source: 'external', operations: [{ id: 'x', action: 'replace_text', target: ref, text: 'new' }],
    capture: () => original, allowed: () => true, current: () => true, done: r => receipts.push(r), review: false };
  const manual = f.commands.begin('word'); segments[0].items[0].start = 30;
  assert.equal(batch.submitAiBatch(args).status, 'busy'); assert.equal(receipts.length, 0);
  if (commit) manual.commit(); else manual.cancel();
  state.runtime.waveformEditor.wordDrag = null;
  assert.equal(batch.submitAiBatch(args).status, 'applied');
  f.history.performUndo(); assert.equal(segments[1].text, 'old'); assert.equal(segments[0].items[0].start, commit ? 30 : 0);
  if (commit) { f.history.performUndo(); assert.equal(segments[0].items[0].start, 0); f.history.performRedo(); assert.equal(segments[0].items[0].start, 30); }
  f.history.performRedo(); assert.equal(segments[1].text, 'new');
});

for (const reverse of [false, true]) test(`same-cue review and text use one undo, reverse=${reverse}`, () => {
  const f = fixture(), cue = f.project.tracks[0].segments[0];
  const ref = { track_id: 'main', segment_id: 'one' };
  const sourceCode = readFileSync(new URL('../web/editor/ai/editor-ai-batch.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const|let)\b)/gm, '')
    .split('const controller = createAiBatchController')[0];
  const factory = vm.runInContext(`(() => { ${sourceCode}\nreturn createAiBatchController; })()`, f.context);
  const read = () => ({ ...ref, cue: clone(f.project.tracks[0].segments[0]) });
  const batch = factory({ state: () => ({ project: f.project }), commands: () => f.commands, history: () => f.history,
    readCurrentCue: read, inspectOperation: () => ({ status: 'ok' }), notify() {},
    applyOperation: op => { if (op.action === 'add_review') f.project.markers.push({ text: cue.text });
      else cue.text = op.text; return true; } });
  const edit = { id: 'e', action: 'replace_text', target: ref, text: 'new' };
  const review = { id: 'r', action: 'add_review', target: ref, reason: 'check' };
  const result = batch.submitAiBatch({ batchId: 'b', source: 'external', operations: reverse ? [review, edit] : [edit, review],
    capture: read, allowed: () => true, current: () => true, done() {}, review: false });
  assert.equal(result.status, 'applied'); assert.equal(f.project.markers[1].text, 'before');
  assert.equal(f.history.editorHistory.undoLength(), 1);
  f.history.performUndo(); assert.equal(f.project.tracks[0].segments[0].text, 'before'); assert.equal(f.project.markers.length, 1);
});

test('mixed batch is one history step with stable events, selection, and redo', () => {
  const f = fixture(); const events = [];
  f.history.onAiBatchHistory(event => events.push({ ...event }));
  f.commands.run('AI', () => {
    Object.assign(f.project.tracks[0].segments[0], { text: 'after', color: 'blue', sticker: { id: 'new' } });
    f.project.markers.push({ id: 'n', text: 'new' });
    f.project.gap_remove.gaps.push({ start: 10, end: 20 });
    f.selection.refs = ['other'];
  }, { aiBatch: true });
  assert.equal(f.history.editorHistory.undoLength(), 1);
  assert.deepEqual(f.changes, { projectImportDirty: true, markersDirty: true, gapRemoveDirty: true });
  f.history.performUndo();
  assert.equal(f.project.tracks[0].segments[0].text, 'before');
  assert.equal(f.project.tracks[0].segments[0].color, 'red');
  assert.equal(f.project.tracks[0].segments[0].sticker.id, 'old');
  assert.equal(f.project.markers.length, 1); assert.equal(f.project.gap_remove.gaps.length, 0);
  assert.deepEqual(f.selection.refs, ['one']);
  assert.deepEqual(f.changes, { projectImportDirty: false, markersDirty: false, gapRemoveDirty: false });
  f.history.performRedo();
  assert.equal(f.project.tracks[0].segments[0].text, 'after');
  assert.equal(f.project.tracks[0].segments[0].sticker.id, 'new');
  assert.equal(f.project.markers.length, 2); assert.equal(f.project.gap_remove.gaps.length, 1);
  assert.deepEqual(f.selection.refs, ['other']);
  assert.deepEqual(events.map(e => e.state), ['applied', 'undone', 'redone']);
  assert.equal(new Set(events.map(e => e.id)).size, 1);
  assert.ok(f.calls.marker >= 3 && f.calls.gap >= 3 && f.calls.playback >= 3);
});

for (const field of ['markers', 'gap_remove']) test(`${field} alone is undoable`, () => {
  const f = fixture(); const before = clone(f.project[field]);
  f.commands.run('AI', () => { if (field === 'markers') f.project.markers.push({ id: 'added' });
    else f.project.gap_remove.gaps.push({ start: 10, end: 20 }); }, { aiBatch: true });
  assert.equal(f.history.editorHistory.undoLength(), 1);
  f.history.performUndo(); assert.deepEqual(clone(f.project[field]), before);
  f.history.performRedo(); assert.notDeepEqual(clone(f.project[field]), before);
});

test('no-op preserves redo and mutation exception restores all state', () => {
  const f = fixture();
  f.commands.run('first', () => { f.project.markers.push({ id: 'n' }); }, { aiBatch: true });
  f.history.performUndo();
  const before = clone(f.project);
  f.commands.run('noop', () => { f.changes.markersDirty = true; }, { aiBatch: true });
  assert.equal(f.history.editorHistory.redoLength(), 1); assert.equal(f.changes.markersDirty, false);
  assert.throws(() => f.commands.run('failed', () => {
    f.project.tracks[0].segments[0].text = 'bad'; f.project.markers = [];
    f.project.gap_remove.gaps.push({ start: 1, end: 2 }); f.selection.refs = [];
    f.changes.gapRemoveDirty = true; throw Error('failure');
  }, { aiBatch: true }), /failure/);
  assert.deepEqual(clone(f.project), before); assert.deepEqual(f.selection.refs, ['one']);
  assert.equal(f.changes.gapRemoveDirty, false); assert.equal(f.history.editorHistory.redoLength(), 1);
});

test('nested history writes and early commit fail and roll back the whole batch', () => {
  for (const action of ['nested', 'early']) {
    const f = fixture(); const before = clone(f.project);
    assert.throws(() => f.commands.run('AI', command => {
      f.project.tracks[0].segments[0].text = 'changed';
      if (action === 'nested') f.history.pushMarkersUndo('nested');
      else command.commit();
    }, { aiBatch: true }), /History is locked|commits after/);
    assert.deepEqual(clone(f.project), before);
    assert.equal(f.history.editorHistory.undoLength(), 0);
    f.history.pushMarkersUndo('ordinary');
    assert.equal(f.history.editorHistory.undoLength(), 1, 'history unlocks after failure');
  }
});

test('a failed forward refresh restores the batch without publishing history', () => {
  const f = fixture(); const before = clone(f.project); let once = true;
  f.views.invalidate = () => { if (once) { once = false; throw Error('render failed'); } };
  assert.throws(() => f.commands.run('AI', () => {
    f.project.tracks[0].segments[0].text = 'changed'; f.project.markers.push({ id: 'new' });
    f.project.gap_remove.gaps.push({ start: 1, end: 2 });
  }, { aiBatch: true }), /render failed/);
  assert.deepEqual(clone(f.project), before);
  assert.equal(f.history.editorHistory.undoLength(), 0);
  assert.equal(f.changes.markersDirty, false);
});
