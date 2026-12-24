import test from 'node:test';
import assert from 'node:assert/strict';
import { createAgentSessionCore } from '../web/editor/ai/editor-agent-session-core.js';
import { createUtilsModule, cueIdentity } from '../web/shared/utils/history.js';
import { createAiBatchController } from '../web/editor/ai/editor-ai-batch.js';
import { createAgentPins } from '../web/editor/ai/editor-agent-session.js';
import { createEditorAiOperations } from '../web/editor/ai/editor-ai-operations.js';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';

const a = { track_id: 'main', segment_id: 'a' };
const b = { track_id: 'main', segment_id: 'b' };
const fr = { track_id: 'fr', segment_id: 'f' };
const op = (id, target = a, action = 'replace_text') => ({ id, action, target, text: 'replacement' });

test('unrelated oversized overlay does not block fixed scope or targeted tasks', async () => {
  for (const scope of ['selection', 'tracks']) for (const length of [80, 81]) {
    const f = fixture({ scope, refs: [a], pinAtStart: true });
    const trackId = '😀'.repeat(length);
    const overlayRef = { track_id: trackId, segment_id: 'aux' };
    f.project.tracks.push({ id: trackId, role: 'overlay', segments: [{ id: 'aux', start: 0, end: 10, text: 'private' }] });
    const old = await f.session.handle({ command: 'editor.snapshot' });
    assert.ok(old.tracks.some(track => track.id === trackId));
    const context = await f.send('editor.context');
    if (scope === 'selection') {
      assert.equal(context.status, 'ready');
      if (length === 81) assert.ok(!JSON.stringify(context).includes(trackId));
    } else {
      assert.equal(length === 80 ? context.status : context.reason, length === 80 ? 'ready' : 'context_limit');
    }
    assert.equal((await f.session.enqueue('check', [a])).status, 'queued');
    const task = await f.send('editor.nextTask');
    assert.equal(task.status, 'task');
    assert.deepEqual(task.context.selection.refs, [a]);
    if (length === 81) assert.ok(!JSON.stringify(task).includes(trackId));
    f.session.cancelTask();
    if (length === 81) {
      assert.equal((await f.session.enqueue('check', [a, overlayRef])).reason, 'context_limit');
      assert.equal((await f.send('editor.nextTask')).status, 'idle');
    } else if (scope === 'tracks') {
      assert.equal((await f.session.enqueue('check', [a, overlayRef])).status, 'queued');
      assert.deepEqual((await f.send('editor.nextTask')).context.selection.refs, [a, overlayRef]);
    }
  }
});

test('selected oversized overlay is rejected without a partial projection', async () => {
  const trackId = '😀'.repeat(81), ref = { track_id: trackId, segment_id: 'aux' };
  const overlay = { id: trackId, role: 'overlay', segments: [{ id: 'aux', start: 0, end: 10, text: 'private' }] };
  const f = fixture({ scope: 'selection', refs: [a, ref], initialOverlay: overlay, pinAtStart: true });
  const old = await f.session.handle({ command: 'editor.snapshot' });
  assert.deepEqual(old.selection.refs, [a, ref]);
  assert.equal((await f.send('editor.context')).reason, 'context_limit');
  assert.equal((await f.session.enqueue('check', [a, ref])).reason, 'context_limit');
  assert.equal((await f.send('editor.nextTask')).status, 'idle');
});

test('preselected legacy Unicode IDs remain pairable without partial new tasks', async () => {
  for (const scope of ['tracks', 'selection']) for (const length of [80, 81]) {
    const ref = { track_id: 'main', segment_id: '😀'.repeat(length) };
    const f = fixture({ scope, refs: [ref], initialCueId: ref.segment_id, pinAtStart: true });
    const old = await f.session.handle({ command: 'editor.snapshot' });
    assert.deepEqual(old.selection.refs, [ref]);
    const probe = await f.session.handle({ command: 'editor.probe' });
    assert.equal(probe.tracks[0].selectionCount, 1);
    const context = await f.send('editor.context');
    if (length === 80) {
      assert.equal(context.status, 'ready');
      assert.equal((await f.session.enqueue('check', [ref])).status, 'queued');
      assert.deepEqual((await f.send('editor.nextTask')).context.selection.refs, [ref]);
    } else {
      assert.equal(context.reason, 'context_limit');
      assert.equal((await f.session.enqueue('check', [ref])).reason, 'context_limit');
      assert.equal((await f.session.enqueue('check', [b, ref])).reason, 'context_limit');
      assert.equal((await f.session.enqueue('check', [{ track_id: 'main', segment_id: '😀'.repeat(161) }])).reason, 'invalid_request');
      assert.equal(f.session.task(), null);
      assert.equal((await f.send('editor.nextTask')).status, 'idle');
    }
  }
});

test('legacy snapshots support long Unicode IDs while new context rejects excess UTF-16', async () => {
  const f = fixture();
  for (const count of [80, 81]) {
    f.project.tracks[0].segments[0].id = '😀'.repeat(count);
    const legacy = await f.session.handle({ command: 'editor.snapshot' });
    assert.equal(legacy.tracks[0].segments[0].id, '😀'.repeat(count));
    const context = await f.send('editor.context');
    assert.equal(count === 80 ? context.status : context.reason, count === 80 ? 'ready' : 'context_limit');
  }
});

test('history transfers private identity only through trusted snapshots', () => {
  const utils = createUtilsModule({ cloneJsonValue: structuredClone });
  const cue = { id: 'a', text: 'A' }, project = { tracks: [{ id: 'main', segments: [cue] }] };
  const token = cueIdentity(cue), snapshot = utils.buildSegmentsHistorySnapshot(project);
  const record = utils.buildHistoryRecord('segments', 'test', snapshot);
  project.tracks[0].segments[0] = { id: 'a', text: 'B' };
  assert.notEqual(cueIdentity(project.tracks[0].segments[0]), token);
  const replaced = utils.buildSegmentsHistorySnapshot(project);
  utils.restoreSegmentsHistorySnapshot(project, record.segs);
  assert.equal(cueIdentity(project.tracks[0].segments[0]), token);
  utils.restoreSegmentsHistorySnapshot(project, replaced);
  assert.notEqual(cueIdentity(project.tracks[0].segments[0]), token);
});

test('mixed task requires exact secondary track before claiming', async () => {
  const f = fixture({ includeSecondary: true });
  await f.session.enqueue('check', [a, fr]);
  assert.equal((await f.send('editor.nextTask')).reason, 'secondary_mismatch');
  assert.equal((await f.send('editor.nextTask', {}, 'wrong', 'other')).reason, 'secondary_mismatch');
  const task = await f.send('editor.nextTask', {}, 'right', 'fr');
  assert.equal(task.status, 'task');
  assert.deepEqual(task.context.selection.refs, [a, fr]);
});

test('context limits and captured review setting', async () => {
  let review = true;
  const f = fixture({ permissions: ['replace_text'], deps: { aiReviewEnabled: () => review } });
  f.project.tracks[0].segments[0].text = 'x'.repeat(4001);
  await f.session.enqueue('check', [a]);
  assert.equal((await f.send('editor.nextTask')).reason, 'context_limit');
  f.session.cancelTask();
  f.project.tracks[0].segments[0].text = 'x'.repeat(4000);
  await f.session.enqueue('check', [a]);
  const task = await f.send('editor.nextTask');
  review = false;
  await f.send('editor.propose', { snapshotId: task.context.snapshotId, taskId: task.taskId, operations: [op('one')] });
  assert.equal(f.batches[0].review, true);
});

test('UTF-16 boundaries for cue and review reason', async () => {
  const f = fixture({ permissions: ['add_review'] });
  f.project.tracks[0].segments[0].text = '😀'.repeat(2000);
  assert.equal((await f.send('editor.context')).status, 'ready');
  f.project.tracks[0].segments[0].text += 'x';
  assert.equal((await f.send('editor.context')).reason, 'context_limit');
  f.project.tracks[0].segments[0].text = 'A';
  const context = await f.send('editor.context');
  const operation = { id: 'review', action: 'add_review', target: a, reason: '😀'.repeat(150) };
  assert.equal((await f.send('editor.propose', { snapshotId: context.snapshotId, operations: [{ ...operation, reason: operation.reason + 'x' }] })).reason, 'invalid_request');
  assert.equal((await f.send('editor.propose', { snapshotId: context.snapshotId, operations: [operation] })).status, 'pending');
});

test('sticker is limited to snapshot assets', async () => {
  let assets = [];
  const f = fixture({ permissions: ['bind_sticker'], deps: { listAssets: () => assets } });
  const context = await f.send('editor.context');
  assets = [{ id: 'later', name: 'later' }];
  const result = await f.send('editor.propose', { snapshotId: context.snapshotId,
    operations: [{ id: 'one', action: 'bind_sticker', target: a, assetId: 'later' }] });
  assert.equal(result.status, 'pending');
  assert.equal(f.pending.allowed({ id: 'one', action: 'bind_sticker', target: a, assetId: 'later' }), false);
});

test('failed asset verification never falls back to a stale library', async () => {
  const f = fixture({ permissions: ['bind_sticker'], deps: {
    prepareAssets: async () => [], listAssets: () => [{ id: 'stale', name: 'old' }],
  } });
  const context = await f.send('editor.context');
  assert.equal(context.status, 'ready');
  assert.deepEqual(context.assets, []);
  assert.equal(context.tracks[0].segments[0].text, 'A');
  f.deps.prepareAssets = async () => { throw new Error('failed'); };
  assert.deepEqual((await f.send('editor.context')).assets, []);
});
function fixture(options = {}) {
  let enabled = true, id = 0, captures = 0, notices = [], batches = [], pending = null, cancels = 0;
  const project = { tracks: [
    { id: 'main', role: 'main', segments: [{ id: 'a', start: 0, end: 10, text: 'A' }, { id: 'b', start: 10, end: 20, text: 'B' }] },
    { id: 'fr', role: 'secondary', segments: [{ id: 'f', start: 0, end: 10, text: 'F' }] },
  ] };
  if (options.initialOverlay) project.tracks.push(options.initialOverlay);
  if (options.initialCueId) project.tracks[0].segments[0].id = options.initialCueId;
  let selection = options.initialCueId ? [{ track_id: 'main', segment_id: options.initialCueId }] : [a, b];
  const deps = {
    project: () => project, selection: () => selection, randomId: () => `id_${++id}`,
    captureCue: ref => {
      captures++;
      const track = project.tracks.find(t => t.id === ref.track_id);
      const cue = track?.segments.find(c => c.id === ref.segment_id);
      return cue ? { track_id: ref.track_id, segment_id: ref.segment_id, cue: structuredClone(cue) } : null;
    },
    describeCue: capture => ({ ...capture.cue, words: [{ id: 'w', text: capture.cue.text }] }),
    prepareAssets: async () => {}, listAssets: () => [{ id: 'sticker', name: '素材' }],
    palette: () => [{ name: '黄色', value: '#ABC123' }], aiReviewEnabled: () => true,
    submitAiBatch: args => {
      batches.push(args);
      const results = args.operations.map(x => ({ id: x.id, status: args.allowed(x) ? 'pending' : 'skipped',
        ...(!args.allowed(x) ? { reason: 'not_authorized' } : {}) }));
      pending = args;
      return { status: 'pending', batchId: args.batchId, results };
    },
    cancelAiBatch: batchId => { cancels++; if (pending?.batchId === batchId) pending.done({ status: 'cancelled', batchId, results: [] }); },
    ...options.deps,
  };
  if (options.pinAtStart) {
    const pins = createAgentPins(() => project);
    const pinnedRefs = pins.pinAgentSelection(options.refs || []);
    deps.pinnedValid = pins.checker({ scope: options.scope || 'tracks', refs: options.refs || [], pinnedRefs });
  }
  const session = createAgentSessionCore({ permissions: options.permissions || [], scope: options.scope || 'tracks',
    refs: options.refs || [], includeSecondary: options.includeSecondary || false, current: () => enabled,
    notify: text => notices.push(text), changed: () => {}, ...options.session }, deps);
  const send = (command, payload = {}, requestId = `req_${++id}`, secondaryTrackId = null) =>
    session.handle({ command, payload, requestId, secondaryTrackId });
  return { session, send, deps, project, setSelection: refs => { selection = refs; }, expire: () => { enabled = false; },
    get notices() { return notices; }, get batches() { return batches; }, get pending() { return pending; },
    get cancels() { return cancels; }, get captures() { return captures; } };
}

test('confirmed pinned identity loss notifies once without a new protocol request', async () => {
  const events = [];
  const f = fixture({ scope: 'selection', refs: [a], pinAtStart: true,
    permissions: ['replace_text'], session: { changed: event => events.push(event) } });
  const ctx = await f.send('editor.context');
  await f.send('editor.propose', { snapshotId: ctx.snapshotId,
    operations: [{ id: 'edit', action: 'replace_text', target: a, text: 'new' }] });
  f.project.tracks[0].segments[0] = { id: 'a', start: 0, end: 10, text: 'replacement' };
  assert.equal(f.pending.guard(), false);
  await Promise.resolve();
  assert.equal(events.filter(event => event === 'authorization_invalid').length, 1);
  assert.equal(f.session.checkAuthorization(), false);
  assert.deepEqual(await f.session.handle({ command: 'editor.probe' }), { ok: false });
  assert.deepEqual(await f.send('editor.context'), { status: 'error', reason: 'inactive' });
  await Promise.resolve();
  assert.equal(events.filter(event => event === 'authorization_invalid').length, 1);
  const expiredEvents = [];
  const expired = fixture({ scope: 'selection', refs: [a], pinAtStart: true, session: { changed: event => expiredEvents.push(event) } });
  expired.expire();
  assert.equal(expired.session.checkAuthorization(), null);
  await Promise.resolve();
  assert.equal(expiredEvents.includes('authorization_invalid'), false);
  const disposedEvents = [];
  const disposed = fixture({ scope: 'selection', refs: [a], pinAtStart: true, session: { changed: event => disposedEvents.push(event) } });
  disposed.project.tracks[0].segments[0] = { id: 'a', start: 0, end: 10, text: 'replacement' };
  assert.equal(disposed.session.checkAuthorization(), false);
  disposed.session.dispose();
  await Promise.resolve();
  assert.equal(disposedEvents.includes('authorization_invalid'), false);
});

test('fixed selection applies to old and new reads, secondary requires explicit request', async () => {
  const f = fixture({ scope: 'selection', refs: [a, fr], includeSecondary: true, permissions: ['set_color'] });
  f.setSelection([b]);
  const probe = await f.session.handle({ command: 'editor.probe', secondaryTrackId: null });
  assert.equal(f.captures, 0);
  assert.deepEqual(probe.tracks, [{ id: 'main', role: 'main', selectionCount: 1 }]);
  const old = await f.session.handle({ command: 'editor.snapshot', secondaryTrackId: null });
  assert.deepEqual(old.selection.refs, [a]);
  assert.deepEqual(old.tracks[0].segments.map(c => c.id), ['a']);
  assert.equal(f.captures, 0);
  const context = await f.send('editor.context', {}, 'ctx', 'fr');
  assert.deepEqual(context.selection.refs, [a, fr]);
  assert.deepEqual(context.palette, [{ name: '黄色', value: '#ABC123' }]);
  assert.equal(context.tracks.length, 2);
  assert.deepEqual(context.tracks[0].segments[0].words, [{ id: 'w', text: 'A' }]);
});

test('task frozen at enqueue, snapshot guards mixed permissions, pending result and completion', async () => {
  const f = fixture({ scope: 'selection', refs: [a], permissions: ['replace_text'] });
  assert.equal((await f.session.enqueue('change A', [a, b])).reason, 'outside_scope');
  const queued = await f.session.enqueue('change A', [a]);
  f.project.tracks[0].segments[0].text = 'changed later';
  const task = await f.send('editor.nextTask');
  assert.equal(task.taskId, queued.taskId);
  assert.equal(task.context.tracks[0].segments[0].text, 'A');
  assert.deepEqual(task.context.selection.refs, [a]);
  const operations = [op('one'), op('outside', b), { id: 'color', action: 'set_color', target: a, color: '#ABC123' }];
  assert.equal((await f.send('editor.propose', { snapshotId: task.context.snapshotId, operations })).reason, 'task_mismatch');
  const payload = { snapshotId: task.context.snapshotId, taskId: task.taskId, operations };
  const result = await f.send('editor.propose', payload, 'proposal');
  assert.equal(result.status, 'pending');
  assert.equal(f.pending.allowed(operations[0]), true);
  assert.equal(f.pending.allowed(operations[1]), false);
  assert.equal(f.pending.allowed(operations[2]), false);
  assert.equal((await f.send('editor.propose', payload, 'proposal')).batchId, result.batchId);
  assert.equal(f.batches.length, 1);
  assert.equal((await f.send('editor.propose', payload)).reason, 'snapshot_used');
  assert.equal((await f.send('editor.nextTask')).status, 'idle');
  const first = await f.send('editor.result', { batchId: result.batchId }, 'query');
  assert.equal(first.status, 'pending');
  f.pending.done({ status: 'applied', batchId: result.batchId, results: [{ id: 'one', status: 'applied' }] });
  assert.equal((await f.send('editor.result', { batchId: result.batchId }, 'query')).status, 'applied');
  assert.equal(f.session.task(), null);
  assert.equal((await f.session.enqueue('next task', [a])).status, 'queued');
});

test('batch guard scans once per boundary, not once per operation', async t => {
  let scans = 0, inspected = 0;
  const f = fixture({ scope: 'selection', refs: [a], permissions: ['replace_text'], deps: {
    captureIdentityCurrent: () => { inspected++; return true; },
    submitAiBatch: args => {
      assert.equal(args.guard(), true);
      for (const operation of args.operations) {
        assert.equal(args.current(), true);
        assert.equal(args.allowed(operation), true);
      }
      assert.equal(args.guard(), true);
      return { status: 'pending', batchId: args.batchId, results: [] };
    },
  } });
  for (let i = 0; i < 3000; i++) f.project.tracks[0].segments.push({ id: `s${i}`, start: i, end: i + 1, text: 'A' });
  const pins = createAgentPins(() => { scans++; return f.project; });
  const pinnedRefs = pins.pinAgentSelection([a]);
  f.deps.pinnedValid = pins.checker({ scope: 'selection', refs: [a], pinnedRefs });
  const context = await f.send('editor.context');
  const before = scans;
  const operations = Array.from({ length: 100 }, (_, i) => op(`x${i}`, a));
  assert.equal((await f.send('editor.propose', { snapshotId: context.snapshotId, operations })).status, 'pending');
  assert.equal(inspected, 100);
  assert.equal(scans - before, 5);
  t.diagnostic(`100 operations, 3002 cues, ${scans - before} complete pin checks`);
});

test('production pin survives trusted history and rejects role drift or same-id replacement', () => {
  const f = fixture(), pins = createAgentPins(() => f.project);
  const ref = pins.pinAgentSelection([a]);
  const valid = pins.checker({ scope: 'selection', refs: [a], pinnedRefs: ref });
  const utils = createUtilsModule({ cloneJsonValue: structuredClone });
  const snapshot = utils.buildSegmentsHistorySnapshot(f.project);
  f.project.tracks[0].segments[0].text = 'edited';
  assert.equal(valid(), true);
  utils.restoreSegmentsHistorySnapshot(f.project, snapshot);
  assert.equal(valid(), true);
  f.project.tracks[0].role = 'secondary';
  assert.equal(valid(), false);
  f.project.tracks[0].role = 'main';
  assert.equal(valid(), false);
  const next = pins.checker({ scope: 'selection', refs: [a], pinnedRefs: pins.pinAgentSelection([a]) });
  f.project.tracks[0].segments[0] = { id: 'a', text: 'replacement', start: 0, end: 10 };
  assert.equal(next(), false);
});

test('real batch controller skips unauthorized rows and applies permitted row', async () => {
  const f = fixture({ scope: 'selection', refs: [a], permissions: ['replace_text'] });
  let ui;
  const controller = createAiBatchController({
    state: () => ({ project: f.project, editing: {}, panel: {} }),
    readCurrentCue: f.deps.captureCue,
    inspectOperation: () => ({ status: 'ok', reason: '', before: 'A', after: 'replacement' }),
    applyOperation: operation => { f.project.tracks[0].segments.find(c => c.id === operation.target.segment_id).text = operation.text; return true; },
    showReview: value => { ui = value; return true; }, closeReview() {}, panelBusy: () => false,
    commands: () => ({ run: (_label, apply, options) => { if (options.guard()) apply(); } }),
    history: () => ({ onAiBatchHistory: () => () => {} }),
  });
  f.deps.submitAiBatch = controller.submitAiBatch;
  f.deps.cancelAiBatch = controller.cancelAiBatch;
  const context = await f.send('editor.context');
  const ops = [op('good'), op('outside', b), { id: 'color', action: 'set_color', target: a, color: '#ABC123' }];
  const pending = await f.send('editor.propose', { snapshotId: context.snapshotId, operations: ops });
  assert.equal(pending.status, 'pending');
  assert.equal(ui.rows.find(row => row.id === 'outside').reason, 'not_authorized');
  assert.equal(ui.rows.find(row => row.id === 'color').reason, 'not_authorized');
  ui.apply(ui.rows.filter(row => row.id === 'good'));
  const result = await f.send('editor.result', { batchId: pending.batchId });
  assert.deepEqual(result.results.map(row => row.status), ['applied', 'skipped', 'skipped']);
  assert.equal(f.project.tracks[0].segments[0].text, 'replacement');
  assert.equal(f.project.tracks[0].segments[1].text, 'B');
});

test('real operations keep authorized draft, concurrent edit and expired asset as conflicts', async () => {
  const f = fixture({ scope: 'selection', refs: [a, b], permissions: ['replace_text', 'bind_sticker'] });
  f.project.schema = 'moy.asr.project.v2';
  f.project.subtitle_groups = { next_id: 1, color: [], sticker: [] };
  f.project.bindings = [];
  const state = { project: f.project, projectEpoch: 1, projectLoadGeneration: 1, editing: {}, panel: {}, runtime: {} };
  const pins = createAgentPins(() => f.project);
  const pinnedRefs = pins.pinAgentSelection([a, b]);
  f.deps.pinnedValid = pins.checker({ scope: 'selection', refs: [a, b], pinnedRefs });
  const env = { boot: { STICKER_ROOT: 'private', STICKER_URL_PREFIX: '/stickers', SERVER_CONFIG: { stickerRevision: 'rev1', stickerRootUrl: '/api/stickers/root', requestToken: 'token' }, STICKERS: [
    { name: 'first', rel: 'first.png', width: 10, height: 10 },
  ] }, colors: { COLOR_BY_NAME: {} }, overlay: { stickerAssetRevision: 0 },
    host: { server: { fetch: async () => ({ ok: true, json: async () => ({ ok: true, stickerRevision: 'rev1' }) }) } } };
  const api = createEditorAiOperations(() => state, () => initRealEditorUtils(), () => env);
  Object.assign(f.deps, { captureCue: api.captureCue, createCueReader: api.createCueReader,
    describeCue: api.describeCue, captureIdentityCurrent: api.captureIdentityCurrent,
    prepareAssets: api.prepareAssets, listAssets: api.listAssets });
  let ui, closed = 0;
  const controller = createAiBatchController({ state: () => state, readCurrentCue: api.readCurrentCue,
    inspectOperation: api.inspectOperation, applyOperation: api.applyOperation,
    showReview: value => { ui = value; return true; }, closeReview() { closed++; }, panelBusy: () => false,
    commands: () => ({ run: (_label, apply, options) => { if (options.guard()) apply(); } }),
    history: () => ({ onAiBatchHistory: () => () => {} }) });
  f.deps.submitAiBatch = controller.submitAiBatch;
  f.deps.cancelAiBatch = controller.cancelAiBatch;
  const context = await f.send('editor.context');
  const assetId = context.assets[0].id;
  f.project.tracks[0].segments[0].text = 'changed';
  env.boot.STICKER_ROOT = 'different-root';
  env.boot.STICKERS = [{ name: 'first', rel: 'first.png', width: 10, height: 10 }];
  const operations = [op('changed', a), op('draft', b), op('outside', fr),
    { id: 'asset', action: 'bind_sticker', target: a, assetId }];
  const pending = await f.send('editor.propose', { snapshotId: context.snapshotId, operations });
  assert.equal(pending.status, 'pending');
  state.editing.editingState = { idx: 1 };
  const reasons = Object.fromEntries(ui.refresh(ui.rows).map(row => [row.id, row.reason]));
  assert.deepEqual(reasons, { changed: 'target_changed', draft: 'draft_active', outside: 'not_authorized', asset: 'asset_unavailable' });
  state.editing.editingState = null;
  f.project.tracks[0].segments[0].text = 'A';
  const refreshed = ui.refresh(ui.rows);
  assert.equal(refreshed.find(row => row.id === 'changed').status, 'ok');
  assert.equal(refreshed.find(row => row.id === 'draft').status, 'ok');
  assert.equal(refreshed.find(row => row.id === 'asset').reason, 'asset_unavailable');
  f.project.tracks[0].segments[1] = { id: 'b', start: 10, end: 20, text: 'B' };
  assert.deepEqual(ui.refresh(refreshed), []);
  assert.equal(closed, 1);
  assert.equal(controller.getAiRecords()[0].status, 'cancelled');
  assert.equal((await f.send('editor.context')).reason, 'inactive');
});

test('replay conflict, notify permission, invalid objects and cancellation', async () => {
  const f = fixture({ permissions: ['notify', 'replace_text'] });
  assert.equal((await f.send('editor.notify', { text: 'hello' }, 'same')).status, 'notified');
  assert.equal((await f.send('editor.notify', { text: 'hello' }, 'same')).status, 'notified');
  assert.equal(f.notices.length, 1);
  assert.equal((await f.send('editor.notify', { text: 'different' }, 'same')).reason, 'request_conflict');
  assert.equal((await fixture().send('editor.notify', { text: 'hello' })).reason, 'not_authorized');
  const context = await f.send('editor.context');
  assert.equal((await f.send('editor.propose', { snapshotId: context.snapshotId, operations: [{ ...op('one'), start: 0 }] })).reason, 'invalid_request');
  const batch = await f.send('editor.propose', { snapshotId: context.snapshotId, operations: [op('one')] });
  f.session.dispose();
  assert.equal(f.cancels, 1);
  assert.equal((await f.send('editor.result', { batchId: batch.batchId })).reason, 'inactive');
});

test('reused idle nextTask can see new task and busy leaves task retryable', async () => {
  let busy = true;
  const f = fixture({ permissions: ['replace_text'], deps: { submitAiBatch: args => {
    if (busy) { busy = false; return { status: 'busy', batchId: args.batchId, results: [] }; }
    const receipt = { status: 'applied', batchId: args.batchId, results: [{ id: 'one', status: 'applied' }] };
    args.done(receipt); return receipt;
  } } });
  assert.equal((await f.send('editor.nextTask', {}, 'poll')).status, 'idle');
  await f.session.enqueue('task', [a]);
  const task = await f.send('editor.nextTask', {}, 'poll');
  assert.equal(task.status, 'task');
  const payload = { snapshotId: task.context.snapshotId, taskId: task.taskId, operations: [op('one')] };
  assert.equal((await f.send('editor.propose', payload)).status, 'busy');
  assert.equal(f.session.task().taskId, task.taskId);
  assert.equal((await f.send('editor.propose', payload)).status, 'applied');
  assert.equal(f.session.task(), null);
  assert.equal((await f.session.enqueue('next', [a])).status, 'queued');
});

test('expiry after await and task cancellation cannot submit', async () => {
  let release;
  const f = fixture({ permissions: ['bind_sticker'], deps: { prepareAssets: () => new Promise(resolve => { release = resolve; }) } });
  const pending = f.send('editor.context');
  await Promise.resolve();
  f.expire(); release();
  assert.equal((await pending).reason, 'inactive');
  assert.equal(f.batches.length, 0);
  const g = fixture({ permissions: ['replace_text'] });
  await g.session.enqueue('task', [a]);
  const task = await g.send('editor.nextTask');
  g.session.cancelTask();
  assert.equal((await g.send('editor.propose', { snapshotId: task.context.snapshotId, taskId: task.taskId, operations: [op('one')] })).reason, 'snapshot_unavailable');
  assert.equal((await g.session.enqueue('again', [a])).status, 'queued');
});

test('unclaimed task expires, pending cancellation releases task and revokes batch guard', async () => {
  const original = Date.now;
  let now = 1000000;
  Date.now = () => now;
  try {
    const f = fixture({ permissions: ['replace_text'] });
    await f.session.enqueue('expired', [a]);
    now += 120001;
    assert.equal((await f.send('editor.nextTask')).status, 'idle');
    assert.equal((await f.session.enqueue('next', [a])).status, 'queued');
    const task = await f.send('editor.nextTask');
    const receipt = await f.send('editor.propose', { snapshotId: task.context.snapshotId, taskId: task.taskId, operations: [op('one')] });
    assert.equal(receipt.status, 'pending');
    const batch = f.pending;
    assert.equal(batch.allowed(op('one')), true);
    f.session.cancelTask();
    assert.equal(f.cancels, 1);
    assert.equal(batch.allowed(op('one')), false);
    assert.equal((await f.send('editor.result', { batchId: receipt.batchId })).status, 'cancelled');
    assert.equal((await f.session.enqueue('third', [a])).status, 'queued');
  } finally { Date.now = original; }
});

test('review cancellation reentrancy closes a newly pending batch', async () => {
  let session, cancels = 0;
  const f = fixture({ permissions: ['replace_text'], deps: {
    submitAiBatch: args => {
      session.cancelTask();
      return { status: 'pending', batchId: args.batchId, results: [] };
    }, cancelAiBatch: () => { cancels++; },
  } });
  session = f.session;
  await session.enqueue('task', [a]);
  const task = await f.send('editor.nextTask');
  const receipt = await f.send('editor.propose', { snapshotId: task.context.snapshotId, taskId: task.taskId, operations: [op('one')] });
  assert.equal(receipt.status, 'cancelled');
  assert.equal(cancels, 1);
});

test('each synchronous capture pass creates one fresh reader', async () => {
  const f = fixture({ permissions: ['replace_text'] });
  let readers = 0;
  f.deps.createCueReader = () => { readers++; return f.deps.captureCue; };
  await f.session.handle({ command: 'editor.probe' });
  await f.session.handle({ command: 'editor.snapshot' });
  assert.equal(readers, 0);
  await f.send('editor.context');
  assert.equal(readers, 1);
  await f.session.enqueue('task', [a, b]);
  assert.equal(readers, 2);
  await f.send('editor.nextTask');
  assert.equal(readers, 2);
  await f.send('editor.context');
  assert.equal(readers, 3);
});

test('empty task proposal completes without batch side effects and releases snapshot quota', async () => {
  const events = [];
  const f = fixture({ session: { changed: event => events.push(event) } });
  const context = await f.send('editor.context');
  assert.equal((await f.send('editor.propose', { snapshotId: context.snapshotId, operations: [] })).reason, 'invalid_request');
  for (let i = 0; i < 20; i++) {
    const queued = await f.session.enqueue('check', [a]);
    assert.equal(queued.status, 'queued');
    const task = await f.send('editor.nextTask');
    const payload = { taskId: queued.taskId, snapshotId: task.context.snapshotId, operations: [] };
    const request = `empty_${i}`;
    const result = await f.send('editor.propose', payload, request);
    assert.deepEqual(result.results, []);
    assert.equal(result.status, 'skipped');
    assert.deepEqual(await f.send('editor.propose', payload, request), result);
    assert.deepEqual(await f.send('editor.result', { batchId: result.batchId }), result);
    assert.equal((await f.send('editor.propose', payload)).reason, 'snapshot_unavailable');
  }
  assert.equal(f.batches.length, 0);
  assert.equal(events.filter(e => e === 'no_changes').length, 20);
  for (let i = 0; i < 270; i++) {
    await f.session.enqueue('check', [a]);
    assert.equal((await f.send('editor.nextTask')).status, 'task');
    f.session.cancelTask();
  }
});
