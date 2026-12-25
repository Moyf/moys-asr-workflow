import { createAiTask, planAiTask, finishAiTask } from '../../shared/ai-task.js';

const key = ref => JSON.stringify([ref.track_id, ref.segment_id]);

// The scope comes from the host's sampling pass, never from proposed operations.
// A local ID may exceed the shared limit. Alias the whole namespace in that
// case, so even a literal cue named like an alias cannot collide with one.
export function planEditorBatch(scope, source, operations) {
  const { taskId, snapshotId, trigger, targets, context = [] } = scope;
  const refs = [...targets, ...context];
  const aliases = new Map();
  const alias = source === 'internal' && refs.some(ref => ref.track_id.length > 160 || ref.segment_id.length > 160);
  for (const ref of refs) {
    const id = key(ref);
    if (aliases.has(id)) throw new Error('duplicate_ref');
    aliases.set(id, alias ? { track_id: 'local', segment_id: String(aliases.size) } : ref);
  }
  const project = ref => aliases.get(key(ref));
  const task = createAiTask({ taskId, snapshotId, host: 'editor', trigger, source, policy: 'partial',
    targets: targets.map(project), context: context.map(project) });
  // add_review.reason is user text. Only pass the three routing fields.
  const plan = planAiTask(task, operations.map(({ id, action, target }) => ({ id, action, target: project(target) })));
  const accepted = new Set(plan.acceptedIds);
  return {
    accepts: id => accepted.has(id),
    finish(batchId, results) {
      const applied = results.filter(row => row.status === 'applied').map(row => row.id);
      const receipt = finishAiTask(batchId, plan, applied);
      // Keep v1 field order and the host's more specific conflict/skip codes.
      return { status: receipt.status, batchId, results: receipt.results.map((row, index) =>
        row.status === 'applied' ? row : { ...row, reason: results[index].reason || row.reason }) };
    },
  };
}
