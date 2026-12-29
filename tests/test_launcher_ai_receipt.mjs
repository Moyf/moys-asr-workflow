import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../web/launcher/' + name + '.js', import.meta.url), 'utf8');
const catalogs = vm.runInNewContext(['i18n/launcher-strings', 'i18n/launcher-zh-TW', 'i18n/launcher-ja']
  .map(source).join('\n') + '\nSTRINGS');
// Exercise the actual transition helpers without adding a second module export.
const post = source('postprocess');
const summary = vm.runInNewContext(post.slice(post.indexOf('  function formatAiSummary('),
  post.indexOf('  function applySubtitleResult(')) + '\naiReceiptSummary');
const zh = key => catalogs.zh[key];
const edit = { host: 'launcher', trigger: 'direct', source: 'internal', policy: 'partial', status: 'applied',
  total: 3, appliedCount: 2, skippedCount: 1 };
const translate = { ...edit, policy: 'atomic', appliedCount: 0, skippedCount: 3,
  output: { mode: 'secondary', secondaryAction: 'cleared', secondaryBefore: 2, secondaryAfter: 0, mainChanged: 0 } };

test('only counts and local labels survive, including after a language change', () => {
  const data = structuredClone(translate);
  Object.assign(data, { taskId: 'private', snapshotId: 'private', batchId: 'private',
    results: [{ id: 'private', reason: 'private' }], path: 'private' });
  const render = summary(data, 'translate_en', 'direct', true);
  data.output.secondaryBefore = 99;
  assert.match(render(zh), /已应用译文或样式 0 句，保留 3 句.*新工程.*清空.*2 → 0/);
  for (const lang of ['zh', 'en', 'zh-TW', 'ja']) {
    const text = render(key => catalogs[lang][key]);
    assert.match(text, /2 → 0/);
    assert.doesNotMatch(text, /private|99|\{|undefined/);
  }
  assert.match(summary(edit, 'combo', 'direct', true)(zh), /处理 2 句，保留 1 句/);
  assert.match(summary({ ...edit, trigger: 'pipeline' }, 'proofread', 'pipeline', true)(zh), /处理 2 句/);
});

test('applied counts include translation styling even when the words stay the same in every locale', () => {
  const receipt = { ...translate, appliedCount: 1, skippedCount: 2,
    output: { ...translate.output, secondaryAction: 'replaced', secondaryAfter: 2 } };
  const render = summary(receipt, 'translate_en', 'direct', true);
  const labels = {
    zh: '已应用译文或样式 1 句，保留 2 句',
    en: 'Translation or styling applied to 1, 2 retained',
    'zh-TW': '已套用譯文或樣式 1 句，保留 2 句',
    ja: '訳文または書式を適用した字幕 1 件、維持した字幕 2 件',
  };
  for (const [lang, label] of Object.entries(labels)) {
    const text = render(key => catalogs[lang][key]);
    assert.ok(text.includes(label), text);
    assert.match(text, /2 → 2/);
  }
});

test('translation output describes the committed projection, including backfill and SRT only', () => {
  for (const [action, before, after, label] of [['created', 0, 2, '创建'], ['replaced', 3, 2, '替换'], ['removed', 2, 0, '移除']]) {
    const output = { mode: action === 'removed' ? 'backfill' : 'secondary', secondaryAction: action,
      secondaryBefore: before, secondaryAfter: after, mainChanged: action === 'removed' ? 2 : 0 };
    const render = summary({ ...edit, policy: 'atomic', trigger: 'pipeline', output }, 'translate', 'pipeline', true);
    assert.ok(render(zh).includes(label));
    assert.ok(render(zh).includes(before + ' → ' + after));
    if (action === 'removed') assert.match(render(zh), /主轨更新 2 句/);
  }
  const srt = { ...translate, status: 'skipped', output: { mode: 'srt_only' } };
  const text = summary(srt, 'translate_zh', 'direct', false)(zh);
  assert.match(text, /仅输出 SRT/);
  assert.doesNotMatch(text, /新工程|副轨/);
  assert.equal(summary(srt, 'translate_zh', 'direct', true), undefined);
});

test('inconsistent, stale, inherited or unsupported receipts leave the old result alone', () => {
  for (const receipt of [undefined, null, [], {}, Object.create(edit), { ...edit, appliedCount: '2' },
    { ...edit, total: 4 }, { ...edit, total: Infinity }, { ...edit, appliedCount: -1, skippedCount: 4 },
    { ...edit, trigger: 'pipeline' }, { ...edit, source: 'external' }, { ...edit, status: 'skipped' },
    { ...edit, status: 'pending' }, { ...edit, host: 'editor' }, { ...edit, output: translate.output }]) {
    assert.equal(summary(receipt, 'combo', 'direct', true), undefined);
  }
  assert.equal(summary(edit, 'custom', 'direct', true), undefined);
  for (const fields of [{ secondaryAction: '__proto__' }, { secondaryBefore: 'private' },
    { secondaryAfter: 1 }, { mode: 'backfill' }, { mainChanged: 1 }]) {
    const receipt = { ...translate, output: { ...translate.output, ...fields } };
    assert.equal(summary(receipt, 'translate_en', 'direct', true), undefined);
  }
});
