import { AsrGapRemoveCore as core } from '../../shared/gap-remove-core.js';

const fail = (status, reason) => ({ status, reason, before: '', after: '' });
const eastAsianWord = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Mark}]+$/u;
let segmenters;
function safeTextBoundaries(text, start, end) {
  if (segmenters === undefined) {
    try {
      segmenters = { grapheme: new Intl.Segmenter('und', { granularity: 'grapheme' }),
        word: new Intl.Segmenter('und', { granularity: 'word' }) };
    } catch (_) { segmenters = null; }
  }
  if (!segmenters) return null;
  const inside = (part, boundary) => part.index < boundary && boundary < part.index + part.segment.length;
  for (const part of segmenters.grapheme.segment(text)) {
    if (inside(part, start) || inside(part, end)) return false;
  }
  for (const part of segmenters.word.segment(text)) {
    // CJK subtitle items are often individual written characters; a complete
    // grapheme item is selectable even when the segmenter groups it as a word.
    if (part.isWordLike && !eastAsianWord.test(part.segment) && (inside(part, start) || inside(part, end))) return false;
  }
  return true;
}

// A cut is permitted only when the existing cue items prove both text and
// timing. In particular, never interpolate, tokenize, or accept AI timecodes.
export function planAiGap(cue, op) {
  if (!op || typeof op !== 'object' || Array.isArray(op)) return fail('invalid', 'invalid_gap_request');
  const keys = Object.keys(op);
  if (keys.some(key => !['id', 'action', 'target', 'text', 'wordIds'].includes(key))
      || Object.hasOwn(op, 'text') === Object.hasOwn(op, 'wordIds')) return fail('invalid', 'invalid_gap_request');
  const items = cue?.items;
  if (!Array.isArray(items) || !items.length) return fail('warning', 'gap_missing_word_timings');
  if (typeof cue.text !== 'string' || items.some(item => typeof item?.text !== 'string' || !item.text))
    return fail('warning', 'gap_unreliable_words');
  const joined = items.map(item => item.text).join('');
  // The retained-text projector requires the text and timed items to agree.
  // Exact equality also makes all character-to-item boundaries unambiguous.
  if (joined !== cue.text) return fail('warning', 'gap_unreliable_words');
  const offsets = [0];
  items.forEach(item => offsets.push(offsets.at(-1) + item.text.length));
  let first, last, selected;
  if (Object.hasOwn(op, 'text')) {
    if (typeof op.text !== 'string' || !op.text.trim() || op.text.length > 4000) return fail('invalid', 'invalid_gap_text');
    const start = joined.indexOf(op.text);
    if (start < 0) return fail('warning', 'gap_text_not_found');
    if (start !== joined.lastIndexOf(op.text)) return fail('warning', 'gap_ambiguous_text');
    first = offsets.indexOf(start);
    last = offsets.indexOf(start + op.text.length);
    if (first < 0 || last < 0 || last <= first) return fail('warning', 'gap_partial_word');
    selected = op.text;
  } else {
    if (!Array.isArray(op.wordIds) || !op.wordIds.length || op.wordIds.length > items.length)
      return fail('invalid', 'invalid_gap_word_ids');
    const indexes = op.wordIds.map(id => typeof id === 'string' && /^w(?:0|[1-9]\d*)$/.test(id) ? Number(id.slice(1)) : -1);
    if (indexes.some((index, i) => !Number.isSafeInteger(index) || index < 0 || index >= items.length
        || (i && index !== indexes[i - 1] + 1))) return fail('invalid', 'invalid_gap_word_ids');
    first = indexes[0]; last = indexes.at(-1) + 1;
    selected = joined.slice(offsets[first], offsets[last]);
  }
  const startOffset = offsets[first], endOffset = offsets[last];
  const safe = safeTextBoundaries(joined, startOffset, endOffset);
  if (safe === null) return fail('warning', 'gap_unicode_boundary_unavailable');
  if (!safe) return fail('warning', 'gap_partial_word');
  const range = { start: items[first]?.start, end: items[last - 1]?.end,
    cleanup_scope: { segment_id: cue.id, item_start: first, item_end: last, text: selected } };
  if (!core.getCleanupScopeItems(cue, range).length) return fail('warning', 'gap_unreliable_timings');
  return { status: 'ok', reason: '', before: selected, after: '', range };
}

// Snapshot and current state are compared only where this particular cut
// intersects an existing source or manual correction.
export function gapDependencies(gapRemove, range) {
  const provenance = core.normalizeGapRemoveProvenance(gapRemove?.provenance, gapRemove?.gaps);
  const overlaps = record => record.start < range.end && record.end > range.start;
  return { sources: Object.fromEntries(Object.entries(provenance.sources).map(([name, records]) => [name,
    Array.isArray(records) ? records.filter(overlaps) : []])),
  manual_overrides: provenance.manual_overrides.filter(overlaps), legacy: provenance.legacy.filter(overlaps),
  gaps: core.normalizeGapRemoveGaps(gapRemove?.gaps).filter(overlaps) };
}

export function hasGapDependencies(dependencies) {
  return Object.values(dependencies.sources).some(records => records.length) || dependencies.manual_overrides.length > 0
    || dependencies.legacy.length > 0 || dependencies.gaps.length > 0;
}

// Existing markers retain their IDs and relative order at equal timestamps.
export function insertAiMarker(markers, marker) {
  return [...markers, marker].sort((left, right) => left.start - right.start);
}

export function addAiGap(project, range, utils) {
  const old = project.gap_remove;
  const provenance = core.normalizeGapRemoveProvenance(old?.provenance, old?.gaps);
  const next = core.replaceGapRemoveProvenanceSource(provenance, 'ai_cleanup', [...provenance.sources.ai_cleanup, range]);
  const gapRemove = core.normalizeGapRemoveData({ ...(old || {}), provenance: next, gaps: old?.gaps || [] });
  const markers = Array.isArray(project.markers) ? project.markers : [];
  const marker = utils.normalizeMarkers([{ id: utils.nextMarkerId(markers), start: range.start, end: range.end,
    name: range.cleanup_scope.text.length <= 120 ? range.cleanup_scope.text : 'AI 删除',
    color: '#8e4ec6', note: '[AI] 删除：AI 建议移除', cleanup_action: 'remove' }])[0];
  project.gap_remove = gapRemove;
  project.markers = insertAiMarker(markers, marker);
}
