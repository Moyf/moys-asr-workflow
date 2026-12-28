import test from 'node:test';
import assert from 'node:assert/strict';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';
import { proofreadBatches, scanMainCues } from '../web/editor/ai/editor-check-rules.js';

function scan(cues) {
  return scanMainCues(cues.map(([start, end, text, disabled], id) =>
    ({ start, end, text, disabled, id: String(id) })), initRealEditorUtils());
}

test('full check keeps touching boundaries, skips disabled cues and tracks nested overlaps', () => {
  const rows = scan([
    [0, 500, '甲'], [500, 7500, '乙'], [900, 9000, '丙', true],
    [7580, 9100, '丁'], [7600, 8200, '戊'], [8300, 8900, '己'], [9160, 10000, '己'],
  ]);
  assert.deepEqual(rows.map(r => r.index), [0, 1, 3, 4, 5, 6]);
  assert.deepEqual(rows.slice(0, 3).map(r => r.issues), [[], [], []]);
  assert.deepEqual(rows[4].issues, [['时间重叠', '#4 · 600 ms']]);
  assert.deepEqual(rows[5].issues, [['相邻重复', '#6']]);
});

test('full check measures visible lines and reading speed in characters or words', () => {
  const rows = scan([[0, 1000, '字'.repeat(25)], [1000, 2000, 'one '.repeat(12) + 'two'],
    [2000, 8500, '字'.repeat(24) + '\n字'], [8579, 9000, ''], [9000, 16001, 'OK']]);
  assert.deepEqual(rows.map(r => r.issues.map(([key]) => key)), [
    ['阅读过快（字/秒）', '单行过长（字）'], ['阅读过快（词/秒）', '单行过长（词）'],
    [], ['显示过短', '间隔过小', '空字幕'], ['显示过长'],
  ]);
});

test('spacing suggestions preserve markup, line breaks and nonbreaking spaces', () => {
  const examples = [' A  B \n C\u00a0D ', '{\\i1}A  B', 'A\\N  B', '<i>A  B</i>', '  '];
  const rows = scan(examples.map((text, i) => [i * 2000, i * 2000 + 2000, text]));
  assert.deepEqual(rows.map(r => r.clean), ['A B\nC\u00a0D', ...examples.slice(1)]);
  assert.deepEqual(rows.map(r => r.text), examples);
});

test('proofreading batches preserve order, skip blanks and respect both limits', () => {
  const rows = Array.from({ length: 81 }, () => ({ text: 'x' }));
  rows.push({ text: 'z'.repeat(6000) }, { text: ' ' }, { text: 'end' });
  const groups = proofreadBatches(rows);
  assert.deepEqual(groups.map(batch => batch.length), [80, 1, 1, 1]);
  assert.deepEqual(groups.flat(), rows.filter(row => row.text.trim()));
});

test('filler review never guesses which repeated word to cut or erases a cue', () => {
  const rows = scan([[0, 1800, '呃，开始吧'], [2000, 4000, 'um, uh yes'], [4100, 5000, '嗯'],
    [5100, 7200, 'summer 呃逆'], [7300, 8200, '嗯哼']]);
  assert.equal(rows[0].edited, '开始吧');
  assert.equal(rows[0].cut, '呃');
  assert.equal(rows[1].edited, 'yes');
  assert.equal(rows[1].cut, undefined);
  assert.equal(rows[2].edited, null);
  assert.equal(rows[3].edited, undefined);
  assert.equal(rows[4].edited, undefined);
});
