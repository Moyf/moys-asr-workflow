import { editableRow, editError, selectedRange } from "./review-format.js";

// Mirror the local dictionary's short-word and quantity checks for preview.
// The host validates every storage operation independently.
const privateText = /(?<![a-z0-9])sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|AKIA[A-Z0-9]{12}|AIza[A-Z0-9_-]{12}|eyJ[\w-]+\.|(?:api[-_ ]?key|bearer|authorization|password|secret|token)[ _-]+\S|(?=[a-z0-9_-]*\d)[a-z0-9_-]{24,}|[a-z0-9]{16,}\.[a-z0-9]{8,}|www\.|\.(?:env|srt|ass|mosp|json|txt|mp[34]|wav|exe|log|pem|key|com|cn|org)$/iu;
const zhUnit = "人民币|美元|欧元|港元|日元|英镑|公里|千米|厘米|毫米|公斤|千克|毫克|毫升|小时|分钟|毫秒|微秒|像素|帧率|千?瓦(?:时|特)?|平方[米尺]|立方米|摄氏度|华氏度|[元角分秒时天年月日周倍折度克斤吨米升帧岁个次块套台件箱张笔人只层页部节集期代届寸尺码磅]";
const units = new RegExp("^(?:[kMGTPmunμ]?(?:g|m|L|l|Hz|B|b|W|V|A|s)|lb|ft|in|mph|fps|kWh|" + zhUnit + ")$", "u");
const quantity = new RegExp("(?:人民币|美元|港币|日元|欧元|英镑|USD|EUR|CNY|RMB|HKD|JPY|GBP|百分之|千分之|负|正|[+-])? *(?:\\p{Nd}+(?:\\.\\p{Nd}+)*|\\.\\p{Nd}+|[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]+)(?: *[十百千万亿])?(?: *(?:[a-zA-Zμ]+|" + zhUnit + "))?", "gu");

// Keep complete-cue comparisons aligned with review_workbench_boundaries.NUMBER
// and review_workbench._numbers. Normalized text is never used for edit offsets.
const currency = /人民币|美元|港[元币]|欧元|英镑|日元|USD|CNY|RMB|EUR|HKD|JPY|GBP|[$¥€£₹₩]/u.source;
const subtitleUnits = /百分比|千米|公里|公斤|千克|厘米|毫米|毫秒|分钟|小时|万元|亿元|像素|秒钟|帧(?!率)|元|秒|米|岁|[个個]|年|月|日|天|倍|度|[％%℃°]|(?:GiB|MiB|KiB|GB|MB|KB|TB|GHz|MHz|kHz|Hz|fps|kbps|Mbps|kg|ms|cm|mm|px)(?![A-Za-z])/u.source;
const unit = "(?:" + currency + "|"
  + /毫克|毫升|微秒|帧率|千?瓦(?:时|特)?|平方[米尺]|立方米|摄氏度|华氏度|[角分周折克斤吨升次块套台件箱张笔人只页寸磅号‰]|点(?:钟|半)?|(?<=\p{Nd})时|°[CF]/u.source
  + "|" + /(?:[kMGTPmunμ]?(?:[gmBl]\/[sh]|g|m|l|Hz|B|W|V|s)|kWh|lb|ft|mph|am|pm|percent|(?:dollar|hour|minute|second|day|year|kilogram|kilometer|meter|mile|pound)s?)(?![a-z0-9])/u.source
  + "|" + subtitleUnits + ")";
const reviewUnit = new RegExp("^" + unit + "$", "iu");
const smallNumberWord = "(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";
// Like review_terms._COUNT_WORD, check isolated tokens even when their
// associated unit is outside the user's selected spelling pair.
const countWord = new RegExp("(?<![a-z])(?:" + smallNumberWord
  + "|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty"
  + "|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion)(?![a-z])(?:\\s*" + unit + ")?", "giu");
const zh = "[零〇一二两三四五六七八九十百千万亿]+";
const decimal = /(?:\p{Nd}+(?:\s*[.,:/]\s*\p{Nd}+)*|\.\p{Nd}+)/u.source;
const range = /(?:\s*(?:[-–—~至到]|to\b)\s*[+−-]?\s*)/u.source;
const dateTime = /(?:(?:\p{Nd}{2,4}年)?\p{Nd}{1,2}月\p{Nd}{1,2}[日号]|\p{Nd}{1,2}[点时]\p{Nd}{1,2}分(?:\p{Nd}{1,2}秒)?)/u.source;
const version = /(?<![a-z0-9])v\p{Nd}+(?:\.\p{Nd}+)+(?:[-+][a-z0-9]+(?:[.-][a-z0-9]+)*)?/u.source;
const number = new RegExp(dateTime + "|" + version + "|"
  + "(?:[+−负正-]\\s*)?(?:(?:" + currency + ")\\s*)?(?:[+−负正-]\\s*)?"
  + "(?:(?:百分之|千分之)(?:" + zh + "|" + decimal + ")|" + decimal + "(?:" + range + decimal + ")*|"
  + "(?<![a-z])" + smallNumberWord + "(?=\\s+" + unit + ")|"
  + zh + "(?:点" + zh + ")?(?=\\s*" + unit + ")|(?<=[第负正])" + zh + "|(?<![\\u3400-\\u9fff])" + zh + "(?![\\u3400-\\u9fff]))"
  + "(?:\\s*(?:万亿|千(?![瓦米克])|[十百万亿]))?(?:\\s*" + unit + ")?", "giu");

function reviewQuantities(rows) {
  return rows.flatMap(row => row.text.split(/[\r\n\v\f\x1c-\x1e\x85\u2028\u2029]/u).flatMap(line =>
    line.normalize("NFKC").match(number) || [])).map(value => value.replace(/\s+/gu, "").replaceAll("−", "-"));
}

export function sameReviewQuantities(before, after) {
  const a = reviewQuantities(before), b = reviewQuantities(after);
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

// A reading filter only. Do not promote matches to risks or markers.
const numeral = "[零〇一二两三四五六七八九十百千万亿壹贰叁肆伍陆柒捌玖拾佰仟萬億]";
const quantityInProse = new RegExp(
  "\\p{Nd}|(?:百分之|千分之|负)" + numeral + "|" + numeral + "\\s*(?:" + zhUnit + "|点钟|点半|号|%|‰)"
  + "|[零〇一二两三四五六七八九][十百千万亿]|十[一二三四五六七八九]"
  + "|(?<!\\p{Script=Han})" + numeral + "{2,}(?!\\p{Script=Han})"
  + "|\\b" + smallNumberWord + "\\s+(?:percent|(?:dollar|hour|minute|second|day|year|kilogram|kilometer|meter|mile|pound)s?|kg|kwh|km|lb|mph)\\b",
  "iu",
);
export function containsQuantity(text) {
  return quantityInProse.test(text.normalize("NFKC"));
}

function termQuantities(word) {
  // Model separators are optional in spelling pairs (GPT-6 / GPT 6).
  // The independent full-cue check still uses the unmodified manuscript.
  const text = word.replace(/(?<=[a-zA-Z])-(?=\p{Nd})/gu, "");
  return [
    (text.match(quantity) || []).map(value => value.replaceAll(" ", "")),
    reviewQuantities([{ text }]),
    text.match(countWord) || [],
  ];
}

function shortWord(raw) {
  if (typeof raw !== "string" || Array.from(raw).length > 256 || /[\p{C}\u2028\u2029]/u.test(raw)) return false;
  const word = raw.trim(), length = Array.from(word).length;
  const check = word.normalize("NFKC");
  return length >= 2 && length <= 36 && /\p{L}/u.test(word) && word.split(/ +/u).length <= 6
    && !privateText.test(check) && /^[\p{L}\p{Nd} .+#_'’·&-]+$/u.test(word)
    && !/\.[. ]|[._]$|^[#_+-]/u.test(word) && (!word.startsWith(".") || /^\.net(?: |$)/iu.test(check));
}

export function termIssue(source, target) {
  if (!shortWord(source) || !shortWord(target) || source.trim() === target.trim()) return "invalid_term";
  const [before, after] = [source, target].map(word => word.trim().normalize("NFKC"));
  if ([before, after].some(word => units.test(word) || reviewUnit.test(word))
    || JSON.stringify(termQuantities(before)) !== JSON.stringify(termQuantities(after))) return "number_change";
  return "";
}

const latin = c => Boolean(c && /[\p{Script=Latin}\p{Nd}_]/u.test(c));

// Expand a spelling difference to a complete Latin token or a two-character
// name. Never suggest a lone Han character as a global substitution.
export function termCandidate(before, after) {
  if (before === after || [before, after].some(s => /[\\/@:=]/u.test(s) || privateText.test(s))) return null;
  const a = Array.from(before), b = Array.from(after);
  let start = 0, x = a.length, y = b.length;
  while (start < x && start < y && a[start] === b[start]) start++;
  while (x > start && y > start && a[x - 1] === b[y - 1]) { x--; y--; }
  const separator = latin(a[start - 1]) && latin(a[x])
    && [a.slice(start, x), b.slice(start, y)].every(chars => /^[ ._+-]*$/u.test(chars.join("")));
  if (separator || [a[start], b[start], a[x - 1], b[y - 1]].some(latin)) {
    while (start && latin(a[start - 1])) start--;
    while (x < a.length && latin(a[x])) { x++; y++; }
  }
  if (Math.min(x, y) - start < 2) {
    if (start && /\p{Script=Han}/u.test(a[start - 1])) start--;
    else if (x < a.length && /\p{Script=Han}/u.test(a[x])) { x++; y++; }
  }
  const source = a.slice(start, x).join("").trim(), target = b.slice(start, y).join("").trim();
  return termIssue(source, target) ? null : { source, target };
}

function occurrences(text, source) {
  const hits = [];
  const display = text.replace(/\r\n?/gu, "\n");
  for (let at = display.indexOf(source); at >= 0;) {
    const end = at + source.length;
    const joined = ((latin(source[0]) || source[0] === ".") && latin(display[at - 1]))
      || ((latin(source.at(-1)) || /[+#]$/u.test(source)) && (latin(display[end]) || /[+#]/u.test(display[end])));
    const range = !joined && selectedRange(text, at, end);
    if (range) hits.push(range);
    at = display.indexOf(source, range ? end : at + 1);
  }
  return hits;
}

// Apply from right to left, retaining only styles whose original words can
// still be located. Never re-scan replacement text or cross a cue boundary.
function replace(row, hits, target) {
  let updated = editableRow(row);
  for (let i = hits.length - 1; i >= 0; i--) {
    const chars = Array.from(updated.text);
    chars.splice(hits[i][0], hits[i][1] - hits[i][0], target);
    updated = editableRow(updated, chars.join(""));
  }
  return updated;
}

export function planTerm(draft, { source, target }, visible) {
  const plan = { total: 0, count: 0, entries: [], locations: [] };
  if (!draft.termsEnabled || termIssue(source, target)) return plan;
  const shown = new Set(visible);
  source = source.trim();
  target = target.trim();
  for (const [i, g] of draft.groups.entries()) {
    if (g.hidden || g.authorized === false) continue;
    const rows = draft.resultRows(i);
    const hits = rows.map(row => occurrences(row.text, source));
    const count = hits.reduce((sum, matches) => sum + matches.length, 0);
    if (!count) continue;
    plan.total += count;
    if (!shown.has(i)) continue;
    let edited, reason;
    if (draft.canUnify(i)) {
      const row = replace(rows[0], hits[0], target);
      if (!sameReviewQuantities(rows, [row])) reason = "number_change";
      else if (!editError(row.text, rows[0].text)
        && (!draft.maximum || Array.from(row.text.replace(/\p{White_Space}/gu, "")).length <= draft.maximum)) {
        edited = row;
        plan.count += count;
        plan.entries.push([i, "edit", [row]]);
      }
    }
    plan.locations.push({ i, count, reason, before: rows.map(row => row.text).join("\n"), after: edited?.text });
  }
  return plan;
}
