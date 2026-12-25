import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, getMainTrack, makeTempDir, startServer } from './helpers.mjs';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

test.use({ viewport: { width: 1093, height: 614 }, deviceScaleFactor: 1.25 });

test('Workbench reveals the destination of dropped media and projects without submitting either', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true' && window.MAWLauncher?.onBackendEvent);
  const workbench = page.locator('#navWorkbench');
  await workbench.click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropJson', path: 'D:/Demo/open.mosp' }));
  await expect(page.locator('#navProjects')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#jsonPath')).toHaveValue('D:/Demo/open.mosp');
  await expect(page.locator('#pageProjects')).toBeVisible();

  await workbench.click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:/Demo/take.wav' }));
  await expect(page.locator('#navTranscribe')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#selectedMediaName')).toHaveText('take.wav');
  await expect(page.locator('#recognitionExpand')).toBeVisible();
  await expect(page.locator('#transcriptionArtwork')).toHaveAttribute('data-state', 'ready');
  await expect(page.locator('#transcriptionResult')).toBeHidden();

  // Returning home must not enqueue a new file into an invisible batch.
  await page.locator('#navBatch').click();
  await workbench.click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:/Demo/queued.wav' }));
  await expect(page.locator('#navBatch')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.batch-row.queued')).toHaveCount(1);
  await expect(page.locator('.batch-row.queued')).toContainText('queued.wav');
  await expect(page.locator('#startBatch')).toBeEnabled();

  await workbench.click();
  await page.evaluate(() => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(['{}'], 'from-browser.mosp'));
    document.dispatchEvent(new DragEvent('drop', { dataTransfer, cancelable: true }));
  });
  await expect(page.locator('#navProjects')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#jsonPath')).toHaveValue('from-browser.mosp');
  await expect(page.locator('.batch-row.queued')).toHaveCount(1);
});

test('Workbench shows multi-file drops and preserves the single input when a running batch owns the mode', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true' && window.MAWLauncher?.onBackendEvent);
  const workbench = page.locator('#navWorkbench');
  const single = await page.locator('#mediaPath').inputValue();
  await workbench.click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'dropMediaBatch', paths: ['D:/Demo/first.wav', 'D:/Demo/second.wav'],
  }));
  await expect(page.locator('#pageBatch')).toBeVisible();
  await expect(page.locator('.batch-row.queued')).toHaveCount(2);
  await expect(page.locator('#startBatch')).toBeEnabled();

  // Only inject a host notification. No job or credentials needed.
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'batchStarted', total: 2 }));
  await expect(page.locator('#stopBatch')).toBeVisible();
  await workbench.click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:/Demo/late.wav' }));
  await expect(page.locator('#mediaPath')).toHaveValue(single);
  await expect(page.locator('#pageBatch')).toBeVisible();
  await expect(page.locator('#stopBatch')).toBeVisible();
  await expect(page.locator('.batch-row')).toHaveCount(2);
});

test('Continue picks the newest existing Launcher entry when no name is stored', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.addInitScript(() => {
    window.open = () => null;
    localStorage.setItem('maw.launcher.mock.recent_projects', JSON.stringify({ enabled: true, entries: [
      { path: 'D:/Demo/latest.mosp', openedAt: '2026-08-06T12:01:30Z' },
      { path: 'D:/Demo/old.mosp', name: 'old.mosp' },
    ] }));
  });
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.locator('#navWorkbench').click();
  await expect(page.locator('#workbenchProjectName')).toHaveText('latest.mosp');
  await page.locator('#workbenchResumeButton').click();
  await expect(page.locator('#jsonPath')).toHaveValue('D:/Demo/latest.mosp');
  await expect(page.locator('#navProjects')).toHaveAttribute('aria-current', 'page');
});

test('Workbench routes all intents without starting a cloud job', async ({ page }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem('maw.launcher.mock.recent_projects', JSON.stringify({ enabled: true,
      entries: [{ name: 'clip.json', path: 'D:/Demo/clip.json' }] }));
  });
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
  const workbench = page.locator('#navWorkbench');
  await workbench.click();
  await expect(page.getByRole('heading', { name: '你手头有什么？' })).toBeVisible();
  await expect(page.locator('#workbenchProjectName')).toHaveText('clip.json');
  await expect(workbench).toHaveAccessibleName('工作台');
  expect(await workbench.locator('use').getAttribute('href')).not.toBe(await page.locator('#navBatch use').getAttribute('href'));
  const tiles = page.locator('.workbench-tile');
  await expect(tiles).toHaveCount(4);
  const boxes = await Promise.all([tiles.nth(0).boundingBox(), tiles.nth(1).boundingBox()]);
  expect(boxes[1].x - (boxes[0].x + boxes[0].width)).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: info.outputPath('workbench-zh-125.png') });
  await page.locator('[data-intent=recording]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#dropZone')).toBeFocused();
  await expect(page.locator('#transcriptionResult')).toBeHidden();
  await workbench.click();
  await page.locator('[data-intent=script]').click();
  await expect(page.locator('#toolboxScriptAlignmentPanel')).toBeVisible();
  await workbench.click();
  await page.locator('[data-intent=retakes]').click();
  await expect(page.locator('#toolboxAlignmentPanel')).toBeVisible();
  await expect(page.locator('#toolboxRecordingInputMode')).toHaveValue('recording');
  await workbench.click();
  await page.locator('[data-intent=project]').click();
  await expect(page.locator('#workbenchPickProject')).toBeFocused();
  await expect(page.locator('#workbenchImportCaptions')).toBeVisible();
  await page.locator('#workbenchOpenSample').click();
  await expect(page.locator('#workbenchStatus')).toHaveText('请在桌面版打开编辑器。');
  await page.locator('#workbenchPickProject').click();
  await expect(page.locator('#projectDialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#settingsButton').click();
  await page.locator('#langEn').click();
  await page.setViewportSize({ width: 500, height: 654 });
  await workbench.click();
  await expect(page.getByRole('heading', { name: 'What are you starting with?' })).toBeVisible();
  await expect(tiles.nth(2)).toContainText('My recording has retakes');
  const overflow = await page.locator('#pageWorkbench .page-scroll').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath('workbench-en-narrow.png') });
});

test('Bundled practice copy really opens, edits, undoes, exports, saves and resumes', async ({ page }, info) => {
  test.setTimeout(120_000);
  const dir = makeTempDir('workbench-real-sample');
  const project = join(dir, 'sample.mosp');
  const template = new URL('../../assets/sample-project/sample.mosp', import.meta.url);
  const original = readFileSync(template);
  copyFileSync(template, project);
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=s=640x360:r=24:d=7',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=7', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-c:a', 'aac', join(dir, 'sample.mp4')], { timeout: 30000, windowsHide: true });
  let server;
  const started = Date.now();
  try {
    const port = await findFreePort();
    server = await startServer(project, null, port);
    await disableOnboarding(page);
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    await page.goto(server.url);
    const cue = page.locator('.cue').first();
    const initialText = getMainTrack(JSON.parse(original)).segments[0].text;
    await expect(cue).toContainText(initialText);
    await cue.click();
    const field = page.locator('#cue-panel-text');
    await field.fill('已改好的示例');
    await page.locator('#cue-panel-target').click();
    await expect(cue).toContainText('已改好的示例');
    await page.locator('#undo-btn').click();
    await expect(cue).toContainText(initialText);
    await page.locator('#subtitle-export-btn').click();
    const download = page.waitForEvent('download');
    await page.locator('#download-full-srt').click();
    const srt = await download;
    expect(srt.suggestedFilename()).toMatch(/\.srt$/i);
    expect(readFileSync(await srt.path(), 'utf8')).toContain(initialText);
    expect(Date.now() - started).toBeLessThan(180_000);
    await cue.click();
    // Simulate IME composition guard without claiming Windows IME end-to-end.
    await field.focus();
    await expect(field).toBeFocused();
    await field.dispatchEvent('compositionstart', { data: '文' });
    await field.dispatchEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, isComposing: true });
    await field.dispatchEvent('compositionend', { data: '文' });
    await expect(field).toBeFocused();
    await expect(page.locator('#command-palette')).toBeHidden();
    await field.fill('再打开也保留');
    await page.locator('#cue-panel-target').click();
    await expect(cue).toContainText('再打开也保留');
    await page.locator('#save-project').click();
    await expect.poll(() => JSON.parse(readFileSync(project, 'utf8')).tracks[0].segments[0].text).toBe('再打开也保留');
    const video = page.locator('video').first();
    await expect.poll(() => video.evaluate((el) => el.readyState)).toBeGreaterThan(0);
    await video.evaluate((el) => { el.currentTime = 2.7; });
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('mawe.recent-playheads.v1') || '[]')[0]?.position)).toBeCloseTo(2.7);
    await page.goto('about:blank');
    await server.stop();
    server = await startServer(project, null, port);
    await page.goto(server.url);
    await expect(page.locator('.cue').first()).toContainText('再打开也保留');
    await expect.poll(() => video.evaluate((el) => el.currentTime)).toBeCloseTo(2.7);
    expect(await video.evaluate((el) => el.paused)).toBe(true);
    expect(readFileSync(template).equals(original)).toBe(true);
    await page.screenshot({ path: info.outputPath('workbench-real-sample.png') });

    writeFileSync(join(dir, '.settings', 'launcher-recent-projects.json'), '{"enabled":false,"entries":[]}');
    const disabledPage = await page.context().newPage();
    await disableOnboarding(disabledPage);
    await disabledPage.goto(server.url);
    const disabledVideo = disabledPage.locator('video').first();
    await expect.poll(() => disabledVideo.evaluate((el) => el.readyState)).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('mawe.recent-playheads.v1'))).toBeNull();
    expect(await disabledVideo.evaluate((el) => el.currentTime)).toBe(0);
    // This tab booted before disabling history. It may still seek, but cannot refill the shared store.
    await video.evaluate(async (el) => {
      const done = new Promise(resolve => el.addEventListener('seeked', resolve, { once: true }));
      el.currentTime = 3.2;
      await done;
    });
    expect(await page.evaluate(() => localStorage.getItem('mawe.recent-playheads.v1'))).toBeNull();
    await disabledPage.close();
  } finally {
    await server?.stop();
    cleanupTempDir(dir);
  }
});
