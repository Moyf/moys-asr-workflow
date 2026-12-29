import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWav, makeTempDir, startServer } from './helpers.mjs';

const startupMessage = '已加载媒体：startup.mp4';
const importMessage = '已导入媒体：replacement.wav';
const mediaSuccessSelector = '#hint-stack .hint-success';
let dir, server, replacement;

test.beforeEach(async ({ page }) => {
  dir = makeTempDir('media-switch-toast');
  const media = join(dir, 'startup.mp4');
  const project = join(dir, 'startup.mosp');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=160x90:r=25:d=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', media], { timeout: 30_000 });
  writeFileSync(project, JSON.stringify({
    media,
    segments: [{ start: 0, end: 1000, text: 'Test caption' }],
  }));
  replacement = readFileSync(generateWav(join(dir, 'replacement.wav'), 2)).toString('base64');
  server = await startServer(project, media, await findFreePort());
  await disableOnboarding(page);
  // Keep this media test independent of the first-run gallery.
  await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
  await page.addInitScript(selector => {
    window.mediaSuccessHistory = [];
    new MutationObserver(records => {
      for (const record of records) {
        for (const card of record.addedNodes) {
          if (card.matches?.(selector) && /^已(?:加载|导入)媒体：/.test(card.textContent)) {
            window.mediaSuccessHistory.push(card.textContent);
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
  }, '.hint-success');
});

test.afterEach(async () => {
  await server?.stop();
  cleanupTempDir(dir);
});

async function dropWav(page, name = 'replacement.wav', base64 = replacement) {
  const dataTransfer = await page.evaluateHandle(({ name, base64 }) => {
    const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], name, { type: 'audio/wav' }));
    return transfer;
  }, { name, base64 });
  try {
    await page.locator('body').dispatchEvent('drop', { dataTransfer });
  } finally {
    await dataTransfer.dispose();
  }
}

function mediaSuccesses(page) {
  return page.locator(mediaSuccessSelector).filter({ hasText: /^已(?:加载|导入)媒体：/ });
}

test('a WAV drop replaces the visible startup success and imports once', async ({ page }) => {
  await page.goto(server.url);
  const successes = mediaSuccesses(page);
  await expect(successes).toHaveText([startupMessage]);
  // The previous card is still being read when the new source commits.
  await successes.first().dispatchEvent('mouseenter');
  await page.evaluate(() => MaweHint.flashHint('Unrelated success', 'success', { durationMs: 0 }));
  const generation = await page.evaluate(() => MaweMediaLoad.mediaLoadGeneration);
  await page.evaluate(() => { MaweBoot.DATA.browser_media_reference = { needs_relink: true }; });

  await dropWav(page);
  await expect.poll(() => page.evaluate(() => 'browser_media_reference' in MaweBoot.DATA)).toBe(false);
  await expect(page.locator('#media-name')).toHaveText('replacement.wav');
  await expect(page.locator('#editor-loading')).toBeHidden();

  expect(await page.evaluate(() => MaweMediaLoad.mediaLoadGeneration)).toBe(generation + 1);
  expect(await successes.allTextContents()).toEqual([importMessage]);
  expect(await page.evaluate(() => window.mediaSuccessHistory)).toEqual([startupMessage, importMessage]);
  await expect(page.getByText('Unrelated success', { exact: true })).toBeVisible();
});

test('a slow startup MP4 cannot report success after its WAV replacement', async ({ page }) => {
  let releaseMedia;
  const blocked = new Promise(resolve => { releaseMedia = resolve; });
  const mediaRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/media');
  await page.route('**/media', async route => {
    await blocked;
    await route.continue();
  });
  try {
    await page.goto(server.url, { waitUntil: 'domcontentloaded' });
    await mediaRequest;
    await page.waitForFunction(() => window.MaweMediaLoad);
    const oldPlayer = await page.locator('#player').elementHandle();
    expect(await oldPlayer.evaluate(player => player.readyState)).toBe(0);

    await dropWav(page);
    await expect(page.locator('#media-name')).toHaveText('replacement.wav');
    await expect(page.locator('#editor-loading')).toBeHidden();
    expect.soft(await page.evaluate(() => window.mediaSuccessHistory)).toEqual([importMessage]);
    // Some engines cancel the old network request on detach; explicitly deliver
    // the queued metadata event on that same old element after replacement.
    releaseMedia();
    expect(await oldPlayer.evaluate(player => {
      player.dispatchEvent(new Event('loadedmetadata'));
      return player.isConnected;
    })).toBe(false);

    expect(await mediaSuccesses(page).allTextContents()).toEqual([importMessage]);
    expect(await page.evaluate(() => window.mediaSuccessHistory)).toEqual([importMessage]);
  } finally {
    releaseMedia();
  }
});

test('cancelling or dropping damaged media keeps the current source and its feedback', async ({ page }) => {
  await page.goto(server.url);
  const successes = mediaSuccesses(page);
  await expect(successes).toHaveText([startupMessage]);
  await successes.first().dispatchEvent('mouseenter');
  const generation = await page.evaluate(() => MaweMediaLoad.mediaLoadGeneration);

  await page.locator('#import-btn').click();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('#load-media').click(),
  ]);
  await chooser.element().dispatchEvent('cancel');
  expect(await page.evaluate(() => MaweMediaLoad.mediaLoadGeneration)).toBe(generation);

  await page.evaluate(() => { MaweBoot.DATA.browser_media_reference = { needs_relink: true }; });
  await dropWav(page, 'damaged.wav', Buffer.from('Invalid WAV').toString('base64'));
  await expect(page.locator('#hint-stack .hint-warning').filter({ hasText: /无法播放 damaged\.wav/ }))
    .toBeVisible({ timeout: 12_000 });
  await expect(successes).toHaveText([startupMessage]);
  await expect(page.locator('#media-name')).toHaveText('startup.mp4');
  expect(await page.evaluate(() => MaweBoot.DATA.browser_media_reference)).toEqual({ needs_relink: true });
  expect(await page.evaluate(() => window.mediaSuccessHistory)).toEqual([startupMessage]);
});

test('WebView media path follows same-name drops and picks through save and reopen', async ({ page }) => {
  const first = join(dir, 'replacement.wav');
  const folder = join(dir, '素材 2');
  mkdirSync(folder);
  const second = join(folder, 'replacement.wav');
  writeFileSync(second, Buffer.from(replacement, 'base64'));
  const url = new URL(server.url);
  url.searchParams.set('maw-webview', '1');
  await page.goto(url.href);
  await expect(mediaSuccesses(page)).toHaveText([startupMessage]);
  await page.evaluate(paths => {
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.copies.push(text); } },
    });
    const host = new EventTarget();
    host.postMessageWithAdditionalObjects = (message, [file]) => {
      if (message !== 'FilesDropped' || !(file instanceof File)) return;
      const path = paths.shift();
      setTimeout(() => host.dispatchEvent(new MessageEvent('message', { data: {
        type: 'mawe-media-file', name: file.name, path, size: file.size, lastModified: file.lastModified,
      } })), 25);
    };
    window.chrome ??= {};
    window.chrome.webview = host;
  }, [first, second]);
  const title = page.locator('#media-name');
  await dropWav(page);
  await expect(title).toHaveText('replacement.wav');
  await expect(title).toHaveAttribute('data-title', '点击复制媒体完整路径');
  await title.click();
  await page.locator('#load-media-file').setInputFiles(second);
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.media)).toBe(second);
  await expect(title).toHaveAttribute('data-title', '点击复制媒体完整路径');
  await title.click();
  expect(await page.evaluate(() => window.copies)).toEqual([first, second]);

  await page.keyboard.press('Control+s');
  await expect(page.locator('#project-filename')).toHaveValue('replacement_v2.mosp');
  await page.locator('#project-filename').press('Enter');
  await expect.poll(() => page.evaluate(() => MaweServerSave.requiresMigrationSaveAs)).toBe(false);
  const saved = join(dir, 'replacement_v2.mosp');
  expect(JSON.parse(readFileSync(saved, 'utf8')).media).toBe(second);
  await server.stop();
  server = await startServer(saved, null, await findFreePort());
  await page.goto(server.url);
  await expect(title).toHaveText('replacement.wav');
  await expect.poll(() => page.evaluate(() => MaweBoot.SERVER_CONFIG.autoLoadedMediaPath)).toBe(second);
  expect(await page.evaluate(() => MaweBoot.DATA.media)).toBe(second);
  expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(true);
  expect(JSON.parse(readFileSync(saved, 'utf8')).media).toBe(second);
});
