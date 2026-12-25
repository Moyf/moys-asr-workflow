import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createAiTask, finishAiTask, planAiTask } from '../web/shared/ai-task.js';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/ai-task-cases.json', import.meta.url), 'utf8'));

for (const entry of fixture.cases) {
  test(entry.name, () => {
    const fields = { ...fixture.task, ...entry.fields };
    const candidates = entry.candidates ?? [];
    const before = structuredClone([fields, candidates]);
    if (entry.error) {
      assert.throws(() => planAiTask(fields, candidates), { message: entry.error });
      if (!entry.candidates) assert.throws(() => createAiTask(fields), { message: entry.error });
      return;
    }
    const task = createAiTask(fields);
    const plan = planAiTask(task, candidates);
    assert.deepEqual(plan, entry.plan);
    const finish = () => finishAiTask('batch', plan, entry.appliedIds);
    if (entry.finishError) assert.throws(finish, { message: entry.finishError });
    else assert.deepEqual(finish(), entry.receipt);
    assert.deepEqual(plan, entry.plan);
    assert.deepEqual([fields, candidates], before);
  });
}

test('minimal copy, revalidation and local plan integrity', () => {
  const fields = structuredClone(fixture.task);
  fields.prompt = 'private';
  fields.targets[0].text = '字'.repeat(4001);
  const task = createAiTask(fields);
  fields.targets[0].segment_id = '';
  assert.deepEqual(task, { ...fixture.task, context: [] });
  const candidate = { id: 'x', action: 'replace_text', target: task.targets[0] };
  const plan = planAiTask({ ...task, acceptedIds: ['y'] }, [candidate]);
  assert.deepEqual(plan.acceptedIds, ['x']);
  assert.throws(() => finishAiTask('batch', { ...plan, acceptedIds: ['y'] }, ['y']), /invalid_plan/);
  assert.throws(() => finishAiTask('', plan, []), /invalid_id/);
  assert.throws(() => planAiTask({ ...task, context: task.targets }, [candidate]), /duplicate_ref/);
});

test('inherited fields cannot grant scope or supply an action', () => {
  assert.throws(() => createAiTask(Object.create(fixture.task)), /invalid_id/);
  const target = fixture.task.targets[0];
  assert.throws(() => createAiTask({ ...fixture.task, targets: [Object.create(target)] }), /invalid_ref/);
  const item = Object.assign(Object.create({ action: 'replace_text' }), { id: 'x', target });
  assert.equal(planAiTask(fixture.task, [item]).results[0].reason, 'unsupported_action');
});
