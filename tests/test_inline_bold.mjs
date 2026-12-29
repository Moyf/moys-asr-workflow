import assert from 'node:assert/strict';
import test from 'node:test';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';
import { checkedInlineBoldRanges, inlineBoldCrc32 } from '../web/shared/utils/inline-bold.js';

const h = initRealEditorUtils();
const meta = (text, ranges) => ({ schema: 'maw.inline-bold.v1', text_crc32: inlineBoldCrc32(text), ranges });
const profile = { assProfile: { id: 'ass', styleId: 'ass', animations: {} }, assStyle: { id: 'ass', fontSize: 72, bold: false, primaryColor: '#ffffff', emphasisColor: '#ffcc33', emphasisScale: 1.25 } };
const dialogue = text => text.split('\n').find(line => line.startsWith('Dialogue:'));

test('ASS output and preview plan use the second repeated word after an emoji', () => {
  const text = '🪄点收藏，再点收藏才保存';
  const cue = { id: 'a', start: 0, end: 1000, text, inline_bold: meta(text, [[7, 9]]) };
  let plan;
  const output = h.buildAssPayload([cue], { ...profile, onAssPlan: value => { plan = value; } });
  assert.ok(dialogue(output).includes(String.raw`🪄点收藏，再点{\b1}收藏{\b0}才保存`));
  const item = plan.slices.flatMap(slice => slice.items).find(entry => entry.segment.id === 'a');
  assert.equal(item.runs.filter(run => run.inlineBold).map(run => run.text).join(''), '收藏');
  assert.equal(item.runs.map(run => run.text).join(''), text);
  assert.ok(!output.includes('text_crc32'));
  assert.equal(inlineBoldCrc32(text), '72ee4385');
  assert.equal(h.buildPlainTextPayload([cue]), text);
  assert.ok(h.buildSrtPayload([cue]).includes(text));
  const stale = h.buildAssPayload([{ ...cue, text: `${text}。` }], profile);
  assert.ok(!dialogue(stale).includes(String.raw`\b1`));
  const imported = h.importProject({ segments: [cue] }).project;
  const reopened = JSON.parse(JSON.stringify(imported));
  const reopenedCue = h.getMainTrack(reopened).segments[0];
  assert.ok(dialogue(h.buildAssPayload([reopenedCue], profile)).includes(String.raw`🪄点收藏，再点{\b1}收藏{\b0}才保存`));
});

test('base bold remains bold and plain ASS mode emits only local weight overrides', () => {
  const text = '前关键词后';
  const cue = { start: 0, end: 1000, text, inline_bold: meta(text, [[1, 4]]) };
  const boldBase = h.buildAssPayload([cue], { ...profile, assStyle: { ...profile.assStyle, bold: true } });
  assert.ok(!dialogue(boldBase).includes(String.raw`\b0`));
  const plain = h.buildAssPayload([cue], {});
  assert.ok(dialogue(plain).includes(String.raw`前{\b1}关键词{\b0}后`));
});

test('color group uses the actual event style weight when restoring inline bold', () => {
  const text = '前重点后';
  const cue = { id: 'main', start: 30, end: 940, text, color_group_id: 'red-group', inline_bold: meta(text, [[1, 3]]) };
  const groups = { next_id: 3, color: [{ id: 'red-group', value: { name: 'red', value: '#eb4d4b' } }], sticker: [] };
  for (const colorStyle of ['stroke', 'text']) {
    const appearance = { ass_color_style: colorStyle };
    const result = h.buildAssPayload([cue], { appearance, speakerProject: { subtitle_groups: groups } });
    const event = dialogue(result);
    const name = event.split(',')[3];
    const style = result.split('\n').find(line => line.startsWith(`Style: ${name},`));
    assert.ok(style);
    const bold = style.split(',')[7] !== '0';
    assert.equal(bold, colorStyle === 'stroke');
    assert.equal(event.includes(String.raw`\b0`), !bold);
  }
});

test('inline bold combines with existing emphasis and italic runs', () => {
  const text = '**强调** //斜体//';
  const start = [...text].indexOf('斜');
  const cue = { id: 'a', start: 0, end: 1000, text, inline_bold: meta(text, [[start, start + 2]]) };
  let plan;
  const result = h.buildAssPayload([cue], { ...profile, onAssPlan: value => { plan = value; } });
  const item = plan.slices.flatMap(slice => slice.items).find(entry => entry.segment.id === 'a');
  assert.ok(item.runs.some(run => run.text === '强调' && run.emphasized));
  assert.ok(item.runs.some(run => run.text === '斜体' && run.italic && run.inlineBold));
  assert.ok(dialogue(result).includes(String.raw`\i1`));
  assert.ok(dialogue(result).includes(String.raw`\b1`));
});

test('speaker prefix remains outside bold range', () => {
  const text = '你好';
  const cue = { id: 'a', start: 0, end: 1000, text, color: { name: 'red' }, inline_bold: meta(text, [[1, 2]]) };
  let plan;
  const result = h.buildAssPayload([cue], { ...profile, speakerLabelsEnabled: true, speakerLabels: { red: 'MOY' }, speakerLabelSeparator: ': ', onAssPlan: value => { plan = value; } });
  const line = dialogue(result);
  assert.ok(line.includes('MOY: '));
  assert.ok(line.includes(String.raw`你{\b1}好{\b0}`));
  assert.ok(line.indexOf('MOY: ') < line.indexOf(String.raw`\b1`));
  const item = plan.slices.flatMap(slice => slice.items).find(entry => entry.segment.id === 'a');
  assert.equal(item.runs.filter(run => run.inlineBold).map(run => run.text).join(''), '好');
});

test('unsafe grapheme slices and invalid ranges are ignored; adjacent slices merge', () => {
  assert.equal(inlineBoldCrc32('123456789'), 'cbf43926');
  for (const word of ['👩‍💻', '❤️', 'e\u0301', '👩🏽', '🇨🇳']) {
    const chars = [...word];
    for (let cut = 1; cut < chars.length; cut += 1) assert.equal(checkedInlineBoldRanges(`${word}OK`, [[0, cut]]), null);
    assert.deepEqual(checkedInlineBoldRanges(`${word}OK`, [[0, 1], [1, chars.length]]), [[0, chars.length]]);
    const cue = { start: 0, end: 1000, text: `${word}OK`, inline_bold: meta(`${word}OK`, [[0, 1]]) };
    assert.ok(!dialogue(h.buildAssPayload([cue], profile)).includes(String.raw`\b1`));
    const whole = { ...cue, inline_bold: meta(cue.text, [[0, chars.length]]) };
    assert.ok(dialogue(h.buildAssPayload([whole], profile)).includes(String.raw`\b1`));
  }
  const text = 'abcdef';
  for (const ranges of [[[0, 3], [2, 4]], [[0, 7]], [[0, true]]]) {
    const cue = { start: 0, end: 1000, text, inline_bold: meta(text, ranges) };
    assert.ok(!dialogue(h.buildAssPayload([cue], profile)).includes(String.raw`\b1`));
  }
  const joined = '👩//‍💻//';
  const cue = { start: 0, end: 1000, text: joined, inline_bold: meta(joined, [[0, 1]]) };
  assert.ok(!dialogue(h.buildAssPayload([cue], profile)).includes(String.raw`\b1`));
});
