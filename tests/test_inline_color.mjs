import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';
import { checkedColorRanges, makeInlineColor, validInlineColor } from '../web/shared/utils/inline-color.js';

const h = initRealEditorUtils();
const profile = { assProfile: {}, assStyle: { bold: false, primaryColor: '#123456' } };
const cue = (text, start, end) => ({
  id: 'a', start: 0, end: 1000, text, inline_color: makeInlineColor(text, [[start, end, '#168a69']]),
});
const events = (row, options = profile) => h.buildAssPayload([row], options).split('\n').filter(s => s.startsWith('Dialogue:'));

test('canonical colors, adjacent graphemes and malformed data', () => {
  const data = makeInlineColor('abcde', [[2, 4, '#168a69'], [0, 2, '#168A69'], [2, 4, '#168A69'], [4, 5, '#abcdef']]);
  assert.deepEqual(data.ranges, [[0, 4, '#168A69'], [4, 5, '#ABCDEF']]);
  for (const word of ['e\u0301', '👩‍💻', '🇨🇳', '❤️', '👩🏽', '\r\n']) {
    const size = [...word].length;
    for (let cut = 1; cut < size; cut += 1) {
      assert.equal(checkedColorRanges(word, [[0, cut, '#123456'], [cut, size, '#654321']]), null);
      assert.deepEqual(checkedColorRanges(word, [[0, cut, '#123456'], [cut, size, '#123456']]), [[0, size, '#123456']]);
    }
  }
  for (const ranges of [null, [null], [[0, 1]], [[0, true, '#123456']], [[0, 6, '#123456']],
    [[1, 2, '#123456'], [0, 2, '#123456']], [[0, 1, '#12345678']], [[0, 1, '#123456}']]]) {
    assert.equal(checkedColorRanges('abcde', ranges), null);
    assert.deepEqual(validInlineColor({ text: 'abcde', inline_color: { ...data, ranges } }), []);
  }
});

test('only the second occurrence is painted and edits invalidate the selection', () => {
  const row = cue('🪄点收藏，再点收藏才保存', 7, 9);
  assert.equal(row.inline_color.text_crc32, '72ee4385');
  const reopened = h.getMainTrack(h.importProject({ segments: [row] }).project).segments[0];
  assert.ok(events(reopened)[0].includes('🪄点收藏，再点{\\1c&H00698A16&}收藏{\\1c&H00563412&}才保存'));
  assert.equal(h.buildPlainTextPayload([row]), row.text);
  assert.ok(h.buildSrtPayload([row]).includes(row.text));
  assert.ok(!events({ ...row, text: '改点收藏，再点收藏才保存' })[0].includes('698A16'));
  assert.ok(!events({ ...row, inline_color: { ...row.inline_color, schema: 'unknown' } })[0].includes('698A16'));
});

test('MASS markers and animated foreground cannot corrupt the remaining color', () => {
  for (const text of ['**甲**乙', '>>甲乙', '{{甲乙}}']) {
    assert.ok(!events(cue(text, 2, 3))[0].includes('698A16'));
  }
  const assProfile = { animations: { t: { enabled: true, tags: '\\1c&H443322&' } } };
  const [line] = events(cue('甲乙丙', 1, 2), { ...profile, assProfile });
  assert.ok(line.includes('443322'));
  assert.ok(!line.includes('698A16'));
});

test('crossing bold and color ranges preserve line breaks and isolate extension runs', () => {
  const row = cue('甲乙\n丙丁', 1, 4);
  row.inline_bold = { schema: 'maw.inline-bold.v1', text_crc32: row.inline_color.text_crc32, ranges: [[0, 3]] };
  let plan;
  const [line] = events(row, { ...profile, onAssPlan: value => { plan = value; } });
  const runs = plan.slices[0].items[0].runs;
  assert.equal(runs.filter(r => r.inlineColor).map(r => r.text).join(''), '乙\n丙');
  assert.equal(runs.filter(r => r.inlineBold).map(r => r.text).join(''), '甲乙\n');
  assert.ok(line.includes('\\1c&H00698A16&\\b1}乙\\N'));
  assert.ok(line.endsWith('丙{\\1c&H00563412&}丁'));
  const main = cue('甲乙丙', 1, 2);
  const [first, second] = events(main, { ...profile, assExtensionStyle: { primaryColor: '#789abc' },
    extensionSegments: [{ ...main, id: 'sub', inline_color: undefined }] });
  assert.ok(first.includes('698A16'));
  assert.ok(!second.includes('698A16'));
});

test('speaker prefix stays outside the range and resets match actual event styles', () => {
  const row = { ...cue('甲乙丙', 1, 2), color: { name: 'red' } };
  const [line] = events(row, { ...profile, speakerLabelsEnabled: true, speakerLabels: { red: 'MOY' },
    speakerLabelSeparator: ': ', appearance: { ass_color_style: 'speaker' } });
  assert.ok(line.includes('MOY: {\\c&H00563412&}甲{\\1c&H00698A16&}乙{\\1c&H00563412&}丙'));
  for (const mode of ['text', 'stroke']) {
    const payload = h.buildAssPayload([row], { appearance: { ass_color_style: mode, color: '#123456' } });
    const style = payload.split('\n').find(s => s.startsWith('Style: RED,'));
    assert.ok(payload.includes('甲{\\1c&H00698A16&}乙{\\1c' + style.split(',')[3] + '&}丙'));
  }
});

test('canvas repaints glyph foreground when only the local color changes', async () => {
  const paint = [];
  const makeContext = () => new Proxy({
    letterSpacing: '0px',
    measureText(text) {
      const size = Number(/([\d.]+)px/u.exec(this.font || '')?.[1]) || 100;
      return { width: [...text].length * size * 0.2, fontBoundingBoxAscent: size * 0.8, fontBoundingBoxDescent: size * 0.2 };
    },
    fillText(text) { paint.push({ text, font: this.font, color: this.fillStyle }); },
  }, { get(target, key) { return key in target ? target[key] : () => {}; } });
  const context = {
    AsrEditorUtils: h,
    MaweDom: { overlayEl: { prepend() {} } },
    MaweAppearance: { subtitleFontFamilyCss: () => 'sans-serif' },
    MaweAssCuePosition: null, MaweAssFontAliases: null, MaweAssPreview: null,
    document: { createElement: () => ({ getContext: () => makeContext() }), fonts: { addEventListener() {} } },
  };
  context.window = context;
  let source = await readFile(new URL('../web/editor/styles/editor-wiring-ass-canvas.js', import.meta.url), 'utf8');
  source = source.replace(/^import .*;\s*$/gmu, '').replace('export let MaweAssCanvas;', 'let MaweAssCanvas;')
    .replace('export function initWiringAssCanvasModule()', 'function initWiringAssCanvasModule()');
  vm.runInNewContext(`${source}\ninitWiringAssCanvasModule(); globalThis.fixtureCanvas = MaweAssCanvas;`, context);
  const style = h.normalizeAssStyle({ primaryColor: '#123456', outline: 0, shadow: 0, bold: false });
  const row = cue('甲乙丙', 1, 2);
  for (const color of ['#168A69', '#FFAABB']) {
    row.inline_color.ranges[0][2] = color;
    let plan;
    events(row, { ...profile, onAssPlan: value => { plan = value; } });
    const track = { style, nativeFontSize: 72, runs: plan.slices[0].items[0].runs };
    paint.length = 0;
    context.fixtureCanvas.render({ playResX: 1920, playResY: 1080, tracks: [track] });
    assert.deepEqual(paint.map(item => [item.text, item.color]), [['甲', '#123456'], ['乙', color], ['丙', '#123456']]);
  }
});
