import { AsrGapRemoveCore as core } from '../../shared/gap-remove-core.js';

export const TEXT_CUT_PRESET = Object.freeze(['呃', '嗯', '额', '呃呃', '嗯嗯', 'um', 'uh']);
export const TEXT_CUT_MAX_RESULTS = 300;
const MAX_TERMS = 50;
const MAX_TERM_LENGTH = 64;
const neutral = /^[\s\p{P}]*$/u;
const word = /[\p{Script=Latin}\p{N}_]/u;

export function textCutTerms(preset, custom = '') {
  return [...new Set([...(preset ? TEXT_CUT_PRESET : []),
    ...String(custom).split(/[,，、;；\n]/u).map((term) => term.trim()),
  ].filter((term) => term && !neutral.test(term) && term.length <= MAX_TERM_LENGTH))].slice(0, MAX_TERMS);
}

function itemSpans(segment) {
  const items = core.reliableCleanupItems(segment);
  if (!items.length) return [];
  const joined = items.map(({ text }) => text).join('');
  const offset = segment.text.indexOf(joined);
  if (offset < 0) return [];
  let cursor = offset;
  return items.map((item, index) => {
    const start = cursor;
    cursor += item.text.length;
    return { start, end: cursor, index };
  });
}

function preciseRange(segment, spans, from, to) {
  const start = spans.find((span) => span.start <= from && from < span.end);
  const end = spans.find((span) => span.start < to && to <= span.end);
  if (!start || !end || !neutral.test(segment.text.slice(start.start, from))
      || !neutral.test(segment.text.slice(to, end.end))) return null;
  const items = segment.items.slice(start.index, end.index + 1);
  return {
    start: items[0].start,
    end: items.at(-1).end,
    cleanup_scope: { segment_id: segment.id, item_start: start.index,
      item_end: end.index + 1, text: items.map(({ text }) => text).join('') },
  };
}

export function scanTextCutCandidates(segments, terms) {
  const seen = new Set();
  const hits = [];
  for (const segment of segments) {
    if (segment.disabled === true || !segment.id || typeof segment.text !== 'string') continue;
    const { text } = segment;
    const spans = itemSpans(segment);
    const matches = [];
    for (const term of terms) {
      if (!term.length) continue;
      const startsWithWord = word.test(term[0]);
      const endsWithWord = word.test(term.at(-1));
      const escaped = [...term].map((char) => ".*+?^$(){}[]|\\".includes(char) ? '\\' + char : char).join('');
      for (const match of text.matchAll(new RegExp(escaped, 'giu'))) {
        const from = match.index;
        const to = from + match[0].length;
        if ((startsWithWord && word.test(text[from - 1] || ''))
            || (endsWithWord && word.test(text[to] || ''))) continue;
        const range = preciseRange(segment, spans, from, to);
        const key = JSON.stringify(range ? [segment.id, range.start, range.end] : [segment.id, from, to, null]);
        if (!seen.has(key)) {
          seen.add(key);
          matches.push({ key, segment, term, from, to, range });
        }
      }
    }
    matches.sort((left, right) => left.from - right.from || right.to - left.to);
    for (const match of matches) {
      if (hits.length === TEXT_CUT_MAX_RESULTS) return { hits, truncated: true };
      hits.push(match);
    }
  }
  return { hits, truncated: false };
}

const sameRange = (left, right) => left.start === right.start && left.end === right.end
  && left.cleanup_scope?.segment_id === right.cleanup_scope?.segment_id;

export function planTextCuts(state, chosen) {
  const coreProvenance = core.normalizeGapRemoveProvenance(state?.provenance, state?.gaps);
  const previous = coreProvenance.sources.text_cut;
  const additions = [];
  for (const range of chosen) {
    if (!range || [...previous, ...additions].some((existing) => sameRange(existing, range))) continue;
    additions.push(range);
  }
  const replace = (ranges) => core.replaceGapRemoveProvenanceSource(coreProvenance,
    'text_cut', [...previous, ...ranges]);
  const effective = core.getRemovedGapRanges(core.gapRangesFromProvenance(replace(additions)));
  const allowed = additions.filter((range) => effective.some(({ start, end }) =>
    start <= range.start && range.end <= end));
  const distinct = allowed.filter((range) => ![...previous, ...allowed].some((larger) => (
    larger.cleanup_scope?.segment_id === range.cleanup_scope.segment_id
    && larger.start <= range.start && range.end <= larger.end
    && (larger.start < range.start || range.end < larger.end)
  )));
  return { provenance: replace(distinct), count: distinct.length };
}

export function clearTextCuts(state) {
  return core.replaceGapRemoveProvenanceSource(state?.provenance, 'text_cut', [], state?.gaps);
}
