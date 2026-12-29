import { checkedInlineBoldRanges } from "../shared/utils/inline-bold.js";
import { checkedColorRanges } from "../shared/utils/inline-color.js";

const breaks = /\r\n?|\n/gu;
const segmenter = typeof Intl.Segmenter === "function"
  ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

// A textarea exposes LF and UTF-16 offsets. The host expects the original
// newline sequence and Unicode code-point offsets in the underlying text.
export function restoreBreaks(value, original) {
  const separators = original.match(breaks) || [];
  let index = 0;
  return value.replace(breaks, () => separators[index++] ?? "\n");
}

// Match the host's MAWE syntax checks (postprocess_combo._has_format).
// Retain the first match so the textarea can select the offending markup.
const markupPatterns = ["*", "_", "+", "-", "~"].flatMap(symbol => {
  const word = "_+-".includes(symbol);
  const token = "[" + symbol + "]";
  return [1, 2].map(width => {
    const marker = "(?<!" + token + ")" + token.repeat(width) + "(?!" + token + ")";
    return new RegExp((word ? "(?<![A-Za-z0-9])" : "") + marker + (word ? "[^\\n]+?" : "[\\s\\S]+?")
      + marker + (word ? "(?![A-Za-z0-9])" : ""), "u");
  });
});
markupPatterns.push(/(\/\/|%%|!!).+?\1|\{\{.+?\}\}|^>|<\n?$|<\s*\/?\s*[A-Za-z][^>]*>|\{\\[^}]*\}/su);

export function firstMarkup(text) {
  let first;
  for (const pattern of markupPatterns) {
    const match = pattern.exec(text);
    if (match && (!first || match.index < first.index)) first = match;
  }
  return first;
}

export function editError(text, original) {
  if (!text.trim()) return "invalid";
  if (text.replace(/[\r\n\t]/gu, "").match(/[\p{Cc}\p{Cs}]/u)) return "control";
  const lines = text.split(breaks), before = original.split(breaks);
  if (JSON.stringify(text.match(breaks)) !== JSON.stringify(original.match(breaks))
    || lines.some((line, i) => Boolean(line.trim()) !== Boolean(before[i]?.trim()))) return "line_count";
  if (text !== original && firstMarkup(text)) return "markup";
  return "";
}

/** @returns {[number, number] | null} */
export function selectedRange(text, start, end) {
  if (!segmenter || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return null;
  const display = text.replace(breaks, "\n");
  if (end > display.length || !display.slice(start, end).trim()) return null;
  const segments = segmenter.segment(display);
  if (segments.containing(start)?.index !== start ||
      (end < display.length && segments.containing(end)?.index !== end)) return null;
  const offset = i => Array.from(restoreBreaks(display.slice(0, i), text)).length;
  const range = /** @type {[number, number]} */ ([offset(start), offset(end)]);
  return checkedInlineBoldRanges(text, [range]) ? range : null;
}

function normalized(text, bold, colors) {
  const weight = checkedInlineBoldRanges(text, bold);
  const paint = checkedColorRanges(text, colors);
  return weight && paint ? { text, bold: weight, colors: paint } : null;
}

export function editableRow(row, text = row.text) {
  if (text === row.text) return normalized(text, row.bold || [], row.colors || []) || { text, bold: [], colors: [] };
  // Compare prefixes and suffixes independently. If repeated characters make
  // an insertion/deletion ambiguous, preserve only spans outside all matches.
  const a = Array.from(row.text), b = Array.from(text);
  const length = Math.min(a.length, b.length);
  let prefix = 0, suffix = 0;
  while (prefix < length && a[prefix] === b[prefix]) prefix++;
  while (suffix < length && a.at(-1 - suffix) === b.at(-1 - suffix)) suffix++;
  const left = Math.min(prefix, length - suffix), right = a.length - Math.min(suffix, length - prefix);
  const delta = b.length - a.length;
  const shift = spans => (spans || []).flatMap(([start, end, ...rest]) => {
    if (end <= left) return [[start, end, ...rest]];
    return start >= right ? [[start + delta, end + delta, ...rest]] : [];
  });
  return normalized(text, shift(row.bold), shift(row.colors)) || { text, bold: [], colors: [] };
}

function overwrite(ranges, [start, end], replacement) {
  const kept = [];
  for (const [a, b, ...style] of ranges) {
    if (b <= start || a >= end) kept.push([a, b, ...style]);
    else {
      if (a < start) kept.push([a, start, ...style]);
      if (b > end) kept.push([end, b, ...style]);
    }
  }
  if (replacement) kept.push([start, end, ...replacement]);
  return kept.sort((a, b) => a[0] - b[0]);
}

export function formatSelection(row, start, end, action, color) {
  const range = selectedRange(row.text, start, end);
  if (!range) return null;
  let { text, bold, colors } = row;
  if (action === "bold") {
    const remove = bold.some(([a, b]) => a <= range[0] && b >= range[1]);
    bold = overwrite(bold, range, remove ? null : []);
  } else if (action === "color") colors = overwrite(colors, range, [color]);
  else if (action === "uncolor") colors = overwrite(colors, range);
  else if (action === "clear") {
    bold = overwrite(bold, range);
    colors = overwrite(colors, range);
  } else return null;
  return normalized(text, bold, colors);
}

export function paintHighlights(row, color) {
  let { text, bold, colors } = editableRow(row);
  for (const range of bold) colors = overwrite(colors, range, [color]);
  return normalized(text, bold, colors);
}

// Give exact foreground colours a contrasting backing regardless of theme.
export function previewBackground(color) {
  const [r, g, b] = color.slice(1).match(/../gu).map(pair => {
    const value = parseInt(pair, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? "#000" : "#FFF";
}
