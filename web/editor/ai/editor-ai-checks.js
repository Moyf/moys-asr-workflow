// Use the same quantity grammar, token boundaries, and replacement checks as
// the Launcher. No model call or implicit lookup of the user's dictionary.
import { planTerm, sameReviewQuantities, termCandidate, termIssue } from '../../launcher/review-terms.js';

const negative = /没有|并非|不是|不能|不得|无需|无须|从未|禁止|别再|不|没|未|无|否|勿|莫|非|\b(?:no|not|never|neither|nor|without|cannot)\b|n['’]t\b/giu;
const names = /\b(?:[A-Z]{2,}[a-zA-Z\d-]*|[a-zA-Z]+[A-Z][a-zA-Z\d-]*|[A-Z][a-z]+(?: [A-Z][a-z]+)+)\b/gu;
const tokens = (value, grammar) => (value.match(grammar) || []).map(word => word.toLowerCase()).join('\n');

export function glossaryPairs(raw = '') {
  if (typeof raw !== 'string') return [];
  return raw.split(/\r?\n/).map(line => line.trim().split(/\s*(?:→|=>|->)\s*/))
    .filter(pair => pair.length === 2 && !termIssue(pair[0], pair[1]))
    .map(([source, target]) => ({ source, target }));
}

export function reviewRisks(row, glossary = '') {
  if (row.op && (!row.trackRole || row.op.action !== 'replace_text')) return [];
  if (!row.op && !row.editable && !row.translation && !row.screenRisk && !row.structuralChange) return [];
  const clean = value => String(value || '').replaceAll('**', '').replace(/\s+/gu, ' ').trim();
  const before = clean(row.translation ? row.source : row.before);
  const after = clean(row.after);
  if (!before || !after || before === after) return [];
  const risk = [];
  if (!sameReviewQuantities([{ text: before }], [{ text: after }])) risk.push('数字或单位');
  if (!row.translation && tokens(before, negative) !== tokens(after, negative)) risk.push('否定词');
  const terms = typeof glossary === 'string' ? glossary.split(/[\n,，、]|→|=>|->/u).map(x => x.trim()).filter(Boolean) : [];
  if (terms.some(term => before.split(term).length !== after.split(term).length)
      || (!row.translation && tokens(before, names) !== tokens(after, names))) risk.push('专名');
  return risk;
}

export function termEdits(rows, pair) {
  const draft = {
    termsEnabled: true,
    groups: rows.map(row => ({ authorized: row.op ? row.op.action === 'replace_text' && !!row.trackRole
      : row.editable === true && !row.formatPreset && !row.translation })),
    resultRows: index => [{ text: rows[index].after }],
    canUnify: index => {
      const row = rows[index];
      return row.op ? ['ok', 'warning'].includes(row.status) || row.reason === 'unchanged'
        : !row.conflict || row.reason === '没有变化';
    },
  };
  return planTerm(draft, pair, rows.map((_, index) => index)).entries
    .map(([index, _action, [candidate]]) => ({ row: rows[index], value: candidate.text }));
}

export { termCandidate, termIssue };
