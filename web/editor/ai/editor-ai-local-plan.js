import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
// Local review drafts contain only the main-track cues already authorized for
// this task. No displayed string is interpreted as HTML or as an AI operation.
import { AsrEditorUtils } from '../../shared/editor-utils.js';

export function sourceText(cue) {
  let text = cue.text;
  if (cue.inline_bold?.ranges?.length) {
    const chars = Array.from(text);
    for (const [a, b] of [...cue.inline_bold.ranges].reverse()) {
      chars.splice(b, 0, '**');
      chars.splice(a, 0, '**');
    }
    text = chars.join('');
  }
  return text;
}

export function readSource(text) {
  const runs = text.split('**');
  const plain = runs.join('');
  const valid = runs.length % 2 === 1 && runs.every((run, n) => !(n % 2) || run.trim());
  const slice = (start, end) => {
    let pos = 0;
    return runs.map((run, n) => {
      const a = pos;
      pos += run.length;
      if (pos <= start || a >= end) return '';
      const value = run.slice(Math.max(0, start - a), end - a);
      return value && n % 2 ? '**' + value + '**' : value;
    }).join('');
  };
  return { runs, plain, valid, slice };
}

export function editPart(part, text) {
  const before = readSource(part.text).plain, next = readSource(text);
  if (!next.valid || !next.plain.trim() || text.length > 4000) return null;
  const result = { ...part, text };
  if (before === next.plain || !part.items?.length) return result;
  const sync = AsrEditorUtils.planWordTimingTextSync({ ...part, text: next.plain }, before);
  if (sync?.items) result.items = sync.items;
  result.unmapped = !AsrEditorUtils.wordCharRanges(next.plain, result.items);
  return result;
}

export function reviewPlan(category, originals, proposed, gap = null) {
  const parts = proposed.map(cue => {
    const { start, end, items } = cue;
    return { start, end, text: sourceText(cue), separator: undefined, unmapped: !!cue.unmapped, items: structuredClone(items) };
  });
  if (originals.length === 1 && parts.length > 1) {
    // Recover the exact separators for a plain split, including mid-word cuts.
    const original = originals[0].text;
    let offset = 0;
    for (const part of parts) {
      const text = readSource(part.text).plain;
      const start = original.indexOf(text, offset);
      if (start < 0 || original.slice(offset, start).trim()) break;
      part.separator = original.slice(offset, start);
      offset = start + text.length;
    }
  }
  const initial = { parts, gap };
  return { category, originals: structuredClone(originals), initial, draft: initial };
}

// Offsets are UTF-16 indices at whole grapheme boundaries, times are absolute
// media ms. A pause between two words remains a pause when snapping.
function boundaries(part) {
  const { plain } = readSource(part.text);
  const items = part.items || [];
  const ranges = items.length && AsrEditorUtils.wordCharRanges(plain, items);
  if (ranges) {
    const chars = Array.from(plain);
    return ranges.flatMap((range, i) => {
      if (!i || !range || !range.start) return [];
      const left = items[i - 1].end, right = items[i].start;
      if (left > right || left <= part.start || right >= part.end) return [];
      return [{ offset: chars.slice(0, range.start).join('').length, left, right, i }];
    });
  }
  if (items.length || typeof Intl.Segmenter !== 'function') return [];
  const offsets = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(plain)];
  return offsets.slice(1).flatMap(({ index }, i) => {
    if (!plain.slice(0, index).trim() || !plain.slice(index).trim()) return [];
    const time = Math.round(part.start + (part.end - part.start) * (i + 1) / offsets.length);
    return [{ offset: index, left: time, right: time, i: 0 }];
  });
}

function joined(a, b) {
  const items = a.items?.length && b.items?.length ? [...a.items, ...b.items] : undefined;
  if (!items && (a.items?.length || b.items?.length)) return null;
  // Restore only the two edges shared by this cut. The outer edges may
  // still be clipped by neighbouring cuts, including on single-word cues.
  if (items) {
    const i = a.items.length;
    if (a.uncutEnd != null) items[i - 1] = { ...items[i - 1], end: a.uncutEnd };
    if (b.uncutStart != null) items[i] = { ...items[i], start: b.uncutStart };
  }
  const space = /[a-z0-9]$/i.test(readSource(a.text).plain) && /^[a-z0-9]/i.test(readSource(b.text).plain) ? ' ' : '';
  return { start: a.start, end: b.end, uncutStart: a.uncutStart, uncutEnd: b.uncutEnd,
    separator: a.separator, text: a.text + (b.separator ?? space) + b.text, items, unmapped: a.unmapped || b.unmapped };
}

export function changeCut(parts, index, time, free = false, insert = false) {
  const left = parts[index], right = parts[index + 1];
  if (!left || (!insert && !right)) return null;
  const cue = insert ? left : joined(left, right);
  if (!cue || cue.text.length > 4000) return null;
  const output = parts.slice();
  if (time === null) {
    output.splice(index, 2, cue);
    return output;
  }
  const words = boundaries(cue);
  const at = free && !insert
    ? { offset: readSource(left.text).plain.length, i: left.items?.length || 0 }
    : words.reduce((best, word) => !best || Math.abs(word.left - time) < Math.abs(best.left - time) ? word : best, null);
  if (!at) return null;
  const source = readSource(cue.text);
  const leftText = source.slice(0, at.offset), rightText = source.slice(at.offset, source.plain.length);
  const a = { start: cue.start, end: at.left, text: leftText.trimEnd(), separator: cue.separator };
  const b = { start: at.right, end: cue.end, text: rightText.trimStart(),
    separator: leftText.slice(a.text.length) + rightText.slice(0, rightText.length - rightText.trimStart().length) };
  if (cue.items?.length) {
    a.uncutStart = cue.uncutStart;
    b.uncutEnd = cue.uncutEnd;
    a.items = cue.items.slice(0, at.i);
    b.items = cue.items.slice(at.i);
    if (!a.items.length || !b.items.length) return null;
  }
  const duration = MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS;
  if (free) {
    const min = Math.max(a.start + duration, (a.items?.at(-1).start ?? a.start) + 1);
    const max = Math.min(b.end - duration, (b.items?.[0].end ?? b.end) - 1);
    if (min > max) return null;
    a.end = b.start = Math.max(min, Math.min(max, Math.round(time)));
    if (a.items) {
      a.uncutEnd = a.items.at(-1).end;
      b.uncutStart = b.items[0].start;
      a.items[a.items.length - 1] = { ...a.items.at(-1), end: Math.min(a.items.at(-1).end, a.end) };
      b.items[0] = { ...b.items[0], start: Math.max(b.items[0].start, b.start) };
    }
  }
  if (!a.text.trim() || !b.text.trim() || a.end - a.start < duration || b.end - b.start < duration) return null;
  output.splice(index, insert ? 1 : 2, a, b);
  return output;
}

export function reviewCategory(before, after) {
  if (before.length !== after.length || before.some((cue, n) => cue.end !== after[n].end)) return '断句';
  return after.some(cue => cue.inline_bold?.ranges?.length) ? '关键词加粗' : '校对';
}
