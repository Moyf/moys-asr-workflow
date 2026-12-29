import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startServer } from './helpers.mjs';

import { createUtilsModule as projectTracks } from '../../web/shared/utils/project-tracks.js';

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
let dir, server, project;

test.beforeAll(async () => {
  dir = makeTempDir('editor-preview-audio-track');
  const media = join(dir, 'dual-track.mp4');
  project = join(dir, 'dual-track.mosp');
  // Long enough to keep playing while the alternate asset is prepared. Low
  // video frame rate keeps the fixture cheap; the audio samples are real.
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=4:duration=36',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=36',
    '-f', 'lavfi', '-i', 'sine=frequency=260:sample_rate=48000:duration=36',
    // Equally long tracks, with silence at different places.
    '-filter:a:0', "volume=0:enable='between(t,26,29)'",
    '-filter:a:1', "volume=2.5,volume=0:enable='between(t,31,34)'", '-map', '0:v', '-map', '1:a', '-map', '2:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-disposition:a:0', 'default', '-disposition:a:1', '0',
    '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn',
    '-movflags', '+faststart', media], { timeout: 30_000 });
  writeFileSync(project, JSON.stringify(projectTracks().importProject({
    media, media_metadata: { selected_audio_track: 0 },
    // Nonzero project gain activates the real Web Audio path from a user click.
    audio_processing: { gain_db: -1 },
    segments: [
      { id: 'first', start: 200, end: 1000, text: 'First cue' },
      { id: 'second', start: 1800, end: 2800, text: 'Second cue' },
      { id: 'third', start: 8300, end: 9600, text: 'Third cue' },
    ],
  }).project));
  server = await startServer(project, media, await findFreePort(), { extractWaveform: true });
});

test.afterAll(async () => {
  await server?.stop();
  if (dir) cleanupTempDir(dir);
});

function playback(page) {
  return page.evaluate(() => {
    const video = MaweCoreState.player;
    return { source: video.currentSrc, time: video.currentTime, rate: video.playbackRate,
      paused: video.paused, seeking: video.seeking, width: video.videoWidth };
  });
}

async function originalPreviewUrl(page, source) {
  const binding = await page.evaluate(() => {
    const { bindingGeneration, sourceMediaId } = MaweBoot.SERVER_CONFIG;
    return { bindingGeneration, sourceMediaId };
  });
  const expected = new URL(source);
  expected.search = new URLSearchParams(binding).toString();
  return expected.href;
}

function dominantFrequency(page) {
  return page.evaluate(() => {
    const monitor = window.previewAudioMonitor;
    if (!monitor || monitor.player !== MaweCoreState.player) return 0;
    const { analyser, sampleRate } = monitor;
    const values = new Float32Array(analyser.frequencyBinCount);
    analyser.getFloatFrequencyData(values);
    const first = Math.ceil(200 * analyser.fftSize / sampleRate);
    const last = Math.floor(1800 * analyser.fftSize / sampleRate);
    let peak = first;
    for (let i = first + 1; i <= last; i++) if (values[i] > values[peak]) peak = i;
    return values[peak] > -60 ? Math.round(peak * sampleRate / analyser.fftSize) : 0;
  });
}

function waveform(page) {
  return page.evaluate(() => {
    const { payload, peaks } = MaweCoreState.waveformEditor;
    return payload && peaks?.length ? {
      track: payload.audio_track ?? 0,
      envelope: peaks.reduce((sum, sample) => sum + Math.abs(sample), 0) / peaks.length,
    } : null;
  });
}

function canonicalProject(page) {
  return page.evaluate(() => {
    const data = MaweBoot.DATA, config = MaweBoot.SERVER_CONFIG;
    return {
      media: data.media, fingerprint: data.media_metadata?.source_fingerprint,
      audioTrack: data.media_metadata?.selected_audio_track,
      serializableAudioTrack: JSON.parse(MaweJsonRepair.buildJson()).media_metadata?.selected_audio_track,
      waveform: JSON.stringify(data.waveform),
      undo: MaweHistory.editorHistory.undoLength(),
      dirty: MaweState.hasProjectChanges(),
      mediaId: config.sourceMediaId, burn: config.canBurnVideoExport, gapExport: config.canGapRemovedMediaExport,
    };
  });
}

test('desktop sibling Save As keeps a live preview and can switch back to project audio', async ({ page }) => {
  const original = join(dir, 'preview-before.mosp');
  const before = readFileSync(project);
  writeFileSync(original, before);
  const local = await startServer(original, join(dir, 'dual-track.mp4'), await findFreePort(), { extractWaveform: true });
  try {
    await disableOnboarding(page);
    await page.goto(new URL('?maw-webview=1', local.url).href);
    const menu = page.locator('#media-preview-audio-track');
    await expect(menu).toHaveValue('0');
    const source = (await playback(page)).source;
    await menu.selectOption('1');
    await expect.poll(async () => (await playback(page)).source, {timeout: 25000}).toContain('previewAudio=');
    const previous = (await playback(page)).source;
    expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile({
      promptForFilename: () => 'preview-after.mosp',
    }))).toBe(true);
    await expect.poll(async () => (await playback(page)).source, {timeout: 12000}).not.toBe(previous);
    await expect.poll(async () => (await playback(page)).source, {timeout: 25000}).toContain('previewAudio=');
    await expect(menu).toHaveValue('1');
    await expect.poll(async () => (await waveform(page))?.track).toBe(1);
    await menu.selectOption('0');
    const restored = await originalPreviewUrl(page, source);
    await expect.poll(async () => (await playback(page)).source).toBe(restored);
    await expect.poll(async () => (await waveform(page))?.track).toBe(0);
    expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile({
      promptForFilename: () => 'preview-restored.mosp',
    }))).toBe(true);
    const refreshed = await originalPreviewUrl(page, source);
    expect(refreshed).not.toBe(restored);
    await expect.poll(async () => (await playback(page)).source).toBe(refreshed);
    await expect(menu).toHaveValue('0');
    const rangeStatus = url => page.evaluate(async src =>
      (await fetch(src, { headers: { Range: 'bytes=0-15' }, cache: 'no-store' })).status, url);
    expect(await rangeStatus(restored)).toBe(409);
    expect(await rangeStatus(refreshed)).toBe(206);
    expect(readFileSync(original)).toEqual(before);
    expect(JSON.parse(readFileSync(join(dir, 'preview-after.mosp'), 'utf8')).media_metadata.selected_audio_track).toBe(0);
  } finally { await local.stop(); }
});

async function monitorPlayback(page) {
  await disableOnboarding(page);
  // Suppress only the unrelated first-run tips dialog, not preview or media requests.
  await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false }));
    const NativeContext = window.AudioContext;
    window.AudioContext = class extends NativeContext {
      createMediaElementSource(player) {
        const source = super.createMediaElementSource(player);
        const analyser = this.createAnalyser();
        analyser.fftSize = 4096;
        analyser.smoothingTimeConstant = 0;
        // No substitution: observe actual decoded samples while leaving the
        // original audible graph connected to the real browser destination.
        source.connect(analyser);
        window.previewAudioMonitor = { player, analyser, sampleRate: this.sampleRate };
        return source;
      }
    };
  });
}

test('VP8 WebM switches decoded audio and waveform while preserving the video', async ({ page }) => {
  const media = join(dir, 'dual-vp8.webm');
  const webmProject = join(dir, 'dual-vp8.mosp');
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-y', '-i', join(dir, 'dual-track.mp4'),
    '-t', '10', '-map', '0:v:0', '-map', '0:a', '-c:v', 'libvpx', '-deadline', 'realtime',
    '-cpu-used', '8', '-c:a', 'libopus', media], { timeout: 30_000 });
  const data = JSON.parse(readFileSync(project, 'utf8'));
  data.media = media;
  writeFileSync(webmProject, JSON.stringify(data));
  const webm = await startServer(webmProject, media, await findFreePort(), { extractWaveform: true });
  try {
    await monitorPlayback(page);
    await page.goto(webm.url);
    const select = page.locator('#media-preview-audio-track');
    await expect(select).toHaveValue('0');
    await expect.poll(async () => (await playback(page)).width).toBe(320);
    await expect.poll(async () => (await waveform(page))?.track).toBe(0);
    const original = await playback(page);
    const projectBefore = await canonicalProject(page);
    await select.selectOption('1');
    await expect.poll(async () => (await playback(page)).source, { timeout: 20_000 }).toContain('previewAudio=');
    await expect.poll(async () => (await playback(page)).width).toBe(320);
    await expect.poll(async () => (await waveform(page))?.track).toBe(1);
    const play = page.locator('#media-play-toggle');
    await play.click();
    await expect.poll(async () => Math.abs((await dominantFrequency(page)) - 260)).toBeLessThan(55);
    await play.click();
    await select.selectOption('0');
    const source = await originalPreviewUrl(page, original.source);
    await expect.poll(async () => (await playback(page)).source).toBe(source);
    await expect.poll(async () => (await waveform(page))?.track).toBe(0);
    expect(await canonicalProject(page)).toEqual(projectBefore);
  } finally {
    await webm.stop();
  }
});

test('local Editor switches real playback and visual waveform without changing project or export binding', async ({ page }, info) => {
  await monitorPlayback(page);
  await page.goto(server.url);
  const select = page.locator('#media-preview-audio-track');
  const play = page.locator('#media-play-toggle');
  const rate = page.locator('#media-playback-rate');
  await expect(select).toBeVisible();
  await expect(select.locator('option')).toHaveCount(2);
  await expect(select).toHaveValue('0');
  await expect(page.locator('#media-preview-audio-label')).toContainText(/1/);
  await expect.poll(async () => (await playback(page)).width).toBe(320);
  await expect.poll(async () => Boolean(await waveform(page)), { timeout: 20_000 }).toBe(true);
  const initialPlayback = await playback(page);
  const initialWaveform = await waveform(page);
  const diskProject = readFileSync(project, 'utf8');
  const initialProject = await canonicalProject(page);
  await page.screenshot({ path: info.outputPath('preview-audio-desktop.png') });
  expect(initialProject).toMatchObject({ audioTrack: 0, serializableAudioTrack: 0, dirty: false, burn: true, gapExport: true });

  // First prove that the unmodified media really has the reference tone.
  await play.click();
  await expect.poll(async () => Math.abs((await dominantFrequency(page)) - 440)).toBeLessThan(35);
  await play.click();
  await expect.poll(async () => (await playback(page)).paused).toBe(true);

  // Seek through the real control, then switch tracks while playing.
  const slider = page.locator('#media-seek');
  await slider.evaluate(slider => {
    slider.value = '3';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect.poll(async () => (await playback(page)).time).toBeCloseTo(3, 1);
  await rate.selectOption('1.25');
  await expect.poll(async () => (await playback(page)).rate).toBe(1.25);
  await play.click();
  await select.selectOption('1');
  await expect.poll(async () => (await playback(page)).source, { timeout: 25_000 }).toContain('previewAudio=');
  await expect.poll(async () => (await playback(page)).width).toBe(320);
  await expect.poll(async () => (await waveform(page))?.track).toBe(1);
  expect((await waveform(page)).envelope).toBeGreaterThan(initialWaveform.envelope * 1.5);
  await expect(select).toHaveValue('1');
  await expect(page.locator('#media-preview-audio-label')).toContainText(/2/);
  await expect.poll(async () => (await playback(page)).paused).toBe(false);
  const switchedPlayback = await playback(page);
  expect(switchedPlayback.time).toBeGreaterThanOrEqual(2.8);
  expect(switchedPlayback.rate).toBe(1.25);
  await expect.poll(async () => Math.abs((await dominantFrequency(page)) - 260)).toBeLessThan(55);
  expect(await canonicalProject(page)).toEqual(initialProject);
  expect(readFileSync(project, 'utf8')).toBe(diskProject);

  // Backwards seek on the alternate asset must decode real A/V too.
  await play.click();
  await expect.poll(async () => (await playback(page)).paused).toBe(true);
  await slider.evaluate(slider => {
    slider.value = '1.6';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect.poll(async () => (await playback(page)).time).toBeCloseTo(1.6, 1);
  await expect.poll(async () => (await playback(page)).seeking).toBe(false);
  // The alternate can consume the remaining preview cache. Restoring the
  // original must still work without asking the server for another derivative.
  const createRequests = [];
  await page.route('**/api/preview-audio', route => {
    if (route.request().method() !== 'POST') return route.continue();
    createRequests.push(route.request().postDataJSON());
    return route.fulfill({ status: 507, json: { ok: false, error: '预览音轨缓存空间不足' } });
  });
  await select.selectOption('0');
  await expect.poll(async () => (await playback(page)).source).toBe(await originalPreviewUrl(page, initialPlayback.source));
  expect(createRequests).toEqual([]);
  await expect.poll(async () => (await playback(page)).time).toBeCloseTo(1.6, 1);
  expect(await playback(page)).toMatchObject({ paused: true, rate: 1.25 });
  expect(await waveform(page)).toEqual(initialWaveform);
  expect((await playback(page)).source).not.toContain('previewAudio=');
  await play.click();
  await expect.poll(async () => Math.abs((await dominantFrequency(page)) - 440)).toBeLessThan(35);
  await play.click();
  expect(await canonicalProject(page)).toEqual(initialProject);
  expect(readFileSync(project, 'utf8')).toBe(diskProject);

  for (const width of [1280, 440]) {
    await page.setViewportSize({ width, height: 800 });
    const widthCheck = await rate.evaluate(element => {
      const bar = document.querySelector('#media-controls');
      const previous = document.querySelector('#media-preview-audio-control').getBoundingClientRect();
      const current = element.getBoundingClientRect();
      const next = document.querySelector('#media-fullscreen').getBoundingClientRect();
      return { fits: bar.scrollWidth <= bar.clientWidth + 1,
        separate: previous.right <= current.left && current.right <= next.left,
        width: current.width, label: element.selectedOptions[0].textContent };
    });
    expect(widthCheck).toMatchObject({ fits: true, separate: true, label: '1.25×' });
    expect(widthCheck.width).toBeGreaterThanOrEqual(60);
  }
  await expect(select).toBeVisible();
  await expect(page.locator('#media-preview-audio-label')).toContainText(/1/);
  await page.screenshot({ path: info.outputPath('preview-audio-narrow.png') });
});


test('a failed alternate asset keeps the paused player, exact position and waveform; retry still works', async ({ page }) => {
  await disableOnboarding(page);
  await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
  await page.goto(server.url);
  const select = page.locator('#media-preview-audio-track');
  await expect(select).toHaveValue('0');
  await expect.poll(async () => (await playback(page)).width).toBe(320);
  await expect.poll(async () => Boolean(await waveform(page))).toBe(true);
  await page.locator('#media-seek').evaluate(slider => {
    slider.value = '4.2';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await expect.poll(async () => (await playback(page)).time).toBeCloseTo(4.2, 1);
  await expect.poll(async () => (await playback(page)).seeking).toBe(false);
  const original = await playback(page);
  const originalWaveform = await waveform(page);
  const variant = '**/media?previewAudio=*';
  // Exercise the real server job and peaks. Fail only the candidate media
  // request so the old, already decoded player is the fallback.
  await page.route(variant, route => route.abort('failed'));
  await select.selectOption('1');
  await expect(page.getByText('无法切换预览音轨，已保留当前音轨', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(select).toHaveValue('0');
  expect(await playback(page)).toEqual(original);
  expect(await waveform(page)).toEqual(originalWaveform);

  await page.unroute(variant);
  await select.selectOption('1');
  await expect.poll(async () => (await playback(page)).source, { timeout: 25_000 }).toContain('previewAudio=');
  await expect.poll(async () => (await playback(page)).seeking).toBe(false);
  expect(await playback(page)).toMatchObject({ paused: true, width: 320 });
  expect((await playback(page)).time).toBeCloseTo(4.2, 1);
  await expect.poll(async () => (await waveform(page))?.track).toBe(1);
});

test('a stale tab cannot restore another project through the original preview URL', async ({ page, context }) => {
  const isolated = await startServer(project, join(dir, 'dual-track.mp4'), await findFreePort(), { extractWaveform: true });
  const other = await context.newPage();
  try {
    for (const tab of [page, other]) {
      await disableOnboarding(tab);
      await tab.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
      await tab.goto(isolated.url);
      await expect(tab.locator('#media-preview-audio-track')).toHaveValue('0');
    }
    const select = page.locator('#media-preview-audio-track');
    await select.selectOption('1');
    await expect.poll(async () => (await waveform(page))?.track, { timeout: 25_000 }).toBe(1);
    const before = await playback(page);
    const beforePeaks = await waveform(page);
    expect(before.source).toContain('previewAudio=');
    const status = await other.evaluate(async data => {
      const { bindingGeneration, sourceMediaId, contentRevision } = MaweBoot.SERVER_CONFIG;
      const result = await fetch('/api/project', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: data, bindingGeneration, sourceMediaId, contentRevision, filename: 'other.mosp' }) });
      return result.status;
    }, JSON.parse(readFileSync(project, 'utf8')));
    expect(status).toBe(200);

    const refused = page.waitForResponse(response =>
      new URL(response.url()).pathname === '/media' && response.status() === 409);
    await select.selectOption('0');
    await refused;
    await expect(page.getByText('无法切换预览音轨，已保留当前音轨', { exact: true })).toBeVisible();
    await expect(select).toHaveValue('1');
    expect((await playback(page)).source).toBe(before.source);
    expect(await waveform(page)).toEqual(beforePeaks);
  } finally {
    await other.close();
    await isolated.stop();
  }
});

test('the original audition remains selectable when the project waveform and container default differ', async ({ page }) => {
  const otherProject = join(dir, 'nondefault-track.mosp');
  const data = JSON.parse(readFileSync(project, 'utf8'));
  data.media_metadata.selected_audio_track = 1;
  writeFileSync(otherProject, JSON.stringify(data));
  const otherServer = await startServer(otherProject, data.media, await findFreePort(), { extractWaveform: true });
  try {
    await disableOnboarding(page);
    await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
    await page.goto(otherServer.url);
    const select = page.locator('#media-preview-audio-track');
    await expect(select.locator('option')).toHaveCount(3);
    await expect(select).toHaveValue('');
    await expect(select.locator('option[value=""]')).toBeEnabled();
    await expect.poll(async () => (await playback(page)).width).toBe(320);
    await expect.poll(async () => (await waveform(page))?.track).toBe(1);
    const original = await playback(page);
    const originalWaveform = await waveform(page);

    // The explicit default stream remains a separate preview choice: it shows
    // that stream's waveform, rather than the project's selected-track waveform.
    await select.selectOption('0');
    await expect.poll(async () => (await playback(page)).source, { timeout: 25_000 }).toContain('previewAudio=');
    await expect.poll(async () => (await waveform(page))?.track).toBe(0);
    await select.selectOption('');
    await expect.poll(async () => (await playback(page)).source).toBe(await originalPreviewUrl(page, original.source));
    expect(await waveform(page)).toEqual(originalWaveform);
    expect((await playback(page)).source).not.toContain('previewAudio=');
  } finally {
    await otherServer.stop();
  }
});

test('audition B does not move silence detection or the exported edit from A, even after undo', async ({ page }, testInfo) => {
  await disableOnboarding(page);
  await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
  await page.goto(server.url);
  const select = page.locator('#media-preview-audio-track');
  await expect(select).toBeVisible();
  await expect.poll(async () => (await waveform(page))?.track).toBe(0);
  const disk = readFileSync(project, 'utf8');
  const before = await canonicalProject(page);
  await page.locator('#gap-remove-manage').click();
  const scan = async () => {
    await page.locator('#gap-remove-scan').click();
    return page.evaluate(() => {
      const context = MaweExportSrt.gapRemovedExportContext();
      return { gaps: MaweBoot.DATA.gap_remove?.gaps, edit: context?.intervals, duration: context?.durationMs };
    });
  };
  const original = await scan();
  expect(original.gaps.some(gap => gap.start < 27000 && gap.end > 28000)).toBe(true);
  expect(original.gaps.some(gap => gap.start < 32000 && gap.end > 33000)).toBe(false);
  expect(original.edit.length).toBeGreaterThan(1);
  const receipt = page.locator('.hint-card.hint-success').filter({ hasText: '段音量空隙' });
  await expect(receipt).toBeVisible();
  await expect(receipt).toHaveCSS('pointer-events', 'none');
  const undo = page.locator('#undo-btn');
  expect(await undo.evaluate(button => {
    const rect = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
  })).toBe(true);
  const undoBox = await undo.boundingBox();
  expect((await receipt.boundingBox()).y - undoBox.y - undoBox.height).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: testInfo.outputPath('gap-scan-undo.png') });
  await page.locator('#undo-btn').click();
  await expect.poll(async () => (await canonicalProject(page)).undo).toBe(before.undo);
  const restored = await canonicalProject(page);
  // Opening the gap panel can materialize defaults. Compare B to the
  // same undo state on A, not to an untouched project without a panel.
  expect(restored).toMatchObject({
    media: before.media, fingerprint: before.fingerprint, audioTrack: before.audioTrack,
    serializableAudioTrack: before.serializableAudioTrack, waveform: before.waveform, mediaId: before.mediaId,
  });
  await select.selectOption('1');
  await expect.poll(async () => (await waveform(page))?.track, { timeout: 25_000 }).toBe(1);
  expect(await canonicalProject(page)).toEqual(restored);
  expect(await scan()).toEqual(original);
  await page.locator('#undo-btn').click();
  await expect.poll(async () => (await canonicalProject(page)).undo).toBe(before.undo);
  await expect(select).toHaveValue('1');
  expect((await waveform(page)).track).toBe(1);
  expect(await canonicalProject(page)).toEqual(restored);
  expect(readFileSync(project, 'utf8')).toBe(disk);
});

test('a late preview response cannot replace the waveform or player after a portable project opens', async ({ page }) => {
  await disableOnboarding(page);
  await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
  await page.goto(server.url);
  const select = page.locator('#media-preview-audio-track');
  await expect(select).toBeVisible();
  let ready, release, served;
  const seen = new Promise(resolve => { ready = resolve; });
  const completion = new Promise(resolve => { served = resolve; });
  const resume = new Promise(resolve => { release = resolve; });
  await page.route('**/api/preview-audio', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    ready();
    await resume;
    await route.fulfill({ response });
    served();
  });
  await select.selectOption('1');
  await seen;
  await page.evaluate(() => MaweProjectLoad.applyCanonicalProject({
    segments: [{ start: 0, end: 1000, text: 'new project' }],
  }, 'new.mosp'));
  release();
  await completion;
  await expect(select).not.toBeVisible();
  expect((await playback(page)).source).toBe('');
  expect(await waveform(page)).toBeNull();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('new project');
});

test('a portable replacement verifies the same complete content as the server and rejects a different same-name file', async ({ page }) => {
  const portable = join(dir, 'portable.mosp');
  writeFileSync(portable, readFileSync(project));
  const portableServer = await startServer(portable, join(dir, 'dual-track.mp4'), await findFreePort(), { extractWaveform: true });
  try {
    await disableOnboarding(page);
    await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
    await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
    await page.goto(portableServer.url);
    const select = page.locator('#media-preview-audio-track');
    await expect(select).toBeVisible();
    const initial = await canonicalProject(page);
    expect(initial.fingerprint).toMatch(/^content-v1:[0-9a-f]{64}$/);
    const file = page.locator('#load-media-file');
    const media = join(dir, initial.media);
    await file.setInputFiles(media);
    await expect.poll(async () => (await playback(page)).source).toMatch(/^blob:/);
    await expect(select).not.toBeVisible();
    expect((await canonicalProject(page)).fingerprint).toBe(initial.fingerprint);
    const changed = await page.evaluate(async filename => {
      const contents = await (await fetch(MaweCoreState.player.currentSrc)).blob();
      const atom = new Uint8Array([0, 0, 0, 8, 102, 114, 101, 101]); // ISO BMFF free box
      return MaweMediaLoad.loadMediaFile(new File([contents, atom], filename, { type: 'video/mp4' }));
    }, initial.media);
    expect(changed).toBe(true);
    await expect.poll(async () => (await canonicalProject(page)).fingerprint).not.toBe(initial.fingerprint);
    expect(await canonicalProject(page)).toMatchObject({
      media: initial.media, fingerprint: expect.stringMatching(/^content-v1:[0-9a-f]{64}$/),
      audioTrack: 0, burn: false, gapExport: false,
    });
  } finally {
    await portableServer.stop();
  }
});

test('a pending audition cannot exchange the player while a local file is being verified', async ({page}) => {
  await disableOnboarding(page);
  await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
  await page.goto(server.url);
  const menu = page.locator('#media-preview-audio-track');
  await expect(menu).toBeVisible();
  await expect.poll(async () => Boolean(await waveform(page))).toBe(true);
  const before = await canonicalProject(page);
  const original = await playback(page);
  let seen, resume, settled;
  const ready = new Promise(resolve => { seen = resolve; });
  const hold = new Promise(resolve => { resume = resolve; });
  const finished = new Promise(resolve => { settled = resolve; });
  await page.route('**/api/preview-audio', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    seen();
    await hold;
    try { await route.fulfill({response}); } finally { settled(); }
  });
  await menu.selectOption('1');
  await ready;
  await page.evaluate(async () => {
    const media = await (await fetch(MaweCoreState.player.currentSrc)).blob();
    const original = crypto.subtle.digest.bind(crypto.subtle);
    const hold = new Promise(resolve => { window.releaseProof = resolve; });
    crypto.subtle.digest = async (...args) => {
      window.hashingMedia = true;
      await hold;
      return original(...args);
    };
    const file = new File([media, new Uint8Array([0, 0, 0, 8, 102, 114, 101, 101])], 'new-source.mp4', {type: 'video/mp4'});
    window.relink = MaweMediaLoad.loadMediaFile(file);
  });
  await page.waitForFunction(() => window.hashingMedia);
  resume();
  await finished;
  await expect(menu).not.toHaveAttribute('aria-busy', 'true');
  const during = await playback(page);
  const pending = await canonicalProject(page);
  const locked = await menu.isDisabled();
  const result = await page.evaluate(() => {
    window.releaseProof();
    return window.relink;
  });
  expect(result).toBe(true);
  expect(locked).toBe(true);
  expect(pending).toEqual(before);
  expect(during.source).toBe(original.source);
  expect((await playback(page)).source).toMatch(/^blob:/);
  expect((await canonicalProject(page)).media).toBe('new-source.mp4');
  await expect(menu).toBeHidden();
  await expect(page.locator('#player')).toHaveCount(1);
});

test('a failed local import keeps audition B usable, then reattaching source A restores its waveform', async ({page}) => {
  await disableOnboarding(page);
  await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
  await page.goto(server.url);
  const menu = page.locator('#media-preview-audio-track');
  await expect(menu).toBeVisible();
  await expect.poll(async () => Boolean(await waveform(page))).toBe(true);
  const canonical = await canonicalProject(page);
  const original = await waveform(page);
  await menu.selectOption('1');
  await expect.poll(async () => (await waveform(page))?.track).toBe(1);
  const before = await playback(page);
  expect(await page.evaluate(() => MaweMediaLoad.loadMediaFile(
    new File(['bad media'], 'bad.mp4', { type: 'video/mp4' })))).toBe(false);
  await expect(menu).toBeEnabled();
  await expect(menu).toHaveValue('1');
  expect((await playback(page)).source).toBe(before.source);
  expect((await waveform(page)).track).toBe(1);
  expect(await canonicalProject(page)).toEqual(canonical);
  expect(await page.evaluate(async () => {
    const source = await (await fetch('/media')).blob();
    return MaweMediaLoad.loadMediaFile(new File([source], MaweBoot.DATA.media, {type: 'video/mp4'}));
  })).toBe(true);
  await expect.poll(async () => (await playback(page)).source).toMatch(/^blob:/);
  await expect(menu).toBeHidden();
  expect(await waveform(page)).toEqual(original);
});


test('without WebCrypto the serialized replacement requests confirmation and cannot borrow an old digest', async ({page}) => {
  await disableOnboarding(page);
  await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
  await page.goto(server.url);
  await expect(page.locator('#media-preview-audio-track')).toBeVisible();
  const original = await canonicalProject(page);
  expect(original.fingerprint).toMatch(/^content-v1:[0-9a-f]{64}$/);
  const outcome = await page.evaluate(async () => {
    const media = await (await fetch(MaweCoreState.player.currentSrc)).blob();
    Object.defineProperty(crypto, 'subtle', { value: undefined });
    const imported = await MaweMediaLoad.loadMediaFile(new File([media], MaweBoot.DATA.media, {type: 'video/mp4'}));
    return { imported, metadata: JSON.parse(MaweJsonRepair.buildJson()).media_metadata };
  });
  expect(outcome.imported).toBe(true);
  expect(outcome.metadata).toMatchObject({ source_confirmation_required: true, cache_policy: 'content-v1' });
  expect(outcome.metadata).not.toHaveProperty('source_fingerprint');
  expect(await canonicalProject(page)).toMatchObject({media: original.media, burn: false, gapExport: false});
});

test('undo immediately restores the previous gaps after an empty rescan', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1080, height: 820 });
  await disableOnboarding(page);
  await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
  await page.goto(server.url);
  await expect.poll(async () => (await waveform(page))?.track).toBe(0);
  await page.locator('#gap-remove-manage').click();
  const scan = page.locator('#gap-remove-scan');
  const gaps = () => page.evaluate(() => MaweBoot.DATA.gap_remove?.gaps ?? []);
  await scan.click();
  const previous = await gaps();
  expect(previous.length).toBeGreaterThan(0);
  await page.locator('#gap-remove-threshold').fill('60000');
  await scan.click();
  expect(await gaps()).toEqual([]);
  const receipt = page.locator('.hint-card.hint-invalid').filter({ hasText: '没有达到门限的音量空隙' });
  await expect(receipt).toBeVisible();
  await expect(receipt).toHaveCSS('pointer-events', 'none');
  await page.screenshot({ path: testInfo.outputPath('gap-rescan-empty.png') });
  await page.locator('#undo-btn').click();
  expect(await gaps()).toEqual(previous);
});
