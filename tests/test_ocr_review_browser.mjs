import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { completeStaticLauncherDiscovery } from './e2e/launcher-ready.mjs';

const { chromium } = createRequire(import.meta.url)(process.env.MAW_TEST_PLAYWRIGHT || 'playwright');
const screenshotDir = process.env.MAW_REVIEW_SCREENSHOTS;
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF7sAAAAASUVORK5CYII=';
const frame = (time, status, text) => ({ time, status, text, evidence: status !== 'frame_failed' });

test('OCR review evidence, batch adoption, editing, ignore, and explicit loss override', async () => {
  const browser = await chromium.launch({ executablePath: process.env.MAW_E2E_CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 1240, height: 830 }, colorScheme: 'dark' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(({ rows, png }) => {
      window.calls = [];
      window.pywebview = { api: {
        review_data: async () => ({ lang: 'zh', source: 'Demo.mosp', video: 'Demo.mp4', offset: 50, rows }),
        evidence: async (index, frame) => { window.evidenceCall = [index, frame]; return png; },
        export_review: async payload => {
          window.calls.push(payload);
          return payload.confirmation
            ? { ok: true, path: 'Demo.OCR核对.mosp' }
            : { ok: false, conflicts: [0], confirmation: 'confirmed-plan' };
        },
      } };
    }, { png, rows: [
      { index: 0, start: 100, end: 200, text: '旧译名', frames: [frame(175, 'diff', '新译名'), frame(200, 'diff', '另一句')] },
      { index: 1, start: 500, end: 600, text: '原文', frames: [frame(600, 'ocr_failed', ''), frame(624, 'frame_failed', '')] },
      { index: 2, start: 700, end: 900, text: '不改', frames: [frame(750, 'no_text', '')] },
    ] });
    await page.goto(new URL('../web/launcher/ocr-review/index.html', import.meta.url).href);
    const first = page.locator('[data-cue="0"]');
    const second = page.locator('[data-cue="1"]');
    await first.getByRole('button', { name: /查看画面 00:00:00.175/ }).click();
    await page.getByRole('dialog').getByRole('img').waitFor();
    await page.waitForFunction(() => document.querySelector('#picture').naturalWidth > 0);
    assert.deepEqual(await page.evaluate(() => window.evidenceCall), [0, 0]);
    await page.getByRole('button', { name: '关闭', exact: true }).click();
    assert.equal(await first.getByRole('checkbox').isDisabled(), true);
    await first.getByRole('combobox').selectOption('0');
    await first.getByRole('checkbox').check();
    await page.getByRole('button', { name: '采纳勾选项' }).click();
    await second.getByRole('button', { name: '手动修改' }).click();
    await second.getByRole('textbox').fill('手动文字');
    await second.getByRole('button', { name: '应用修改' }).click();
    await page.locator('[data-cue="2"]').getByRole('button', { name: '忽略', exact: true }).click();
    await page.locator('#filter').selectOption('ocr_failed');
    assert.equal(await page.locator('[data-cue]').count(), 1);
    await page.locator('#filter').selectOption('issues');
    assert.match(await first.textContent(), /已选改动：新译名/);
    await page.getByRole('button', { name: '确认并另存' }).click();
    await page.getByRole('button', { name: '另存新文件' }).click();
    await page.getByText('确认接受删减失效').waitFor();
    await page.getByRole('button', { name: '返回核对' }).click();
    assert.equal((await page.evaluate(() => window.calls)).length, 1);
    await page.getByRole('button', { name: '确认并另存' }).click();
    await page.getByRole('button', { name: '另存新文件' }).click();
    await page.getByRole('button', { name: '依然导出' }).click();
    await page.getByText('已另存：Demo.OCR核对.mosp').waitFor();
    const calls = await page.evaluate(() => window.calls);
    assert.deepEqual(calls[2], { edits: [[0, '新译名'], [1, '手动文字']], confirmation: 'confirmed-plan' });
    const spacing = await page.locator('.frames').first().evaluate(node =>
      node.getBoundingClientRect().top - node.previousElementSibling.getBoundingClientRect().bottom);
    assert.ok(spacing >= 8);
    if (screenshotDir) {
      await mkdir(screenshotDir, { recursive: true });
      await page.screenshot({ path: path.join(screenshotDir, 'review-dark.png') });
    }
    await page.locator('[data-tool-theme]').click();
    for (const width of [320, 375, 414, 768, 1240]) {
      await page.setViewportSize({ width, height: 830 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}px overflow`);
      const min = await page.locator('.row button, .row select, .row h2').evaluateAll(nodes =>
        Math.min(...nodes.map(node => Number.parseFloat(getComputedStyle(node).fontSize))));
      assert.ok(min >= 11);
    }
    if (screenshotDir) {
      await page.setViewportSize({ width: 375, height: 830 });
      await page.screenshot({ path: path.join(screenshotDir, 'review-light-narrow.png') });
    }
    assert.deepEqual(errors, []);
    console.log(`Review frame controls spacing: ${spacing}px`);
    const english = await browser.newPage();
    await english.addInitScript(() => {
      window.pywebview = { api: { review_data: async () => ({
        lang: 'en', source: 'Demo.srt', video: 'Demo.mp4', offset: 0,
        rows: [{ index: 0, start: 0, end: 100, text: 'Demo',
          frames: [{ time: 50, status: 'no_text', text: '', evidence: true }] }],
      }) } };
    });
    await english.goto(new URL('../web/launcher/ocr-review/index.html', import.meta.url).href);
    await english.getByText('MAW OCR Review', { exact: true }).waitFor();
    await english.getByRole('heading', { name: /No text/ }).waitFor();
    await english.getByRole('combobox', { name: 'Filter' }).selectOption('frame_failed');
    await english.getByText('No cues match this filter.').waitFor();
  } finally { await browser.close(); }
});

test('manual drafts survive filtering, page navigation and batch adoption', async () => {
  const browser = await chromium.launch({ executablePath: process.env.MAW_E2E_CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage();
    await page.addInitScript(rows => {
      window.exports = [];
      window.pywebview = { api: {
        review_data: async () => ({ lang: 'en', source: 'Demo.srt', video: 'Demo.mp4', offset: 0, rows }),
        export_review: async payload => { window.exports.push(payload); return { ok: true, path: 'new.srt' }; },
      } };
    }, Array.from({ length: 32 }, (_, index) => ({ index, start: index * 1000, end: index * 1000 + 500,
      text: 'Original ' + index, frames: [frame(index * 1000 + 250, 'diff', 'Candidate ' + index)] })));
    await page.goto(new URL('../web/launcher/ocr-review/index.html', import.meta.url).href);
    const first = page.locator('[data-cue="0"]'), second = page.locator('[data-cue="1"]');
    await first.getByRole('button', { name: 'Edit manually' }).click();
    await first.getByRole('textbox').fill('Draft only');
    await second.getByRole('button', { name: 'Edit manually' }).click();
    await second.getByRole('textbox').fill('Another draft');
    await page.locator('#next').click();
    await page.locator('#previous').click();
    assert.equal(await first.getByRole('textbox').inputValue(), 'Draft only');
    assert.equal(await second.getByRole('textbox').inputValue(), 'Another draft');
    await page.locator('#filter').selectOption('match');
    await page.locator('#filter').selectOption('all');
    assert.equal(await first.getByRole('textbox').inputValue(), 'Draft only');
    await page.locator('[data-cue="2"]').getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Adopt selected' }).click();
    assert.equal(await first.getByRole('textbox').inputValue(), 'Draft only');
    assert.equal(await second.getByRole('textbox').inputValue(), 'Another draft');
    await first.getByRole('button', { name: 'Apply edit' }).click();
    await second.getByRole('button', { name: 'Ignore', exact: true }).click();
    await page.locator('#save').click();
    await page.locator('#confirm').click();
    await page.waitForFunction(() => window.exports.length === 1);
    assert.deepEqual(await page.evaluate(() => window.exports[0].edits), [[2, 'Candidate 2'], [0, 'Draft only']]);
  } finally { await browser.close(); }
});

test('Launcher shares video, region and model settings with the explicit OCR review action', async () => {
  const browser = await chromium.launch({ executablePath: process.env.MAW_E2E_CHROMIUM_PATH || undefined });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
    await page.addInitScript(() => localStorage.setItem(
      'maw.new-features.launcher.v1', JSON.stringify({ enabled: false, seen: [], recent: '' })));
    await page.goto(new URL('../web/launcher/index.html', import.meta.url).href);
    await completeStaticLauncherDiscovery(page);
    await page.waitForFunction(() => Boolean(window.MAWLauncher?.config));
    await page.locator('#toolboxFab').click();
    await page.locator('#toolboxOcrTab').click();
    await page.evaluate(() => {
      const launcher = window.MAWLauncher;
      launcher.config.ocrRuntime = { ready: true };
      launcher.config.ocrModels = [{ id: 'pp-ocrv6-tiny', installed: true }];
      launcher.onOcrRuntimeChanged();
      const previous = launcher.callBackend;
      launcher.callBackend = (method, payload) => {
        if (method !== 'open_ocr_review') return previous(method, payload);
        window.reviewPayload = payload;
        return Promise.resolve({ ok: true });
      };
    });
    await page.locator('#toolboxInputPath').fill('D:\\Demo\\clip.srt');
    await page.locator('#ocrVideoPath').fill('D:\\Demo\\clip.mp4');
    await page.locator('#ocrRegionMode').selectOption('bottom30');
    assert.equal(await page.locator('#ocrReviewPoints').inputValue(), '3');
    await page.locator('#ocrReviewPoints').selectOption('5');
    await page.locator('#ocrReviewOffset').fill('-150');
    const run = page.locator('#runOcrReview');
    const gap = await run.evaluate(node =>
      node.getBoundingClientRect().top - node.previousElementSibling.getBoundingClientRect().bottom);
    assert.ok(gap >= 8, `Launcher review button gap: ${gap}px`);
    await run.click({ timeout: 3000 });
    const request = await page.evaluate(() => window.reviewPayload);
    assert.equal(request.srtPath, 'D:\\Demo\\clip.srt');
    assert.equal(request.videoPath, 'D:\\Demo\\clip.mp4');
    assert.equal(request.modelId, 'pp-ocrv6-tiny');
    assert.equal(request.regionMode, 'bottom30');
    assert.equal(request.points, 5);
    assert.equal(request.offset, -150);
    if (screenshotDir) {
      await mkdir(screenshotDir, { recursive: true });
      await page.locator('#ocrReviewOptions').screenshot({ path: path.join(screenshotDir, 'launcher-entry.png') });
    }
    console.log(`Launcher review button spacing: ${gap}px`);
    await page.evaluate(() => {
      const launcher = window.MAWLauncher;
      const previous = launcher.callBackend;
      let finish;
      launcher.callBackend = (method, payload) => {
        if (method === 'open_ocr_review') {
          return new Promise(resolve => {
            finish = resolve;
            launcher.onPostprocessStatus({ stage: 'admitted', key: 'toolbox_status_starting',
              operationId: payload.operationId });
          });
        }
        if (method === 'cancel_postprocess') {
          finish({ ok: false, code: 'postprocess_cancelled' });
          return Promise.resolve({ ok: true, cancelled: true });
        }
        return previous(method, payload);
      };
    });
    await run.click();
    await page.getByRole('button', { name: '停止 OCR 核对扫描' }).click({ timeout: 3000 });
    await page.getByText('OCR 核对扫描已停止，未写出字幕。').waitFor();
  } finally { await browser.close(); }
});
