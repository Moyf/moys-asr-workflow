// Only propose common fillers. Never interpret ordinary words such as 那个
// or an affirmative 嗯 as disposable without a review.
function fillerSuggestion(text) {
  const pattern = /(呃+(?!逆)|(?<![\p{L}\p{N}])(?:嗯+|um+|uh+)(?![\p{L}\p{N}]))[，、,]?[ \t]*/giu;
  const hits = [];
  const edited = text.replace(pattern, (_, word) => { hits.push(word); return ''; }).trim();
  if (!hits.length) return null;
  return { hits, edited: /[\p{L}\p{N}]/u.test(edited) ? edited : null };
}

// Checks operate on the active main track, not the current selection. Report
// timing anomalies without changing word boundaries or bilingual bindings.
export function scanMainCues(segments, utils) {
  const rows = [];
  let previous, furthest;
  for (const [index, segment] of segments.entries()) {
    if (segment.disabled) continue;
    const { id, start, end } = segment;
    const text = String(segment.text ?? '');
    const issues = [];
    const row = { id, index, start, end, text, issues, clean: text };
    rows.push(row);
    const ms = end - start;
    if (ms < 500) issues.push(['显示过短', ms + ' ms']);
    if (ms > 7000) issues.push(['显示过长', (ms / 1000).toFixed(2) + ' s']);
    if (furthest && start < furthest.end) {
      issues.push(['时间重叠', '#' + (furthest.index + 1) + ' · ' + (Math.min(end, furthest.end) - start) + ' ms']);
    } else if (previous && start > previous.end && start - previous.end < 80) {
      issues.push(['间隔过小', '#' + (previous.index + 1) + ' · ' + (start - previous.end) + ' ms']);
    }
    if (!text.trim()) issues.push(['空字幕']);
    else {
      if (previous?.text.trim() === text.trim()) issues.push(['相邻重复', '#' + (previous.index + 1)]);
      const plain = text.replace(/\{\\[^}]*\}|<[^>]+>|\*\*/g, '');
      const mode = utils.detectSubtitleSplitMode(plain);
      const rate = utils.cueMetrics(plain.replace(/\n/g, ' '), start, end, mode).charsPerSecond;
      const continuous = mode === 'continuous';
      if (rate > (continuous ? 10 : 4)) issues.push([continuous ? '阅读过快（字/秒）' : '阅读过快（词/秒）', rate]);
      const length = plain.split('\n').reduce((max, line) => Math.max(max, utils.countSubtitleUnits(line, mode)), 0);
      if (length > (continuous ? 24 : 12)) issues.push([continuous ? '单行过长（字）' : '单行过长（词）', length]);
      // Preserve line breaks, non-breaking spaces, ASS overrides and markup.
      if (!/[{}<>]|\\[Nnh]/.test(text)) {
        const filler = fillerSuggestion(text);
        if (filler) {
          issues.push(['疑似口癖', filler.hits.join(' · ')]);
          row.edited = filler.edited;
          if (filler.hits.length === 1) row.cut = filler.hits[0];
        }
        row.clean = text.replace(/^[ \t]+|[ \t]+$/gm, '').replace(/[ \t]{2,}/g, ' ');
        if (row.clean !== text) issues.push(['多余空格']);
      }
    }
    previous = row;
    if (!furthest || end > furthest.end) furthest = row;
  }
  return rows;
}

// Leave room for the model's full-text reply even on verbose transcripts.
export function proofreadBatches(rows) {
  const batches = [];
  let chars = 0, batch = [];
  for (const row of rows) {
    if (!row.text.trim()) continue;
    if (batch.length && (batch.length >= 80 || chars + row.text.length > 6000)) {
      batches.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push(row);
    chars += row.text.length;
  }
  if (batch.length) batches.push(batch);
  return batches;
}
