import { editorMessage } from '../web/shared/editor-i18n.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createAgentSessionCore } from '../web/editor/ai/editor-agent-session-core.js';
import { planAiGap } from '../web/editor/ai/editor-ai-gap.js';
import { createEditorAiOperations } from '../web/editor/ai/editor-ai-operations.js';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';
import { runtimeProject } from './helpers/runtime-project.mjs';
import { createUtilsModule as createHistory } from '../web/shared/utils/history.js';

// Exercise the production controller while its UI and domain modules are being integrated.
const source = readFileSync(new URL('../web/editor/ai/editor-ai-batch.js', import.meta.url), 'utf8')
  .replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const|let)\b)/gm, '')
  .split('const controller = createAiBatchController')[0];
const { createAiBatchController, formatAiBatchNotice, isAiPanelBusy, isAiGestureBusy } = vm.runInNewContext(`(() => { ${source}\nreturn { createAiBatchController, formatAiBatchNotice, isAiPanelBusy, isAiGestureBusy }; })()`, { editorMessage });
const clone = value => JSON.parse(JSON.stringify(value));
const plain = value => clone(value);

function fixture() {
  const state = { project: { tracks: [{ id: 'main', role: 'main', segments: [
    { id: 'a', text: 'old', start: 0, end: 100 }, { id: 'b', text: 'other', start: 100, end: 200 },
  ] }], markers: [], gaps: [] }, editing: {}, panel: {} };
  const events = [], callbacks = [], done = [], notices = []; let ui, alive = true, authorized = true, historyId = 0;
  const find = ref => state.project.tracks.find(t => t.id === ref.track_id)?.segments.find(s => s.id === ref.segment_id);
  const captureCue = ref => { const cue = find(ref); return cue ? { ...ref, cue: clone(cue) } : null; };
  const deps = {
    state: () => state, captureCue, readCurrentCue: captureCue, planGap: planAiGap,
    gestureBusy: () => isAiGestureBusy(state, false),
    inspectOperation(op, old) {
      const current = find(op.target);
      if (!current || current.text !== old.cue.text || current.start !== old.cue.start) return { status: 'conflict', reason: 'text_changed' };
      return { status: op.action === 'add_gap' ? 'warning' : 'ok', reason: op.action === 'add_gap' ? 'missing_words' : '',
        before: old.cue.text, after: op.text || op.name || op.color || op.assetId || op.reason || '' };
    },
    applyOperation(op) {
      if (op.action === 'replace_text') find(op.target).text = op.text;
      else if (op.action === 'add_marker' || op.action === 'add_review') state.project.markers.push({ ...op, cueText: find(op.target).text });
      else if (op.action === 'add_gap') state.project.gaps.push(op);
      else if (op.action === 'set_color') find(op.target).color = op.color;
      else if (op.action === 'bind_sticker') find(op.target).sticker = op.assetId;
      if (op.name === 'throw') throw Error('failure');
      return true;
    },
    commands: () => ({ run(label, mutate, options) {
      assert.equal(options.aiBatch, true); const before = clone(state.project);
      if (options.guard && !options.guard()) throw Error('ai_panel_busy');
      try { mutate(); if (JSON.stringify(before) !== JSON.stringify(state.project)) callbacks.forEach(fn => fn({ id: ++historyId, state: 'applied' })); }
      catch (error) { state.project = before; throw error; }
    } }),
    history: () => history,
    showReview(config) { ui = config; return true; }, closeReview(id) { events.push(['close', id]); },
    notify(counts) { notices.push(plain(counts)); },
  };
  const history = { onAiBatchHistory(fn) { callbacks.push(fn); return () => {}; } };
  const controller = createAiBatchController(deps);
  const op = (id, action, fields = {}, target = 'a') => ({ id, action, target: { track_id: 'main', segment_id: target }, ...fields });
  function submit(ops, options = {}) {
    return controller.submitAiBatch({ batchId: options.batchId || 'batch1', source: 'external', operations: ops,
      capture: captureCue, current: () => alive, allowed: () => authorized, done: value => done.push(plain(value)),
      review: options.review ?? false, guard: options.guard });
  }
  return { ...controller, submit, state, op, done, events, notices, deps, get ui() { return ui; },
    expire() { alive = false; }, revoke() { authorized = false; },
    emit(state) { callbacks.forEach(fn => fn({ id: historyId, state })); } };
}

test('review keeps partial commits across discard, expiry, rollback and undo', () => {
  for (const outcome of ['cancel', 'expired', 'rollback', 'commit']) {
    const f = fixture();
    const ops = [f.op('x', 'replace_text', { text: 'one' }), f.op('y', 'add_marker', { name: outcome === 'rollback' ? 'throw' : 'new' }, 'b')];
    assert.equal(f.submit(ops, { review: true }).status, 'pending');
    assert.equal(f.ui.apply(f.ui.rows.slice(0, 1), { keepRemaining: true }).remaining, 1);
    assert.equal(f.done.length, 0);
    assert.equal(f.ui.refresh(f.ui.rows)[0].id, 'y');
    if (outcome === 'expired') { f.expire(); f.ui.refresh(f.ui.rows); }
    else if (outcome === 'cancel') f.ui.cancel();
    else f.ui.apply(f.ui.rows.slice(1));
    assert.equal(f.done.length, 1);
    assert.equal(f.done[0].status, 'applied');
    assert.deepEqual(f.done[0].results.map(item => item.status), ['applied', outcome === 'commit' ? 'applied' : 'skipped']);
    assert.equal(f.state.project.tracks[0].segments[0].text, 'one');
    assert.equal(f.getAiRecords()[0].results[0].detail.after, 'one');
    if (outcome === 'commit') {
      f.emit('undone');
      assert.deepEqual(plain(f.getAiRecords()[0].results.map(item => item.status)), ['applied', 'undone']);
      assert.equal(f.submit(ops).results[1].status, 'applied');
    }
  }
});

test('direct apply, replay and history receipts', () => {
  const f = fixture(), ops = [f.op('x', 'replace_text', { text: 'new' })];
  assert.equal(f.submit(ops).status, 'applied');
  assert.equal(f.state.project.tracks[0].segments[0].text, 'new');
  assert.equal(f.submit(ops).status, 'applied'); assert.equal(f.done.length, 1);
  f.emit('undone'); assert.equal(f.getAiRecords()[0].status, 'undone');
  assert.equal(f.done.length, 1); assert.equal(f.done[0].results[0].status, 'applied');
  f.emit('redone'); assert.equal(f.getAiRecords()[0].results[0].status, 'redone');
});

test('batch rechecks use live cue reads without rebuilding project snapshots', () => {
  const f = fixture(); let fullCaptures = 0, liveReads = 0;
  const live = f.deps.readCurrentCue;
  f.deps.captureCue = ref => { fullCaptures++; return live(ref); };
  f.deps.readCurrentCue = ref => { liveReads++; return live(ref); };
  const operations = Array.from({ length: 20 }, (_, i) => {
    const id = `s${i}`; f.state.project.tracks[0].segments.push({ id, text: 'old', start: i * 100, end: i * 100 + 50 });
    return f.op(`op${i}`, 'replace_text', { text: 'new' }, id);
  });
  const receipt = f.submit(operations);
  assert.equal(receipt.status, 'applied');
  assert.equal(fullCaptures, 0); assert.equal(liveReads, 60);
});

test('external result retains the execution receipt after local undo and redo', async () => {
  const f = fixture(); let id = 0;
  const session = createAgentSessionCore({ permissions: ['replace_text'], scope: 'tracks', refs: [],
    includeSecondary: false, current: () => true, notify() {}, changed() {} }, {
    project: () => f.state.project, selection: () => [], randomId: () => `id_${++id}`,
    captureCue: f.deps.captureCue, describeCue: capture => ({ ...capture.cue, words: [] }),
    aiReviewEnabled: () => false, submitAiBatch: f.submitAiBatch, cancelAiBatch: f.cancelAiBatch,
  });
  const send = (command, payload) => session.handle({ command, payload, requestId: `req_${++id}`, secondaryTrackId: null });
  const context = await send('editor.context', {});
  const proposed = await send('editor.propose', { snapshotId: context.snapshotId,
    operations: [f.op('x', 'replace_text', { text: 'new' })] });
  assert.equal(proposed.status, 'applied');
  f.emit('undone');
  assert.equal(f.getAiRecords()[0].status, 'undone');
  assert.equal((await send('editor.result', { batchId: proposed.batchId })).results[0].status, 'applied');
  f.emit('redone');
  assert.equal(f.getAiRecords()[0].status, 'redone');
  assert.equal((await send('editor.result', { batchId: proposed.batchId })).results[0].status, 'applied');
});

test('review refuses overlap, rechecks changed targets, and applies independent rows', () => {
  const f = fixture(), ops = [f.op('a1', 'replace_text', { text: 'a-new' }), f.op('b1', 'replace_text', { text: 'b-new' }, 'b')];
  assert.equal(f.submit(ops, { review: true }).status, 'pending');
  assert.equal(f.submit(ops, { review: true, batchId: 'batch2' }).status, 'busy');
  f.state.project.tracks[0].segments[0].text = 'user edit';
  assert.equal(f.ui.apply(f.ui.rows), true);
  assert.equal(f.state.project.tracks[0].segments[0].text, 'user edit');
  assert.equal(f.state.project.tracks[0].segments[1].text, 'b-new');
  assert.deepEqual(f.done[0].results.map(r => r.status), ['skipped', 'applied']);
  assert.equal(f.done[0].results[0].reason, 'target_changed');
  assert.deepEqual(f.notices[0], { applied: 1, skipped: 1 });
});

test('batch notices explain partial success and whole-batch undo in both languages', () => {
  const zh = formatAiBatchNotice({ applied: 2, skipped: 1 }, 'zh-CN');
  const en = formatAiBatchNotice({ applied: 2, skipped: 1 }, 'en');
  assert.match(zh, /已应用 2 条，跳过 1 条/);
  assert.match(zh, /操作记录/); assert.match(zh, /Ctrl\/Cmd\+Z.*整批/);
  assert.match(en, /Applied 2, skipped 1/);
  assert.match(en, /AI activity/); assert.match(en, /Ctrl\/Cmd\+Z.*entire batch/);
  assert.doesNotMatch(formatAiBatchNotice({ applied: 0, skipped: 1 }, 'en'), /Ctrl\/Cmd\+Z/);
  assert.doesNotMatch(formatAiBatchNotice({ applied: 1, skipped: 0 }, 'en'), /AI activity/);
});

test('drafts, revoked permission and expiry cannot write', () => {
  for (const kind of ['draft', 'revoked', 'expired']) {
    const f = fixture(); f.submit([f.op('x', 'replace_text', { text: 'new' })], { review: true });
    if (kind === 'draft') f.state.editing.editingState = { idx: 0 };
    if (kind === 'revoked') f.revoke();
    if (kind === 'expired') f.expire();
    f.ui.apply(f.ui.rows);
    assert.equal(f.state.project.tracks[0].segments[0].text, 'old');
    assert.equal(f.done.length, 1); assert.notEqual(f.done[0].status, 'applied');
  }
});

test('an unrelated inline draft blocks batches that would write and allows retry', () => {
  for (const kind of ['editingState', 'extensionEditingState']) {
    const f = fixture(); f.state.editing[kind] = kind === 'editingState' ? { idx: 0 } : { trackId: 'main', index: 0 };
    const ops = [f.op('b', 'replace_text', { text: 'new' }, 'b')];
    assert.equal(f.submit(ops).status, 'busy'); assert.equal(f.done.length, 0);
    f.state.editing[kind] = null; assert.equal(f.submit(ops).status, 'applied');
  }
});

test('mixed target draft plus independent change remains retryable', () => {
  const f = fixture(); f.state.editing.editingState = { idx: 0 };
  const ops = [f.op('a', 'replace_text', { text: 'new' }), f.op('b', 'add_marker', { name: 'mark' }, 'b')];
  assert.equal(f.submit(ops).status, 'busy'); assert.equal(f.state.project.markers.length, 0); assert.equal(f.done.length, 0);
  f.state.editing.editingState = null; assert.equal(f.submit(ops).status, 'applied');
});

test('batch guard runs once per phase and expiry cancels pending review', () => {
  const f = fixture(); let calls = 0, valid = true;
  f.submit([f.op('x', 'replace_text', { text: 'new' })], { review: true, guard: () => { calls++; return valid; } });
  assert.equal(calls, 1); f.ui.refresh(f.ui.rows); assert.equal(calls, 2);
  valid = false; assert.equal(f.ui.apply(f.ui.rows), true); assert.equal(calls, 3);
  assert.equal(f.done[0].status, 'cancelled'); assert.equal(f.state.project.tracks[0].segments[0].text, 'old');
  const g = fixture(); calls = 0;
  assert.equal(g.submit([g.op('x', 'replace_text', { text: 'new' })], { guard: () => { calls++; return true; } }).status, 'applied');
  assert.equal(calls, 3);
  const h = fixture(); calls = 0;
  assert.equal(h.submit([h.op('x', 'replace_text', { text: 'new' })], { guard: () => ++calls < 3 }).status, 'cancelled');
  assert.equal(h.state.project.tracks[0].segments[0].text, 'old');
});

test('guard expiry on refresh closes and settles the pending review', () => {
  const f = fixture(); let valid = true;
  f.submit([f.op('x', 'replace_text', { text: 'new' })], { review: true, guard: () => valid });
  valid = false; assert.equal(f.ui.refresh(f.ui.rows).length, 0);
  assert.equal(f.done[0].status, 'cancelled'); assert.deepEqual(f.events[0], ['close', 'batch1']);
  assert.equal(f.getAiRecords()[0].status, 'cancelled');
});

test('review is applied before same-cue replacement regardless of input order', () => {
  for (const reversed of [false, true]) {
    const f = fixture(); const edit = f.op('edit', 'replace_text', { text: 'new' });
    const review = f.op('review', 'add_review', { reason: 'check' });
    const ops = reversed ? [review, edit] : [edit, review];
    const result = f.submit(ops);
    assert.deepEqual([...result.results].map(r => r.id), ops.map(op => op.id));
    assert.deepEqual([...result.results].map(r => r.status), ['applied', 'applied']);
    assert.equal(f.state.project.markers[0].cueText, 'old');
    assert.equal(f.state.project.tracks[0].segments[0].text, 'new');
  }
});

test('panel draft makes direct batch retryable without consuming it', () => {
  const f = fixture(); let busy = true; f.deps.panelBusy = () => busy;
  const ops = [f.op('x', 'replace_text', { text: 'new' })];
  assert.equal(f.submit(ops).status, 'busy'); assert.equal(f.done.length, 0);
  busy = false; assert.equal(f.submit(ops).status, 'applied');
});

test('word drag blocks direct and pending application until cancelled or committed', () => {
  const f = fixture(); f.state.runtime = { waveformEditor: { wordDrag: {} } };
  const ops = [f.op('x', 'replace_text', { text: 'new' }, 'b')];
  assert.equal(f.submit(ops).status, 'busy'); assert.equal(f.done.length, 0);
  f.state.runtime.waveformEditor.wordDrag = null;
  assert.equal(f.submit(ops, { review: true }).status, 'pending');
  f.state.runtime.waveformEditor.wordDrag = {};
  assert.equal(f.ui.apply(f.ui.rows), false); assert.equal(f.done.length, 0);
  f.state.runtime.waveformEditor.wordDrag = null;
  assert.equal(f.ui.apply(f.ui.rows), true); assert.equal(f.done[0].status, 'applied');
});

test('production gesture predicate includes waveform and ASS gestures', () => {
  for (const key of ['wordDrag', 'drag', 'createCueDrag', 'markerDrag', 'markerCreateDrag', 'gapBoundaryDrag', 'gapMoveDrag', 'gapRangeDrag']) {
    const state = { runtime: { waveformEditor: { [key]: {} } } };
    assert.equal(isAiGestureBusy(state, false), true, key);
    state.runtime.waveformEditor[key] = null;
    assert.equal(isAiGestureBusy(state, false), false, key);
  }
  assert.equal(isAiGestureBusy({}, true), true);
});

test('overlapping gesture commit still produces a conflict on retry', () => {
  const f = fixture(); const ref = { track_id: 'main', segment_id: 'b' };
  const original = f.deps.captureCue(ref); const done = [];
  const args = { batchId: 'gesture', source: 'external', operations: [f.op('x', 'replace_text', { text: 'new' }, 'b')],
    capture: () => original, allowed: () => true, current: () => true, done: result => done.push(result), review: false };
  f.state.runtime = { waveformEditor: { wordDrag: {} } };
  assert.equal(f.submitAiBatch(args).status, 'busy');
  f.state.project.tracks[0].segments[1].start += 5;
  f.state.runtime.waveformEditor.wordDrag = null;
  const result = f.submitAiBatch(args); assert.equal(result.status, 'skipped');
  assert.equal(result.results[0].reason, 'target_changed'); assert.equal(done.length, 1);
});

test('time inputs and unfinished panel history block globally', () => {
  const start = {}, duration = {}, dom = { cuePanelStart: start, cuePanelDuration: duration };
  assert.equal(isAiPanelBusy({ panel: {} }, dom, start), true);
  assert.equal(isAiPanelBusy({ panel: {} }, dom, duration), true);
  assert.equal(isAiPanelBusy({ panel: { cuePanelUndoRecord: {} } }, dom, null), true);
  assert.equal(isAiPanelBusy({ panel: {} }, dom, {}), false);
});

test('focused marker editor fields block direct batches without consuming the snapshot', () => {
  for (const tag of ['INPUT', 'TEXTAREA']) {
    const f = fixture(), control = { tagName: tag, value: '未提交', selectionStart: 1, selectionEnd: 3,
      matches: selector => selector === 'input, textarea', closest: selector => selector === '.markers-item-editor' ? {} : null };
    let active = control; f.deps.panelBusy = () => isAiPanelBusy(f.state, {}, active);
    const ops = [f.op('x', 'replace_text', { text: 'new' }, 'b')];
    assert.equal(f.submit(ops).status, 'busy'); assert.equal(f.done.length, 0);
    assert.equal(control.value, '未提交'); assert.deepEqual([control.selectionStart, control.selectionEnd], [1, 3]);
    active = null; assert.equal(f.submit(ops).status, 'applied');
  }
});

test('marker editor focus after review retains pending; non-editor search does not block', () => {
  const f = fixture(); let active = null;
  f.deps.panelBusy = () => isAiPanelBusy(f.state, {}, active);
  f.submit([f.op('x', 'replace_text', { text: 'new' }, 'b')], { review: true });
  active = { matches: () => true, closest: () => ({}) };
  assert.equal(f.ui.apply(f.ui.rows), false); assert.equal(f.done.length, 0);
  active = { matches: () => true, closest: () => null };
  assert.equal(f.ui.apply(f.ui.rows), true); assert.equal(f.done[0].status, 'applied');
});

test('focused non-input elements in a marker editor do not block', () => {
  const button = { matches: () => false, closest: () => ({}) };
  assert.equal(isAiPanelBusy({ panel: {} }, {}, button), false);
});

test('marker focus acquired by a before-begin listener blocks and remains retryable', () => {
  const f = fixture(); let active = null;
  f.deps.panelBusy = () => isAiPanelBusy(f.state, {}, active);
  const original = f.deps.commands;
  f.deps.commands = () => ({ run(label, mutate, options) {
    active = { matches: () => true, closest: () => ({}) };
    return original().run(label, mutate, options);
  } });
  const ops = [f.op('x', 'replace_text', { text: 'new' }, 'b')];
  assert.equal(f.submit(ops).status, 'busy'); assert.equal(f.done.length, 0);
  f.deps.commands = original; active = null;
  assert.equal(f.submit(ops).status, 'applied');
});

for (const field of ['name', 'note']) for (const action of ['replace_text', 'add_marker']) {
  test(`marker ${field} and AI ${action} have separate undo and redo`, () => {
    const f = fixture(); f.state.project.markers = [{ id: 'm', name: 'old', note: 'old' }];
    const commandSource = readFileSync(new URL('../web/editor/state/editor-commands.js', import.meta.url), 'utf8')
      .replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const|let)\b)/gm, '');
    const createCommands = vm.runInNewContext(`(() => { ${commandSource}\nreturn createEditorCommands; })()`);
    const history = createHistory({ cloneJsonValue: clone }).createHistoryStack();
    const snap = label => ({ label, project: clone(f.state.project) });
    const restore = value => { f.state.project = clone(value.project); };
    const commands = createCommands({ capture: snap, hasChanges: before => JSON.stringify(before.project) !== JSON.stringify(f.state.project),
      publish: before => history.push(before), restore: before => restore(before), refresh() {} });
    f.deps.commands = () => commands;
    let active = { matches: () => true, closest: () => ({}) };
    f.deps.panelBusy = () => isAiPanelBusy(f.state, {}, active);
    const operation = action === 'replace_text' ? f.op('x', action, { text: 'new' }, 'b') : f.op('x', action, { name: 'added' }, 'b');
    assert.equal(f.submit([operation]).status, 'busy');
    commands.run('manual', () => { f.state.project.markers[0][field] = 'manual'; }); active = null;
    assert.equal(f.submit([operation]).status, 'applied'); assert.equal(history.undoLength(), 2);
    const undo = () => restore(history.popUndo(snap('redo'))), redo = () => restore(history.popRedo(snap('undo')));
    undo(); assert.equal(f.state.project.markers[0][field], 'manual');
    assert.equal(f.state.project.tracks[0].segments[1].text, 'other'); assert.equal(f.state.project.markers.length, 1);
    undo(); assert.equal(f.state.project.markers[0][field], 'old');
    redo(); assert.equal(f.state.project.markers[0][field], 'manual');
    redo(); assert.equal(action === 'replace_text' ? f.state.project.tracks[0].segments[1].text : f.state.project.markers.length,
      action === 'replace_text' ? 'new' : 2);
  });
}

test('panel draft arising during review keeps batch pending for retry', () => {
  const f = fixture(); let busy = false; f.deps.panelBusy = () => busy;
  f.submit([f.op('x', 'replace_text', { text: 'new' })], { review: true });
  busy = true; assert.equal(f.ui.apply(f.ui.rows), false); assert.equal(f.done.length, 0);
  assert.equal(f.getAiRecords()[0].status, 'pending');
  busy = false; assert.equal(f.ui.apply(f.ui.rows), true); assert.equal(f.done[0].status, 'applied');
});

test('draft conflict retains suggestion but preserves a deliberately empty edit', () => {
  const f = fixture();
  f.submit([f.op('x', 'replace_text', { text: 'new' })], { review: true });
  f.state.editing.editingState = { idx: 0 };
  const conflicted = f.ui.refresh(f.ui.rows);
  assert.equal(conflicted[0].after, 'new');
  f.state.editing.editingState = null;
  assert.equal(f.ui.refresh(conflicted)[0].after, 'new');
  assert.equal(f.ui.refresh([{ ...conflicted[0], after: '' }])[0].after, '');
});

test('authorized concurrent text conflict retains snapshot and proposal until reselected', () => {
  const f = fixture(); const original = f.deps.captureCue({ track_id: 'main', segment_id: 'a' });
  f.state.project.tracks[0].segments[0].text = 'human';
  const result = f.submitAiBatch({ batchId: 'race', source: 'external', operations: [f.op('x', 'replace_text', { text: 'proposal' })],
    capture: () => original, allowed: () => true, current: () => true, done: r => f.done.push(plain(r)), review: true });
  assert.equal(result.status, 'pending'); assert.equal(f.ui.rows[0].reason, 'target_changed');
  assert.equal(f.ui.rows[0].before, 'old'); assert.equal(f.ui.rows[0].after, 'proposal');
  assert.equal(f.ui.rows[0].checked, false);
  const empty = f.ui.refresh([{ ...f.ui.rows[0], after: '' }]); assert.equal(empty[0].after, '');
  f.state.project.tracks[0].segments[0].text = 'old';
  const restored = f.ui.refresh(f.ui.rows); assert.equal(restored[0].after, 'proposal');
  assert.equal(restored[0].status, 'ok'); assert.equal(restored[0].checked, false);
  assert.equal(f.ui.apply([{ ...restored[0], checked: true }]), true);
  assert.equal(f.state.project.tracks[0].segments[0].text, 'proposal');
});

test('revoked access hides snapshot and candidate on refresh', () => {
  const f = fixture(); f.submit([f.op('x', 'replace_text', { text: 'proposal' })], { review: true });
  f.revoke(); const row = f.ui.refresh(f.ui.rows)[0];
  assert.equal(row.reason, 'not_authorized'); assert.equal(row.before, ''); assert.equal(row.after, '');
  assert.equal(row.start, null); assert.equal(row.trackRole, undefined);
});

test('review reason accepts 300 UTF-16 units and rejects 301', () => {
  const f = fixture();
  assert.equal(f.submit([f.op('x', 'add_review', { reason: 'x'.repeat(301) })]).status, 'rejected');
  assert.equal(f.submit([f.op('x', 'add_review', { reason: 'x'.repeat(300) })]).status, 'applied');
});

test('an expired submission remains cancelled on retry', () => {
  const f = fixture(); f.expire();
  const ops = [f.op('x', 'replace_text', { text: 'new' })];
  assert.equal(f.submit(ops).status, 'cancelled');
  assert.equal(f.submit(ops).status, 'cancelled');
  assert.equal(f.done.length, 1);
  assert.equal(f.state.project.tracks[0].segments[0].text, 'old');
});

test('gap requires review and confirmation, with text dependency prevented', () => {
  const f = fixture(), ops = [f.op('x', 'replace_text', { text: 'new' }), f.op('g', 'add_gap', { text: 'old' })];
  assert.equal(f.submit(ops).status, 'pending'); assert.equal(f.ui.rows[1].checked, false);
  assert.equal(f.ui.apply(f.ui.rows), true);
  assert.equal(f.state.project.gaps.length, 0); assert.equal(f.done[0].results[1].reason, 'text_gap_dependency');
  const g = fixture();
  Object.assign(g.state.project.tracks[0].segments[0], { text: '甲乙丙', start: 2000, end: 3500, items: [
    { text: '甲', start: 2000, end: 2500 }, { text: '乙', start: 2500, end: 3000 }, { text: '丙', start: 3000, end: 3500 },
  ] });
  g.submit([g.op('g', 'add_gap', { wordIds: ['w1'] })]);
  assert.equal(g.ui.apply(g.ui.rows), false); assert.equal(g.done.length, 0);
  assert.equal(g.ui.apply(g.ui.rows, { gapConfirmed: false }), false);
  assert.equal(g.ui.apply(g.ui.rows, { gapConfirmed: true }), true); assert.equal(g.state.project.gaps.length, 1);
  assert.equal(g.getAiRecords()[0].results[0].action, 'add_gap');
  assert.equal(g.getAiRecords()[0].results[0].detail.start, 2500);
  assert.equal(g.getAiRecords()[0].results[0].detail.end, 3000);
  assert.equal(Object.hasOwn(g.done[0].results[0], 'action'), false);
});

test('gap record reports the actual selected word interval without exposing it in receipts', () => {
  for (const fields of [{ text: '乙' }, { wordIds: ['w1'] }]) {
    const f = fixture(); const cue = f.state.project.tracks[0].segments[0];
    Object.assign(cue, { text: '甲乙丙', start: 2000, end: 3500, items: [
      { text: '甲', start: 2000, end: 2500 }, { text: '乙', start: 2500, end: 3000 }, { text: '丙', start: 3000, end: 3500 },
    ] });
    f.submit([f.op('g', 'add_gap', fields)]); f.ui.apply(f.ui.rows, { gapConfirmed: true });
    const detail = f.getAiRecords()[0].results[0].detail;
    assert.equal(detail.start, 2500); assert.equal(detail.end, 3000);
    assert.equal(detail.before, '甲乙丙'); assert.equal(detail.after, '乙');
    assert.equal(Object.hasOwn(f.done[0].results[0], 'detail'), false);
    f.emit('undone'); assert.deepEqual(plain(f.getAiRecords()[0].results[0].detail), plain(detail));
    f.emit('redone'); assert.deepEqual(plain(f.getAiRecords()[0].results[0].detail), plain(detail));
  }
});

test('gap word IDs disambiguate repeated words', () => {
  const f = fixture(); const cue = f.state.project.tracks[0].segments[0];
  Object.assign(cue, { text: '甲甲', start: 2000, end: 3000, items: [
    { text: '甲', start: 2000, end: 2500 }, { text: '甲', start: 2500, end: 3000 },
  ] });
  f.submit([f.op('g', 'add_gap', { wordIds: ['w1'] })]); f.ui.apply(f.ui.rows, { gapConfirmed: true });
  assert.equal(f.getAiRecords()[0].results[0].detail.start, 2500);
  assert.equal(f.getAiRecords()[0].results[0].detail.end, 3000);
});

test('defensive display fallback when an injected stub falsely applies an invalid gap', () => {
  const g = fixture(); g.submit([g.op('g', 'add_gap', { wordIds: ['w1'] })]); g.ui.apply(g.ui.rows, { gapConfirmed: true });
  assert.equal(g.getAiRecords()[0].results[0].detail.start, null);
  assert.equal(g.getAiRecords()[0].results[0].detail.end, null);
});

test('real operations reject forcibly selected untimed gap without project or history changes', () => {
  const f = fixture(); f.state.project = runtimeProject([{ id: 'a', text: '甲乙丙', start: 2000, end: 3500 }]);
  const ops = createEditorAiOperations(() => f.state, () => initRealEditorUtils(), () => ({}));
  f.deps.readCurrentCue = ops.readCurrentCue; f.deps.inspectOperation = ops.inspectOperation; f.deps.applyOperation = ops.applyOperation;
  const commandSource = readFileSync(new URL('../web/editor/state/editor-commands.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export (?=(?:function|const|let)\b)/gm, '');
  const createCommands = vm.runInNewContext(`(() => { ${commandSource}\nreturn createEditorCommands; })()`);
  let published = 0;
  const commands = createCommands({ capture: () => clone(f.state.project),
    hasChanges: snapshot => JSON.stringify(snapshot) !== JSON.stringify(f.state.project),
    publish: () => { published++; }, restore() {}, refresh() {} });
  f.deps.commands = () => commands;
  const op = f.op('g', 'add_gap', { wordIds: ['w1'] }); const captured = ops.captureCue(op.target);
  const before = clone(f.state.project);
  f.submitAiBatch({ batchId: 'untimed', source: 'external', operations: [op], capture: () => captured,
    current: () => true, allowed: () => true, done: result => f.done.push(plain(result)), review: true });
  assert.equal(f.ui.rows[0].status, 'warning'); assert.equal(f.ui.rows[0].checked, false);
  assert.equal(f.ui.apply([{ ...f.ui.rows[0], checked: true }], { gapConfirmed: true }), true);
  assert.equal(f.done[0].status, 'skipped'); assert.equal(f.done[0].results[0].status, 'skipped');
  assert.equal(f.done[0].results[0].reason, 'not_applied');
  assert.equal(Object.hasOwn(f.getAiRecords()[0].results[0], 'detail'), false);
  assert.deepEqual(clone(f.state.project), before); assert.equal(f.state.project.gap_remove, undefined);
  assert.equal((f.state.project.markers || []).length, 0); assert.equal(published, 0);
});

test('real gap operation records the range actually applied to project provenance', () => {
  const f = fixture();
  f.state.project = runtimeProject([{ id: 'a', text: '甲乙丙', start: 2000, end: 3500, items: [
    { text: '甲', start: 2000, end: 2500 }, { text: '乙', start: 2500, end: 3000 }, { text: '丙', start: 3000, end: 3500 },
  ] }]);
  const ops = createEditorAiOperations(() => f.state, () => initRealEditorUtils(), () => ({}));
  f.deps.readCurrentCue = ops.readCurrentCue; f.deps.inspectOperation = ops.inspectOperation; f.deps.applyOperation = ops.applyOperation;
  const op = f.op('g', 'add_gap', { wordIds: ['w1'] }); const captured = ops.captureCue(op.target);
  f.submitAiBatch({ batchId: 'gap-real', source: 'external', operations: [op], capture: () => captured,
    current: () => true, allowed: () => true, done() {}, review: true });
  f.ui.apply(f.ui.rows, { gapConfirmed: true });
  const range = f.state.project.gap_remove.provenance.sources.ai_cleanup[0];
  const detail = f.getAiRecords()[0].results[0].detail;
  assert.deepEqual([detail.start, detail.end, detail.after], [range.start, range.end, range.cleanup_scope.text]);
  assert.deepEqual([range.start, range.end], [2500, 3000]);
});

test('cancel and clear invalidate pending callbacks', () => {
  const f = fixture(); f.submit([f.op('x', 'replace_text', { text: 'new' })], { review: true });
  const old = f.ui; assert.equal(f.cancelAiBatch('batch1'), true); old.apply(old.rows);
  assert.equal(f.done[0].status, 'cancelled'); assert.equal(f.done.length, 1);
  assert.equal(f.state.project.tracks[0].segments[0].text, 'old');
  f.clearAiRecords(); assert.equal(f.getAiRecords().length, 0);
});

test('records are bounded, expose actions locally and detach returned results', () => {
  const f = fixture();
  for (let i = 0; i < 205; i++) f.submit([f.op('x', 'add_marker', { name: `mark ${i}` })], { batchId: `batch${i}` });
  const records = f.getAiRecords();
  assert.equal(records.length, 200); assert.equal(records[0].batchId, 'batch204');
  assert.equal(records[0].results[0].action, 'add_marker');
  records[0].results[0].status = 'tampered';
  assert.equal(f.getAiRecords()[0].results[0].status, 'applied');
  const count = f.state.project.markers.length;
  const replay = f.submit([f.op('x', 'add_marker', { name: 'mark 0' })], { batchId: 'batch0' });
  assert.equal(replay.status, 'rejected'); assert.equal(replay.results[0].reason, 'replay_expired');
  assert.equal(f.state.project.markers.length, count);
});

test('editing a review row cannot change its target or action', () => {
  const f = fixture(); f.submit([f.op('x', 'replace_text', { text: 'new' })], { review: true });
  const forged = { ...f.ui.rows[0], after: 'reviewed', op: f.op('x', 'add_marker', { name: 'injected' }, 'b') };
  assert.equal(f.ui.apply([forged]), true);
  assert.equal(f.state.project.tracks[0].segments[0].text, 'reviewed');
  assert.equal(f.state.project.tracks[0].segments[1].text, 'other');
  assert.equal(f.state.project.markers.length, 0);
  const result = f.getAiRecords()[0].results[0];
  assert.equal(result.detail.before, 'old'); assert.equal(result.detail.after, 'reviewed');
  assert.equal(result.detail.start, 0); assert.equal(result.detail.segmentId, 'a');
  assert.equal(Object.hasOwn(f.done[0].results[0], 'detail'), false);
  f.emit('undone'); assert.equal(f.getAiRecords()[0].results[0].detail.after, 'reviewed');
  f.emit('redone'); assert.equal(f.getAiRecords()[0].results[0].status, 'redone');
  f.clearAiRecords(); assert.equal(f.getAiRecords().length, 0);
});

test('unauthorized operations do not read or record cue content', () => {
  const f = fixture(); let reads = 0;
  const result = f.submitAiBatch({ batchId: 'denied', source: 'external', operations: [f.op('x', 'replace_text', { text: 'new' })],
    capture: () => { reads++; throw Error('unexpected read'); }, allowed: () => false, current: () => true, done() {}, review: false });
  assert.equal(reads, 0); assert.equal(result.results[0].status, 'skipped');
  assert.equal(Object.hasOwn(f.getAiRecords()[0].results[0], 'detail'), false);
});

test('record snippets are bounded and redact paths and obvious credentials', () => {
  const f = fixture(); f.state.project.tracks[0].segments[0].text = 'C:\\private\\file token=secret';
  f.submit([f.op('x', 'replace_text', { text: 'https://example.test/private ' + 'z'.repeat(300) })]);
  const detail = f.getAiRecords()[0].results[0].detail;
  assert.ok(detail.before.length <= 120 && detail.after.length <= 120);
  assert.doesNotMatch(`${detail.before} ${detail.after}`, /private|secret|https:/);
});

test('invalid wire fields rejected, duplicate targets skipped and exceptions roll back', () => {
  const f = fixture();
  assert.equal(f.submit([{ ...f.op('x', 'add_marker', { name: 'name' }), start: 1 }]).status, 'rejected');
  const result = f.submit([f.op('x', 'add_marker', { name: 'a' }), f.op('y', 'add_marker', { name: 'b' })]);
  assert.equal(result.results[0].status, 'applied'); assert.equal(result.results[1].reason, 'duplicate_operation');
  const g = fixture();
  const fail = g.submit([g.op('x', 'add_marker', { name: 'first' }), g.op('y', 'add_marker', { name: 'throw' }, 'b')]);
  assert.equal(fail.status, 'rejected'); assert.equal(g.state.project.markers.length, 0);
  assert.equal(fail.results[0].reason, 'batch_failed');
});
