import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { makeTempDir, cleanupTempDir, generateWav, generateWaveformPayload, startServer, findFreePort, disableOnboarding } from './helpers.mjs';

async function withBurnProject(page, kind, check) {
  const dir = makeTempDir('burn-binding');
  let server;
  try {
    const source = join(dir, 'source.mp4'), project = join(dir, 'source.mosp');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=green:s=160x90:r=25:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source], { timeout: 30000, stdio: 'pipe' });
    fs.writeFileSync(project, JSON.stringify({ media: source, waveform: generateWaveformPayload(1000),
      segments: [{ id: 'a', start: 0, end: 800, text: 'Caption' }] }));
    server = await startServer(project, source, await findFreePort());
    await disableOnboarding(page);
    await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
    await page.goto(server.url);
    await page.waitForFunction(() => window.MaweMediaLoad && window.MaweCoreState.player.currentSrc.includes('/media'));
    const toggle = page.locator('#ass-mode-quick-toggle');
    if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
    await expect(page.locator('#burn-video-export-btn')).toBeVisible();
    await expect(page.locator('#burn-source-info')).toBeHidden();
    if (kind) {
      const replacement = kind === 'audio' ? generateWav(join(dir, 'replacement.wav'), 1) : source;
      const bytes = [...fs.readFileSync(replacement)];
      await page.evaluate(async ({ bytes, kind }) => {
        await MaweMediaLoad.loadMediaFile(new File([new Uint8Array(bytes)],
          kind === 'audio' ? 'replacement.wav' : 'replacement.mp4', { type: kind === 'audio' ? 'audio/wav' : 'video/mp4' }));
      }, { bytes, kind });
    }
    await check(project);
  } finally {
    await server?.stop();
    cleanupTempDir(dir);
  }
}

for (const kind of ['audio', 'video']) {
  test(`real editor revokes burn after replacing its source with browser ${kind}`, async ({ page }, testInfo) => {
    await withBurnProject(page, kind, async project => {
      expect(await page.evaluate(() => ({ capable: MaweBoot.SERVER_CONFIG.canBurnVideoExport,
        source: MaweBoot.SERVER_CONFIG.burnVideoSourceName, jobs: MaweBoot.SERVER_CONFIG.burnVideoJobsUrl,
        blob: MaweCoreState.player.currentSrc.startsWith('blob:') }))).toEqual({ capable: false, source: null, jobs: null, blob: true });
      await expect(page.locator('#burn-video-export-btn')).toBeHidden();
      await page.evaluate(() => { MAWE_I18N.applyLanguage('en'); MaweGapRemovedMediaExport.updateButton(); });
      await page.screenshot({ path: testInfo.outputPath('replaced-source.png') });
      await page.evaluate(() => MaweProjectSave.saveCurrentProject({ silent: true }));
      await expect.poll(() => JSON.parse(fs.readFileSync(project, 'utf8')).media).toBe('replacement.' + (kind === 'audio' ? 'wav' : 'mp4'));
      await page.reload();
      await page.waitForFunction(() => window.MaweMediaLoad && !MaweBoot.SERVER_CONFIG.canBurnVideoExport);
      await expect(page.locator('#burn-source-info')).toBeVisible();
      if (kind === 'audio') {
        await page.evaluate(() => MaweProjectSave.connectMediaPicker('test-picker'));
        await page.locator('#burn-source-info').click();
        await expect(page.locator('#burn-source-reason')).toContainText('audio only');
        await expect(page.locator('#burn-source-locate')).toBeHidden();
      }
      expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.canBurnVideoExport)).toBe(false);
    });
  });
  test(`burn entry explains an unbound browser ${kind} and offers only actionable recovery`, async ({ page }) => {
    await withBurnProject(page, kind, async () => {
      const help = page.locator('#burn-source-info');
      const reason = page.locator('#burn-source-reason'), locate = page.locator('#burn-source-locate');
      await help.click();
      await expect(reason).toContainText(kind === 'audio' ? '纯音频' : '仅在浏览器中预览');
      await expect(locate).toBeHidden();
      await help.press('Escape');
      await expect(page.locator('#burn-source-panel')).toBeHidden();
      await expect(help).toBeFocused();
      // The same source is actionable only when Launcher granted a native picker.
      await page.evaluate(() => MaweProjectSave.connectMediaPicker('test-picker'));
      await help.click();
      if (kind === 'audio') {
        await expect(locate).toBeHidden();
        return;
      }
      await page.route('**/api/project/native-media-reference', async route => {
        expect(route.request().postDataJSON()).toMatchObject({name: 'replacement.mp4', sample_sha256: expect.stringMatching(/^[0-9a-f]{64}$/)});
        await route.fulfill({json: {ok: true, cancelled: true}});
      });
      const called = page.waitForResponse('**/api/project/native-media-reference');
      await locate.click();
      await called;
      await expect(page.locator('#burn-video-export-btn')).toBeHidden();
      // The previously selected replacement was saved without a durable path.
      await page.reload();
      await help.click();
      await expect(reason).toContainText('找不到原视频');
      await expect(locate).toBeHidden();
      await page.evaluate(() => MaweProjectSave.connectMediaPicker('test-picker'));
      const file = page.waitForEvent('filechooser');
      await locate.click();
      await (await file).element().dispatchEvent('cancel');
      await expect(page.locator('#burn-video-export-btn')).toBeHidden();
    });
  });
}

test('detaching a bound server project revokes burning without hiding its location', async ({ page }) => {
  await withBurnProject(page, null, async () => {
    await page.evaluate(() => MaweProjectLoad.detachServerProjectSaving());
    await expect(page.locator('#burn-video-export-btn')).toBeHidden();
    await expect(page.locator('#burn-source-info')).toBeVisible();
    expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.canBurnVideoExport)).toBe(false);
  });
});
