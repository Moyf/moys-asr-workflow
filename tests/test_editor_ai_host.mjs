import { fixtureMessages } from './helpers/fixture-messages.mjs';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createAgentSessionCore } from '../web/editor/ai/editor-agent-session-core.js';
import { createEditorAiOperations } from '../web/editor/ai/editor-ai-operations.js';
import { planEditorBatch } from '../web/editor/ai/editor-ai-task.js';
import { planAiGap } from '../web/editor/ai/editor-ai-gap.js';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';
import { runtimeProject } from './helpers/runtime-project.mjs';

const ref = (segment_id, track_id = 'main') => ({ track_id, segment_id });
const edit = (id, target, text = '建议') => ({ id, target, action: 'replace_text', text });
const plain = value => structuredClone(value);
const utils = initRealEditorUtils();

// Load the actual singleton wiring with isolated state, review and command ports.
// No browser storage, transport or model is used.
function fixture(ids = ['a', 'b', 'c']) {
  const project = runtimeProject(ids.map((id, i) => ({ id, text: '原文' + i })));
  const state = { project, projectEpoch: 1, projectLoadGeneration: 1, panel: {}, editing: {} };
  const ops = createEditorAiOperations(() => state, () => utils, () => ({}));
  const scopes = [], plans = [], history = [], listeners = [];
  let review = false, ui = null, task;
  const context = vm.createContext({
    ...ops, crypto: webcrypto, structuredClone, planAiGap, MaweState: state, AsrEditorUtils: utils,
    document: { getElementById: () => null, activeElement: null },
    MaweBoot: { DATA: project }, MaweHost: { storage: { getItem: () => null } },
    MaweHint: { flashHint() {} }, MaweAiSettings: { serverAvailable: () => true },
    MaweProjectMediaInputs: null, MaweProjectLoad: null, MaweInlineEdit: null, MaweCuePanelState: null,
    MAWE_I18N: fixtureMessages('zh'), MaweDom: {}, MaweAssCuePosition: null,
    MaweAiTasks: { begin(kind, payload, label, hooks) {
      task = { kind, payload, hooks };
      return new Promise(() => {});
    } },
    planEditorBatch(scope, source, operations) {
      scopes.push(plain({ ...scope, source }));
      const plan = planEditorBatch(scope, source, operations);
      plans.push(plan);
      return plan;
    },
    aiReviewEnabled: () => review, hasAiReview: () => Boolean(ui),
    showAiReview(value) { ui = value; return true; }, closeAiReview() { ui = null; },
    MaweHistory: { onAiBatchHistory(fn) { listeners.push(fn); } },
    MaweCommands: { run(label, mutate, options) {
      assert.ok(options.aiBatch && options.guard());
      const before = plain(project);
      try { mutate(); } catch (error) { Object.assign(project, before); throw error; }
      if (JSON.stringify(before) !== JSON.stringify(project)) {
        history.push(before);
        for (const fn of listeners) fn({ id: history.length, state: 'applied' });
      }
    } },
  });
  function load(file, exports) {
    const source = readFileSync(new URL('../web/editor/ai/' + file, import.meta.url), 'utf8')
      .replace(/^import .*$/gm, '').replace(/^export /gm, '');
    vm.runInContext('(() => {\n' + source + '\n' + exports + '\n})();', context, { filename: file });
  }
  load('editor-ai-batch.js', 'Object.assign(globalThis, { submitAiBatch, cancelAiBatch, getAiRecords });');
  load('editor-ai-pipeline.js', 'globalThis.beginAiPipeline = beginAiPipeline;');
  load('editor-ai-text-tasks.js', 'initMaweAiTextTasks(); globalThis.tasks = MaweAiTextTasks;');
  return { context, scopes, plans, state, history, ops, cues: project.tracks[0].segments,
    get task() { return task; }, get ui() { return ui; }, set review(value) { review = value; } };
}

test('shared scope vetoes a permissive lower-level callback before capture and mutation', () => {
  const f = fixture(), reads = [];
  const result = f.context.submitAiBatch({
    source: 'internal', batchId: 'test', review: false, current: () => true, allowed: () => true, done() {},
    scope: { taskId: 't', snapshotId: 's', trigger: 'pipeline', targets: [ref('a')], context: [ref('b')] },
    capture(target) { reads.push(target.segment_id); return f.ops.captureCue(target); },
    operations: [edit('context', ref('b')), edit('unknown', ref('c'))],
  });
  assert.deepEqual(reads, []);
  assert.equal(result.status, 'skipped');
  assert.deepEqual(plain(result.results).map(row => row.reason), ['not_authorized', 'not_authorized']);
  assert.equal(f.history.length, 0);
  assert.throws(() => f.plans[0].finish('test', [{ id: 'context', status: 'applied' }]), /unapproved_id/);
});

test('pipeline scope is captured before inference; hand edits, context and literal aliases stay protected', () => {
  const long = '🎬'.repeat(160);
  const f = fixture([long, 'b', 'c', 'd']);
  const targets = [ref(long), ref('b'), ref('c')], permissions = ['replace_text'];
  const run = f.context.tasks.beginPipeline({ targets, context: [ref('d')], permissions });
  targets[0].segment_id = 'd';
  permissions.push('add_marker');
  assert.equal(run.input.targets[0].target.segment_id, long);
  assert.equal(run.input.context[0].text, '原文3');
  assert.ok(Object.isFrozen(run.input.context[0].target));
  f.cues[1].text = '手改';
  const operations = [edit('one', ref(long)), edit('two', ref('b')), edit('three', ref('c')),
    edit('read', ref('d')), edit('fake', ref('0', 'local')),
    { id: 'denied', target: ref('c'), action: 'add_marker', name: 'no' }];
  f.context.document.activeElement = { matches: () => true, closest: () => ({}) };
  assert.equal(run.submit(operations).status, 'busy');
  assert.equal(run.result(), null);
  f.context.document.activeElement = null;
  const receipt = run.submit(operations);
  assert.equal(f.scopes[0].trigger, 'pipeline');
  assert.equal(f.scopes[0].source, 'internal');
  assert.equal(f.scopes[0].snapshotId, run.input.snapshotId);
  assert.ok(!f.plans[0].accepts('read') && !f.plans[0].accepts('fake'));
  assert.deepEqual(receipt.results.map(row => row.reason ?? row.status),
    ['applied', 'target_changed', 'applied', 'not_authorized', 'not_authorized', 'not_authorized']);
  assert.deepEqual(f.cues.map(cue => cue.text), ['建议', '手改', '建议', '原文3']);
  assert.equal(f.history.length, 1);
  assert.deepEqual(run.submit([edit('again', ref('c'))]), receipt);
  receipt.results.length = 0;
  assert.equal(run.result().results.length, 6);
});

test('pipeline review, identity, epoch and duplicate scope fail closed', () => {
  const f = fixture(), start = () => f.context.tasks.beginPipeline({ targets: [ref('a')] });
  assert.throws(() => f.context.tasks.beginPipeline({ targets: [ref('a')], context: [ref('a')] }), /duplicate_ref/);
  const stopped = start();
  assert.equal(stopped.cancel(), true);
  assert.equal(stopped.submit([edit('late', ref('a'))]).status, 'cancelled');
  f.review = true;
  const run = start();
  f.review = false;
  assert.equal(run.submit([edit('op', ref('a'))]).status, 'pending');
  f.cues[0] = { ...f.cues[0] };
  f.ui.apply(f.ui.rows);
  assert.equal(run.result().results[0].reason, 'not_authorized');
  const stale = start();
  f.state.projectEpoch++;
  assert.equal(stale.submit([edit('op', ref('a'))]).status, 'cancelled');
  assert.equal(f.history.length, 0);
});

test('built-in bold and emoji use direct scopes without changing the runner payload', async () => {
  for (const [kind, text] of [['ai-bold', '**原文**0'], ['ai-emoji', '🎬 原文0']]) {
    const f = fixture();
    f.context.tasks.runTextTask(kind, [0, 1]);
    const { payload, hooks } = f.task;
    assert.deepEqual(plain(payload), { lang: 'zh', customPrompt: null,
      cues: [{ id: 'a', text: '原文0' }, { id: 'b', text: '原文1' }] });
    await hooks.beforeComplete(() => true, { texts: { a: text, c: '未授权' } });
    assert.equal(f.scopes[0].source, 'internal');
    assert.equal(f.scopes[0].trigger, 'direct');
    assert.deepEqual(f.scopes[0].targets, [ref('a'), ref('b')]);
    assert.deepEqual(f.cues.map(cue => cue.text), [text, '原文1', '原文2']);
  }
});

test('external autonomous and claimed work use the snapshot projection and preserve v1 receipts', async () => {
  for (const claimed of [false, true]) {
    const f = fixture();
    const session = createAgentSessionCore({ permissions: ['replace_text', 'add_review'],
      scope: claimed ? 'tracks' : 'selection', refs: [ref('a')], includeSecondary: false,
      current: () => true, notify() {}, changed() {} }, {
      ...f.ops, project: () => f.state.project, selection: () => [ref('a')], randomId: () => webcrypto.randomUUID(),
      submitAiBatch: f.context.submitAiBatch, cancelAiBatch: f.context.cancelAiBatch, aiReviewEnabled: () => false,
    });
    const send = (command, payload = {}) => session.handle({ command, payload, requestId: webcrypto.randomUUID() });
    if (claimed) await session.enqueue('核对', [ref('a')]);
    const task = claimed ? await send('editor.nextTask') : null;
    const { snapshotId } = task?.context ?? await send('editor.context');
    const payload = { snapshotId, ...(claimed ? { taskId: task.taskId } : {}), operations: [
      edit('edit', ref('a')), edit('outside', ref('b')), edit('duplicate', ref('a')),
      { id: 'review', action: 'add_review', target: ref('a'), reason: '人名请核实' },
    ] };
    const receipt = await send('editor.propose', payload);
    assert.deepEqual(f.scopes[0], { taskId: task?.taskId ?? snapshotId, snapshotId,
      trigger: 'direct', source: 'external', targets: [ref('a')] });
    assert.deepEqual(receipt, { status: 'applied', batchId: receipt.batchId, results: [
      { id: 'edit', status: 'applied' }, { id: 'outside', status: 'skipped', reason: 'not_authorized' },
      { id: 'duplicate', status: 'skipped', reason: 'duplicate_operation' }, { id: 'review', status: 'applied' },
    ] });
    assert.deepEqual(await send('editor.result', { batchId: receipt.batchId }), receipt);
    assert.equal(f.state.project.markers[0].review.reason, '人名请核实');
    assert.equal(f.history.length, 1);
  }
});
