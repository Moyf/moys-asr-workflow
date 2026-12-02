import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import {
  drawHtmlSubtitles, htmlSubtitleTimeline, normalizeHtmlStyle,
} from '../web/editor/styles/html-subtitle-renderer.js';

test('HTML subtitle states are half-open, ordered, and deduplicated across gaps', () => {
  const text = '<b>中文字幕</b>';
  const plan = htmlSubtitleTimeline([
    { start: 134, end: 700, text },
    { start: 1000, end: 1137, text },
    { start: 480, end: 780, text: 'Overlapping' },
    { start: 780, end: 800, text: 'Overlapping' },
    { start: 50, end: 50, text: 'No duration' },
  ]);
  assert.deepEqual(plan, {
    frames: [[], [text], [text, 'Overlapping'], ['Overlapping']],
    states: [[0, 0], [134, 1], [480, 2], [700, 3], [800, 0], [1000, 1], [1137, 0]],
  });
  assert.deepEqual(htmlSubtitleTimeline([{ start: -100, end: 100, text }]).states, [[0, 0], [100, 1]]);
});

test('HTML subtitle rendering passes markup through as literal text and ignores external images', () => {
  const style = normalizeHtmlStyle({
    size: Infinity, x: -2, imageName: 'local.png', imageData: 'https://example.test/local.png',
  });
  assert.equal(style.imageData, '');
  assert.equal(style.imageName, 'local.png');
  assert.equal(style.x, 0);
  assert.equal(style.size, 44);
  const drawn = [];
  const ctx = {
    measureText: text => ({ width: text.length * 10 }),
    fillText: text => drawn.push(text),
    clearRect() {}, save() {}, beginPath() {}, roundRect() {}, clip() {}, fillRect() {}, restore() {},
  };
  drawHtmlSubtitles({ getContext: () => ctx }, 1280, 720, style, ['<i>中文</i>\n{\\an7}', '&amp;'], null);
  assert.deepEqual(drawn, ['<i>中文</i>', '{\\an7}', '&amp;']);
});

test('6000 cues generate unique render requests by text state instead of source frame count', context => {
  const cues = Array.from({ length: 6000 }, (_, index) => ({
    start: index * 400, end: index * 400 + 200, text: `中文字幕 ${index % 500}`,
  }));
  const start = performance.now();
  const { states, frames } = htmlSubtitleTimeline(cues);
  assert.equal(states.length, 12000);
  assert.equal(frames.length, 501);
  context.diagnostic(`6000 cues, 12000 transitions, 501 PNG writes planned, ${(performance.now() - start).toFixed(1)} ms planning`);
});
