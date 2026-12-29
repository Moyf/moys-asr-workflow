import { MaweState } from '../state/editor-state.js';
import { createCueReader, captureIdentityCurrent, listAssets } from './editor-ai-operations.js';
import { aiReviewEnabled } from './editor-ai-preferences.js';
import { submitAiBatch, cancelAiBatch } from './editor-ai-batch.js';

const key = ref => JSON.stringify([ref.track_id, ref.segment_id]);
const randomId = () => crypto.randomUUID();
const localId = id => id.trim() && (id.length <= 256 || (id.length <= 320 && Array.from(id).length <= 160));
const actions = new Set(['replace_text', 'add_review', 'add_marker', 'add_gap', 'set_color', 'bind_sticker']);

// Only an Editor workflow may start a run. Give its producer the detached
// input, not the captures, permissions, callbacks or live project objects.
export function beginAiPipeline({ targets, context = [], permissions = ['replace_text'] }) {
  if (!Array.isArray(targets) || !targets.length || !Array.isArray(context)
      || targets.length + context.length > 10000 || !Array.isArray(permissions)
      || !permissions.length || !permissions.every(action => actions.has(action))) throw new Error('invalid_task');
  const granted = new Set(permissions);
  const { project, projectEpoch, projectLoadGeneration } = MaweState;
  const current = () => !MaweState.projectLoadPending && MaweState.project === project
    && MaweState.projectEpoch === projectEpoch && MaweState.projectLoadGeneration === projectLoadGeneration;
  const review = aiReviewEnabled('internal');
  const assets = new Set(granted.has('bind_sticker') ? listAssets().map(asset => asset.id) : []);
  const captures = new Map(), seen = new Set();
  const read = createCueReader();
  function sample(ref, writable) {
    const capture = read(ref);
    if (!capture || !['main', 'overlay', 'secondary'].includes(capture.role)) throw new Error('target_unavailable');
    const { track_id, segment_id, cue } = capture;
    if (!localId(track_id) || !localId(segment_id)) throw new Error('invalid_ref');
    const id = key(capture);
    if (seen.has(id)) throw new Error('duplicate_ref');
    seen.add(id);
    if (writable) captures.set(id, capture);
    return Object.freeze({ target: Object.freeze({ track_id, segment_id }), start: cue.start, end: cue.end, text: cue.text });
  }
  const input = Object.freeze({ taskId: randomId(), snapshotId: randomId(),
    targets: Object.freeze(targets.map(ref => sample(ref, true))),
    context: Object.freeze(context.map(ref => sample(ref, false))) });
  const scope = { taskId: input.taskId, snapshotId: input.snapshotId, trigger: 'pipeline',
    targets: input.targets.map(row => row.target), context: input.context.map(row => row.target) };
  const batchId = randomId();
  let receipt = null;
  const result = () => receipt && structuredClone(receipt);
  function submit(operations) {
    if (receipt) return result();
    const response = submitAiBatch({
      batchId, source: 'internal', scope, operations,
      current, review: review || aiReviewEnabled('internal'),
      capture: ref => captures.get(key(ref)),
      allowed: op => current() && granted.has(op.action) && captures.has(key(op.target))
        && captureIdentityCurrent(captures.get(key(op.target)))
        && (op.action !== 'bind_sticker' || assets.has(op.assetId)),
      done: final => { receipt = final; captures.clear(); },
    });
    if (response.status === 'busy') return response;
    receipt ??= response;
    return result();
  }
  function cancel() {
    if (receipt) return receipt.status === 'pending' && cancelAiBatch(batchId);
    captures.clear();
    receipt = { status: 'cancelled', batchId, results: [] };
    return true;
  }
  return Object.freeze({ input, submit, result, cancel });
}
