// Host-only scope and receipts. Never send a task/plan to a model or over HTTP.
// The host aliases missing/oversized IDs one-to-one within a snapshot, checks
// identity, permissions, values, conflicts and selection, then commits accepted
// changes (all or none for atomic). Only pass review codes as reason, never
// add_review content. Launcher extensions have no wire mapping.
const actions = ['replace_text', 'set_color', 'add_review', 'add_marker', 'add_gap', 'bind_sticker'];
const localActions = ['resegment', 'inline_bold', 'inline_color', 'translate'];
const choices = {
  host: ['launcher', 'editor'],
  trigger: ['pipeline', 'direct'],
  source: ['internal', 'external'],
  policy: ['partial', 'atomic'],
};
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (obj, name) => Object.hasOwn(obj, name) ? obj[name] : undefined;
const code = value => typeof value === 'string' && /^[a-z0-9_]{1,80}$/.test(value);

function checkedId(value, limit = 128) {
  if (typeof value !== 'string' || value.length > limit || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new Error('invalid_id');
  }
  return value;
}

function copyRef(ref) {
  if (!record(ref)) return null;
  const track_id = own(ref, 'track_id'), segment_id = own(ref, 'segment_id');
  return [track_id, segment_id].every(s => typeof s === 'string' && s.length <= 160 && s.trim())
    ? { track_id, segment_id } : null;
}

// Rebuild every reference in fixed field order before comparing keys.
export function createAiTask(fields) {
  if (!record(fields)) throw new Error('invalid_task');
  const task = {
    taskId: checkedId(own(fields, 'taskId')),
    snapshotId: checkedId(own(fields, 'snapshotId')),
  };
  for (const [name, values] of Object.entries(choices)) {
    const value = own(fields, name);
    if (!values.includes(value)) throw new Error('invalid_task');
    task[name] = value;
  }
  const seen = new Set();
  for (const name of ['targets', 'context']) {
    const refs = name === 'context' && !Object.hasOwn(fields, name) ? [] : own(fields, name);
    if (!Array.isArray(refs)) throw new Error('invalid_task');
    task[name] = [];
    for (const ref of refs) {
      const copy = copyRef(ref);
      if (!copy) throw new Error('invalid_ref');
      const key = JSON.stringify(copy);
      if (seen.has(key)) throw new Error('duplicate_ref');
      seen.add(key);
      task[name].push(copy);
    }
  }
  return task;
}

const skip = (id, reason) => ({ id, status: 'skipped', reason });

// Ambiguous IDs invalidate the batch. Atomic plans require one item per target.
export function planAiTask(fields, candidates) {
  const task = createAiTask(fields);
  if (!Array.isArray(candidates)) throw new Error('invalid_candidates');
  const targets = new Set(task.targets.map(ref => JSON.stringify(ref)));
  const atomic = task.policy === 'atomic';
  const local = task.host === 'launcher' && task.source === 'internal';
  const ids = new Set(), seen = new Set();
  const acceptedIds = [], results = [];
  for (const item of candidates) {
    if (!record(item)) throw new Error('invalid_candidates');
    const id = checkedId(own(item, 'id'), 64);
    if (ids.has(id)) throw new Error('duplicate_id');
    ids.add(id);
    const key = JSON.stringify(copyRef(own(item, 'target')));
    const action = own(item, 'action');
    let reason = Object.hasOwn(item, 'reason') ? item.reason : '';
    if (reason !== '') {
      if (!code(reason)) reason = 'invalid_operation';
    } else if (!actions.includes(action) && !(local && localActions.includes(action))) {
      reason = 'unsupported_action';
    } else if (!targets.has(key)) {
      reason = 'outside_scope';
    } else {
      const operation = atomic ? key : JSON.stringify([key, action]);
      if (seen.has(operation)) reason = 'duplicate_operation';
      seen.add(operation);
    }
    if (reason) {
      results.push(skip(id, reason));
    } else {
      acceptedIds.push(id);
      results.push({ id, status: 'pending' });
    }
  }
  if (atomic && (acceptedIds.length !== targets.size || acceptedIds.length !== results.length)) {
    return { policy: task.policy, acceptedIds: [],
      results: results.map(row => skip(row.id, own(row, 'reason') || 'atomic_incomplete')) };
  }
  return { policy: task.policy, acceptedIds, results };
}

// Supply the original local plan and only IDs actually committed by the host.
export function finishAiTask(batchId, plan, appliedIds) {
  checkedId(batchId);
  if (!record(plan) || !choices.policy.includes(own(plan, 'policy'))) throw new Error('invalid_plan');
  const accepted = own(plan, 'acceptedIds'), rows = own(plan, 'results');
  if (!Array.isArray(accepted) || !Array.isArray(rows)) throw new Error('invalid_plan');
  if (!Array.isArray(appliedIds)) throw new Error('invalid_applied_ids');
  const applied = new Set(Array.from(appliedIds, id => checkedId(id, 64)));
  if (applied.size !== appliedIds.length) throw new Error('duplicate_id');
  const pending = [], results = [], seen = new Set();
  for (const row of rows) {
    if (!record(row)) throw new Error('invalid_plan');
    const id = checkedId(own(row, 'id'), 64);
    if (seen.has(id)) throw new Error('duplicate_id');
    seen.add(id);
    const status = own(row, 'status');
    if (status === 'pending' && !Object.hasOwn(row, 'reason')) {
      pending.push(id);
      results.push(applied.has(id) ? { id, status: 'applied' } : skip(id, 'not_applied'));
    } else if (status === 'skipped' && code(own(row, 'reason'))) {
      results.push(skip(id, row.reason));
    } else {
      throw new Error('invalid_plan');
    }
  }
  if (pending.length !== accepted.length || pending.some((id, i) => id !== accepted[i])) {
    throw new Error('invalid_plan');
  }
  const approved = new Set(pending);
  for (const id of applied) if (!approved.has(id)) throw new Error('unapproved_id');
  if (plan.policy === 'atomic' && applied.size && applied.size !== rows.length) {
    throw new Error('atomic_incomplete');
  }
  return { batchId, status: applied.size ? 'applied' : 'skipped', results };
}
