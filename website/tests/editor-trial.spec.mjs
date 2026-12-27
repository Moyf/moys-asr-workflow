import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const base = '/moys-asr-workflow/';
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript',
  '.css': 'text/css', '.txt': 'text/plain; charset=utf-8',
  '.wav': 'audio/wav', '.webp': 'image/webp',
};
const dist = resolve('website/dist');
let server;
let home;

test.use({
  viewport: { width: 1440, height: 1024 },
  locale: 'zh-CN',
  launchOptions: process.env.MAW_E2E_CHROMIUM_PATH
    ? { executablePath: process.env.MAW_E2E_CHROMIUM_PATH } : {},
});

test.beforeAll(async () => {
  // Exercise the same repository prefix as GitHub Pages, not only site root.
  server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (!path.startsWith(base)) return res.writeHead(404).end();
    try {
      const file = resolve(dist, '.' + path.slice(base.length - 1) + (path.endsWith('/') ? 'index.html' : ''));
      if (!file.startsWith(dist + sep)) return res.writeHead(404).end();
      const details = await stat(file);
      if (!details.isFile()) return res.writeHead(404).end();
      res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream',
        'Content-Length': details.size });
      createReadStream(file).pipe(res);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise((resolveReady, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolveReady);
  });
  home = `http://127.0.0.1:${server.address().port}${base}`;
});
test.afterAll(async () => {
  if (server) await new Promise(resolveClosed => server.close(resolveClosed));
});

test('home trial trims a real subtitle, plays, downloads SRT, undoes and resets independently', async ({ page }, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  // The parent can fetch the editor document, but the isolated frame cannot
  // fetch a login-protected sample from the host (as on a private preview).
  await page.route('**/demo/assets/sample.wav', route => route.fulfill({
    status: 403, body: 'Private preview requires sign-in.',
  }));
  await page.goto(`${home}?shot`);
  await page.evaluate(() => localStorage.setItem('moy.asr.editor.settings.v1', '{"theme":"light"}'));
  const launch = page.getByRole('link', { name: '试玩字幕编辑' });
  const iframe = page.locator('[data-trial-mount] iframe');
  await expect(iframe).toHaveCount(0);
  expect(requests.some(url => url.includes('/demo/assets/'))).toBe(false);
  await launch.click();
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-downloads');
  await expect.poll(async () => (await iframe.boundingBox())?.width).toBeGreaterThan(1000);
  const frame = page.frameLocator('[data-trial-mount] iframe');
  const player = frame.locator('#player');
  await expect.poll(() => player.evaluate(el => el.duration)).toBe(15);
  expect(await player.evaluate(el => el.currentSrc.startsWith('data:audio/wav;base64,'))).toBe(true);
  const cueEnd = () => player.evaluate(() => window.MaweBoot.DATA.segments[0].end);
  const original = await cueEnd();
  const block = frame.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  const handle = block.locator('.waveform-cue-handle.right');
  await expect(block).toContainText('欢迎来到字幕工作台');
  const intro = await page.locator('.trial-intro').boundingBox();
  expect((await iframe.boundingBox()).y - (intro.y + intro.height)).toBeGreaterThanOrEqual(8);
  await iframe.screenshot({ path: testInfo.outputPath('desktop-trial.png') });
  const row = frame.locator('.waveform-row').first();
  const cueTime = 1.1;
  const seekX = await row.evaluate((el, time) =>
    (time * 1000 - Number(el.dataset.startMs)) * el.clientWidth
      / (Number(el.dataset.endMs) - Number(el.dataset.startMs)), cueTime);
  await row.click({ position: { x: seekX, y: 45 } });
  await expect.poll(() => player.evaluate((el, time) => Math.abs(el.currentTime - time), cueTime))
    .toBeLessThan(0.07);
  await expect(row.locator('.waveform-playhead')).toBeVisible();

  // Deliver actual keyboard input to the focused iframe, not a synthetic
  // keyboard event on the editor's internal controls.
  await page.keyboard.press('Space');
  await expect.poll(() => player.evaluate(el => el.currentTime)).toBeGreaterThan(1.3);
  await expect(frame.locator('#overlay-main-text')).toContainText('欢迎来到字幕工作台');
  await page.keyboard.press('Space');
  await expect.poll(() => player.evaluate(el => el.paused)).toBe(true);

  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 22, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(cueEnd).toBeGreaterThan(original);
  const changed = await cueEnd();

  await frame.locator('#subtitle-export-btn').click();
  const downloaded = page.waitForEvent('download');
  await frame.locator('#download-full-srt').click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toMatch(/\.srt$/);
  const srt = await readFile(await file.path(), 'utf8');
  const srtEnd = `00:00:${String(Math.floor(changed / 1000)).padStart(2, '0')},${String(changed % 1000).padStart(3, '0')}`;
  expect(srt).toContain(` --> ${srtEnd}`);
  expect(srt).toContain('欢迎来到字幕工作台');

  await frame.locator('#undo-btn').click();
  await expect.poll(cueEnd).toBe(original);
  await player.evaluate(() => localStorage.setItem('moy.asr.editor.settings.v1', '{"theme":"dark"}'));
  expect(await page.evaluate(() => localStorage.getItem('moy.asr.editor.settings.v1'))).toBe('{"theme":"light"}');
  await page.getByRole('button', { name: '结束试玩' }).click();
  await expect(iframe).toHaveCount(0);
  await expect(launch).toBeFocused();
  await launch.click();
  await expect.poll(cueEnd).toBe(original);
  expect(requests.some(url => url.endsWith('/sample.wav'))).toBe(false);
  expect(errors).toEqual([]);
});

test('the mobile entry opens the standalone English sample and can recover after a failed load', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/demo/assets/editor-en.txt', route => route.fulfill({ status: 503 }));
  await page.goto(`${home}en/?shot`);
  await page.getByRole('link', { name: 'Try subtitle editing' }).click();
  await expect(page).toHaveURL(`${home}demo/en/`);
  await expect(page.getByText('The sample could not load.', { exact: false })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open blank editor' })).toHaveAttribute('href', `${base}editor/`);
  await page.unroute('**/demo/assets/editor-en.txt');
  await page.getByRole('button', { name: 'Retry' }).click();
  const frame = page.frameLocator('[data-trial-mount] iframe');
  await expect(frame.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first())
    .toContainText('Welcome to the subtitle workbench');
  await expect.poll(() => frame.locator('#player').evaluate(el => el.duration)).toBe(15);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  const viewport = await page.locator('[data-trial-mount] iframe').boundingBox();
  expect(viewport.width).toBeGreaterThan(350);
  expect(viewport.height).toBeGreaterThan(650);
  await page.screenshot({ path: testInfo.outputPath('mobile-trial.png') });
  await page.getByRole('link', { name: 'Back to the homepage' }).click();
  await expect(page).toHaveURL(`${home}en/`);
});
