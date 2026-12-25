import { planEditorBatch } from './editor-ai-task.js';

// Page-side protocol state. Dependencies are injected so the security boundary
// can be exercised without a DOM or a live project.
const ACTIONS = new Set(['replace_text', 'set_color', 'add_review', 'add_marker', 'add_gap', 'bind_sticker', 'notify']);
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const OP_ID = /^[A-Za-z0-9_-]{1,64}$/;
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const exact = (x, required, optional = []) => object(x) && required.every(k => Object.hasOwn(x, k))
  && Object.keys(x).every(k => required.includes(k) || optional.includes(k));
const text = (x, max, min = 1) => typeof x === 'string' && x.length >= min && x.length <= max;
const refKey = ref => JSON.stringify([ref.track_id, ref.segment_id]);
const projectId = value => text(value, 160) && !!value.trim();
const legacyProjectId = value => typeof value === 'string' && !!value.trim() && Array.from(value).length <= 160;
const validRef = ref => exact(ref, ['track_id', 'segment_id']) && projectId(ref.track_id) && projectId(ref.segment_id);
const legacyRef = ref => exact(ref, ['track_id', 'segment_id']) && legacyProjectId(ref.track_id) && legacyProjectId(ref.segment_id);
const copy = value => JSON.parse(JSON.stringify(value));
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const error = reason => ({ status: 'error', reason });
const MAX_REQUESTS = 4096, MAX_SNAPSHOTS = 256, MAX_BATCHES = 256;
const MAX_REPLIES = 16 * 1024 * 1024, CLAIM_MS = 120000;

function validOperation(op) {
  if (!object(op) || typeof op.id !== 'string' || !OP_ID.test(op.id) || !validRef(op.target) || typeof op.action !== 'string') return false;
  const names = { replace_text: 'text', set_color: 'color', add_review: 'reason', add_marker: 'name', bind_sticker: 'assetId' };
  let field = names[op.action];
  if (op.action === 'add_gap') {
    if (Object.hasOwn(op, 'text') === Object.hasOwn(op, 'wordIds')) return false;
    field = Object.hasOwn(op, 'text') ? 'text' : 'wordIds';
  }
  if (!field || !exact(op, ['id', 'action', 'target', field])) return false;
  if (field === 'wordIds') return Array.isArray(op.wordIds) && op.wordIds.length > 0 && op.wordIds.length <= 1000
    && op.wordIds.every(projectId) && new Set(op.wordIds).size === op.wordIds.length;
  if (field === 'color') return typeof op.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(op.color);
  if (field === 'assetId') return projectId(op.assetId);
  return text(op[field], { text: 4000, reason: 300, name: 120, assetId: 160 }[field]);
}

export function createAgentSessionCore(options, deps) {
  const { permissions = [], scope = 'tracks', refs = [], includeSecondary = false, current, notify, changed } = options;
  if (!Array.isArray(permissions) || permissions.some(p => typeof p !== 'string' || !ACTIONS.has(p))
      || new Set(permissions).size !== permissions.length || !['selection', 'tracks'].includes(scope)
      || !Array.isArray(refs) || !refs.every(legacyRef) || typeof includeSecondary !== 'boolean'
      || typeof current !== 'function' || typeof notify !== 'function' || typeof changed !== 'function') throw new TypeError('Invalid session options');
  const granted = new Set(permissions), fixedRefs = [...new Map(copy(refs).map(ref => [refKey(ref), ref])).values()];
  const fixed = new Set(fixedRefs.map(refKey));
  const requests = new Map(), snapshots = new Map(), batches = new Map();
  let disposed = false, task = null, generation = 0, requestBytes = 0, replyBytes = 0, snapshotBytes = 0, capturedCount = 0, pinLost = false;
  const lease = () => { try { return !disposed && current() === true; } catch { return false; } };
  const signal = event => { try { if (event === undefined) changed(); else changed(event); } catch { /* UI observers cannot affect the session. */ } };
  const checkAuthorization = () => {
    if (!lease()) return null;
    if (pinLost) return false;
    try {
      if (deps.pinnedValid?.() === false) {
        pinLost = true;
        queueMicrotask(() => { if (lease()) signal('authorization_invalid'); });
        return false;
      }
      return true;
    } catch { return null; }
  };
  const live = () => checkAuthorization() === true;
  function dropSnapshot(key) {
    const snapshot = snapshots.get(key);
    if (!snapshot) return;
    snapshotBytes -= snapshot.size; capturedCount -= snapshot.count;
    snapshot.captures.clear(); snapshots.delete(key);
  }
  const id = () => {
    const value = deps.randomId();
    if (typeof value !== 'string' || !ID.test(value)) throw new Error('Random ID unavailable');
    return value;
  };
  const trackAllowed = (track, secondary) => track?.role === 'main' || track?.role === 'overlay'
    || (includeSecondary && track?.role === 'secondary' && typeof secondary === 'string' && track.id === secondary);
  const getTracks = () => Array.isArray(deps.project()?.tracks) ? deps.project().tracks : [];
  function selected(secondary, legacy = false) {
    const source = scope === 'selection' ? fixedRefs : (deps.selection() || []);
    const tracks = getTracks();
    const index = new Map(tracks.filter(t => trackAllowed(t, secondary))
      .map(t => [t.id, new Set((t.segments || []).map(c => c.id))]));
    return source.filter(legacy ? legacyRef : validRef).filter(ref => index.get(ref.track_id)?.has(ref.segment_id))
      .map(ref => ({ track_id: ref.track_id, segment_id: ref.segment_id }));
  }
  function collect(secondary, limitedRefs = null, frozenCaptures = null) {
    const tracks = getTracks().filter(t => trackAllowed(t, secondary));
    const allowed = limitedRefs ? new Set(limitedRefs.map(refKey)) : scope === 'selection' ? fixed : null;
    const targetedTracks = allowed ? new Set((limitedRefs || fixedRefs).map(ref => ref.track_id)) : null;
    const captures = new Map(), projection = [];
    const read = frozenCaptures ? null : (deps.createCueReader?.() ?? deps.captureCue);
    for (const track of tracks) {
      if (!projectId(track.id)) {
        if (targetedTracks && !targetedTracks.has(track.id)) continue;
        throw new RangeError('context_limit');
      }
      const segments = [];
      for (const cue of track.segments || []) {
        const ref = { track_id: track.id, segment_id: cue.id }, key = refKey(ref);
        if (allowed && !allowed.has(key)) continue;
        const capture = frozenCaptures ? frozenCaptures.get(key) : read(ref);
        if (!capture) continue;
        const description = deps.describeCue(capture);
        if (!description) continue;
        if (!projectId(description.id) || description.id !== ref.segment_id || !Number.isSafeInteger(description.start) || !Number.isSafeInteger(description.end)
          || !text(description.text, 4000, 0) || (description.words && (!Array.isArray(description.words)
          || description.words.some(word => !projectId(word.id) || !text(word.text, 4000, 0))))) throw new RangeError('context_limit');
        captures.set(key, capture);
        segments.push(copy(description));
      }
      projection.push({ id: track.id, role: track.role, segments });
    }
    const chosen = (limitedRefs || selected(secondary)).filter(ref => captures.has(refKey(ref))).map(ref => ({ ...ref }));
    return { tracks: projection, selection: { refs: chosen, current: chosen[0] || null }, captures };
  }
  async function makeContext(secondary, taskValue = null) {
    const review = taskValue?.review ?? deps.aiReviewEnabled('external');
    if (snapshots.size >= MAX_SNAPSHOTS) return error('snapshot_limit');
    const fixedCounts = new Map();
    if (!taskValue && scope === 'selection') for (const ref of fixedRefs) fixedCounts.set(ref.track_id, (fixedCounts.get(ref.track_id) || 0) + 1);
    const candidateCount = taskValue ? taskValue.refs.length : getTracks().filter(t => trackAllowed(t, secondary))
      .reduce((sum, t) => sum + (scope === 'selection' ? (fixedCounts.get(t.id) || 0) : (t.segments || []).length), 0);
    if (capturedCount + candidateCount > 10000) return error('snapshot_limit');
    const serial = generation;
    let preparedAssets;
    if (granted.has('bind_sticker')) { try { preparedAssets = await deps.prepareAssets(); } catch { preparedAssets = []; } }
    if (!live() || serial !== generation || (taskValue && task !== taskValue)) return error('cancelled');
    let projection;
    try { projection = collect(secondary, taskValue?.refs || null, taskValue?.captures || null); }
    catch (e) { if (e instanceof RangeError) return error('context_limit'); throw e; }
    if (taskValue && projection.selection.refs.length !== taskValue.refs.length) return error('selection_unavailable');
    const snapshotId = id();
    if (snapshots.has(snapshotId)) return error('id_collision');
    const preparedIds = preparedAssets === undefined ? null
      : new Set((Array.isArray(preparedAssets) ? preparedAssets : []).filter(object).map(asset => asset.id));
    const assets = granted.has('bind_sticker') ? deps.listAssets().filter(asset => object(asset)
      && (preparedIds === null || preparedIds.has(asset.id))
      && projectId(asset.id) && text(asset.name, 120) && !/[\x00-\x1f\x7f/\\]/.test(asset.name))
      .map(({ id: assetId, name }) => ({ id: assetId, name })) : [];
    const result = { status: 'ready', snapshotId, tracks: projection.tracks, selection: projection.selection,
      assets, permissions: [...granted] };
    if (granted.has('set_color')) {
      result.palette = deps.palette().filter(c => object(c) && typeof c.name === 'string'
        && c.name.length > 0 && c.name.length <= 64 && !/[\x00-\x1f\x7f<>/\\]/.test(c.name)
        && typeof c.value === 'string' && /^#[0-9a-fA-F]{6}$/.test(c.value))
        .slice(0, 64).map(({ name, value }) => ({ name, value }));
    }
    const json = JSON.stringify(result);
    const size = json.length + JSON.stringify([...projection.captures.values()]).length;
    if (new TextEncoder().encode(json).length > 3 * 1024 * 1024 || snapshotBytes + size > 8 * 1024 * 1024) return error('snapshot_limit');
    if (!live() || serial !== generation || (taskValue && task !== taskValue)) return error('cancelled');
    snapshotBytes += size; capturedCount += projection.captures.size;
    // Local correlation for autonomous reads must not add a taskId to v1.
    const taskScope = { taskId: taskValue?.taskId ?? snapshotId, snapshotId, trigger: 'direct',
      targets: projection.tracks.flatMap(track => track.segments.map(cue => ({ track_id: track.id, segment_id: cue.id }))) };
    snapshots.set(snapshotId, { taskScope, captures: projection.captures, taskId: taskValue?.taskId || null, used: false, secondary,
      size, count: projection.captures.size, assetIds: new Set(assets.map(asset => asset.id)), review });
    return result;
  }
  function validateDelivery(delivery, isNew) {
    if (!object(delivery) || typeof delivery.command !== 'string') return false;
    if (delivery.secondaryTrackId != null && (!includeSecondary || !(isNew ? projectId(delivery.secondaryTrackId) : legacyProjectId(delivery.secondaryTrackId)))) return false;
    if (!isNew) return true;
    return typeof delivery.requestId === 'string' && ID.test(delivery.requestId) && object(delivery.payload);
  }
  function payloadValid(command, payload) {
    if (command === 'editor.context' || command === 'editor.nextTask') return exact(payload, []);
    if (command === 'editor.result') return exact(payload, ['batchId']) && typeof payload.batchId === 'string' && ID.test(payload.batchId);
    if (command === 'editor.notify') return exact(payload, ['text']) && text(payload.text, 500);
    if (command !== 'editor.propose' || !exact(payload, ['snapshotId', 'operations'], ['taskId'])
      || typeof payload.snapshotId !== 'string' || !ID.test(payload.snapshotId)
      || (Object.hasOwn(payload, 'taskId') && (typeof payload.taskId !== 'string' || !ID.test(payload.taskId)))
      || !Array.isArray(payload.operations) || payload.operations.length > 100
      || (!payload.operations.length && !Object.hasOwn(payload, 'taskId'))
      || !payload.operations.every(validOperation)) return false;
    return new Set(payload.operations.map(op => op.id)).size === payload.operations.length;
  }
  function cancelTask() {
    generation++;
    if (task) {
      const old = task;
      task = null;
      for (const [snapshotId, snapshot] of snapshots) if (snapshot.taskId === old.taskId) dropSnapshot(snapshotId);
      for (const [batchId, batch] of batches) if (batch.taskId === old.taskId && batch.receipt?.status === 'pending') deps.cancelAiBatch(batchId);
      signal();
    }
  }
  function expireClaim() {
    if (task?.status === 'queued' && Date.now() >= task.claimDeadline) cancelTask();
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelTask();
    for (const [batchId, batch] of batches) if (batch.receipt?.status === 'pending') deps.cancelAiBatch(batchId);
    snapshots.clear(); requests.clear(); batches.clear(); requestBytes = 0; replyBytes = 0; snapshotBytes = 0; capturedCount = 0;
  }
  async function enqueue(prompt, taskRefs) {
    if (!live()) return error('inactive');
    expireClaim();
    if (!text(prompt, 2000) || !Array.isArray(taskRefs) || !taskRefs.every(legacyRef)) return error('invalid_request');
    if (!taskRefs.every(validRef)) return error('context_limit');
    if (task) return error('busy');
    if (scope === 'selection' && taskRefs.some(ref => !fixed.has(refKey(ref)))) return error('outside_scope');
    const tracks = getTracks(), selectedRefs = [], captures = new Map(), seen = new Set();
    if (taskRefs.length > 10000) return error('selection_limit');
    const read = deps.createCueReader?.() ?? deps.captureCue;
    for (const ref of taskRefs) {
      const key = refKey(ref), track = tracks.find(t => t.id === ref.track_id);
      if (seen.has(key) || (scope === 'selection' && !fixed.has(key))
          || !(track?.role === 'main' || track?.role === 'overlay' || (includeSecondary && track?.role === 'secondary'))) return error('outside_scope');
      const capture = read(ref);
      if (!capture) return error('selection_unavailable');
      seen.add(key); selectedRefs.push({ ...ref }); captures.set(key, capture);
    }
    if (!selectedRefs.length) return error('selection_empty');
    if (JSON.stringify([...captures.values()]).length > 4 * 1024 * 1024) return error('selection_limit');
    if (!live()) return error('inactive');
    const taskId = id();
    const secondaryIds = new Set(selectedRefs.map(ref => tracks.find(track => track.id === ref.track_id)).filter(track => track.role === 'secondary').map(track => track.id));
    if (secondaryIds.size > 1) return error('secondary_mismatch');
    task = { taskId, prompt, refs: selectedRefs, captures, status: 'queued', context: null, secondary: null,
      requiredSecondary: [...secondaryIds][0] ?? null, review: deps.aiReviewEnabled('external'),
      claimDeadline: Date.now() + CLAIM_MS };
    signal();
    return { status: 'queued', taskId };
  }
  async function execute(delivery) {
    if (!live()) return error('inactive');
    const { command, payload, secondaryTrackId: secondary = null } = delivery;
    if (command === 'editor.context') return makeContext(secondary);
    if (command === 'editor.nextTask') {
      expireClaim();
      if (!task) return { status: 'idle' };
      const active = task;
      if (active.status === 'pending') return { status: 'idle' };
      if (active.requiredSecondary && active.requiredSecondary !== secondary) return error('secondary_mismatch');
      if (active.context && active.secondary !== secondary) return error('secondary_mismatch');
      if (!active.context) {
        if (active.contextPromise && active.secondary !== secondary) return error('secondary_mismatch');
        if (!active.contextPromise) {
          active.secondary = secondary;
          active.contextPromise = makeContext(secondary, active);
        }
        let context;
        try { context = await active.contextPromise; } catch { active.contextPromise = null; return error('operation_failed'); }
        if (context.status !== 'ready') { active.contextPromise = null; return context; }
        if (!live() || task !== active) return error('cancelled');
        if (!active.context) { active.context = context; active.status = 'task'; signal(); }
      }
      return { status: 'task', taskId: active.taskId, prompt: active.prompt, context: copy(active.context) };
    }
    if (command === 'editor.notify') {
      if (!granted.has('notify')) return error('not_authorized');
      if (!live()) return error('inactive');
      notify(payload.text);
      return { status: 'notified' };
    }
    if (command === 'editor.result') {
      const batch = batches.get(payload.batchId);
      return batch ? copy(batch.receipt) : error('unknown_batch');
    }
    const snapshot = snapshots.get(payload.snapshotId);
    if (!snapshot || snapshot.secondary !== secondary) return error('snapshot_unavailable');
    if ((task && (!snapshot.taskId || payload.taskId !== task.taskId))
        || (snapshot.taskId && (!task || snapshot.taskId !== task.taskId || payload.taskId !== task.taskId))
        || (!snapshot.taskId && Object.hasOwn(payload, 'taskId'))) return error('task_mismatch');
    if (!payload.operations.length && (!task || task.status !== 'task' || task.context?.snapshotId !== payload.snapshotId)) return error('task_mismatch');
    if (snapshot.used) return error('snapshot_used');
    if (batches.size >= MAX_BATCHES) return error('batch_limit');
    const batchId = id();
    if (batches.has(batchId)) return error('id_collision');
    if (!payload.operations.length) {
      const receipt = planEditorBatch(snapshot.taskScope, 'external', []).finish(batchId, []);
      batches.set(batchId, { taskId: task.taskId, receipt });
      const completed = task.taskId;
      task = null; generation++;
      for (const [key, value] of snapshots) if (value.taskId === completed) dropSnapshot(key);
      signal('no_changes');
      return receipt;
    }
    const activeTaskId = snapshot.taskId;
    const active = () => lease() && snapshots.get(payload.snapshotId) === snapshot
      && (!activeTaskId || task?.taskId === activeTaskId);
    const allowed = op => active() && granted.has(op.action) && snapshot.captures.has(refKey(op.target))
      && (deps.captureIdentityCurrent?.(snapshot.captures.get(refKey(op.target))) ?? true)
      && (op.action !== 'bind_sticker' || snapshot.assetIds.has(op.assetId));
    const record = { taskId: activeTaskId, receipt: null };
    batches.set(batchId, record);
    const done = receipt => {
      if (batches.get(batchId) !== record) return;
      record.receipt = copy(receipt);
      if (receipt.status !== 'pending' && activeTaskId && task?.taskId === activeTaskId) {
        task = null; generation++;
        for (const [key, value] of snapshots) if (value.taskId === activeTaskId) dropSnapshot(key);
      }
      if (receipt.status !== 'pending') dropSnapshot(payload.snapshotId);
      signal();
    };
    let receipt;
    try {
      receipt = deps.submitAiBatch({ batchId, source: 'external', scope: snapshot.taskScope, operations: copy(payload.operations),
        capture: ref => snapshot.captures.get(refKey(ref)) || null, allowed, current: active,
        done, guard: () => active() && live(), review: snapshot.review || deps.aiReviewEnabled('external') });
    } catch {
      batches.delete(batchId); return error('batch_failed');
    }
    if (!record.receipt) record.receipt = copy(receipt);
    if (receipt.status === 'pending' && !active()) {
      deps.cancelAiBatch(batchId);
      receipt = record.receipt?.status === 'pending'
        ? { status: 'cancelled', batchId, results: [] } : record.receipt;
      record.receipt = copy(receipt);
    }
    if (receipt.status === 'busy') batches.delete(batchId);
    else {
      snapshot.used = true;
      if (receipt.status === 'pending' && activeTaskId && task?.taskId === activeTaskId) task.status = 'pending';
      if (receipt.status !== 'pending' && activeTaskId && task?.taskId === activeTaskId) {
        task = null; generation++;
        for (const [key, value] of snapshots) if (value.taskId === activeTaskId) dropSnapshot(key);
      }
      if (receipt.status !== 'pending') dropSnapshot(payload.snapshotId);
    }
    signal();
    return receipt;
  }
  async function handle(delivery) {
    const legacy = delivery?.command === 'editor.snapshot' || delivery?.command === 'editor.probe';
    if (!live()) return legacy ? { ok: false } : error('inactive');
    expireClaim();
    if (!validateDelivery(delivery, !legacy)) return legacy ? { ok: false } : error('invalid_request');
    if (legacy) {
      try {
        if (delivery.command === 'editor.probe') {
          const selection = selected(delivery.secondaryTrackId ?? null, true);
          if (!live()) return { ok: false };
          return { tracks: getTracks().filter(track => trackAllowed(track, delivery.secondaryTrackId ?? null))
            .map(track => ({ id: track.id, role: track.role, selectionCount: selection.filter(ref => ref.track_id === track.id).length })) };
        }
        const secondary = delivery.secondaryTrackId ?? null;
        const selection = selected(secondary, true);
        const tracks = getTracks().filter(track => trackAllowed(track, secondary)).map(track => ({ id: track.id, role: track.role,
          segments: (track.segments || []).filter(cue => scope !== 'selection' || fixed.has(refKey({ track_id: track.id, segment_id: cue.id })))
            .map(({ id: cueId, start, end, text: cueText }) => ({ id: cueId, start, end, text: cueText })) }));
        if (!live()) return { ok: false };
        return { tracks, selection: { refs: selection, current: selection[0] || null } };
      } catch { return { ok: false }; }
    }
    if (!payloadValid(delivery.command, delivery.payload)) return error('invalid_request');
    const fingerprint = JSON.stringify(canonical([delivery.command, delivery.secondaryTrackId ?? null, delivery.payload]));
    const previous = requests.get(delivery.requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) return error('request_conflict');
      const result = delivery.command === 'editor.result' || delivery.command === 'editor.nextTask'
        ? await execute(delivery) : await previous.promise;
      return live() ? copy(result) : error('inactive');
    }
    if (requests.size >= MAX_REQUESTS || requestBytes + fingerprint.length > 4 * 1024 * 1024
      || replyBytes > MAX_REPLIES - 128 * 1024) return error('request_limit');
    const entry = { fingerprint, taskId: delivery.command === 'editor.nextTask' ? task?.taskId : null, promise: null };
    entry.promise = Promise.resolve().then(() => execute(delivery)).then(result => {
      if (delivery.command === 'editor.nextTask' || delivery.command === 'editor.result') return result;
      const size = JSON.stringify(result).length;
      if (replyBytes + size > MAX_REPLIES) {
        if (delivery.command === 'editor.context' && result.snapshotId) dropSnapshot(result.snapshotId);
        return error('reply_limit');
      }
      replyBytes += size;
      return result;
    }).catch(() => error('operation_failed'));
    requests.set(delivery.requestId, entry);
    requestBytes += fingerprint.length;
    const result = await entry.promise;
    if (delivery.command === 'editor.nextTask' || delivery.command === 'editor.result') entry.promise = null;
    return live() ? copy(result) : error('inactive');
  }
  return Object.freeze({ handle, dispose, enqueue, cancelTask, checkAuthorization,
    task: () => { expireClaim(); return task && lease() && !pinLost ? { taskId: task.taskId, prompt: task.prompt, status: task.status } : null; } });
}
