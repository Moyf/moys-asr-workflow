import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { syncSegmentTimebase } from '../cues/editor-timeline.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { AsrEditorUtils as utils } from '../../shared/editor-utils.js';
import { AsrGapRemoveCore as gaps } from '../../shared/gap-remove-core.js';
import { checkedInlineBoldRanges, inlineBoldCrc32 } from '../../shared/utils/inline-bold.js';
import { recordLocalAiChange } from './editor-ai-batch.js';
import { readSource } from './editor-ai-local-plan.js';

export function referencedIds(data) {
  const refs = new Set();
  const scan = value => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.segment_id === 'string') refs.add(value.segment_id);
    if (Array.isArray(value)) value.forEach(scan);
    else Object.values(value).forEach(scan);
  };
  for (const [key, value] of Object.entries(data)) {
    if (!['waveform', 'waveform_reapeaks', 'spectral', 'loudness'].includes(key)) scan(value);
  }
  return refs;
}

export function localBoundary() {
  const data = MaweBoot.DATA;
  return JSON.stringify([data.timebase, data.gap_remove]);
}

export function localEligible(originals, refs) {
  if (originals.length > 1) {
    const fields = ['id', 'text', 'items', 'start', 'end', 'start_frame', 'end_frame', '_dirty'];
    const metadata = cue => JSON.stringify(Object.entries(cue).filter(([key]) => !fields.includes(key)));
    const first = metadata(originals[0]);
    if (originals.some(cue => metadata(cue) !== first)) return false;
  }
  return MaweBoot.DATA.timebase?.unit !== 'frames' && originals.every(cue => cue.id
    && !refs.has(cue.id) && !cue.disabled && !cue.inline_color && !cue.inline_bold);
}

function materialize(original, part, id) {
  const { plain, runs, valid } = readSource(part.text);
  if (!valid || !plain.trim() || part.text.length > 4000) throw new Error('请检查分句文字和加粗标记。');
  const next = { ...structuredClone(original), id, start: part.start, end: part.end, text: plain, _dirty: true };
  if (part.items) next.items = structuredClone(part.items);
  else delete next.items;
  const ranges = [];
  let p = 0;
  runs.forEach((run, n) => {
    const end = p + Array.from(run).length;
    if (n % 2) ranges.push([p, end]);
    p = end;
  });
  if (ranges.length) {
    const checked = checkedInlineBoldRanges(plain, ranges);
    if (!checked?.length) throw new Error('请勿在字符中间加粗。');
    next.inline_bold = { schema: 'maw.inline-bold.v1', text_crc32: inlineBoldCrc32(plain), ranges: checked };
  }
  syncSegmentTimebase(next, MaweBoot.DATA.timebase, { preferFrames: false });
  return next;
}

function projectGap(data, ranges) {
  const old = data.gap_remove || {};
  const provenance = gaps.appendGapRemoveManualOverrides(old.provenance,
    ranges.map(({ start, end }) => ({ start, end, removed: true })), old.gaps || []);
  return gaps.normalizeGapRemoveData({ ...old, detector: 'audio_gate', manual_corrections: true,
    provenance, gaps: old.gaps || [] });
}

// Call only after the owning task has rechecked its grants, bindings and cues.
// Prepare everything first. The aiBatch snapshot includes gaps and markers.
export function commitLocalRows(rows, label, boundary, guard, applySpoken = null) {
  if (!rows.length || !guard() || localBoundary() !== boundary) return [];

  const data = MaweBoot.DATA, track = utils.getMainTrack(data);
  const refs = referencedIds(data), all = utils.subtitleGroupTracks(data).flatMap(t => t.segments);
  const plans = [], ranges = [], claimed = new Set();
  for (const row of rows) {
    const work = row.local;
    if (!work || row.conflict) return [];
    const { originals, draft: { parts, gap } } = work;
    const index = track.segments.findIndex(segment => segment.id === originals[0].id);
    if (index < 0 || originals.some((cue, n) => JSON.stringify(cue) !== JSON.stringify(track.segments[index + n]))) return [];
    if ((work.marker || work.retake) && applySpoken) {
      // Never remove or rewrite the take relied on by another selected cut.
      if (work.retake && gap.enabled && rows.some(other =>
        !other.local.marker && other.local.originals[0].id === work.retake.id)) {
        throw new Error('请保留下一遍录音，分开核验这两条建议。');
      }
      plans.push({ row, index, spoken: true });
      continue;
    }
    if (!localEligible(originals, refs) || originals.some(cue => claimed.has(cue.id))) return [];
    originals.forEach(cue => claimed.add(cue.id));
    const start = originals[0].start, end = originals.at(-1).end;
    if (!parts.length || parts[0].start !== start || parts.at(-1).end !== end) return [];
    const used = new Set();
    const output = parts.map((part, n) => {
      if (![part.start, part.end].every(Number.isSafeInteger) || part.end <= part.start
          || (parts.length > 1 && part.end - part.start < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS)
          || (n && part.start < parts[n - 1].end)
          || part.items?.some(w => w.start < part.start || w.end > part.end)) throw new Error('请检查分句时间。');
      const old = originals.find(cue => part.start >= cue.start && part.start < cue.end) ?? originals[0];
      const id = used.has(old.id) ? utils.uniqueStableSegmentId(all, 'review-' + part.start, 'main') : old.id;
      const next = materialize(old, part, id);
      used.add(id);
      all.push(next);
      return next;
    });
    if (gap?.enabled) {
      if (![gap.start, gap.end].every(Number.isSafeInteger) || gap.start < start || gap.end > end || gap.start >= gap.end) return [];
      ranges.push(gap);
    }
    plans.push({ row, index, output, count: originals.length });
  }
  const changes = [], previous = MaweHistory.editorHistory.peekUndo();
  MaweCommands.run(label, () => {
    if (!guard() || boundary !== localBoundary()) throw new Error('字幕已变化，请重新核验。');
    for (const plan of plans.filter(p => p.spoken)) {
      const action = applySpoken(plan.row);
      if (!action) throw new Error('字幕或标记已变化，请重新核验。');
      changes.push({ segment: track.segments[plan.index], before: action === 'add_gap' ? plan.row.before : '',
        after: action === 'add_gap' ? '' : plan.row.after, action });
    }
    for (const { row, index, output, count } of plans.filter(p => !p.spoken).sort((a, b) => b.index - a.index)) {
      track.segments.splice(index, count, ...output);
      changes.push({ segment: output[0], before: row.before, after: output.map(cue => cue.text).join('│') });
    }
    // Include scoped retake gaps already added by the spoken operations.
    if (ranges.length) data.gap_remove = projectGap(data, ranges);
    utils.refreshSubtitleGroupViews(data);
    // waitForTaskApply already committed live input. Never replay a stale panel value.
    MaweSelection.clearSelection({ silent: true, commitCuePanel: false });
  }, { aiBatch: true, guard, invalidate: { waveform: 'full' } });
  const owner = MaweHistory.editorHistory.peekUndo();
  if (!owner || owner === previous) return [];
  recordLocalAiChange(owner, label, track.id, changes.reverse());
  return rows.map(row => row.id);
}
