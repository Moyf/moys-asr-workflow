import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';
import { inlineBoldCrc32 } from '../web/shared/utils/inline-bold.js';

test('Canvas measures and paints only marked runs bold and invalidates the bitmap cache', async () => {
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
    AsrEditorUtils: initRealEditorUtils(),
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
  const style = { ...context.AsrEditorUtils.normalizeAssStyle({ outline: 0, shadow: 0 }), bold: false };
  const text = '普通粗体';
  let plan;
  context.AsrEditorUtils.buildAssPayload([{ id: 'a', start: 0, end: 1000, text,
    inline_bold: { schema: 'maw.inline-bold.v1', text_crc32: inlineBoldCrc32(text), ranges: [[2, 4]] } }],
  { assProfile: {}, assStyle: { bold: false }, onAssPlan: value => { plan = value; } });
  const runs = plan.slices.flatMap(slice => slice.items).find(item => item.segment.id === 'a').runs;
  const track = { style, nativeFontSize: 72, runs };
  const render = () => context.fixtureCanvas.render({ playResX: 1920, playResY: 1080, tracks: [track] });
  render();
  assert.match(paint.find(item => item.text === '普通').font, /^400 /);
  assert.match(paint.find(item => item.text === '粗体').font, /^700 /);
  paint.length = 0;
  track.runs = [{ text: '普通' }, { text: '粗体', inlineBold: false }];
  render();
  assert.match(paint.find(item => item.text === '粗体').font, /^400 /);
  paint.length = 0;
  track.style = { ...style, bold: true };
  track.runs = [{ text: '普通' }, { text: '粗体', inlineBold: true }];
  render();
  assert.match(paint.find(item => item.text === '普通').font, /^700 /);
  assert.match(paint.find(item => item.text === '粗体').font, /^700 /);
});
