import test from 'node:test';
import assert from 'node:assert/strict';
import { glossaryPairs, reviewRisks, termEdits } from '../web/editor/ai/editor-ai-checks.js';

test('risk categories are local, work with glossary, and ignore style and non-text actions', () => {
  const compare = (before, after, glossary) => reviewRisks({ before, after, editable: true }, glossary);
  assert.deepEqual(compare('不能超过 2 毫秒', '能超过 2 秒'), ['数字或单位', '否定词']);
  assert.deepEqual(compare('OK, we can’t.', 'OK, we can.'), ['否定词']);
  assert.deepEqual(compare('OpenAI', 'Open IA'), ['专名']);
  assert.deepEqual(compare('试用达分奇', '试用达芬奇', '达分奇 → 达芬奇'), ['专名']);
  assert.deepEqual(compare('**MAW**', 'MAW'), []);
  assert.deepEqual(reviewRisks({ before: '#ffffff', after: '#ff0022', trackRole: 'main', op: { action: 'set_color' } }), []);
  assert.deepEqual(reviewRisks({ before: '旧英译', source: '12 元', after: '20 元', translation: true }), ['数字或单位']);
  assert.deepEqual(reviewRisks({ before: '24 fps', after: '25 fps', trackRole: 'main', op: { action: 'replace_text' } }), ['数字或单位']);
  assert.deepEqual(reviewRisks({ before: '一百元', after: '三百元', screenRisk: true }), ['数字或单位']);
});

test('term previews use launcher word boundaries and never edit locked or formatted results', () => {
  const [pair] = glossaryPairs('斜线格式 / 无效\nDavince -> DaVinci\n2秒 => 3分钟');
  assert.deepEqual(pair, { source: 'Davince', target: 'DaVinci' });
  assert.equal(glossaryPairs('2秒 => 3分钟').length, 0);
  const plain = { editable: true, after: 'Davince - DavinceDavince' };
  const locked = { ...plain, conflict: true, reason: '原字幕已修改或删除' };
  const external = { op: { action: 'replace_text' }, trackRole: 'main', status: 'ok', after: 'Davince' };
  const entries = termEdits([plain, locked, { ...plain, formatPreset: 'ai-bold' }, external,
    { ...external, status: 'conflict' }, { ...external, trackRole: null }], pair);
  assert.deepEqual(entries, [{ row: plain, value: 'DaVinci - DavinceDavince' }, { row: external, value: 'DaVinci' }]);
  assert.equal(plain.after, 'Davince - DavinceDavince');
});
