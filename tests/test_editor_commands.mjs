import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import { createUtilsModule as createHistory } from '../web/shared/utils/history.js';
import { createUtilsModule as createData } from '../web/shared/utils/data.js';
import { createScopedUndoNotice, countShiftedCues } from '../web/editor/state/editor-scoped-undo.js';
import { runtimeProject, projectModel } from './helpers/runtime-project.mjs';

// 命令与视图更新已转 ESM 模块（register/resolve 注册表退役）：
// 源码在 vm 里还原为可执行文本后直调工厂。
const COMMANDS_SRC = readFileSync(new URL('../web/editor/state/editor-commands.js', import.meta.url), 'utf8');
const VIEWS_SRC = readFileSync(new URL('../web/editor/state/editor-view-updates.js', import.meta.url), 'utf8');

function moduleExports(source, names, context = { window: {} }) {
  const stripped = source
    .replace(/^import .*$/gm, '')
    .replace(/^export (?=(?:function|const|let)\b)/gm, '');
  return vm.runInNewContext(`(function () { ${stripped}\nreturn { ${names} }; })()`, context);
}

const { createEditorCommands } = moduleExports(COMMANDS_SRC, 'createEditorCommands');
const { createViewUpdates } = moduleExports(VIEWS_SRC, 'createViewUpdates');
const { createEditorState } = moduleExports(readFileSync(new URL('../web/editor/state/editor-state.js', import.meta.url), 'utf8'), 'createEditorState');
const { isNewExtensionDraft, markNewExtensionDraft } = moduleExports(readFileSync(new URL('../web/editor/cues/editor-search.js', import.meta.url), 'utf8'), 'isNewExtensionDraft, markNewExtensionDraft');

function runtimeCommandFixture(project) {
  const { cloneJsonValue } = createData({});
  const history = createHistory({ cloneJsonValue });
  const published = [];
  const view = { selection: { refs: [{ track_id: 'main', segment_id: 'one' }] } };
  let captures = 0;
  let restored;
  const context = {
    window: {},
    AsrEditorUtils: { refreshSubtitleGroupViews() {} },
    MaweState: { project, changes: {}, markProjectDirty() {} },
    MaweCueListAnchor: { rememberCueListMutation() {} },
    MaweViewUpdates: { invalidate() {} },
    MaweHistory: {
      snapshotEditorSelection() { captures++; return view; },
      captureSegmentsRecord(label, { captureView = true, onSerialized }) {
        const segments = history.buildSegmentsHistorySnapshot(project, onSerialized);
        return history.buildHistoryRecord('segments', label, segments,
          captureView ? this.snapshotEditorSelection() : null, { clone: false });
      },
      commitRecord(record) { published.push(record); },
      applyHistoryRecord(record) { restored = record; },
    },
  };
  const { initMaweCommands, getCommands } = moduleExports(COMMANDS_SRC, 'initMaweCommands, getCommands: () => MaweCommands', context);
  initMaweCommands();
  return { commands: getCommands(), published, view, selectionCaptures: () => captures,
    restored: () => restored };
}

test('command fingerprints ignore nested dirty flags and preserve metadata key order', () => {
  const segment = { id: 'one', text: 'same', vendor: { alpha: 1, beta: 2 } };
  const fixture = runtimeCommandFixture(runtimeProject([segment]));
  const pristine = fixture.commands.begin('edit');
  assert.equal(fixture.selectionCaptures(), 1);
  segment.vendor._dirty = true;
  assert.equal(pristine.commit(), false);
  assert.equal(Object.hasOwn(segment.vendor, '_dirty'), false);
  assert.equal(fixture.published.length, 0);

  segment.vendor._dirty = { old: true };
  const dirty = fixture.commands.begin('same edit');
  segment.vendor._dirty = { later: true };
  assert.equal(dirty.commit(), false);
  assert.deepEqual(segment.vendor._dirty, { old: true });
  const reordered = fixture.commands.begin('reorder metadata');
  delete segment.vendor.alpha;
  segment.vendor.alpha = 1;
  assert.equal(reordered.commit(), true);
  assert.deepEqual(Object.keys(fixture.published[0].segs.tracks[0].segments[0].vendor), ['alpha', 'beta', '_dirty']);
});

test('panel text changes keep undo snapshots and still compare unchanged text edits', () => {
  const segment = { id: 'one', text: 'same', _dirty: true };
  const fixture = runtimeCommandFixture(runtimeProject([segment]));
  fixture.view.panel = { track_id: 'main', segment_id: 'one' };
  const edit = fixture.commands.begin('text');
  segment.text = 'after';
  assert.equal(edit.commit(), true);
  assert.equal(fixture.published[0].segs.tracks[0].segments[0].text, 'same');
  const noop = fixture.commands.begin('revert');
  segment.text = 'reverted';
  segment.text = 'after';
  delete segment._dirty;
  assert.equal(noop.commit(), false);
  assert.equal(segment._dirty, true);
  const timing = fixture.commands.begin('timing');
  segment.end += 1;
  assert.equal(timing.commit(), true);
});

test('panel history restores only edited text and labels and promotes timing edits', () => {
  const cue = { id: 'one', text: '甲', items: [{ start: 0, end: 500, start_frame: 0, end_frame: 15, text: '甲' }] };
  const project = runtimeProject([cue, { id: 'two', text: '乙' }]);
  const state = createEditorState(project);
  let dirtyEvents = 0;
  state.onProjectDirtyChange(() => { dirtyEvents++; });
  const context = vm.createContext({
    createScopedUndoNotice, queueMicrotask, MAWE_I18N: { t: id => id },
    AsrEditorUtils: { ...projectModel, ...createHistory(createData({})), refreshSubtitleGroupViews() {} },
    MaweBoot: { DATA: project }, MaweState: state, isNewExtensionDraft, markNewExtensionDraft,
    MaweProjectLoad: { projectBindingEpoch: 0 }, MaweServerSave: { projectFileHandle: null },
    MaweCuePanelState: { currentCuePanelKind: 'main', currentCuePanelIdx: 0, resetCuePanelEditState() {} },
    MaweCueListAnchor: { rememberCueListMutation() {}, captureCueListRenderAnchor() {} },
    document: { getElementById: () => null }, MaweWordTiming: { clearSelection() {} },
    MaweDom: { searchEl: { value: '' } }, MaweInlineEdit: {}, MawePlaybackLoop: {},
    MaweCoreState: {}, MaweAssCuePosition: null, MaweAssManagerWiring: null,
    MaweViewUpdates: { invalidate() {} }, MaweHint: { flashHint() {} }, renderAll() {},
  });
  const source = readFileSync(new URL('../web/editor/state/editor-history.js', import.meta.url), 'utf8');
  const history = context.MaweHistory = moduleExports(source,
    'history: (initMaweHistory(), MaweHistory)', context).history;
  const commands = moduleExports(COMMANDS_SRC, 'api: (initMaweCommands(), MaweCommands)', context).api;
  const begin = () => commands.begin('edit', { panelTextIndex: 0 });
  const edit = begin();
  cue.text = cue.items[0].text = '丙';
  assert.equal(edit.commit(), true);
  assert.ok(dirtyEvents > 0, 'the real project-dirty listener fires');
  assert.equal(history.editorHistory.peekUndo().kind, 'panelText');
  // Switching from 30 to 60 fps is not a history command.
  cue.items[0].end_frame = 30;
  cue.vendor = { keep: 1 };
  cue.id = 'replacement';
  history.performUndo();
  assert.equal(history.editorHistory.undoLength(), 1);
  assert.equal(cue.text, '丙');
  cue.id = 'one';
  history.performUndo();
  assert.equal(cue.text, '甲');
  assert.equal(cue.items[0].text, '甲');
  assert.equal(cue.vendor.keep, 1);
  assert.equal(cue.items[0].end_frame, 30);
  history.performRedo();
  assert.equal(cue.text, '丙');
  assert.equal(cue.items[0].text, '丙');
  assert.equal(cue.items[0].end_frame, 30);
  const timed = begin();
  cue.text = '丁';
  timed.expandPanelText();
  cue.end = 900;
  assert.equal(timed.commit(), true);
  const previous = history.editorHistory.peekUndo().segs.tracks[0].segments[0];
  assert.equal(previous.text, '丙');
  assert.equal(previous.end, 1000);
  project.tracks.push({ role: 'overlay', id: 'overlay', segments: [] });
  const multi = begin();
  cue.text = '戊';
  assert.equal(multi.commit(), true);
  assert.equal(history.editorHistory.peekUndo().segs.tracks.length, 2);
  const draft = { id: 'draft', text: '', start: 0, end: 1000 };
  project.tracks.push({ role: 'secondary', id: 'secondary', segments: [draft] });
  markNewExtensionDraft(draft);
  const snapshot = history.captureSegmentsRecord('draft', { captureView: false });
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot.extensionDrafts)), [{ trackId: 'secondary', ids: ['draft'] }]);
  let loadEvents = 0;
  state.observeProjectLoad(() => { loadEvents++; });
  const generation = state.beginProjectLoad();
  assert.equal(loadEvents, 1);
  state.finishProjectLoad(generation);
});

test('long list anchors preserve visible neighbors without measuring every cue', () => {
  let reads = 0;
  const children = Array.from({ length: 256 }, (_, index) => ({
    isConnected: true, dataset: { mainId: String(index), mainStart: String(index * 100) },
    classList: { contains: name => name === 'cue' },
    matches: () => index === 124, querySelector: () => null,
    getBoundingClientRect() {
      reads++;
      const top = (index - 122) * 20 + index % 2 * 5;
      return { top, height: index % 2 ? 15 : 25, bottom: top + (index % 2 ? 15 : 25) };
    },
  }));
  const container = { isConnected: true, children, lastElementChild: children.at(-1),
    getBoundingClientRect: () => ({ top: 0, bottom: 80 }), querySelector: () => null,
    querySelectorAll: selector => selector.includes('batch') ? [] : children,
    contains: row => children.includes(row) };
  const source = readFileSync(new URL('../web/editor/cues/editor-cue-list-anchor.js', import.meta.url), 'utf8');
  const { api } = moduleExports(source, 'api: (initMaweCueListAnchor(), MaweCueListAnchor)', {
    document: { getElementById: () => null }, MaweCoreState: { container }, MaweCuePanelState: {},
  });
  const anchor = api.captureCueListRenderAnchor();
  assert.equal(anchor.segmentId, '124');
  assert.deepEqual(Array.from(anchor.neighbors, row => row.segmentId), ['123', '125', '122']);
  assert.ok(reads < children.length, 'viewport lookup should not read every row');
  const cached = children[124];
  cached.dataset.mainId = 'replacement';
  children[125].dataset.mainId = '124';
  assert.equal(api.findCueListRenderAnchor(anchor), children[125]);
});

test('a command without a saved view still captures selection for cancellation', () => {
  const segment = { id: 'one', text: 'before' };
  const fixture = runtimeCommandFixture(runtimeProject([segment]));
  const command = fixture.commands.begin('move', { captureView: false });
  assert.equal(fixture.selectionCaptures(), 1);
  segment.text = 'after';
  assert.equal(command.cancel(), true);
  assert.equal(fixture.restored().view, fixture.view);
  assert.equal(fixture.restored().segs.tracks[0].segments[0].text, 'before');
  assert.equal(fixture.published.length, 0);
});

function commandFixture() {
  const data = { value: 0, dirty: false };
  const history = [], redo = ['existing redo'], updates = [], notices = [];
  const commands = createEditorCommands({
    capture: label => ({ label, ...data }),
    hasChanges: before => data.value !== before.value,
    publish(before) { history.push(before); redo.length = 0; data.dirty = true; return before; },
    restore(before, { dirtyOnly }) {
      if (!dirtyOnly) data.value = before.value;
      data.dirty = before.dirty;
    },
    refresh: options => updates.push(options),
    notify: (record, notice) => notices.push({ record, notice, afterRefresh: updates.length }),
  });
  return { commands, data, history, redo, updates, notices };
}

test('drag preview stages one record and publishes once at commit', () => {
  const { commands, data, history, redo, updates } = commandFixture();
  const drag = commands.begin('move');
  data.value = 1;
  data.value = 2;
  assert.equal(history.length, 0);
  assert.deepEqual(redo, ['existing redo']);
  assert.equal(drag.commit({ cueList: true }), true);
  assert.equal(drag.commit({ cueList: true }), false);
  assert.equal(history.length, 1);
  assert.equal(history[0].value, 0);
  assert.equal(data.dirty, true);
  assert.equal(updates.length, 1);
  assert.deepEqual(redo, []);
});

test('a drag returning to its origin preserves redo and restores dirty flags', () => {
  const { commands, data, history, redo, updates } = commandFixture();
  const drag = commands.begin('move');
  data.value = 1;
  data.dirty = true;
  data.value = 0;
  assert.equal(drag.commit(), false);
  assert.equal(data.dirty, false);
  assert.equal(history.length, 0);
  assert.equal(updates.length, 0);
  assert.deepEqual(redo, ['existing redo']);
});

test('cancelled preview restores its snapshot without publishing history or clearing redo', () => {
  const { commands, data, history, redo } = commandFixture();
  const drag = commands.begin('move');
  data.value = 3;
  assert.equal(drag.cancel(), true);
  assert.equal(drag.cancel(), false);
  assert.equal(data.value, 0);
  assert.equal(history.length, 0);
  assert.deepEqual(redo, ['existing redo']);
});

test('failed mutations restore state and preserve existing history and redo', () => {
  const { commands, data, history, redo } = commandFixture();
  const failure = new Error('invalid mutation');
  assert.throws(() => commands.run('split', () => { data.value = 7; throw failure; }), error => error === failure);
  assert.equal(data.value, 0);
  assert.equal(history.length, 0);
  assert.deepEqual(redo, ['existing redo']);
});

test('before-begin listeners finish a merged gesture before capturing the next command', () => {
  const { commands, data, history } = commandFixture();
  const wheel = commands.begin('wheel');
  data.value = 1;
  let calls = 0;
  const unsubscribe = commands.onBeforeBegin(() => {
    calls += 1;
    wheel.commit();
  });
  const color = commands.begin('color');
  assert.equal(calls, 1);
  assert.deepEqual(history.map(record => record.value), [0]);
  data.value = 2;
  color.cancel();
  assert.equal(data.value, 1, 'cancelling the second command preserves the committed wheel result');
  assert.equal(unsubscribe(), true);
  assert.equal(unsubscribe(), false);
  commands.begin('unsubscribed').cancel();
  assert.equal(calls, 1);
});

test('Home stops at the first selectable cue and End respects first occurrence order', () => {
  const source = readFileSync(new URL('../web/editor/cues/editor-cue-list-anchor.js', import.meta.url), 'utf8');
  for (const [kind, attr] of [['main', 'idx'], ['main', 'mainIdx'], ['extension', 'extIdx']]) {
    const track = kind === 'main' ? 'main' : { id: 'translation' };
    const rows = ['0', 'bad', '1', '2', '7', '2', '8'].map((id, i) => ({
      dataset: { [attr]: id },
      classList: { contains: name => name === 'hidden' && !i },
      getBoundingClientRect: () => ({ top: 120, bottom: 140 }),
    }));
    const container = {
      scrollTop: 25,
      scrollTo({ top }) { assert.equal(top, this.scrollTop); },
      querySelectorAll: () => rows,
      querySelector: selector => rows.find(row => selector.includes(`="${row.dataset[attr]}"`)),
      getBoundingClientRect: () => ({ top: 0, bottom: 400 }),
    };
    const selected = [], checked = [];
    const { api } = moduleExports(source, 'api: (initMaweCueListAnchor(), MaweCueListAnchor)', {
      document: { getElementById: () => null }, MaweCoreState: { container }, MaweSelection: {},
      cancelAnimationFrame() {}, getCurrentCuePanelTarget: () => ({ kind, track }),
      isHiddenDisabled(index, current) {
        assert.equal(current, track);
        checked.push(index);
        return index === 1 || index === 8;
      },
      selectOnly: index => selected.push(index),
      selectOnlyExtension: (index, current) => { assert.equal(current, track); selected.push(index); },
    });
    assert.equal(api.navigateCueListBoundary('Home'), true);
    assert.deepEqual(checked, [1, 2]);
    assert.equal(api.navigateCueListBoundary('End'), true);
    assert.deepEqual(selected, [2, 7]);
    rows.length = 0;
    assert.equal(api.navigateCueListBoundary('End'), false);
  }
});

test('a command may commit before reselecting its newly rendered result without publishing twice', () => {
  const { commands, data, history, updates } = commandFixture();
  const value = commands.run('split', command => {
    data.value = 2;
    command.commit({ cueList: true });
    assert.equal(updates.length, 1);
    return 42;
  });
  assert.equal(value, 42);
  assert.equal(history.length, 1);
});

test('view updates use explicit scopes and preserve render, preview, save order', () => {
  const calls = [];
  const views = createViewUpdates({
    renderCues: options => calls.push(['cues', { ...options }]),
    updatePreview: () => calls.push(['update']),
    refreshPreview: () => calls.push(['refresh']),
    scheduleSave: () => calls.push(['save']),
  });
  const anchor = { id: 'cue' };
  views.invalidate({ cueList: true, waveform: 'full', preserveCueListScroll: false, cueListAnchor: anchor, preview: 'update', save: true });
  assert.deepEqual(calls, [['cues', { waveform: 'full', preserveCueListScroll: false, cueListAnchor: anchor }], ['update'], ['save']]);
  calls.length = 0;
  views.invalidate({ preview: 'refresh' });
  assert.deepEqual(calls, [['refresh']]);
});

function undoNoticeFixture() {
  const records = [{ id: 1 }, { id: 2 }];
  const project = {};
  const state = { top: records[0], version: 1, binding: 1, project, text: 'after', blocked: false, applied: [] };
  const gate = createScopedUndoNotice({
    top: () => state.top,
    revision: () => state.version,
    scope: () => state.project && [state.project, state.binding],
    fingerprint: () => state.text,
    blocked: () => state.blocked,
    apply(record) {
      state.applied.push(record);
      return true;
    },
  });
  return { records, state, gate };
}

test('toast undo is single-use, even if another invocation occurs during application', () => {
  const { records, state, gate } = undoNoticeFixture();
  const action = gate.issue(records[0]);
  let disabled = 0;
  action.subscribe(() => {
    disabled++;
    assert.equal(action.execute(), false);
  });
  assert.equal(action.execute(), true);
  assert.equal(action.execute(), false);
  assert.deepEqual(state.applied, [records[0]]);
  assert.equal(disabled, 1);
});

test('merge separator correction uses the same single-use scope without popping the merge entry', () => {
  const { records, state, gate } = undoNoticeFixture();
  let corrections = 0;
  const apply = (record) => {
    assert.equal(record, records[0]);
    corrections++;
    return true;
  };
  const stale = gate.issue(records[0], apply);
  state.binding++;
  assert.equal(stale.execute(), false);
  const action = gate.issue(records[0], apply);
  assert.equal(action.execute(), true);
  assert.equal(action.execute(), false);
  assert.equal(corrections, 1);
  assert.deepEqual(state.applied, []);
  assert.equal(state.top, records[0]);
});

test('a new command, project switch, unrecorded text edit, or active gesture prevents toast undo', () => {
  for (const change of [
    ({ records, state }) => { state.top = records[1]; state.version++; },
    ({ state }) => { state.version += 2; }, // Undo/Redo can expose the same record object.
    ({ state }) => { state.project = {}; },
    ({ state }) => { state.binding++; },
    ({ state }) => { state.project = null; },
    ({ state }) => { state.text = 'new unsaved text'; },
    ({ state }) => { state.blocked = true; },
  ]) {
    const fixture = undoNoticeFixture();
    const action = fixture.gate.issue(fixture.records[0]);
    change(fixture);
    assert.equal(action.execute(), false);
    assert.deepEqual(fixture.state.applied, []);
  }
});

test('an expired or evicted notice cannot undo or deactivate a newer notice', () => {
  const { records, state, gate } = undoNoticeFixture();
  const first = gate.issue(records[0]);
  let expired = false;
  first.subscribe(() => { expired = true; });
  state.text = 'out-of-band';
  gate.refresh(true);
  assert.equal(expired, true);
  state.text = 'after';
  state.top = records[1];
  state.version++;
  const second = gate.issue(records[1]);
  first.release();
  assert.equal(first.execute(), false);
  assert.equal(second.execute(), true);
  assert.deepEqual(state.applied, [records[1]]);
});

test('transaction notice is published with the actual history record after a real commit and refresh', () => {
  const { commands, data, history, notices } = commandFixture();
  assert.equal(commands.begin('no-op').commit({}, { text: 'unchanged', undo: true }), false);
  assert.equal(notices.length, 0);
  const transaction = commands.begin('clear two colors');
  data.value = 1;
  assert.equal(transaction.commit({ cueList: true }, { text: '2', undo: true }), true);
  assert.equal(transaction.commit({}, { text: 'repeat', undo: true }), false);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].record, history[0]);
  assert.equal(notices[0].afterRefresh, 1);
  assert.deepEqual(notices[0].notice, { text: '2', undo: true });
});

test('movement notice counts actually shifted IDs across tracks, not reordered or shortened cues', () => {
  const a = { id:'a', start:0, end:100 }, b = { id:'b', start:200, end:400 };
  const c = { id:'c', start:200, end:400, start_frame:6, end_frame:12 };
  const project = (main, secondary = []) => ({ tracks: [
    { id: 'primary', segments: main }, { id: 'secondary', segments: secondary },
  ] });
  const before = project([a, b], [c]);
  const after = project([{ ...b, start:220 }, { ...a, start:50, end:150 }], [
    { ...c, start:233, end:434, start_frame:7, end_frame:13 },
  ]);
  assert.equal(countShiftedCues(before, after, { frameMode:true }), 2);
  assert.equal(countShiftedCues(before, after), 1);
  const shadow = [c, { ...c, id:'d', start:500, end:700, start_frame:12, end_frame:17 }];
  const shifted = shadow.map(cue => ({ ...cue, start:cue.start+2, end:cue.end+2 }));
  assert.equal(countShiftedCues(project(shadow), project(shifted)), 2);
  assert.equal(countShiftedCues(project(shadow), project(shifted), { frameMode:true }), 0);
});
