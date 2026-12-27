import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDir, disableOnboarding, findFreePort, generateWav,
  generateWaveformPayload, getMainTrack, importProject, makeTempDir, reapeaksFixture, startServer,
} from './helpers.mjs';

const cue = { id: 'cue-a', start: 1500, end: 3500, text: 'First scene', items: [] };

async function openEditor(page, url, mode) {
  await disableOnboarding(page);
  await page.addInitScript(waveformMode => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false }));
    localStorage.setItem('moy.asr.waveform.settings.v1', JSON.stringify({
      mode: waveformMode, visibleSeconds: 10, secondsPerRow: 10,
    }));
  }, mode);
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector('#player').readyState >= 1);
}

function cueTiming(page) {
  return page.evaluate(() => {
    const { start, end } = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    return [start, end];
  });
}

function firstRow(page) {
  return page.locator('.waveform-row').first();
}

function firstCue(row) {
  return row.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
}

async function drag(page, handle, row, deltaMs) {
  const box = await handle.boundingBox();
  const pixelsPerMs = await row.evaluate(element => element.clientWidth
    / (Number(element.dataset.endMs) - Number(element.dataset.startMs)));
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + deltaMs * pixelsPerMs, y, { steps: 5 });
  await page.mouse.up();
}

async function seek(page, row) {
  const point = await row.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const start = Number(element.dataset.startMs);
    const end = Number(element.dataset.endMs);
    return {
      x: rect.left + element.clientLeft + element.clientWidth * 0.7,
      y: rect.top + rect.height * 0.45,
      seconds: (start + (end - start) * 0.7) / 1000,
    };
  });
  await page.mouse.click(point.x, point.y);
  await expect.poll(() => page.locator('#player').evaluate((player, seconds) => Math.abs(player.currentTime - seconds), point.seconds))
    .toBeLessThan(0.05);
  await expect(row.locator('.waveform-playhead')).toBeVisible();
}

function generateSilentVideo(media, seconds) {
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=320x180:d=${seconds}:r=10`,
    '-an', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', media],
  { timeout: 30_000, windowsHide: true });
}

test('video without an audio stream can seek, edit both boundaries and save through the editor', async ({ page, context }, testInfo) => {
  const folder = makeTempDir('waveform-free-video');
  let server;
  try {
    const media = join(folder, 'silent.mp4');
    const project = join(folder, 'silent.mosp');
    generateSilentVideo(media, 12);
    writeFileSync(project, JSON.stringify(importProject({ media: 'silent.mp4', segments: [cue] }).project));
    server = await startServer(project, media, await findFreePort(), { extractWaveform: true });
    await openEditor(page, server.url, 'basic');
    const row = firstRow(page);
    const block = firstCue(row);
    await expect(row).toBeVisible();
    await expect(row.locator('.waveform-row-time')).toBeVisible();
    await expect(block).toHaveText(cue.text);
    await seek(page, row);
    await drag(page, block, row, 500);
    const moved = await cueTiming(page);
    expect(moved[0]).toBeGreaterThan(cue.start);
    expect(moved[1] - moved[0]).toBe(cue.end - cue.start);
    await drag(page, block.locator('.waveform-cue-handle.left'), row, -350);
    const leftEdited = await cueTiming(page);
    expect(leftEdited[0]).toBeLessThan(moved[0]);
    expect(leftEdited[1]).toBe(moved[1]);
    await page.locator('#undo-btn').click();
    expect(await cueTiming(page)).toEqual(moved);
    await drag(page, block.locator('.waveform-cue-handle.right'), row, 450);
    const edited = await cueTiming(page);
    expect(edited[0]).toBe(moved[0]);
    expect(edited[1]).toBeGreaterThan(moved[1]);

    await page.locator('#gap-remove-manage').click();
    await page.locator('#gap-remove-scan').click();
    await expect(page.getByText(/波形数据尚不可用.*无法按音量判断空隙/)).toBeVisible();
    expect(await page.evaluate(() => MaweBoot.DATA.gap_remove?.gaps?.length || 0)).toBe(0);
    await page.locator('#gap-remove-close').click();

    const layout = await row.evaluate(element => {
      const canvas = element.querySelector('canvas.waveform-canvas');
      const cue = element.querySelector('.waveform-cue-block');
      const rowBox = element.getBoundingClientRect();
      const cueBox = cue.getBoundingClientRect();
      return {
        rowWidth: rowBox.width, rowHeight: rowBox.height, canvasWidth: canvas.getBoundingClientRect().width,
        canvasHeight: canvas.getBoundingClientRect().height, cueHeight: cueBox.height, cueBottom: cueBox.bottom - rowBox.top,
      };
    });
    expect(Math.abs(layout.rowWidth - layout.canvasWidth)).toBeLessThan(1);
    expect(Math.abs(layout.rowHeight - layout.canvasHeight)).toBeLessThan(1);
    expect(layout.cueHeight).toBeGreaterThan(8);
    expect(layout.cueBottom).toBeLessThanOrEqual(layout.rowHeight);
    const layoutPath = testInfo.outputPath('timeline-layout.json');
    writeFileSync(layoutPath, JSON.stringify(layout));
    await testInfo.attach('timeline-layout', { path: layoutPath, contentType: 'application/json' });
    await page.locator('#waveform-pane').screenshot({ path: testInfo.outputPath('video-without-waveform.png') });

    const save = page.waitForResponse(response => response.url().endsWith('/api/project') && response.request().method() === 'POST');
    await page.locator('#save-project').click();
    expect((await save).ok()).toBe(true);
    const stored = JSON.parse(readFileSync(project, 'utf8'));
    const { start, end } = getMainTrack(stored).segments[0];
    expect([start, end]).toEqual(edited);
    expect(stored.waveform).toBeUndefined();
    expect(stored.waveform_reapeaks).toBeUndefined();
    await server.stop();
    server = await startServer(project, media, await findFreePort(), { extractWaveform: true });
    const reopened = await context.newPage();
    await openEditor(reopened, server.url, 'basic');
    await expect(firstCue(firstRow(reopened))).toHaveText(cue.text);
    expect(await cueTiming(reopened)).toEqual(edited);
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

test('same-source recovery retains peaks and replacing that WAV with silent video clears them', async ({ page }) => {
  const folder = makeTempDir('waveform-replacement');
  let server;
  try {
    const media = join(folder, 'original.wav');
    const silent = join(folder, 'replacement.mp4');
    const project = join(folder, 'replacement.mosp');
    generateWav(media, 12);
    generateSilentVideo(silent, 8);
    const { size, mtimeMs } = statSync(media);
    const waveform = generateWaveformPayload(12_000);
    waveform.source = { name: 'original.wav', size, modified_ms: Math.floor(mtimeMs) };
    const peaks = Buffer.from(waveform.data, 'base64');
    peaks.fill(0, 400, 1200);
    waveform.data = peaks.toString('base64');
    // The recovered inline data is trusted only for this exact recording.
    // The 12-second mono PCM fixture fits a single content-v1 block.
    const length = Buffer.alloc(8);
    length.writeBigUInt64BE(BigInt(size));
    const block = createHash('sha256').update(readFileSync(media)).digest();
    const media_metadata = { source_fingerprint: 'content-v1:' + createHash('sha256').update(length).update(block).digest('hex') };
    const recovery = { media: 'original.wav', media_metadata, waveform, segments: [cue] };
    writeFileSync(project, JSON.stringify(recovery));
    server = await startServer(project, media, await findFreePort());
    await openEditor(page, server.url, 'basic');
    await expect.poll(() => page.evaluate(() => MaweCoreState.waveformEditor.getGapRemoveDetectionData()?.duration_ms))
      .toBe(12_000);
    // Restore the exact source to a project whose media needs to be selected again.
    await page.evaluate(data => MaweProjectLoad.applyCanonicalProject(data, 'recovery.mosp'),
      recovery);
    await page.locator('#load-media-file').setInputFiles(media);
    await expect.poll(() => page.locator('#player').evaluate(player => player.currentSrc.startsWith('blob:'))).toBe(true);
    expect(await page.evaluate(() => MaweCoreState.waveformEditor.getPayload()?.data)).toBe(waveform.data);
    await page.locator('#load-media-file').setInputFiles(silent);
    await expect(firstRow(page)).toHaveAttribute('data-end-ms', '8000');
    await page.locator('#gap-remove-manage').press('Enter');
    await page.locator('#gap-remove-scan').click();
    await expect(page.getByText(/波形数据尚不可用.*无法按音量判断空隙/)).toBeVisible();
    expect(await page.evaluate(() => MaweCoreState.waveformEditor.getGapRemoveDetectionData())).toBeNull();
    expect(await page.evaluate(() => MaweBoot.DATA.gap_remove?.gaps?.length || 0)).toBe(0);
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

for (const manualOrder of ['before', 'after']) {
  test(`default startup publishes timed cues and keeps ReaPeaks imported ${manualOrder} native extraction`, async ({ page }) => {
    const folder = makeTempDir('waveform-native-startup');
    let server;
    try {
      const media = join(folder, 'native.wav');
      const project = join(folder, 'native.mosp');
      generateWav(media, 12);
      writeFileSync(project, JSON.stringify({ media: 'native.wav', segments: [cue] }));
      server = await startServer(project, media, await findFreePort(), {
        extractWaveform: true, waitForStartup: false, entrypoint: 'tests/e2e/fixtures/deferred-waveform-server.py',
        env: { MAW_E2E_WAVEFORM_GATE: folder },
      });
      await disableOnboarding(page);
      await page.goto(server.url);
      await expect.poll(() => existsSync(join(folder, 'entered'))).toBe(true);
      const row = firstRow(page);
      const block = firstCue(row);
      await expect(block).toBeVisible();
      await seek(page, row);
      await drag(page, block.locator('.waveform-cue-handle.right'), row, 450);
      const edited = await cueTiming(page);
      expect(edited[1]).toBeGreaterThan(cue.end);
      const importManualPeaks = async () => {
        await page.evaluate(bytes => {
          const dataTransfer = new DataTransfer();
          dataTransfer.items.add(new File([new Uint8Array(bytes)], 'native.wav.ReaPeaks'));
          document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
        }, reapeaksFixture(12, 12));
        await expect.poll(() => page.evaluate(() => MaweBoot.DATA.waveform_reapeaks?.peak_count)).toBe(12);
      };
      if (manualOrder === 'before') await importManualPeaks();
      const selected = await block.elementHandle();
      const before = await page.locator('#player').evaluate(player => player.currentTime);
      writeFileSync(join(folder, 'release'), '');
      await expect.poll(() => page.evaluate(() => MaweBoot.DATA.waveform?.peak_count)).toBe(1200);
      expect(await page.locator('#player').evaluate(player => player.currentTime)).toEqual(before);
      expect(await cueTiming(page)).toEqual(edited);
      expect(await selected.evaluate(element => element.isConnected && element.classList.contains('selected'))).toBe(true);
      if (manualOrder === 'after') await importManualPeaks();
      expect(await page.evaluate(() => [MaweBoot.DATA.waveform_reapeaks?.peak_count,
        MaweCoreState.waveformEditor.activeWaveShape()?.peakCount])).toEqual([12, 12]);
    } finally {
      await server?.stop();
      cleanupTempDir(folder);
    }
  });
}

test('a terminal startup error disables the waveform endpoint', async ({ request }) => {
  const folder = makeTempDir('waveform-startup-error');
  let server;
  try {
    const media = join(folder, 'missing.wav');
    const project = join(folder, 'missing.mosp');
    writeFileSync(project, JSON.stringify({ media: 'missing.wav', segments: [cue] }));
    server = await startServer(project, media, await findFreePort(), { extractWaveform: true, waitForStartup: false });
    const status = name => request.get(`${server.url}api/${name}`).then(response => response.json());
    await expect.poll(async () => (await status('startup-status')).status).toBe('error');
    expect((await status('waveform')).status).toBe('disabled');
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});

test('deferred peaks fill an existing multi-row timeline without replacing the edited cue', async ({ page }) => {
  const folder = makeTempDir('waveform-deferred');
  let server;
  try {
    const media = join(folder, 'synthetic.wav');
    const project = join(folder, 'deferred.mosp');
    generateWav(media, 12);
    writeFileSync(project, JSON.stringify({ media: 'synthetic.wav', segments: [cue] }));
    server = await startServer(project, media, await findFreePort());
    let ready = false;
    const waveform = generateWaveformPayload(11_900);
    await page.route('**/api/waveform', route => route.fulfill({ json: ready
      ? { ok: true, status: 'ready', waveform_reapeaks: waveform }
      : { ok: true, status: 'pending' } }));
    await openEditor(page, server.url, 'multi');
    const row = firstRow(page);
    const block = firstCue(row);
    await expect(block).toBeVisible();
    await seek(page, row);
    await drag(page, block.locator('.waveform-cue-handle.right'), row, 450);
    const edited = await cueTiming(page);
    expect(edited[1]).toBeGreaterThan(cue.end);
    await expect(block).toHaveClass(/\bselected\b/);
    const snapshot = () => row.evaluate(element => ({
      start: element.dataset.startMs, end: element.dataset.endMs,
      time: document.querySelector('#player').currentTime,
      playhead: element.querySelector('.waveform-playhead').style.left,
    }));
    const canvasPixels = () => row.locator('canvas.waveform-canvas').evaluate(canvas => {
      const { width, height } = canvas;
      return canvas.getContext('2d').getImageData(Math.round(width / 2), 0, 1, height).data.toString();
    });
    const before = await snapshot();
    const beforePaint = await canvasPixels();
    const lastRow = page.locator('.waveform-row').last();
    await expect(lastRow).toHaveAttribute('data-end-ms', '12000');
    const cueElement = await block.elementHandle();
    expect(await page.evaluate(() => MaweCoreState.waveformEditor.getGapRemoveDetectionData())).toBeNull();
    ready = true;
    await expect.poll(() => page.evaluate(() => MaweCoreState.waveformEditor.getPayload()?.peak_count))
      .toBe(waveform.peak_count);
    await expect.poll(canvasPixels).not.toBe(beforePaint);
    await expect(lastRow).toHaveAttribute('data-end-ms', '12000');
    expect(await snapshot()).toEqual(before);
    expect(await cueTiming(page)).toEqual(edited);
    expect(await cueElement.evaluate(element => element.isConnected && element.classList.contains('selected'))).toBe(true);
  } finally {
    await server?.stop();
    cleanupTempDir(folder);
  }
});
