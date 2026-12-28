import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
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
  // The first-run gallery would intercept Import before the file chooser opens.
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

  await dropWav(page);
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

  await dropWav(page, 'damaged.wav', Buffer.from('Invalid WAV').toString('base64'));
  await expect(page.locator('#hint-stack .hint-warning').filter({ hasText: /无法播放 damaged\.wav/ }))
    .toBeVisible({ timeout: 12_000 });
  await expect(successes).toHaveText([startupMessage]);
  await expect(page.locator('#media-name')).toHaveText('startup.mp4');
  expect(await page.evaluate(() => window.mediaSuccessHistory)).toEqual([startupMessage]);
});


test('same-name browser video replacement detaches server media and persists relink across save and reload', async ({ page }) => {
  const project = join(dir, 'startup.mosp');
  const original = join(dir, 'startup.mp4');
  mkdirSync(join(dir, 'other'));
  const external = join(dir, 'other', 'startup.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x90:r=25:d=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', external], { timeout: 30_000 });
  await page.goto(server.url);
  const binding = await page.evaluate(() => ({ generation: MaweBoot.SERVER_CONFIG.bindingGeneration, id: MaweBoot.SERVER_CONFIG.sourceMediaId }));
  await page.locator('#load-media-file').setInputFiles(external);
  await expect.poll(() => page.evaluate(() => MaweBoot.SERVER_CONFIG.bindingGeneration)).toBeGreaterThan(binding.generation);
  const persisted = JSON.parse(readFileSync(project, 'utf8'));
  expect(persisted.media).toBe('startup.mp4');
  expect(persisted.browser_media_reference.needs_relink).toBe(true);
  expect(persisted.browser_media_reference.sample_sha256).toBe(createHash('sha256').update(readFileSync(external)).digest('hex'));
  expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.autoLoadedMediaPath)).toBeNull();
  expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson({ forFileExport: true })).browser_media_reference)).toEqual(persisted.browser_media_reference);
  const staleSave = await page.request.post(server.url + '/api/project', { data: {
    project: persisted, bindingGeneration: binding.generation, sourceMediaId: binding.id,
  } });
  expect(staleSave.status()).toBe(409);
  await expect.poll(() => page.evaluate(() => MaweProjectSave.saveCurrentProject({ silent: true }))).toBe(true);
  await page.reload();
  await expect.poll(() => page.evaluate(() => MaweBoot.SERVER_CONFIG.autoLoadedMediaPath)).toBeNull();
  expect(await page.locator('#player source').count()).toBe(0);
  expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson({ forFileExport: true })).browser_media_reference)).toEqual(persisted.browser_media_reference);
  expect(readFileSync(original).equals(readFileSync(external))).toBe(false);
  await server.stop();
  const restart = startServer(project, null, await findFreePort()).then(started => started.stop());
  await expect(restart).rejects.toThrow(/Server project startup failed: .*请手动定位/);
});
