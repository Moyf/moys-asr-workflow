import { checkedInlineBoldRanges, inlineBoldCrc32 } from './inline-bold.js';

const schema = 'maw.inline-color.v1';

export function checkedColorRanges(text, ranges) {
  if (typeof text !== 'string' || !Array.isArray(ranges)) return null;
  const spans = [];
  for (const item of ranges) {
    if (!Array.isArray(item) || item.length !== 3) return null;
    const [start, end, color] = item;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end
        || typeof color !== 'string' || !/^#[0-9a-f]{6}$/iu.test(color)) return null;
    spans.push([start, end, color.toUpperCase()]);
  }
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  let last;
  for (const span of spans) {
    const [start, end, color] = span;
    if (last && last[0] === start && last[1] === end && last[2] === color) continue;
    last = span;
    const previous = merged.at(-1);
    if (previous && start < previous[1]) return null;
    if (previous && start === previous[1] && color === previous[2]) previous[1] = end;
    else merged.push([start, end, color]);
  }
  // 粗体校验会合并相邻范围。交替分组，保留相邻异色之间也必须检查的字素边界。
  const groups = [[], []];
  merged.forEach(([start, end], i) => groups[i % 2].push([start, end]));
  return groups.every(group => !group.length || checkedInlineBoldRanges(text, group)) ? merged : null;
}

export function validInlineColor(segment) {
  const data = segment?.inline_color;
  if (typeof segment?.text !== 'string' || data?.schema !== schema
      || typeof data.text_crc32 !== 'string' || data.text_crc32 !== inlineBoldCrc32(segment.text)) return [];
  return checkedColorRanges(segment.text, data.ranges) || [];
}

export function makeInlineColor(text, ranges) {
  const checked = checkedColorRanges(text, ranges);
  const crc = checked && inlineBoldCrc32(text);
  if (!crc) throw new RangeError('局部颜色、文字或范围无效。');
  return { schema, text_crc32: crc, ranges: checked };
}

export function applyInlineColor(text, runs, data) {
  if (!data || !Array.isArray(runs) || runs.map(run => run.text).join('') !== text) return runs;
  const ranges = validInlineColor({ text, inline_color: data });
  if (!ranges.length) return runs;
  const result = [];
  let position = 0, index = 0, sourceOffset = 0;
  for (const run of runs) {
    let content = '', color;
    const flush = () => {
      if (!content) return;
      const part = { ...run, text: content };
      if (color) part.inlineColor = color;
      if (Number.isInteger(run.sourceStart)) {
        part.sourceStart = sourceOffset;
        part.sourceEnd = sourceOffset + content.length;
      }
      sourceOffset += content.length;
      result.push(part);
      content = '';
    };
    for (const char of run.text) {
      if (ranges[index] && position >= ranges[index][1]) index += 1;
      const range = ranges[index];
      const next = range && position >= range[0] ? range[2] : undefined;
      if (color !== next) flush();
      color = next;
      content += char;
      position += 1;
    }
    flush();
  }
  return result;
}
