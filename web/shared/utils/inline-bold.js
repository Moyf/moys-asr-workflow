// CRC-32 is only a stale-text fingerprint, not a security check.
export function inlineBoldCrc32(text) {
  if (typeof TextEncoder !== 'function') return null;
  if (/(?:[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF])/u.test(text)) return null;
  let crc = 0xffffffff;
  for (const byte of new TextEncoder().encode(text)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

function regional(char) {
  const value = char?.codePointAt(0);
  return value >= 0x1f1e6 && value <= 0x1f1ff;
}

function safeBoundary(chars, index) {
  if (index <= 0 || index >= chars.length) return true;
  const previous = chars[index - 1], next = chars[index], value = next.codePointAt(0);
  if ((previous === '\r' && next === '\n') || previous === '\u200d' || next === '\u200d' || /\p{M}/u.test(next)
      || (value >= 0xfe00 && value <= 0xfe0f) || (value >= 0xe0100 && value <= 0xe01ef)
      || (value >= 0x1f3fb && value <= 0x1f3ff)) return false;
  if (regional(previous) && regional(next)) {
    let cursor = index - 1;
    while (cursor >= 0 && regional(chars[cursor])) cursor -= 1;
    return (index - cursor - 1) % 2 === 0;
  }
  return true;
}

export function checkedInlineBoldRanges(text, ranges) {
  if (typeof text !== 'string' || !Array.isArray(ranges)) return null;
  const chars = Array.from(text), merged = [];
  for (const range of ranges) {
    if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isSafeInteger)) return null;
    const [start, end] = range, previous = merged.at(-1);
    if (start < 0 || start >= end || end > chars.length || (previous && start < previous[1])) return null;
    if (previous && start === previous[1]) previous[1] = end;
    else merged.push([start, end]);
  }
  return merged.every(([start, end]) => safeBoundary(chars, start) && safeBoundary(chars, end)) ? merged : null;
}

export function validInlineBold(segment) {
  const data = segment?.inline_bold;
  if (typeof segment?.text !== 'string' || data?.schema !== 'maw.inline-bold.v1'
      || typeof data.text_crc32 !== 'string' || data.text_crc32 !== inlineBoldCrc32(segment.text)) return [];
  return checkedInlineBoldRanges(segment.text, data.ranges) || [];
}

export function applyInlineBold(text, runs, data) {
  if (!Array.isArray(runs) || !data) return runs;
  const ranges = validInlineBold({ text, inline_bold: data });
  if (!ranges.length) return runs;
  const source = Array.from(text), visible = [], sourceIndexes = [], visibleBySource = new Map();
  let implicit = 0;
  const direct = runs.map(run => String(run.text ?? '')).join('') === text;
  for (const run of runs) {
    const fragment = String(run.text ?? '');
    let start;
    if (Number.isInteger(run.sourceStart) && Number.isInteger(run.sourceEnd)
        && text.slice(run.sourceStart, run.sourceEnd) === fragment) {
      start = Array.from(text.slice(0, run.sourceStart)).length;
    } else if (direct) {
      start = implicit;
    } else return runs;
    const chars = Array.from(fragment);
    for (let index = 0; index < chars.length; index += 1) {
      const position = start + index;
      if (sourceIndexes.length && position <= sourceIndexes.at(-1)) return runs;
      visibleBySource.set(position, visible.length);
      visible.push(chars[index]);
      sourceIndexes.push(position);
    }
    implicit = start + chars.length;
  }
  const projected = [];
  for (const [start, end] of ranges) {
    const first = visibleBySource.get(start);
    if (first === undefined || end > source.length || first + end - start > sourceIndexes.length) return runs;
    for (let i = 0; i < end - start; i += 1) if (sourceIndexes[first + i] !== start + i) return runs;
    projected.push([first, first + end - start]);
  }
  if (!checkedInlineBoldRanges(visible.join(''), projected)) return runs;
  const result = [];
  let position = 0;
  let rangeIndex = 0;
  for (const run of runs) {
    let content = '', marked = null;
    const flush = () => { if (content) result.push({ ...run, text: content, inlineBold: marked }); content = ''; };
    for (const char of String(run.text ?? '')) {
      while (rangeIndex < projected.length && position >= projected[rangeIndex][1]) rangeIndex += 1;
      const range = projected[rangeIndex];
      const next = Boolean(range && position >= range[0] && position < range[1]);
      if (marked !== null && marked !== next) flush();
      marked = next;
      content += char;
      position += 1;
    }
    flush();
  }
  return result;
}
