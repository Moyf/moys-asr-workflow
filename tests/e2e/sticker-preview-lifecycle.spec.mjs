import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, closeSettingsPanels, disableOnboarding, findFreePort,
  generateWaveformPayload, makeTempDir, openSettingsPage, startServer } from './helpers.mjs';

let directory, media, project, projectContents, roots, server, releaseInventory, stageTimings;
const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';

test.beforeAll(() => {
  const filters = execFileSync(ffmpeg, ['-hide_banner', '-filters'], { encoding: 'utf8' });
  test.skip(!/\bass\s+V->V/u.test(filters), 'Requires a libass-enabled FFmpeg');
  directory = realpathSync(makeTempDir('sticker-preview-lifecycle'));
  media = join(directory, 'synthetic.mp4');
  execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc2=s=640x360:d=4:r=30', '-c:v', 'libx264', '-crf', '10', '-y', media]);
  roots = ['red', 'blue'].map(name => join(directory, name));
  roots.forEach(root => mkdirSync(root));
  execFileSync(process.env.MAW_E2E_PYTHON || 'python', ['-c',
    "from PIL import Image; import sys; Image.new('RGB',(24,24),'red').save(sys.argv[1]); Image.new('RGB',(24,24),'blue').save(sys.argv[2])",
    ...roots.map(root => join(root, 'demo.png'))]);
  project = join(directory, 'legacy.mosp');
  projectContents = JSON.stringify({ media: 'synthetic.mp4', sticker_root: roots[0],
    segments: [
      { start: 0, end: 1000, text: '第一句',
        sticker: { name: 'demo', filename: 'demo.png', rel: 'demo.png', start: 0, end: 1000 } },
      { start: 1000, end: 2600, text: '第二句', sticker_ref: { name: 'demo', headIdx: 0 } },
    ], waveform: generateWaveformPayload(4000) });
});

test.beforeEach(async ({ page }, info) => {
  stageTimings = [];
  const started = Date.now();
  for (const event of ['request', 'requestfinished', 'requestfailed']) {
    page.on(event, request => {
      if (/\/api\/ass-(font-|frame)/u.test(request.url())) {
        stageTimings.push({ event, path: new URL(request.url()).pathname, ms: Date.now() - started });
      }
    });
  }
  // Geometry tests exercise real frame rendering, not system-wide font discovery.
  // The font-named cases below retain the real cold endpoint and recovery path.
  if (!info.title.includes('font')) {
    await page.route('**/api/ass-font-coverage', route => route.fulfill({ json: {
      schema: 'moy.asr.font_coverage.v1', faces: [], cmaps: [], fallbacks: [], complete: true,
    } }));
  }
  // ASS mode belongs to the project, not localStorage. Earlier frame cases
  // can persist it; reset the synthetic fixture before each server starts.
  writeFileSync(project, projectContents);
  server = await startServer(project, media, await findFreePort());
  await disableOnboarding(page);
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({
      autoSaveProject: false, stickerOverlayEnabled: true,
    }));
  });
  if (info.title.includes('font inventory is delayed')) {
    await page.route('**/api/ass-font-aliases', async route => {
      await new Promise(resolve => { releaseInventory = resolve; });
      await route.fulfill({ json: { schema: 'moy.asr.font_aliases.v1', fonts: [] } });
    });
  }
  await page.goto(server.url);
  await expect.poll(() => page.evaluate(() => window.MaweCoreState?.player?.videoWidth)).toBe(640);
});

test.afterEach(async ({}, info) => {
  await info.attach('font-and-frame-timings', { body: JSON.stringify(stageTimings, null, 2), contentType: 'application/json' });
  releaseInventory?.(); releaseInventory = null; await server?.stop(); server = null;
});
test.afterAll(() => { if (directory) cleanupTempDir(directory); });

async function seek(page, seconds) {
  await page.evaluate(time => { window.MaweCoreState.player.currentTime = time; }, seconds);
  await expect.poll(() => page.evaluate(() => window.MaweCoreState.player.seeking)).toBe(false);
}

async function openFrame(page) {
  // Observe the request caused by the real UI. Never call ensureCoverage here:
  // that would hide a regression where enabling ASS fails to start loading.
  await Promise.all([
    page.waitForRequest(request => request.url().includes('/api/ass-font-coverage')),
    (async () => {
      await openSettingsPage(page, 'subtitle-style');
      await page.locator('#ass-mode-toggle').check();
      await closeSettingsPanels(page);
      await seek(page, 0.5);
      await page.locator('#ass-frame-quick-open').click();
    })(),
  ]);
  // Discovery has its own bounded production deadline. Once the real request
  // has started, passively await its settlement before the 5s frame assertion.
  await page.evaluate(() => window.MaweAssFontAliases.whenReady());
  expect(await page.evaluate(() => window.MaweAssFontAliases.pending())).toBe(false);
  await expect(page.locator('#ass-frame-caption')).toContainText('00:00.500');
  await expect(page.locator('#ass-frame-sticker-layer')).toBeVisible();
}

function stickerBoxError(page) {
  return page.evaluate(() => {
    const image = document.getElementById('ass-frame-image');
    const rect = image.getBoundingClientRect();
    const scale = Math.min(rect.width / image.naturalWidth, rect.height / image.naturalHeight);
    const width = image.naturalWidth * scale, height = image.naturalHeight * scale;
    const expected = [rect.left + (rect.width - width) / 2,
      rect.top + (rect.height - height) / 2, width, height];
    const layer = document.getElementById('ass-frame-sticker-layer').getBoundingClientRect();
    return Math.max(...[layer.left, layer.top, layer.width, layer.height]
      .map((value, index) => Math.abs(value - expected[index])));
  });
}

test('empty video click clears cue and sticker selection before toggling playback', async ({ page }) => {
  await seek(page, 0.5);
  const player = page.locator('#player');
  const blank = { position: { x: 20, y: 20 } };
  const sticker = page.locator('#sticker-overlay-layer');
  const cue = page.locator('.cue[data-idx="0"]');
  const panel = page.locator('#current-cue-panel');
  await page.evaluate(() => MaweSelection.selectOnly(0));
  await expect(cue).toHaveClass(/selected/);
  await sticker.click();
  await expect(sticker.locator('[data-handle="nw"]')).toBeVisible();
  await expect(cue).toHaveClass(/selected/);

  await player.click(blank);
  await expect(cue).not.toHaveClass(/selected/);
  await expect(panel).toHaveClass(/empty/);
  await expect(sticker.locator('[data-handle="nw"]')).toBeHidden();
  await expect(sticker.locator('img')).toBeVisible();
  expect(await player.evaluate(video => ({ paused: video.paused, time: video.currentTime }))).toEqual({ paused: true, time: 0.5 });

  await sticker.focus();
  await player.click(blank);
  await expect(sticker).not.toBeFocused();
  expect(await player.evaluate(video => video.paused)).toBe(true);

  await player.click(blank);
  await expect.poll(() => player.evaluate(video => video.paused)).toBe(false);
  await player.click(blank);
  await expect.poll(() => player.evaluate(video => video.paused)).toBe(true);
});

test('server startup repairs legacy sticker groups before the first render', async ({ page }) => {
  expect(await page.evaluate(() => ({
    end: MaweBoot.DATA.segments[0].sticker.end,
    count: MaweStickerOverlay.activeStickersAt(1500).length,
  }))).toEqual({ end: 2600, count: 1 });
});

test('the actual frame reloads a same-name sticker after changing its directory', async ({ page }) => {
  await openFrame(page);
  const sticker = page.locator('#ass-frame-sticker-layer img');
  const previous = await sticker.getAttribute('src');
  await openSettingsPage(page, 'project-sticker');
  await page.locator('#project-sticker-root-input').fill(roots[1]);
  let confirmation;
  page.once('dialog', async dialog => {
    confirmation = { type: dialog.type(), message: dialog.message() };
    await dialog.accept();
  });
  await page.locator('#project-sticker-root-read').click();
  expect(confirmation).toEqual({ type: 'confirm', message: expect.stringContaining('确定更换吗') });
  await expect(page.locator('#project-sticker-root-status')).toContainText('读取 1 张');
  await closeSettingsPanels(page);
  await expect(sticker).not.toHaveAttribute('src', previous);
  await expect.poll(() => sticker.evaluate(async image => {
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
  })).toEqual([0, 0, 255]);
});

test('native frame stickers stay aligned after scrolling and rendering another frame', async ({ page }, testInfo) => {
  await openFrame(page);
  await page.locator('#ass-frame-window').evaluate(panel => {
    panel.style.width = '400px'; panel.style.height = '320px';
  });
  await page.locator('#ass-frame-size').click();
  await expect.poll(() => stickerBoxError(page)).toBeLessThanOrEqual(1.1);
  const scroll = await page.locator('.ass-frame-image-wrap').evaluate(wrap => {
    wrap.scrollTo(80, 40);
    return { left: wrap.scrollLeft, top: wrap.scrollTop };
  });
  expect(scroll.left).toBeGreaterThan(0);
  expect(scroll.top).toBeGreaterThan(0);
  await seek(page, 0.7);
  await expect(page.locator('#ass-frame-caption')).toContainText('00:00.700');
  await expect.poll(() => stickerBoxError(page)).toBeLessThanOrEqual(1.1);
  await page.screenshot({ path: testInfo.outputPath('native-sticker-alignment.png') });
  // The comparison layer shares the media replacement lifecycle from PR 295.
  await page.locator('#load-media-file').setInputFiles(media);
  await expect.poll(() => page.evaluate(() => MaweCoreState.player.currentSrc.startsWith('blob:'))).toBe(true);
  await expect(page.locator('#ass-frame-sticker-layer')).toBeHidden();
  await expect(page.locator('#ass-frame-sticker-layer img')).toHaveCount(0);
});


test('the actual frame resumes when font inventory is delayed', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  expect(await page.evaluate(() => MaweAssFontAliases.pending())).toBe(true);
  const opened = openFrame(page);
  await expect(page.locator('#ass-frame-window')).toBeVisible();
  expect(await page.evaluate(() => MaweAssFontAliases.pending())).toBe(true);
  releaseInventory();
  await opened;
  await expect(page.locator('#ass-frame-window-status')).toHaveText('渲染完成');
  expect(errors.filter(message => message.includes('字体信息仍在加载'))).toEqual([]);
});


test('font coverage stays lazy until ASS mode and is requested once', async ({ page }) => {
  const requests = [];
  page.on('request', request => { if (request.url().includes('/api/ass-font-')) requests.push(request.url()); });
  await page.reload();
  await page.waitForFunction(() => Boolean(window.MaweAssFontAliases && window.MaweSettings));
  await page.evaluate(() => window.MaweAssFontAliases.whenReady());
  expect(await page.evaluate(() => MaweSettings.EDITOR_SETTINGS.assMode)).toBe(false);
  expect(requests.filter(url => url.includes('/api/ass-font-aliases')).length).toBe(1);
  expect(requests.filter(url => url.includes('/api/ass-font-coverage')).length).toBe(0);
  const coverageResponse = page.waitForResponse(response => response.url().includes('/api/ass-font-coverage'), { timeout: 30_000 });
  const [, response] = await Promise.all([openFrame(page), coverageResponse]);
  expect(response.ok()).toBe(true);
  expect((await response.json()).schema).toBe('moy.asr.font_coverage.v1');
  await page.evaluate(() => window.MaweAssFontAliases.whenReady());
  expect(requests.filter(url => url.includes('/api/ass-font-coverage')).length).toBe(1);
  await page.evaluate(async () => {
    await window.MaweAssFontAliases.ensureCoverage();
    await window.MaweAssFontAliases.ensureCoverage();
  });
  expect(requests.filter(url => url.includes('/api/ass-font-coverage')).length).toBe(1);
});
