import test from 'node:test';
import assert from 'node:assert/strict';
import { editError, firstMarkup, restoreBreaks, selectedRange, editableRow, previewBackground } from '../web/launcher/review-format.js';
import { matchingTerms, reviewTermCandidate, reviewTermLists } from '../web/launcher/review-term-panel.js';
import { planTerm, sameReviewQuantities, termCandidate, termIssue } from '../web/launcher/review-terms.js';
import { reviewDraft, reviewSnapshot } from '../web/launcher/workbench.js';

const row = text => ({ text, start: 120, end: 980, bold: [], colors: [] });
const groups = [
  { id: 'split', changed: true, source: [row('😀ab后句')], suggested: [
    { ...row('😀ab'), bold: [[1, 3]], colors: [[1, 2, '#17a369']] }, row('后句'),
  ] },
  { id: 'risk', changed: true, source: [row('15kg')], suggested: [row('15g')] },
  { id: 'lock', locked: true, changed: true, source: [row('x')], suggested: [row('y')] },
  { id: 'join', changed: true, source: [row('a'), row('b')], suggested: [row('ab')] },
];

const termGroup = (id, text, extra = {}) => ({
  id, start: 120, end: 980, changed: false, locked: false, kinds: [], source: [row(text)], suggested: [row(text)], ...extra,
});

test('draft roundtrip preserves explicit keeps, style edits, location and term eligibility', () => {
  const view = { operation: 'proofread', groups: [termGroup('1', '欧卡欧卡'), termGroup('2', '欧卡'),
    termGroup('3', '欧卡'), termGroup('4', '欧卡', { locked: true })] };
  const terms = [{ source: '欧卡', target: 'Orca' }, { source: '无关', target: 'Other' }];
  const draft = reviewDraft(view);
  draft.select(1, 'keep');
  draft.select(2, 'edit');
  draft.edit(2, 0, '手改');
  draft.format(2, 0, 0, 1, 'bold');
  const next = reviewDraft(view);
  assert.equal(next.restore(JSON.parse(JSON.stringify(draft.checkpoint(2)))), 2);
  assert.deepEqual(next.decisions(), draft.decisions());
  assert.deepEqual(matchingTerms(next, terms, [0, 1, 2, 3]), [{ pair: terms[0], count: 2 }]);
  assert.deepEqual(matchingTerms(next, terms, [1, 2, 3]), []);
  assert.equal(next.resultRows(0)[0].text, '欧卡欧卡');
});

test('only explicit, well-formed inactive pairs are eligible for deletion and never for spelling', () => {
  const safe = { source: 'GPT-6', target: 'GPT 6' };
  const old = { source: 'ｈｏｕｒ', target: 'minute' };
  assert.deepEqual(reviewTermLists([safe, old]), { active: [safe], inactive: [] });
  assert.deepEqual(reviewTermLists([safe], [old]), { active: [safe], inactive: [old] });
  assert.deepEqual(reviewTermLists([], [old]), { active: [], inactive: [old] });
  for (const invalid of [null, {}, [null], [old, old], [safe], [{ ...old, extra: true }],
    [{ ...old, target: ' note' }], [{ ...old, target: 'a/b' }], [{ ...old, target: 'api key demo' }]]) {
    assert.equal(reviewTermLists([], invalid), null);
  }
  assert.equal(reviewTermLists([safe], [{ source: 'GPT-6', target: 'GPT 7' }]), null);
});

test('discarded suggestions cannot become spelling pairs after manual correction or reversion', () => {
  const g = termGroup('a', '阿莫来了', { changed: true, suggested: [row('阿墨来了')] });
  const draft = reviewDraft({ operation: 'proofread', groups: [g] });
  assert.deepEqual(reviewTermCandidate(draft, 0), { source: '阿莫', target: '阿墨' });
  draft.select(0, 'edit');
  draft.edit(0, 0, '阿沫来了。');
  assert.equal(reviewTermCandidate(draft, 0), null);
  draft.edit(0, 0, '阿沫来了');
  assert.equal(reviewTermCandidate(draft, 0).target, '阿沫');
  draft.edit(0, 0, '阿莫来了');
  assert.equal(reviewTermCandidate(draft, 0), null);
  draft.select(0, 'keep');
  assert.equal(reviewTermCandidate(draft, 0), null);
});

test('dictionary blocks changed count words and units before preview, including legacy and NFKC spellings', () => {
  for (const [source, target] of [
    ['one', 'two'], ['ONE', 'Two'], ['ｏｎｅ', 'ｔｗｏ'], ['one team', 'two team'],
    ['zero', 'one'], ['twelve', 'eleven'], ['thirteen hours', 'thirteen minutes'],
    ['twenty', 'thirty'], ['fifty', 'sixty'], ['one million', 'one billion'],
    ['one hour', 'two hour'], ['hours', 'days'], ['HOUR', 'minute'], ['ｈｏｕｒ', 'minute'],
    ['two kilograms', 'two pounds'], ['three percent', 'three dollars'],
    ['三秒钟', '三秒'], ['三千瓦', '三千瓦时'], ['三点半', '三点钟'], ['十万元', '十万块'],
  ]) {
    assert.equal(termIssue(source, target), 'number_change', source);
  }
  for (const [a, b] of [['OneDrive', 'onedrive'], ['stone', 'phone'], ['GPT-6 Pro', 'GPT 6 Pro'],
    ['ＧＰＴ-６', 'GPT 6'], ['ORCA', 'Orca']]) assert.equal(termIssue(a, b), '', a);
  assert.equal(termCandidate('one team', 'two team'), null);
  const entries = ['one hour', 'one\none hour', 'one team', 'three hours', 'one ㎏'].map((text, i) => termGroup(String(i), text));
  const d = reviewDraft({ operation: 'combo', groups: entries });
  const visible = entries.map((_, i) => i);
  const pair = { source: 'one', target: 'two' };
  const plan = planTerm(d, pair, visible);
  assert.equal(plan.total, 0);
  assert.equal(plan.count, 0);
  assert.deepEqual(plan.locations, []);
  assert.equal(d.unify(pair, visible, plan), 0);
  assert.equal(d.unify(pair, visible), 0);
  assert.equal(d.unify({ source: 'hours', target: 'days' }, visible), 0);
  assert.equal(d.undo.length, 0);
  assert.deepEqual(entries.map((_, i) => d.resultRows(i)[0].text), entries.map(g => g.source[0].text));
  d.select(0, 'edit');
  d.edit(0, 0, 'two hour');
  assert.equal(reviewTermCandidate(d, 0), null);
  assert.equal(d.invalidIndex(), -1);
  assert.equal(d.resultRows(0)[0].text, 'two hour');
});

test('whole-cue quantity protection remains independent of short-pair validation', () => {
  const entries = ['v2.3-beta', 'use beta', '15 ORCA'].map((text, i) => termGroup(String(i), text));
  const d = reviewDraft({ operation: 'combo', groups: entries });
  const visible = [0, 1, 2];
  const pair = { source: 'beta', target: 'release' };
  assert.equal(termIssue(pair.source, pair.target), '');
  const plan = planTerm(d, pair, visible);
  assert.equal(plan.total, 2);
  assert.equal(plan.count, 1);
  assert.equal(plan.locations[0].reason, 'number_change');
  assert.equal(d.unify(pair, visible, plan), 1);
  assert.equal(d.unify({ source: 'ORCA', target: 'Orca' }, visible), 1);
  assert.deepEqual(visible.map(i => d.resultRows(i)[0].text), ['v2.3-beta', 'use release', '15 Orca']);
  for (const [a, b] of [['one hour', 'two hour'], ['3.5 kg', '3.5 lb'], ['三百元', '三百美元'],
    ['2 千瓦时', '2 千米'], ['v2.3-beta', 'v2.3-final'], ['15 秒', '50 秒'], ['12:30', '12:31'],
    ['２０ＭＢ', '20Mb'], ['100°C', '100°F'], ['5–10 km', '5–11 km'], ['百分之五', '百分之六']]) {
    assert.equal(sameReviewQuantities([row(a)], [row(b)]), false, a);
  }
  assert.ok(sameReviewQuantities([row('−3.5 ㎏')], [row('-3.5kg')]));
  assert.equal(sameReviewQuantities([row('12'), row('34')], [row('1234')]), false);
});

test('manual markup reports the exact editable row but unchanged legacy markup remains valid', () => {
  const draft = reviewDraft({ operation: 'combo', groups });
  draft.select(0, 'edit');
  draft.edit(0, 1, '**Hello**');
  assert.deepEqual(draft.problem(0), { key: 'markup', index: 1 });
  for (const markup of ['**Hello**', '*Hello*', '_Hello_', '++Hello++', '--Hello--', '~Hello~',
    '%%Hello%%', '//Hello//', '!!Hello!!', '{{Hello}}', '>Hello', 'Hello<', '<b>Hello</b>', '{\\b1}Hello']) {
    assert.equal(editError(markup, 'Hello'), 'markup', markup);
    assert.equal(editError(markup, markup), '');
  }
  assert.equal(editError('Hello\r\n**word**', 'Hello\r\nword'), 'markup');
  assert.equal(editError('plain\r\nword', '**Hello**\r\nword'), '');
  assert.equal(editError('a_b_c C++ a-b-c 1+2+3', 'plain'), '');
  assert.equal(editError('a\nb', 'ab'), 'line_count');
  assert.equal(firstMarkup('😀\n**Hello**').index, 3);
});

test('heartbeat sends only a valid loaded token, handles old hosts and reloads incomplete snapshots once', async () => {
  const view = { operation: 'proofread', groups };
  const first = { ok: true, pending: true, reviewId: 'one', view };
  const same = { ok: true, pending: true, reviewId: 'one', unchanged: true };
  const next = { ...first, reviewId: 'two' };
  const calls = [];
  const bridge = (...results) => async (method, payload) => {
    assert.equal(method, 'get_ai_review');
    calls.push(payload);
    return results.shift();
  };
  assert.equal(await reviewSnapshot(bridge(first)), first);
  assert.equal(await reviewSnapshot(bridge(same), 'one'), same);
  assert.equal(await reviewSnapshot(bridge(first), 'one'), first);
  assert.equal(await reviewSnapshot(bridge(next), 'one'), next);
  assert.deepEqual(calls.splice(0), [{}, { knownReviewId: 'one' }, { knownReviewId: 'one' }, { knownReviewId: 'one' }]);
  assert.equal(await reviewSnapshot(bridge(same, first)), first);
  assert.equal(await reviewSnapshot(bridge({ ...same, reviewId: 'two' }, next), 'one'), next);
  assert.equal(await reviewSnapshot(bridge({ ...next, view: undefined }, next), 'one'), next);
  assert.equal(await reviewSnapshot(bridge({ ok: false, code: 'invalid_review' }, first), 'one'), first);
  assert.deepEqual(calls.splice(0), [{}, {}, { knownReviewId: 'one' }, {}, { knownReviewId: 'one' }, {}, { knownReviewId: 'one' }, {}]);
  await assert.rejects(reviewSnapshot(bridge(same, same, first), 'bad token'));
  assert.deepEqual(calls.splice(0), [{}, {}]);
  assert.equal(await reviewSnapshot(bridge(same, first), undefined, () => false), undefined);
  assert.deepEqual(calls.splice(0), [{}]);
  const expired = { ok: true, pending: false };
  assert.equal(await reviewSnapshot(bridge(expired), 'one'), expired);
  await assert.rejects(reviewSnapshot(bridge({ ok: true }), 'one'));
  await assert.rejects(reviewSnapshot(bridge({ ok: false, code: 'denied' }), 'one'));
  assert.deepEqual(calls, Array(3).fill({ knownReviewId: 'one' }));
});

test('numeric inspection is independent from risk, and pauses include untouched alternative-only groups', () => {
  const texts = ['15 秒', '3.5 kg', '2 千瓦时', '三百元', '一下', '第一段', '略停', '先说后说', '一', '二'];
  const entries = texts.map((text, i) => termGroup('g' + i, text));
  Object.assign(entries[0], { changed: true, suggested: [row('50 秒')] });
  entries[6].kinds = ['pause'];
  entries[7].alternatives = [{ id: 'a1', type: 'split', reason: 'pause', rows: [
    { ...row('先说'), end: 420 }, { ...row('后说'), start: 460 },
  ] }];
  const draft = reviewDraft({ operation: 'combo', groups: entries });
  const matching = filter => entries.flatMap((_, i) => draft.matches(i, filter) ? [i] : []);
  const original = structuredClone(draft.decisions());
  assert.deepEqual(matching('Risk'), [0]);
  assert.deepEqual(matching('numbers'), [0, 1, 2, 3]);
  assert.deepEqual(matching('breaks'), [6, 7]);
  assert.deepEqual(matching('Changed'), [0]);
  assert.deepEqual(draft.decisions(), original);
  assert.equal(draft.choices[0].choice, 'keep');
  draft.select(4, 'edit');
  draft.edit(4, 0, '等 ５ 秒');
  assert.deepEqual(matching('numbers'), [0, 1, 2, 3, 4]);
  assert.deepEqual(matching('Risk'), [0]);
  assert.deepEqual(matching('breaks'), [6, 7]);
  assert.equal(draft.decisions()[4].rows[0].text, '等 ５ 秒');
  draft.history(true);
  assert.deepEqual(matching('numbers'), [0, 1, 2, 3]);
});

test('edits attest only the final visible styles, including explicit resets over rewritten words', () => {
  const cue = { ...row('阿莫'), bold: [[0, 2]], colors: [[0, 2, '#168A69']] };
  const draft = reviewDraft({ operation: 'proofread', groups: [{ id: 'g', source: [cue], suggested: [cue] }] });
  const sent = () => draft.decisions()[0].rows[0];
  draft.select(0, 'edit');
  assert.equal(sent().styleText, undefined);
  draft.edit(0, 0, '阿墨');
  assert.deepEqual(sent(), { text: '阿墨', bold: [], colors: [] });
  draft.format(0, 0, 0, 2, 'bold');
  draft.format(0, 0, 0, 2, 'color', '#168a69');
  assert.deepEqual(sent(), { text: '阿墨', styleText: '阿墨', bold: [[0, 2]], colors: [[0, 2, '#168A69']] });
  draft.format(0, 0, 0, 2, 'clear');
  assert.equal(sent().styleText, undefined);
  draft.history(true);
  assert.equal(sent().styleText, '阿墨');
  draft.edit(0, 0, '阿默');
  assert.equal(sent().styleText, undefined);
});

test('term candidates expand single characters and English tokens without exposing private or unsafe input', () => {
  assert.deepEqual(termCandidate('欢迎来到阿莫的字幕工作台', '欢迎来到阿墨的字幕工作台'), { source: '阿莫', target: '阿墨' });
  assert.deepEqual(termCandidate('用ORCA处理', '用Orca处理'), { source: 'ORCA', target: 'Orca' });
  assert.equal(termCandidate('莫', '墨'), null);
  assert.equal(termCandidate('目录/阿莫', '目录/阿墨'), null);
  for (const target of ['阿莫', '墨', 'abc\ndef', 'foo/bar', 'sk-example', 'input.srt', '**Orca**', '甲'.repeat(37)]) {
    assert.equal(termIssue('阿莫', target), 'invalid_term');
  }
  for (const [old, next] of [['GPT-6', 'GPT 7'], ['12kg', '12lb'], ['2米', '2秒'], ['公斤', '千米']]) {
    assert.equal(termIssue(old, next), 'number_change');
  }
  assert.deepEqual(termCandidate('GPT-6', 'GPT 6'), { source: 'GPT-6', target: 'GPT 6' });
  assert.equal(termIssue(' GPT-6 ', 'GPT 6'), '');
  assert.equal(termIssue('Node.js', 'Node  JS'), '');
});

const spelling = { source: '阿莫', target: '阿墨' };

test('term preview uses the current visible scope, skips reviewed risks, keeps, hidden cues and structural conflicts', () => {
  const option = { id: 'a1', type: 'split', reason: 'pause', rows: [
    { ...row('阿莫'), end: 400 }, { ...row('说'), start: 400 },
  ] };
  const base = termGroup('offered', '阿莫说', { alternatives: [option], kinds: ['break', 'pause'] });
  const entries = [
    base, { ...base, id: 'chosen' }, termGroup('risky', '阿莫', { kinds: ['number'], changed: true }),
    termGroup('kept', '阿莫'), termGroup('locked', '阿莫', { locked: true }), termGroup('edited', '阿莫'),
    termGroup('hidden', '阿莫', { hidden: true }), termGroup('unauthorized', '阿莫', { authorized: false }),
    termGroup('split', '阿莫说', { suggested: option.rows, changed: true }),
    termGroup('moved', '阿莫', { suggested: [{ ...row('阿莫'), end: 981 }] }), termGroup('filtered', '阿莫'),
  ];
  const draft = reviewDraft({ operation: 'combo', groups: entries });
  draft.select(1, 'alternative', 'a1');
  draft.select(2, 'accept');
  draft.select(3, 'keep');
  draft.select(5, 'edit');
  draft.edit(5, 0, '阿莫。');
  const visible = entries.slice(0, -1).map((_, i) => i);
  const before = structuredClone(draft.choices);
  const plan = planTerm(draft, spelling, visible);
  assert.equal(plan.total, 9);
  assert.equal(plan.count, 1);
  assert.equal(plan.locations.length, 8);
  assert.equal(draft.unify(spelling, visible.slice(1), plan), 0);
  assert.deepEqual(draft.choices, before);
  assert.equal(draft.unify(spelling, visible, plan), 1);
  assert.equal(draft.resultRows(0)[0].text, '阿墨说');
  assert.deepEqual(draft.choices.slice(1), before.slice(1));
  draft.history(true);
  assert.deepEqual(draft.choices, before);
  draft.history(false);
  assert.equal(draft.resultRows(0)[0].text, '阿墨说');
  for (const operation of ['translate_en', 'ai_cleanup', 'resegment']) {
    assert.equal(reviewDraft({ operation, groups: [base] }).unify(spelling, [0]), 0);
  }
});

test('unification is literal, grapheme-safe, bounded, and never recursively replaces or reuses edited cues', () => {
  const text = '😀ORCA ORCA ORCAS xORCA ORCA_ ORCA\u0301 orca';
  const styled = { ...row('阿莫正在说阿莫'), bold: [[2, 4]], colors: [[0, 2, '#FF0000']] };
  const draft = reviewDraft({ operation: 'custom', groups: [
    termGroup('a', text), termGroup('b', styled.text, { source: [styled], suggested: [styled] }),
  ] });
  assert.equal(draft.unify({ source: 'ORCA', target: 'Orca' }, [0]), 2);
  assert.equal(draft.resultRows(0)[0].text, '😀Orca Orca ORCAS xORCA ORCA_ ORCA\u0301 orca');
  assert.equal(draft.unify({ source: 'Orca', target: 'ORCA' }, [0]), 0);
  assert.equal(draft.unify({ source: 'Orca', target: 'Other' }, [0]), 0);
  assert.equal(draft.unify(spelling, [1]), 2);
  assert.deepEqual(draft.decisions()[1], { id: 'b', choice: 'edit', rows: [
    { text: '阿墨正在说阿墨', styleText: '阿墨正在说阿墨', bold: [[2, 4]], colors: [] },
  ] });
  const limited = reviewDraft({ operation: 'proofread', maxChars: 3, groups: [termGroup('s', '阿莫')] });
  assert.equal(limited.unify({ source: '阿莫', target: '阿莫阿莫' }, [0]), 0);
  assert.equal(limited.unify({ source: '阿莫', target: '阿莫君' }, [0]), 1);
  assert.equal(limited.resultRows(0)[0].text, '阿莫君');
});

test('cleanup defaults to keep and accepts only individual, active cut proposals', () => {
  const whole = { id: 'whole', source: [row('Take 2')], changed: true, locked: false, kinds: ['cut'], suggested: [] };
  const filler = { ...whole, id: 'filler', kinds: ['cut', 'filler'], source: [row('a uh b')], suggested: [row('a b')] };
  const draft = reviewDraft({ operation: 'ai_cleanup', groups: [
    whole, filler, { ...whole, id: 'locked', locked: true }, { ...whole, id: 'unchanged', changed: false },
    { ...whole, id: 'review', kinds: ['review'] }, { ...whole, id: 'missing', locked: undefined },
  ] });
  draft.bulk(true);
  assert.ok(draft.choices.every(item => item.choice === 'keep'));
  draft.select(1, 'edit');
  draft.select(1, 'alternative', 'a1');
  assert.deepEqual(draft.selectedCuts(), []);
  assert.equal(draft.choices[1].choice, 'keep');
  for (let i = 0; i < draft.groups.length; i++) draft.select(i, 'accept');
  assert.equal(draft.invalidIndex(), -1);
  assert.deepEqual(draft.selectedCuts().map(g => g.id), ['whole', 'filler']);
  assert.deepEqual(draft.resultRows(0), []);
  assert.equal(draft.resultRows(1)[0].text, 'a b');
  assert.deepEqual(draft.choices[0], { id: 'whole', choice: 'accept' });
  draft.select(0, 'keep');
  assert.deepEqual(draft.resultRows(0), whole.source);
  draft.bulk(false);
  assert.deepEqual(draft.selectedCuts(), []);
  draft.history(true);
  assert.deepEqual(draft.selectedCuts().map(g => g.id), ['filler']);
});

test('groups retain structure and numeric risks stay out of bulk changes', () => {
  const draft = reviewDraft({ operation: 'combo', groups });
  const values = () => draft.choices.map(d => d.choice);
  assert.deepEqual(values(), ['accept', 'keep', 'keep', 'accept']);
  draft.select(2, 'accept');
  draft.bulk(false);
  draft.bulk(true);
  assert.deepEqual(values(), ['accept', 'keep', 'keep', 'accept']);
  draft.history(true);
  assert.deepEqual(values(), ['keep', 'keep', 'keep', 'keep']);
  draft.history(false);
  draft.select(1, 'accept');
  assert.deepEqual(values(), ['accept', 'accept', 'keep', 'accept']);
});

test('edits omit timing and shift unaffected style ranges by Unicode code points', () => {
  const draft = reviewDraft({ operation: 'combo', groups });
  draft.select(0, 'edit');
  draft.edit(0, 0, '😀😀ab');
  assert.deepEqual(draft.choices[0].rows, [
    { text: '😀😀ab', bold: [[2, 4]], colors: [[2, 3, '#17A369']] },
    { text: '后句', bold: [], colors: [] },
  ]);
  draft.edit(0, 1, ' ');
  assert.equal(draft.invalidIndex(), 0);
  draft.history(true);
  assert.equal(draft.invalidIndex(), -1);
  assert.equal(groups[0].suggested[0].text, '😀ab');
});

test('translation cannot keep a subset or submit empty rows', () => {
  const draft = reviewDraft({ operation: 'translate_en', groups: [groups[0], { ...groups[2], suggested: groups[2].source }] });
  draft.select(0, 'keep');
  draft.select(1, 'edit');
  assert.deepEqual(draft.choices.map(d => d.choice), ['accept', 'accept']);
  draft.select(0, 'edit');
  draft.edit(0, 1, '');
  assert.equal(draft.invalidIndex(), 0);
  draft.bulk(false);
  assert.equal(draft.invalidIndex(), 0);
  draft.select(0, 'accept');
  assert.equal(draft.invalidIndex(), -1);
});

test('protected blank translations are immutable and risky translations need an explicit choice', () => {
  const draft = reviewDraft({ operation: 'translate_zh', groups: [
    { id: 'blank', locked: true, source: [row('')], suggested: [row('')] },
    { ...groups[1], kinds: ['number'] },
  ] });
  assert.equal(draft.invalidIndex(), 1);
  draft.select(1, 'accept');
  assert.equal(draft.invalidIndex(), -1);
  draft.bulk(false);
  assert.equal(draft.invalidIndex(), 1);
  assert.equal(draft.groups[0].changed, false);
});

test('only identical protected blanks are exempt, multiline accept is lossless, edits stay visible', () => {
  const blank = { id: 'z', changed: true, locked: true, source: [row(' ')], suggested: [row(' ')] };
  const draft = g => reviewDraft({ operation: 'translate_en', groups: [g] });
  assert.equal(draft(blank).invalidIndex(), -1);
  assert.equal(draft({ ...blank, locked: false }).invalidIndex(), 0);
  assert.equal(draft({ ...blank, source: [row('nonblank')] }).invalidIndex(), 0);
  assert.equal(draft({ ...blank, suggested: [{ ...row(' '), start: 0 }] }).invalidIndex(), 0);
  assert.equal(draft({ ...blank, suggested: [] }).invalidIndex(), 0);
  const multiline = draft({ ...blank, locked: false, suggested: [row('a\nb')] });
  assert.equal(multiline.invalidIndex(), -1);
  multiline.select(0, 'edit');
  assert.equal(multiline.choices[0].rows[0].text, 'a\nb');
  assert.equal(multiline.invalidIndex(), -1);
  for (const bad of ['ab', 'a\n ', 'a\n\nb', 'a\nb\0', 'a\r\nb']) {
    multiline.edit(0, 0, bad);
    assert.equal(multiline.invalidIndex(), 0, JSON.stringify(bad));
  }
  multiline.edit(0, 0, 'first\nsecond');
  assert.equal(multiline.invalidIndex(), -1);
  const spaced = draft({ ...blank, locked: false, suggested: [row('a\r\n\r\nb')] });
  spaced.select(0, 'edit');
  spaced.edit(0, 0, 'first\r\nadded\r\nsecond');
  assert.equal(spaced.problem(0).key, 'line_count');
  spaced.edit(0, 0, 'first\r\n\r\nsecond');
  assert.equal(spaced.invalidIndex(), -1);
});

test('selection offsets respect graphemes, repeated words, UTF-16 and original CRLF', () => {
  assert.deepEqual(selectedRange('😀猫猫', 3, 4), [2, 3]);
  assert.equal(selectedRange('😀猫猫', 1, 2), null);
  assert.equal(selectedRange('e\u0301音', 0, 1), null);
  assert.deepEqual(selectedRange('e\u0301音', 0, 2), [0, 2]);
  assert.equal(selectedRange('👩‍💻工作', 0, 2), null);
  assert.deepEqual(selectedRange('👩‍💻工作', 0, 5), [0, 3]);
  assert.equal(restoreBreaks('a\nc\nd', 'a\r\nb\rc'), 'a\r\nc\rd');
  assert.deepEqual(selectedRange('a\r\n😀猫', 4, 5), [4, 5]);
  assert.equal(previewBackground('#FFFFFF'), '#000');
  assert.equal(previewBackground('#000000'), '#FFF');
});

test('editing styles splits, merges, clears independently and never retains stale words', () => {
  const draft = reviewDraft({ operation: 'combo', groups });
  draft.select(0, 'edit');
  draft.edit(0, 0, '😀猫猫猫');
  const apply = (...args) => draft.format(0, 0, ...args);
  const current = () => draft.resultRows(0)[0];
  assert.ok(apply(2, 5, 'bold'));
  assert.ok(apply(2, 5, 'color', '#168a69'));
  assert.ok(apply(3, 4, 'color', '#235cd1'));
  assert.deepEqual(current().colors, [[1, 2, '#168A69'], [2, 3, '#235CD1'], [3, 4, '#168A69']]);
  assert.deepEqual(current().bold, [[1, 4]]);
  assert.ok(apply(3, 4, 'color', '#168A69'));
  assert.deepEqual(current().colors, [[1, 4, '#168A69']]);
  assert.ok(apply(2, 3, 'uncolor'));
  assert.deepEqual(current().bold, [[1, 4]]);
  assert.deepEqual(current().colors, [[2, 4, '#168A69']]);
  assert.ok(apply(3, 4, 'clear'));
  assert.deepEqual(current().bold, [[1, 2], [3, 4]]);
  assert.deepEqual(current().colors, [[3, 4, '#168A69']]);
  draft.history(true);
  assert.deepEqual(current().bold, [[1, 4]]);
  draft.edit(0, 0, '😀猫猫');
  assert.deepEqual(current().bold, []);
  assert.deepEqual(current().colors, []);
  assert.equal(apply(0, 2, 'color', 'red'), false);
  assert.deepEqual(editableRow({ text: 'x', colors: [[0, 1, '#abcdef']], bold: [[0, 1]] }, 'x\u0301').colors, []);
});

test('whole manuscript emphasis skips retained, risky, protected and edited groups, and undoes together', () => {
  const source = groups[0];
  const entries = Array.from({ length: 6 }, (_, i) => ({ ...source, id: 's' + i, locked: i === 2, kinds: i === 3 ? ['number'] : [] }));
  const draft = reviewDraft({ operation: 'combo', groups: entries });
  draft.select(0, 'keep');
  draft.select(1, 'edit');
  draft.edit(1, 0, 'manual');
  draft.select(2, 'edit');
  assert.equal(draft.format(2, 0, 0, 1, 'bold'), false);
  assert.deepEqual(draft.highlightTargets(), [4, 5]);
  const before = structuredClone(draft.choices);
  assert.equal(draft.paint('#168a69'), 2);
  assert.deepEqual(draft.choices.slice(0, 4), before.slice(0, 4));
  assert.deepEqual(draft.resultRows(4)[0].colors, [[1, 3, '#168A69']]);
  draft.history(true);
  assert.deepEqual(draft.choices, before);
  draft.history(false);
  assert.equal(draft.choices[5].choice, 'edit');
});

test('edits and colors keep the exact selected alternative, never arbitrary timing or duplicate IDs', () => {
  const option = { id: 's1', type: 'split', reason: 'pause', rows: [
    { ...row('😀猫猫'), end: 450, bold: [[1, 2]] }, { ...row('a\nb'), start: 450 },
  ] };
  const group = { ...groups[3], start: 120, end: 980, locked: false, alternatives: [option] };
  const draft = reviewDraft({ operation: 'resegment', groups: [group], maxChars: 3 });
  draft.select(0, 'edit', 'other');
  assert.equal(draft.choices[0].choice, 'accept');
  draft.select(0, 'alternative', 's1');
  assert.equal(draft.paint('#168A69', 0), 1);
  assert.equal(draft.choices[0].alternativeId, 's1');
  draft.history(true);
  draft.select(0, 'edit');
  draft.format(0, 0, 3, 4, 'color', '#168a69');
  draft.edit(0, 1, 'abc\nd');
  assert.equal(draft.problem(0).key, 'too_long');
  draft.edit(0, 1, 'c\nd');
  assert.equal(draft.invalidIndex(), -1);
  const expected = { id: group.id, choice: 'edit', alternativeId: 's1', rows: [
    { text: '😀猫猫', bold: [[1, 2]], colors: [[2, 3, '#168A69']] },
    { text: 'c\nd', bold: [], colors: [] },
  ] };
  assert.deepEqual(draft.choices[0], expected);
  draft.select(0, 'accept');
  draft.history(true);
  assert.deepEqual(draft.choices[0], expected);
  const duplicate = reviewDraft({ operation: 'resegment', groups: [{ ...group, alternatives: [option, option] }] });
  duplicate.select(0, 'edit', 's1');
  assert.equal(duplicate.choices[0].choice, 'accept');
});

test('only offered alternatives survive selection, history and bulk operations', () => {
  const alternative = { id: 'a1', type: 'join', reason: 'same speaker', rows: [row('ab')] };
  const group = { ...groups[3], start: 120, end: 980, alternatives: [alternative] };
  const draft = reviewDraft({ operation: 'combo', groups: [group, groups[0]] });
  draft.select(0, 'alternative', 'stale');
  assert.equal(draft.choices[0].choice, 'accept');
  draft.select(0, 'alternative', 'a1');
  draft.select(1, 'edit');
  draft.edit(1, 0, 'manual');
  draft.bulk(true);
  assert.deepEqual(draft.choices[0], { id: 'join', choice: 'alternative', alternativeId: 'a1' });
  assert.equal(draft.resultRows(0), alternative.rows);
  draft.bulk(false);
  assert.equal(draft.resultRows(0), group.source);
  assert.equal(draft.resultRows(1)[0].text, 'manual');
  draft.history(true);
  assert.equal(draft.choices[0].alternativeId, 'a1');
  draft.history(false);
  assert.equal(draft.choices[0].choice, 'keep');
  for (const view of [{ operation: 'translate_en' }, { operation: 'proofread' },
    { operation: 'combo', comboOptions: { resegment: false } }]) {
    assert.deepEqual(reviewDraft({ ...view, groups: [group] }).groups[0].alternatives, []);
  }
  const locked = reviewDraft({ operation: 'resegment', groups: [{ ...group, locked: true }] });
  assert.deepEqual(locked.groups[0].alternatives, []);
});
