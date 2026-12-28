import { MaweCommands } from '../state/editor-commands.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweState } from '../state/editor-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweAssCuePosition } from '../styles/editor-wiring-ass-cue-position.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { captureCue, readCurrentCue, inspectOperation, applyOperation } from './editor-ai-operations.js';
import { showAiReview, closeAiReview } from './editor-ai-review.js';
import { planEditorBatch } from './editor-ai-task.js';
import { planAiGap } from './editor-ai-gap.js';

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const fields = Object.freeze({ replace_text: ['text'], add_review: ['reason'], add_marker: ['name'],
  add_gap: [], set_color: ['color'], bind_sticker: ['assetId'] });
const clone = value => JSON.parse(JSON.stringify(value));
const refKey = ref => JSON.stringify([ref.track_id, ref.segment_id]);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && !!value.trim();
const safeReason = reason => typeof reason === 'string' && /^[a-z0-9_]{1,80}$/.test(reason) ? reason : 'invalid_operation';
// v2 limits IDs by Unicode code point. Keep the original transport checks;
// only captured local references may need more than 256 UTF-16 code units.
const validId = (id, source) => text(id, 256)
  || (source === 'internal' && text(id, 320) && Array.from(id).length <= 160);
const isValidRef = (ref, source) => isObject(ref) && Object.keys(ref).sort().join(',') === 'segment_id,track_id'
  && validId(ref.track_id, source) && validId(ref.segment_id, source);

export function isAiPanelBusy(state, dom, activeElement) {
  return Boolean(state?.panel?.cuePanelUndoRecord || state?.panel?.cuePanelUndoPushed
    || [dom?.cuePanelStart, dom?.cuePanelDuration].some(input => input && activeElement === input)
    || (activeElement?.matches?.('input, textarea') && activeElement?.closest?.('.markers-item-editor')));
}

export function isAiGestureBusy(state, assDragging) {
  const wave = state?.runtime?.waveformEditor;
  return Boolean(assDragging || wave?.wordDrag || wave?.drag || wave?.createCueDrag
    || wave?.markerDrag || wave?.markerCreateDrag || wave?.gapBoundaryDrag || wave?.gapMoveDrag || wave?.gapRangeDrag);
}

/** @param {{applied: number, skipped: number}} counts @param {string} language */
export function formatAiBatchNotice({ applied, skipped }, language) {
  return language === 'en'
    ? `Applied ${applied}, skipped ${skipped}.${skipped ? ' See AI activity for details.' : ''}${applied ? ' Press Ctrl/Cmd+Z to undo the entire batch.' : ''}`
    : `已应用 ${applied} 条，跳过 ${skipped} 条。${skipped ? '请查看 AI 操作记录。' : ''}${applied ? '可按 Ctrl/Cmd+Z 撤销整批。' : ''}`;
}

/** @typedef {{track_id: string, segment_id: string}} AiCueRef */
/** @typedef {{id: string, action: string, target: AiCueRef, text?: string, reason?: string,
 * name?: string, color?: string, assetId?: string, wordIds?: string[]}} AiBatchOperation */
/** @typedef {{id: string, status: string, reason?: string}} AiBatchItemResult */
/** @typedef {{status: string, batchId: string, results: AiBatchItemResult[]}} AiBatchReceipt */
/** @typedef {{batchId?: string, source?: 'internal'|'external', operations?: AiBatchOperation[],
 * scope?: {taskId: string, snapshotId: string, trigger: string, targets: AiCueRef[], context?: AiCueRef[]},
 * capture?: (ref: AiCueRef) => ReturnType<typeof captureCue>, allowed?: (op: AiBatchOperation) => boolean,
 * current?: () => boolean, guard?: () => boolean, done?: (receipt: AiBatchReceipt) => void, review?: boolean, label?: string}} AiBatchOptions */

function validOperation(op, source) {
  if (!isObject(op) || typeof op.id !== 'string' || !idPattern.test(op.id)
    || !Object.hasOwn(fields, op.action) || !isValidRef(op.target, source)) return false;
  let extra = fields[op.action];
  if (op.action === 'add_gap') {
    if (Object.hasOwn(op, 'text') === Object.hasOwn(op, 'wordIds')) return false;
    extra = [Object.hasOwn(op, 'text') ? 'text' : 'wordIds'];
  }
  const keys = ['id', 'action', 'target', ...extra].sort();
  if (Object.keys(op).sort().join('\0') !== keys.join('\0')) return false;
  if (op.action === 'replace_text') return typeof op.text === 'string' && op.text.length <= 4000;
  if (op.action === 'add_review') return text(op.reason, 300);
  if (op.action === 'add_marker') return text(op.name, 120);
  if (op.action === 'set_color') return typeof op.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(op.color);
  if (op.action === 'bind_sticker') return text(op.assetId, 256);
  if (op.action === 'add_gap') return extra[0] === 'text' ? text(op.text, 4000)
    : Array.isArray(op.wordIds) && op.wordIds.length > 0 && op.wordIds.length <= 1000
      && op.wordIds.every(id => text(id, 256)) && new Set(op.wordIds).size === op.wordIds.length;
  return false;
}

// Active editors contain unsaved text outside the project model. Map their
// indices back to stable IDs before deciding whether this target conflicts.
function hasTargetDraft(state, ref) {
  const tracks = state?.project?.tracks || [];
  const at = (track, index) => track?.id === ref.track_id && track?.segments?.[index]?.id === ref.segment_id;
  const main = tracks.find(track => track.role === 'main');
  const inline = state?.editing?.editingState;
  if (inline && at(main, inline.idx)) return true;
  const extension = state?.editing?.extensionEditingState;
  if (extension && at(tracks.find(track => track.id === extension.trackId), extension.index)) return true;
  const panel = state?.panel;
  if (panel?.cuePanelUndoRecord || panel?.cuePanelUndoPushed) {
    const track = panel.currentCuePanelKind === 'extension'
      ? tracks.find(item => item.id === panel.currentCuePanelTrackId)
      : tracks.find(item => item.role === panel.currentCuePanelKind);
    if (at(track, panel.currentCuePanelIdx)) return true;
  }
  // The waveform quick editor has no stable public target API. Do not risk
  // replacing its unsaved draft while it is open.
  if (state?.runtime?.waveformEditor?.cueQuickEdit) return true;
  return false;
}
const hasInlineDraft = state => Boolean(state?.editing?.editingState || state?.editing?.extensionEditingState);

// The factory uses the same production code in isolated, deterministic tests.
export function createAiBatchController(deps) {
  const records = new Map(), historyIds = new Map(), seenIds = new Set();
  const recordLimit = 200;
  let localId = 0;
  const short = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/(?:https?:\/\/|file:\/\/|[A-Za-z]:[\\/]|\\\\)[^\s]*/gi, '[…]')
    .replace(/(^|\s)\/(?:[^\s/]+\/)+[^\s]*/g, '$1[…]')
    .replace(/\b(?:bearer\s+|(?:api[_-]?key|token|credential)\s*[:=]\s*|sk-)[^\s]+/gi, '[…]').slice(0, 120) : '';
  function rememberDetail(record, id, detail) {
    const size = JSON.stringify(detail).length;
    if ((record.summaryBytes || 0) + size <= 12000) {
      record.summaries[id] = detail;
      record.summaryBytes = (record.summaryBytes || 0) + size;
    } else {
      // Retain navigation for long batches without retaining more subtitle text.
      record.targets ??= Object.create(null);
      record.targets[id] = { trackId: detail.trackId, segmentId: detail.segmentId, start: detail.start };
    }
  }
  // Never replay an evicted batch within a project session. Bound tombstones
  // too, and fail closed when the session limit is reached.
  const idLimit = 4096;
  let pending = null, activeHistory = null, unsubscribe = null, applying = null;
  const safeCall = (fn, ...args) => { try { return fn(...args); } catch { return false; } };
  const editorBusy = () => safeCall(deps.panelBusy) || safeCall(deps.gestureBusy);
  const release = record => { record.entries = null; record.applied = null; record.plan = null; record.current = null; record.allowed = null; record.done = null; record.guard = null; };
  const receipt = record => ({ status: ['undone', 'redone'].includes(record.status) ? 'applied' : record.status,
    batchId: record.batchId, results: clone(record.results) });
  const update = (record, status, results) => {
    record.status = status; record.results = results; record.time = Date.now();
    records.delete(record.batchId); records.set(record.batchId, record);
    while (records.size > recordLimit) {
      const oldest = records.get(records.keys().next().value);
      records.delete(oldest.batchId);
      for (const [id, value] of historyIds) if (value.record === oldest) historyIds.delete(id);
    }
  };
  // A review may commit several independent selections. Keep the original order
  // and exactly one final receipt, even on discard, expiry, or a later failure.
  const combine = (record, results) => {
    if (!record.applied?.size) return results;
    const current = new Map(results.map(item => [item.id, item]));
    return record.results.map(row => record.applied.get(row.id) || current.get(row.id));
  };
  const finish = (record, status, results) => {
    if (record.finished) return receipt(record);
    const prior = record.applied?.size || 0;
    if (prior) {
      results = combine(record, results);
      status = 'applied';
    }
    record.finished = true; update(record, status, results);
    if (pending === record) pending = null;
    const result = receipt(record);
    try { record.done(result); } catch { /* Consumer cannot roll back an applied edit. */ }
    finally { release(record); }
    safeCall(deps.notify, {
      applied: results.filter(item => item.status === 'applied').length - prior,
      skipped: results.filter(item => item.status === 'skipped').length,
    });
    return result;
  };
  function ensureHistory() {
    const history = deps.history();
    if (history === activeHistory) return;
    unsubscribe?.(); historyIds.clear(); activeHistory = history;
    unsubscribe = history.onAiBatchHistory(({ id, state }) => {
      if (state === 'applied' && applying) { historyIds.set(id, applying); return; }
      const group = historyIds.get(id);
      const record = group?.record;
      if (!record || !records.has(record.batchId)) return;
      if (state === 'undone' || state === 'redone') {
        record.historyStates ??= new Map();
        for (const itemId of group.ids) record.historyStates.set(itemId, state);
      }
    });
  }
  function inspect(record, entry, op = entry.op) {
    if (!safeCall(record.current)) return { status: 'conflict', reason: 'expired' };
    if (!safeCall(record.allowed, clone(op))) return { status: 'conflict', reason: 'not_authorized' };
    if (!entry.capture) return { status: 'conflict', reason: 'target_unavailable' };
    if (hasTargetDraft(deps.state(), op.target)) return { status: 'conflict', reason: 'draft_active' };
    const fresh = safeCall(deps.readCurrentCue, op.target);
    if (!fresh || fresh.track_id !== op.target.track_id || fresh.segment_id !== op.target.segment_id)
      return { status: 'conflict', reason: 'target_unavailable' };
    if (entry.capture.track_id !== op.target.track_id || entry.capture.segment_id !== op.target.segment_id
      || !isObject(entry.capture.cue) || !isObject(fresh.cue)) return { status: 'conflict', reason: 'target_unavailable' };
    const dependencies = op.action === 'add_marker' ? ['start']
      : op.action === 'set_color' ? ['color', 'color_group_id', 'color_group_metadata']
        : op.action === 'bind_sticker' ? ['sticker', 'sticker_ref', 'sticker_group_id', 'sticker_group_metadata']
          : ['start', 'end', 'text', ...(op.action === 'add_review' ? [] : ['items'])];
    if (dependencies.some(key => JSON.stringify(entry.capture.cue[key]) !== JSON.stringify(fresh.cue[key])))
      return { status: 'conflict', reason: 'target_changed' };
    const result = safeCall(deps.inspectOperation, op, entry.capture);
    if (!result || !['ok', 'warning', 'conflict', 'invalid'].includes(result.status))
      return { status: 'invalid', reason: 'invalid_operation' };
    return { status: result.status, reason: result.reason ? safeReason(result.reason) : '',
      before: typeof result.before === 'string' ? result.before.slice(0, 4000) : '',
      after: typeof result.after === 'string' ? result.after.slice(0, 4000) : '' };
  }
  function rowFor(record, entry, edited = null) {
    const op = clone(entry.op);
    if (op.action === 'replace_text' && edited && typeof edited.after === 'string') op.text = edited.after;
    const check = !validOperation(op, record.source) ? { status: 'invalid', reason: 'invalid_value' }
      : entry.duplicate ? { status: 'conflict', reason: 'duplicate_operation' } : inspect(record, entry, op);
    const authorized = Boolean(entry.capture && safeCall(record.current) && safeCall(record.allowed, clone(op)));
    const recoverable = authorized && op.action === 'replace_text'
      && ['draft_active', 'target_changed', 'text_changed', 'timing_changed', 'cleanup_scope_exists'].includes(check.reason);
    return { id: op.id, op, status: check.status, reason: check.reason || '',
      before: authorized ? (check.before || (recoverable && typeof entry.capture.cue?.text === 'string' ? entry.capture.cue.text.slice(0, 4000) : '') || '') : '',
      after: !authorized ? '' : edited && op.action === 'replace_text' && typeof edited.after === 'string' ? edited.after
        : (check.after || (recoverable ? op.text : '') || ''),
      trackRole: authorized ? entry.capture.role : undefined,
      start: authorized && Number.isFinite(entry.capture?.cue?.start) ? entry.capture.cue.start : null,
      end: authorized && Number.isFinite(entry.capture?.cue?.end) ? entry.capture.cue.end : null,
      checked: edited ? edited.checked === true && ['ok', 'warning'].includes(check.status)
        && !['conflict', 'invalid'].includes(edited.status) : check.status === 'ok'
        || (record.source === 'internal' && op.action === 'replace_text' && check.status === 'warning') };
  }
  function refresh(record, rows) {
    if (record.finished) return [];
    if (!safeCall(record.guard)) {
      safeCall(deps.closeReview, record.batchId);
      finish(record, 'cancelled', record.entries.map(({ op }) => ({ id: op.id, status: 'skipped', reason: 'expired' })));
      return [];
    }
    const edits = new Map(Array.isArray(rows) ? rows.filter(isObject).map(row => [row.id, row]) : []);
    return record.entries.map(entry => rowFor(record, entry, edits.get(entry.op.id)));
  }
  function apply(record, selectedRows, options = {}) {
    if (record.finished || pending !== record) return true;
    if (!safeCall(record.current) || !safeCall(record.guard)) { finish(record, 'cancelled', record.entries.map(({ op }) => ({ id: op.id, status: 'skipped', reason: 'expired' }))); return true; }
    if (editorBusy()) return false;
    const selected = new Map();
    for (const row of Array.isArray(selectedRows) ? selectedRows : []) {
      if (isObject(row) && typeof row.id === 'string' && !selected.has(row.id)) selected.set(row.id, row);
    }
    let rows = record.entries.map(entry => rowFor(record, entry, selected.get(entry.op.id)));
    const selectedIds = new Set(selected.keys());
    // A text edit invalidates the word projection used by a gap on the same cue.
    const textTargets = new Set(rows.filter(row => selectedIds.has(row.id) && row.op.action === 'replace_text'
      && ['ok', 'warning'].includes(row.status)).map(row => refKey(row.op.target)));
    rows = rows.map(row => selectedIds.has(row.id) && row.op.action === 'add_gap' && textTargets.has(refKey(row.op.target))
      ? { ...row, status: 'conflict', reason: 'text_gap_dependency' } : row);
    const candidates = rows.filter(row => selectedIds.has(row.id) && ['ok', 'warning'].includes(row.status));
    if (candidates.length && hasInlineDraft(deps.state())) return false;
    if (candidates.some(row => row.op.action === 'add_gap') && options?.gapConfirmed !== true) return false;
    const results = rows.map(row => ({ id: row.id, status: 'skipped',
      reason: ['conflict', 'invalid'].includes(row.status) ? row.reason || 'invalid_operation'
        : !selectedIds.has(row.id) ? 'not_selected' : row.reason || 'not_applied' }));
    const entriesById = new Map(record.entries.map(entry => [entry.op.id, entry]));
    const resultsById = new Map(results.map(result => [result.id, result]));
    const complete = () => record.plan?.finish(record.batchId, combine(record, results))
      ?? { status: results.some(item => item.status === 'applied') ? 'applied' : 'skipped', results };
    if (!candidates.length) {
      const skipped = complete();
      finish(record, skipped.status, skipped.results);
      return true;
    }
    let completed;
    const group = { record, ids: new Set() };
    const priorBytes = record.summaryBytes || 0;
    let guardExpired = false;
    try {
      ensureHistory(); applying = group;
      deps.commands().run(record.label, () => {
        if (editorBusy()) throw new Error('ai_panel_busy');
        // Before-begin listeners may have committed a draft or invalidated the
        // session; check each item again inside the synchronous transaction.
        const ordered = [...candidates.filter(row => row.op.action === 'add_review'), ...candidates.filter(row => row.op.action !== 'add_review')];
        for (const row of ordered) {
          if (record.finished || pending !== record) throw new Error('Batch cancelled during application');
          const entry = entriesById.get(row.id);
          const result = resultsById.get(row.id);
          const check = inspect(record, entry, row.op);
          if (record.finished || pending !== record) throw new Error('Batch cancelled during application');
          if (!['ok', 'warning'].includes(check.status)) { result.reason = check.reason || 'conflict'; continue; }
          const gapPlan = row.op.action === 'add_gap' ? safeCall(deps.planGap, entry.capture.cue, row.op) : null;
          if (deps.applyOperation(row.op, entry.capture) === true) {
            result.status = 'applied'; delete result.reason;
            group.ids.add(row.id);
            const cue = entry.capture.cue;
            let after = row.op.action === 'replace_text' ? row.op.text
              : row.op.action === 'add_marker' ? row.op.name : row.op.action === 'add_review' ? row.op.reason
                : row.op.action === 'set_color' ? row.op.color : row.op.action === 'bind_sticker' ? check.after
                  : gapPlan?.status === 'ok' ? gapPlan.range?.cleanup_scope?.text : '';
            if (row.op.action === 'bind_sticker' && /[\\/]/.test(after || '')) after = '';
            const validGap = gapPlan?.status === 'ok' && Number.isSafeInteger(gapPlan.range?.start)
              && Number.isSafeInteger(gapPlan.range?.end) && gapPlan.range.start >= 0 && gapPlan.range.end > gapPlan.range.start;
            const detail = { start: row.op.action === 'add_gap' ? (validGap ? gapPlan.range.start : null)
              : Number.isFinite(cue.start) ? cue.start : null,
              ...(row.op.action === 'add_gap' ? { end: validGap ? gapPlan.range.end : null } : {}), before: short(cue.text), after: short(after),
              trackId: row.op.target.track_id, segmentId: row.op.target.segment_id };
            rememberDetail(record, row.id, detail);
          }
          else result.reason = 'not_applied';
        }
        // Validate the actual commit set while a failure can still roll back.
        completed = complete();
      }, { aiBatch: true, guard: () => {
        guardExpired = !safeCall(record.guard);
        return !guardExpired && !editorBusy() && !hasInlineDraft(deps.state());
      } });
    } catch (error) {
      for (const id of group.ids) {
        delete record.summaries[id];
        if (record.targets) delete record.targets[id];
      }
      record.summaryBytes = priorBytes;
      if (error?.message === 'ai_panel_busy') {
        if (guardExpired) { finish(record, 'cancelled', results); return true; }
        return false;
      }
      for (const result of results) if (result.status === 'applied') { result.status = 'skipped'; result.reason = 'batch_failed'; }
      finish(record, 'rejected', results); return true;
    } finally { applying = null; }
    if (options.keepRemaining && group.ids.size && rows.some(row => !selectedIds.has(row.id))) {
      record.applied ??= new Map();
      for (const result of results) if (result.status === 'applied') record.applied.set(result.id, result);
      record.entries = record.entries.filter(entry => !group.ids.has(entry.op.id));
      update(record, 'pending', record.results.map(item => record.applied.get(item.id) || item));
      safeCall(deps.notify, { applied: group.ids.size, skipped: 0 });
      return { remaining: record.entries.length, applied: group.ids.size };
    }
    finish(record, completed.status, completed.results);
    return true;
  }
  /** @param {AiBatchOptions} [options] */
  function submitAiBatch({ batchId, source, scope, operations, capture, allowed, current, guard, done, review, label } = {}) {
    const invalid = { status: 'rejected', batchId: typeof batchId === 'string' ? batchId : '', results: [] };
    if (typeof batchId !== 'string' || !idPattern.test(batchId) || !['external', 'internal'].includes(source) || typeof capture !== 'function'
      || typeof allowed !== 'function' || typeof current !== 'function' || typeof done !== 'function'
      || (guard !== undefined && typeof guard !== 'function') || typeof review !== 'boolean' || !Array.isArray(operations) || operations.length < 1
      || (source === 'external' && operations.length > 100)
      || !operations.every(op => validOperation(op, source)) || new Set(operations.map(op => op.id)).size !== operations.length) {
      if (typeof done === 'function') safeCall(done, invalid);
      return invalid;
    }
    if (records.has(batchId)) return receipt(records.get(batchId));
    if (seenIds.has(batchId) || seenIds.size >= idLimit) {
      const result = { ...invalid, results: operations.map(op => ({ id: op.id, status: 'skipped',
        reason: seenIds.has(batchId) ? 'replay_expired' : 'session_limit' })) };
      safeCall(done, result); return result;
    }
    if (pending || editorBusy()) return { status: 'busy', batchId, results: operations.map(op => ({ id: op.id, status: 'skipped', reason: 'busy' })) };
    if (!safeCall(current)) {
      const record = { batchId, source, label: typeof label === 'string' && label.length <= 120 ? label : 'AI 编辑',
        actions: Object.fromEntries(operations.map(op => [op.id, op.action])), done, finished: false };
      seenIds.add(batchId);
      return finish(record, 'cancelled', operations.map(op => ({ id: op.id, status: 'skipped', reason: 'expired' })));
    }
    const ops = clone(operations), seen = new Set();
    let plan;
    try {
      plan = deps.planTask?.(scope, source, ops);
    } catch {
      safeCall(done, invalid);
      return invalid;
    }
    const permitted = op => (!plan || plan.accepts(op.id)) && allowed(op);
    const record = { batchId, source, label: typeof label === 'string' && label.length <= 120 ? label : 'AI 编辑',
      current, guard: guard || current, plan, done, allowed: permitted,
      summaries: Object.create(null), actions: Object.fromEntries(ops.map(op => [op.id, op.action])), entries: ops.map(op => {
        const key = `${refKey(op.target)}\0${op.action}`;
        const duplicate = seen.has(key); seen.add(key);
        return { op, duplicate, capture: safeCall(permitted, clone(op)) ? safeCall(capture, clone(op.target)) : null };
      }), status: 'pending', results: [], time: Date.now(), finished: false };
    const rows = record.entries.map(entry => rowFor(record, entry));
    if (!safeCall(record.guard)) {
      seenIds.add(batchId);
      return finish(record, 'cancelled', ops.map(op => ({ id: op.id, status: 'skipped', reason: 'expired' })));
    }
    const mustReview = review || ops.some(op => ['set_color', 'bind_sticker', 'add_gap'].includes(op.action));
    if (hasInlineDraft(deps.state()) && (mustReview || rows.some(row => row.checked))) {
      release(record);
      return { status: 'busy', batchId, results: ops.map(op => ({ id: op.id, status: 'skipped', reason: 'busy' })) };
    }
    update(record, 'pending', rows.map(row => ({ id: row.id, status: 'pending', ...(row.reason ? { reason: row.reason } : {}) })));
    seenIds.add(batchId);
    pending = record;
    if (mustReview) {
      const accepted = safeCall(deps.showReview, { batchId, label: record.label, source, rows,
        refresh: next => refresh(record, next), apply: (next, options) => apply(record, next, options),
        cancel: () => { if (!record.finished) finish(record, 'cancelled', record.entries.map(({ op }) => ({ id: op.id, status: 'skipped', reason: record.applied?.size ? 'not_selected' : 'cancelled' }))); } });
      if (!accepted && !record.finished) {
        pending = null; records.delete(batchId); seenIds.delete(batchId); record.finished = true; release(record);
        return { status: 'busy', batchId, results: ops.map(op => ({ id: op.id, status: 'skipped', reason: 'busy' })) };
      }
      return receipt(record);
    }
    if (!apply(record, rows.filter(row => row.checked))) {
      pending = null; records.delete(batchId); seenIds.delete(batchId); record.finished = true; release(record);
      return { status: 'busy', batchId, results: ops.map(op => ({ id: op.id, status: 'skipped', reason: 'busy' })) };
    }
    return receipt(record);
  }
  function cancelAiBatch(batchId) {
    if (!pending || pending.batchId !== batchId) return false;
    const record = pending; safeCall(deps.closeReview, batchId);
    finish(record, 'cancelled', record.entries.map(({ op }) => ({ id: op.id, status: 'skipped', reason: 'cancelled' })));
    return true;
  }
  // Structure, timing and translation commands publish ordinary undo records.
  // Keep just the same bounded, redacted summary as a reviewed text batch.
  function recordLocalAiChange(undo, label, trackId, changes) {
    if (!undo || !trackId || !changes.length) return;
    ensureHistory();
    const batchId = 'local:' + ++localId;
    const record = { batchId, label, source: 'internal', actions: {}, summaries: Object.create(null), finished: true };
    const results = [];
    for (const { segment, before, after = segment?.text, action = 'structure' } of changes) {
      if (!segment?.id) continue;
      const id = String(results.length);
      record.actions[id] = action;
      rememberDetail(record, id, { trackId, segmentId: segment.id, start: segment.start,
        before: short(before), after: short(after) });
      results.push({ id, status: 'applied' });
    }
    if (!results.length) return;
    undo.aiChangeId = batchId;
    historyIds.set(batchId, { record, ids: results.map(row => row.id) });
    update(record, 'applied', results);
  }
  function getAiRecords() {
    return [...records.values()].reverse().map(({ label, batchId, source, status, results, time, actions, summaries, targets, historyStates }) => {
      const applied = results.filter(item => item.status === 'applied');
      const all = value => applied.length && applied.every(item => historyStates?.get(item.id) === value);
      const displayStatus = status === 'pending' ? status : all('undone') ? 'undone' : all('redone') ? 'redone' : status;
      return { label, batchId, source, status: displayStatus, results: results.map(item => ({ ...item,
        status: historyStates?.get(item.id) || item.status, action: actions[item.id],
        ...(targets?.[item.id] ? { target: { ...targets[item.id] } } : {}),
        ...(summaries?.[item.id] ? { detail: { ...summaries[item.id] } } : {}) })), time };
    });
  }
  function clearAiRecords() {
    if (pending) cancelAiBatch(pending.batchId);
    records.clear(); historyIds.clear(); seenIds.clear();
  }
  return Object.freeze({ submitAiBatch, cancelAiBatch, getAiRecords, clearAiRecords, recordLocalAiChange });
}

const controller = createAiBatchController({
  planTask: planEditorBatch,
  state: () => MaweState, commands: () => MaweCommands, history: () => MaweHistory,
  panelBusy: () => isAiPanelBusy(MaweState, MaweDom, typeof document !== 'undefined' ? document.activeElement : null),
  gestureBusy: () => isAiGestureBusy(MaweState, MaweAssCuePosition?.dragging),
  readCurrentCue, inspectOperation, applyOperation, planGap: planAiGap, showReview: showAiReview, closeReview: closeAiReview,
  notify: counts => MaweHint?.flashHint(formatAiBatchNotice(counts, MAWE_I18N?.language), counts.applied ? 'success' : 'info'),
});
export const { submitAiBatch, cancelAiBatch, getAiRecords, clearAiRecords, recordLocalAiChange } = controller;
