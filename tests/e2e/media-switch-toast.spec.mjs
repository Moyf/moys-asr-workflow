import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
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

test('browser replacement saves its filename and refreshing cannot restore the old server video', async ({ page }, testInfo) => {
  await page.goto(server.url);
  const project = join(dir, 'startup.mosp');
  await dropWav(page);
  await expect(page.locator('#media-link-state')).toHaveText('媒体仅本次预览');
  await expect.poll(() => JSON.parse(readFileSync(project, 'utf8')).media).toBe('replacement.wav');
  await expect(page.locator('#project-write-state')).toHaveText('字幕已保存');
  const spacing = await page.locator('h1').evaluate(el => Number.parseFloat(getComputedStyle(el).gap));
  expect(spacing).toBeGreaterThanOrEqual(8);
  await page.locator('h1').screenshot({ path: testInfo.outputPath('saved-project-browser-media.png') });
  await page.getByRole('button', { name: '如何保留路径' }).click();
  await expect(page.locator('#hint-stack')).toContainText('记住关联，更新工程文件');
  await page.reload();
  await expect(page.locator('#media-link-state')).toHaveText('媒体未连接');
  await expect(page.locator('#media-link-action')).toHaveText('选择媒体');
  expect(await page.locator('#player source').count()).toBe(0);
  await expect(page.locator('#json-name')).toHaveText('startup.mosp');
  await server.stop();
  server = await startServer(project, null, await findFreePort());
  await page.goto(server.url);
  await expect(page.locator('#media-name')).toHaveText('replacement.wav');
});

test('locating a replacement writes the selected path relative to the MOSP and reopens the right source', async ({ page }) => {
  const project = join(dir, 'startup.mosp');
  mkdirSync(join(dir, 'footage'));
  const located = join(dir, 'footage', 'replacement.wav');
  generateWav(located, 5);
  const mediaBytes = readFileSync(located);
  expect(mediaBytes.length).toBeGreaterThan(64 * 1024);
  const contentProof = createHash('sha256').update(Buffer.alloc(32)).update(mediaBytes).digest('hex');
  await page.goto(server.url);
  let resumeSave, saveEntered, savedBinding;
  const release = new Promise(resolve => { resumeSave = resolve; });
  const saving = new Promise(resolve => { saveEntered = resolve; });
  await page.route('**/api/project', async route => {
    const response = await route.fetch();
    savedBinding = await response.json();
    saveEntered();
    await release;
    await route.fulfill({ response });
  }, { times: 1 });
  await dropWav(page, 'replacement.wav', mediaBytes.toString('base64'));
  await saving;
  // Stub the native picker response; the drop, disk save and reopen are real.
  // test_native_project_open exercises the real picker endpoint against wrong and correct files.
  await page.evaluate(() => MaweProjectSave.connectMediaPicker('test-picker'));
  let rejectWrongPick = true;
  await page.route('**/api/project/native-media-reference', async route => {
    expect(route.request().postDataJSON()).toMatchObject({
      name: 'replacement.wav', sample_sha256: JSON.parse(readFileSync(project, 'utf8')).browser_media_reference.sample_sha256,
      modified_ms: expect.any(Number), content_blocks_sha256: contentProof,
      bindingGeneration: savedBinding.bindingGeneration, sourceMediaId: savedBinding.sourceMediaId,
    });
    if (rejectWrongPick) {
      rejectWrongPick = false;
      await route.fulfill({ status: 400, json: { ok: false, error: '所选文件与刚导入的音视频不符，未更改媒体关联' } });
    } else {
      await route.fulfill({ json: { ok: true, path: located } });
    }
  });
  await expect(page.locator('#media-link-action')).toHaveText('定位并绑定原文件');
  await page.locator('#media-link-action').click(); // while the first save reply is still in flight
  resumeSave();
  await expect(page.locator('#hint-stack')).toContainText('未更改媒体关联');
  await expect(page.locator('#media-link-state')).toHaveText('媒体仅本次预览');
  const afterReject = JSON.parse(readFileSync(project, 'utf8'));
  expect(afterReject.media).toBe('replacement.wav');
  expect(afterReject.browser_media_reference.sample_sha256).toMatch(/^[0-9a-f]{64}$/);
  await page.locator('#media-link-action').click();
  await expect.poll(() => JSON.parse(readFileSync(project, 'utf8')).media).toBe('footage/replacement.wav');
  expect(JSON.parse(readFileSync(project, 'utf8')).browser_media_reference).toBeUndefined();
  await expect(page.locator('#media-link-state')).toHaveText('媒体路径已写入工程');
  await expect(page.locator('#project-write-state')).toHaveText('字幕已保存');
  await server.stop();
  server = await startServer(project, null, await findFreePort());
  await page.goto(server.url);
  await expect(page.locator('#media-name')).toHaveText('replacement.wav');
  expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.autoLoadedMediaPath)).toBe(located);
});

test('a different dropped MP4 with the same name cannot reactivate stale server video after saving', async ({ page }) => {
  const project = join(dir, 'startup.mosp');
  const original = join(dir, 'startup.mp4');
  mkdirSync(join(dir, 'other'));
  const external = join(dir, 'other', 'startup.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=160x90:r=25:d=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', external], { timeout: 30_000 });
  await page.goto(server.url);
  const binding = await page.evaluate(() => ({ generation: MaweBoot.SERVER_CONFIG.bindingGeneration, id: MaweBoot.SERVER_CONFIG.sourceMediaId }));
  const transfer = await page.evaluateHandle(({ name, bytes }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], name, { type: 'video/mp4' }));
    return dt;
  }, { name: 'startup.mp4', bytes: readFileSync(external).toString('base64') });
  await page.locator('body').dispatchEvent('drop', { dataTransfer: transfer });
  await transfer.dispose();
  await expect(page.locator('#media-link-state')).toHaveText('媒体仅本次预览');
  await expect.poll(() => page.evaluate(() => MaweBoot.SERVER_CONFIG.bindingGeneration)).toBeGreaterThan(binding.generation);
  const persisted = JSON.parse(readFileSync(project, 'utf8'));
  expect(persisted.media).toBe('startup.mp4'); // Filename alone cannot distinguish these two files.
  const staleSave = await page.request.post(server.url + '/api/project', { data: {
    project: persisted, bindingGeneration: binding.generation, sourceMediaId: binding.id,
  } });
  expect(staleSave.status()).toBe(409);
  await page.reload();
  await expect(page.locator('#media-link-state')).toHaveText('媒体未连接');
  expect(await page.locator('#player source').count()).toBe(0);
  expect(readFileSync(original).equals(readFileSync(external))).toBe(false);
  expect(persisted.browser_media_reference.needs_relink).toBe(true);
  expect(persisted.browser_media_reference.sample_sha256).toBe(createHash('sha256').update(readFileSync(external)).digest('hex'));
  await server.stop();
  // Probe /api/startup-status, not the entire Editor shell on a 1 s HTTP budget.
  // startServer stops an errored project; also clean up if it unexpectedly loads.
  const restart = startServer(project, null, await findFreePort()).then(started => started.stop());
  await expect(restart).rejects.toThrow(/Server project startup failed: .*请手动定位/);
});

test('downloading a browser project copy after switching does not claim write-back or keep the previous media', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'showSaveFilePicker', { value: undefined, configurable: true }));
  await page.goto(server.url);
  await expect(page.locator('#project-write-state')).toHaveText('字幕已保存');
  await expect(page.locator('#media-link-state')).toHaveText('已连接本地媒体');
  await page.evaluate(() => MaweProjectLoad.applyCanonicalProject({ media: '', segments: [{ start: 0, end: 700, text: 'From browser' }] }, 'browser.mosp'));
  await expect(page.locator('#project-write-state')).toHaveText('字幕无改动 · 仅可导出副本');
  await expect(page.locator('#media-link-state')).toHaveText('未载入媒体');
  await page.evaluate(() => MaweCommands.run('编辑文本', () => { MaweBoot.DATA.segments[0].text = 'Edited in browser'; }));
  await expect(page.locator('#project-write-state')).toHaveText('字幕未写回 · 请导出副本');
  const [download] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => MaweProjectSave.saveProjectAsToFile())]);
  expect(download.suggestedFilename()).toBe('browser.mosp');
  expect(JSON.parse(readFileSync(await download.path(), 'utf8')).segments[0].text).toBe('Edited in browser');
  await expect(page.locator('#hint-stack')).toContainText('已请求导出副本，当前工程未切换。');
  await expect(page.locator('#project-write-state')).toHaveText('字幕未写回 · 请导出副本');
  expect(JSON.parse(readFileSync(join(dir, 'startup.mosp'), 'utf8')).segments[0].text).toBe('Test caption');
});
