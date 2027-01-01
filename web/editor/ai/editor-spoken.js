import { MaweBoot } from '../boot/editor-boot.js';
import { MaweState } from '../state/editor-state.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { AsrGapRemoveCore } from '../../shared/gap-remove-core.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweAiSettings } from './editor-ai-settings.js';
import { MaweAiTasks } from './editor-ai-tasks.js';
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';
import { reviewPlan, editPart } from './editor-ai-local-plan.js';
import { localEligible, referencedIds } from './editor-ai-local-apply.js';
import { planAiGap } from './editor-ai-gap.js';
import { MaweAiPreview } from './editor-ai-preview.js';
import { createCueReader, inspectOperation, applyOperation } from './editor-ai-operations.js';
import { submitAiBatch } from './editor-ai-batch.js';
import { proofreadBatches } from './editor-check-rules.js';
import { jumpToAiCue } from './editor-ai-activity.js';
import { clock } from './editor-ai-manuscript.js';

const main = () => AsrEditorUtils.getMainTrack(MaweBoot.DATA);
const el = key => document.getElementById('spoken-' + key);
const field = key => /** @type {HTMLInputElement} */ (el(key));
const title = () => MAWE_I18N.t('ui.ai.spoken.tab');
const names = {
  filler: () => MAWE_I18N.t('ui.ai.spoken.filler'),
  restart: () => MAWE_I18N.t('ui.ai.spoken.restart'),
  retake: () => MAWE_I18N.t('ui.ai.spoken.retake'),
  review: () => MAWE_I18N.t('ui.ai.spoken.review'),
  chapter: () => MAWE_I18N.t('ui.ai.spoken.chapter'),
  key: () => MAWE_I18N.t('ui.ai.spoken.key'),
  highlight: () => MAWE_I18N.t('ui.ai.spoken.highlight'),
};
const cuts = new Set(['filler', 'restart', 'retake']);

function matches(row) {
  const cue = main().segments[row.index];
  return cue && !cue.disabled && cue.id === row.id && cue.text === row.text
    && cue.start === row.start && cue.end === row.end && JSON.stringify(cue.items) === row.items;
}

// Locate the exact occurrence in the original timed words, including when
// the next word is identical. Never interpolate partial words or timestamps.
function gapWords(segment, prefix, quote) {
  if (!Array.isArray(segment.items)) return [];
  let offset = 0;
  const ids = [];
  for (const [i, item] of segment.items.entries()) {
    if (typeof item?.text !== 'string') return [];
    const end = offset + item.text.length;
    if (offset >= prefix.length && end <= prefix.length + quote.length) ids.push('w' + i);
    offset = end;
  }
  return ids;
}

// A manual audio cut doesn't change the text compared by the model.
function retakeIntact(s) {
  if (s.kind !== 'retake') return true;
  if (!s.next) return false;
  const removed = AsrGapRemoveCore.clipRemovedGapRanges(
    MaweGapRemoveData.getRemovedGapRanges(), s.next.start, s.next.end);
  if (!removed.length) return true;
  const words = AsrGapRemoveCore.reliableCleanupItems(main().segments[s.next.index]);
  // A cut entirely between reliably timed words preserves the take.
  return words.length > 0 && !words.some(w => removed.some(r => r.start < w.end && r.end > w.start));
}

function proposal(s, gap) {
  const { row, kind, prefix, quote, reason } = s;
  const review = message => ({ action: 'add_review', reason: [message, reason].filter(Boolean).join(' ').slice(0, 300) });
  if (kind === 'review') return review('');
  if (!cuts.has(kind)) return { action: 'add_marker', name: names[kind]() + ' · ' + s.title };
  if (typeof prefix !== 'string' || !row.text.startsWith(prefix + quote) || !quote.trim()) return review(MAWE_I18N.t('ui.ai.spoken.lost'));
  if (gap) {
    if (!retakeIntact(s)) return review(MAWE_I18N.t('ui.ai.spoken.retakeCut'));
    const wordIds = gapWords(main().segments[row.index], prefix, quote);
    const op = { action: 'add_gap', target: s.ref, wordIds };
    const words = main().segments[row.index].items || [];
    const exact = wordIds.map(id => words[Number(id.slice(1))].text).join('') === quote;
    if (!exact) return review(MAWE_I18N.t('ui.ai.spoken.gap'));
    const removed = new Set(wordIds);
    const keptMs = words.reduce((ms, word, i) => ms + (removed.has('w' + i) ? 0 : word.end - word.start), 0);
    if ((kind === 'retake' || keptMs >= 100) && inspectOperation(op, s.capture).status === 'ok') return op;
    return review(MAWE_I18N.t('ui.ai.spoken.gap'));
  }
  if (kind === 'retake') return review(MAWE_I18N.t('ui.ai.spoken.whole'));
  const text = (prefix + row.text.slice(prefix.length + quote.length)).trim();
  return text ? { action: 'replace_text', text } : review(MAWE_I18N.t('ui.ai.spoken.whole'));
}

function node(tag, text = '') {
  const item = document.createElement(tag);
  item.textContent = text;
  return item;
}

export function wireSpoken(close, modelKey, busy) {
  const modes = /** @type {HTMLInputElement[]} */ ([...document.querySelectorAll('#spoken-modes input')]);
  let batch = null;
  const general = document.getElementById('mc-general');
  const spoken = document.getElementById('mc-spoken');
  const available = job => job && MaweAiTextTasks.taskContextCurrent(job.context)
    && MaweAiSettings.aiEnabled() && job.model === modelKey();
  const selection = () => {
    const all = field('scope').value === 'all';
    const selected = MaweState.selection.indices('main');
    return main().segments.flatMap((cue, index) =>
      !cue.disabled && cue.text.trim() && (all || selected.has(index)) ? [index] : []);
  };
  function options(show) {
    el('options').hidden = !show;
    el('config').hidden = show;
    el('run').hidden = !show && !batch?.remaining.length;
  }
  function sync() {
    const running = Boolean(batch?.running);
    const n = batch?.remaining.length ? batch.rows.length : selection().length;
    el('count').textContent = MAWE_I18N.t('ui.ai.spoken.total', n);
    field('scope').disabled = running;
    for (const input of modes) input.disabled = running;
    field('run').disabled = !running && (!n || !modes.some(input => input.checked));
    el('run').textContent = (running ? MAWE_I18N.t('ui.ai.spoken.stop') : batch?.remaining.length ? MAWE_I18N.t('ui.ai.spoken.resume') : MAWE_I18N.t('ui.ai.spoken.run'));
  }
  function selectTab(show) {
    if (batch?.running && !show) return;
    document.getElementById('mc-inspect').hidden = show;
    el('panel').hidden = !show;
    general.setAttribute('aria-pressed', String(!show));
    spoken.setAttribute('aria-pressed', String(show));
    if (show) open();
  }
  function clear() {
    const job = batch;
    batch = null;
    options(true);
    if (job?.running && job.task && job.task === MaweAiTasks.active) void MaweAiTasks.cancelCurrent();
    el('progress').textContent = el('error').textContent = '';
    el('report').hidden = true;
    el('list').replaceChildren();
    field('method').value = 'text';
    general.removeAttribute('disabled');
  }
  const fresh = s => matches(s.row) && (!s.next || matches(s.next));
  function updateSelection() {
    const n = batch.results.filter(s => s.selected).length;
    field('all').checked = n === batch.results.length;
    field('all').indeterminate = n > 0 && !field('all').checked;
    field('review').disabled = !n;
    field('local').disabled = !n;
    el('review').textContent = MAWE_I18N.t('ui.ai.spoken.check', n);
  }
  function report() {
    const job = batch;
    if (!job || job.running) return;
    const gap = field('method').value === 'gap';
    el('report').hidden = !job.results.length;
    if (!job.results.length) return;
    field('method').hidden = !job.results.some(s => cuts.has(s.kind));
    el('note').textContent = field('method').hidden ? MAWE_I18N.t('ui.ai.spoken.markNote') : (gap ? MAWE_I18N.t('ui.ai.spoken.gapNote')
      : MAWE_I18N.t('ui.ai.spoken.textNote'));
    const list = el('list');
    list.replaceChildren();
    let marks = 0, edits = 0;
    for (const s of job.results) {
      const stale = !fresh(s);
      const op = stale ? null : proposal(s, gap);
      if (op?.action === 'add_marker') marks++;
      if (op?.action === 'replace_text' || op?.action === 'add_gap') edits++;
      const card = node('article');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.disabled = stale;
      if (stale) s.selected = false;
      check.checked = s.selected;
      check.setAttribute('aria-label', names[s.kind]() + ' #' + (s.row.index + 1));
      check.onchange = () => { s.selected = check.checked; updateSelection(); };
      const jump = document.createElement('button');
      jump.type = 'button';
      jump.disabled = stale;
      const head = node('span');
      head.append(node('b', names[s.kind]()), node('time', '#' + (s.row.index + 1) + ' · ' + clock(s.row.start)));
      const line = node('span');
      line.className = 'activity-change';
      if (stale) line.textContent = MAWE_I18N.t('ui.the.source.cue.was.edited.or.deleted');
      else if (op.action === 'replace_text' || op.action === 'add_gap') {
        // An ordinary diff can highlight the second take when both are identical.
        line.append(s.prefix, node('del', s.quote), s.row.text.slice(s.prefix.length + s.quote.length));
        if (op.action === 'add_gap') line.append(node('small', MAWE_I18N.t('ui.ai.scan.cut')));
      }
      else line.textContent = op.name || s.quote;
      jump.append(head, line, node('small', op?.reason || s.reason));
      jump.onclick = () => {
        if (!available(job) || !fresh(s)) { open(); return; }
        jumpToAiCue({ track: main(), index: s.row.index, segment: main().segments[s.row.index] });
      };
      card.append(check, jump);
      list.append(card);
    }
    el('summary').textContent = MAWE_I18N.t('ui.ai.spoken.summary', edits, marks,
      job.results.filter(fresh).length - edits - marks);
    updateSelection();
  }
  function open() {
    if (el('panel').hidden) return;
    if (batch && !available(batch)) clear();
    sync();
    report();
  }
  function progress(job) {
    el('progress').textContent = MAWE_I18N.t('ui.ai.spoken.progress', job.offset, job.rows.length);
  }
  function newJob() {
    const rows = selection().map(index => {
      const { id, text, start, end, items } = main().segments[index];
      return { id, text, start, end, index, items: JSON.stringify(items) };
    });
    clear();
    return { context: MaweAiTextTasks.captureTaskContext(), model: modelKey(), rows,
      modes: modes.filter(input => input.checked).map(input => input.value),
      remaining: proofreadBatches(rows), offset: 0, results: [], skipped: 0, running: false, task: null };
  }
  async function run() {
    if (batch?.running) {
      batch.running = false;
      if (batch.task && MaweAiTasks.active === batch.task) void MaweAiTasks.cancelCurrent();
      general.removeAttribute('disabled');
      sync();
      report();
      return;
    }
    if (busy('spoken-error') || !MaweAiSettings.aiEnabled() || MaweState.projectLoadPending) return;
    if (!MaweAiSettings.selectedProvider()?.model) { el('error').textContent = MAWE_I18N.t('ui.ai.lab.check.settings'); return; }
    if (!batch?.remaining.length || !available(batch)) batch = newJob();
    const job = batch;
    const reader = createCueReader();
    job.running = true;
    options(true);
    general.setAttribute('disabled', '');
    el('error').textContent = '';
    el('report').hidden = true;
    sync();
    progress(job);
    try {
      while (job.remaining.length) {
        const targets = job.remaining.slice(0, MaweAiTasks.batchLimit());
        const windows = targets.map(group => {
          const start = job.rows.indexOf(group[0]), end = start + group.length;
          const from = Math.max(0, start - 3);
          const rows = job.rows.slice(from, end + 3);
          if (!available(job) || !rows.every(matches)) throw new Error(MAWE_I18N.t('ui.ai.spoken.stale'));
          const cues = rows.map((row, i) => ({ id: 'q' + i, text: row.text,
            contextOnly: from + i < start || from + i >= end,
            breakBefore: i > 0 && row.index !== rows[i - 1].index + 1 }));
          return { rows, cues };
        });
        const promise = MaweAiTasks.runWindow('ai-spoken', { modes: job.modes },
          windows.map(({ cues }) => ({ cues })), title(), job.offset, job.rows.length, (n, result) => {
            if (batch !== job || !job.running) return;
            const { rows, cues } = windows[n];
            if (!available(job) || !rows.every(matches)) throw new Error(MAWE_I18N.t('ui.ai.spoken.stale'));
            if (!Array.isArray(result.suggestions)) throw new Error(MAWE_I18N.t('ui.ai.spoken.invalid'));
            for (const suggestion of result.suggestions) {
              const i = cues.findIndex(c => c.id === suggestion.id && !c.contextOnly);
              if (i < 0 || !Object.hasOwn(names, suggestion.kind)) continue;
              const row = rows[i];
              const ref = { track_id: main().id, segment_id: row.id };
              const capture = reader(ref);
              if (!capture) { job.skipped++; continue; }
              job.results.push({ ...suggestion, ref, capture, row, next: suggestion.nextId ? rows[i + 1] : null, selected: true });
            }
            job.skipped += result.skipped || 0;
            job.remaining.splice(job.remaining.indexOf(targets[n]), 1);
            job.offset += targets[n].length;
            progress(job);
          });
        job.task = MaweAiTasks.active;
        await promise;
        if (batch !== job || !job.running) return;
      }
      if (!job.results.length) el('progress').textContent = MAWE_I18N.t('ui.ai.spoken.none');
      if (job.skipped) el('error').textContent = MAWE_I18N.t('ui.ai.spoken.ignored', job.skipped);
    } catch (error) {
      if (batch === job && job.running) {
        el('error').textContent = error.message;
        if (!available(job) || !job.rows.every(matches)) job.remaining = [];
      }
    } finally {
      if (batch === job && job.running) {
        job.running = false;
        general.removeAttribute('disabled');
        sync();
        job.results.sort((a, b) => a.row.index - b.row.index);
        if (job.results.length && !job.remaining.length) options(false);
        report();
        if (document.getElementById('moy-dialog').hidden || document.getElementById('moy-check').hidden) {
          MaweHint.flashHint(MAWE_I18N.t('ui.ai.scan.done'));
        }
      }
    }
  }
  function localReview() {
    const job = batch;
    if (!job || job.running || busy('spoken-error')) return;
    const selected = job.results.filter(s => s.selected);
    if (!selected.length || !available(job) || !selected.every(fresh)) {
      el('error').textContent = MAWE_I18N.t('ui.ai.spoken.stale');
      return;
    }
    const refs = referencedIds(MaweBoot.DATA);
    const used = new Set(), link = new Map();
    const rows = selected.map((s, id) => {
      const original = main().segments[s.row.index];
      const target = { target: s.ref, id: 'spoken-' + id };
      let op = { ...proposal(s, false), ...target };
      const voice = proposal(s, true);
      const range = voice.action === 'add_gap' ? planAiGap(original, voice).range : null;
      const useGap = field('method').value === 'gap';
      if (useGap && !range && voice.action === 'add_review') op = { ...voice, ...target };
      // A complete retake keeps its source cue. Its exact word scope is
      // applied through add_gap, never a replacement with empty text.
      const retake = useGap && s.kind === 'retake' && range ? s.next : null;
      const marker = !retake && op.action !== 'replace_text';
      const after = ('text' in op && op.text) || ('name' in op && op.name) || ('reason' in op && op.reason) || '';
      const gap = !marker && range ? { start: range.start, end: range.end, enabled: useGap } : null;
      // Keep the precise occurrence picked by the spoken task. A generic
      // diff cannot tell which of two identical takes was removed.
      let part = marker || retake ? original : editPart(original, after);
      if (!marker && !retake && range?.cleanup_scope) {
        const { item_start, item_end } = range.cleanup_scope;
        const items = original.items.filter((_, i) => i < item_start || i >= item_end);
        if (items.map(item => item.text).join('') === after) part = { ...original, text: after, items };
      }
      const local = reviewPlan(marker ? '标记' : '口播清理', [original], [part || original], gap);
      if (!marker) Object.assign(local, { removal: { prefix: s.prefix, quote: s.quote } });
      Object.assign(local, { retake });
      local.marker = marker;
      local.reason = s.reason;
      const blocked = !marker && (!part || (!retake && !localEligible([original], refs)) || used.has(original.id));
      if (!marker) used.add(original.id);
      link.set(id, { s, op, blocked, voice: { ...voice, ...target } });
      return { id, index: s.row.index, start: original.start, end: original.end, before: original.text,
        after, checked: false, structuralChange: true, local };
    });
    const operation = row => {
      const { op, voice } = link.get(row.id);
      return row.local.retake && row.local.draft.gap.enabled ? voice : op;
    };
    const refresh = drafts => drafts.map(row => {
      const { s, blocked } = link.get(row.id);
      const op = operation(row);
      const duplicate = (op.action === 'add_marker' || op.action === 'add_review') && MaweBoot.DATA.markers?.some(m => m.start === s.row.start
        && (op.name ? m.name === op.name : m.review?.reason === op.reason));
      const check = inspectOperation(op, s.capture);
      const conflict = blocked || !!duplicate || job !== batch || !available(job) || !fresh(s)
        || (op.action === 'add_gap' ? check.status !== 'ok' || !retakeIntact(s) : !['ok', 'warning'].includes(check.status));
      return { ...row, conflict, reason: conflict ? MAWE_I18N.t('ui.ai.waveform.binding') : '' };
    });
    const local = {
      kind: 'spoken', context: job.context,
      applySpoken(row) {
        const { s } = link.get(row.id);
        const op = operation(row);
        if (!fresh(s) || (op.action === 'add_gap' && !retakeIntact(s))) return false;
        return applyOperation(op, s.capture) && op.action;
      },
      done(ids) {
        if (job !== batch) return;
        const used = new Set(ids.map(id => link.get(id).s));
        job.results = job.results.filter(s => !used.has(s));
        if (!job.results.length) options(true);
        report();
      },
    };
    if (!MaweAiPreview.present({ label: title(), rows: refresh(rows), local, refresh, apply: () => [] })) {
      el('error').textContent = MAWE_I18N.t('ui.ai.scan.busy');
      return;
    }
    close();
    MaweAiPreview.open();
  }
  function review() {
    const job = batch;
    if (!job || job.running || busy('spoken-error')) return;
    const selected = job.results.filter(s => s.selected);
    if (!available(job) || !selected.every(fresh)) {
      open();
      el('error').textContent = MAWE_I18N.t('ui.ai.spoken.stale');
      return;
    }
    const targets = new Map(), byId = new Map(), operations = [];
    const gap = field('method').value === 'gap';
    for (const s of selected) {
      const op = proposal(s, gap);
      if (op.action === 'add_marker' && MaweBoot.DATA.markers?.some(m => m.start === s.row.start && m.name === op.name)) continue;
      if (op.action === 'add_review' && MaweBoot.DATA.markers?.some(m => m.start === s.row.start && m.review?.reason === op.reason)) continue;
      const id = 'spoken-' + operations.length;
      targets.set(s.row.id, s);
      byId.set(id, s);
      operations.push({ ...op, id, target: s.ref });
    }
    if (!operations.length) { el('error').textContent = MAWE_I18N.t('ui.ai.scan.noMark'); return; }
    const receipt = submitAiBatch({
      batchId: crypto.randomUUID(), source: 'internal', label: title(), review: true, operations,
      scope: { taskId: crypto.randomUUID(), snapshotId: crypto.randomUUID(), trigger: 'direct',
        targets: [...targets.values()].map(s => s.ref) },
      capture: ref => targets.get(ref.segment_id)?.capture,
      current: () => MaweAiTextTasks.taskContextCurrent(job.context),
      allowed: op => {
        const suggestion = byId.get(op.id);
        return fresh(suggestion) && (op.action !== 'add_gap' || retakeIntact(suggestion));
      },
      done: receipt => {
        if (job !== batch) return;
        const applied = new Set(receipt.results.filter(r => r.status === 'applied').map(r => byId.get(r.id)));
        job.results = job.results.filter(s => !applied.has(s));
        if (!job.results.length) options(true);
        report();
      },
    });
    if (receipt.status === 'pending') close();
    else el('error').textContent = MAWE_I18N.t('ui.ai.scan.busy');
  }
  general.onclick = () => selectTab(false);
  spoken.onclick = () => selectTab(true);
  el('config').onclick = () => { options(true); sync(); };
  for (const control of [...modes, field('scope')]) control.onchange = () => {
    if (batch) batch.remaining = [];
    sync();
  };
  el('run').onclick = run;
  el('method').onchange = report;
  field('all').onchange = () => {
    for (const s of batch.results) s.selected = field('all').checked && fresh(s);
    report();
  };
  el('local').onclick = localReview;
  el('review').onclick = review;
  return {
    open, reset() { clear(); selectTab(false); },
    selectionChanged() { if (!el('panel').hidden && !batch?.running) sync(); },
  };
}
