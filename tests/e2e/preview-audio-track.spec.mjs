import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startServer } from './helpers.mjs';

const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
let dir, server, project;

test.beforeAll(async () => {
  dir = makeTempDir('editor-preview-audio-track');
  const media = join(dir, 'dual-track.mp4');
  project = join(dir, 'dual-track.mosp');
  // Identifiable real decoded audio, with unequal amplitudes for real waveform checks.
  execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=25:duration=12',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=12',
    '-f', 'lavfi', '-i', 'sine=frequency=260:sample_rate=48000:duration=12',
    '-filter:a:1', 'volume=2.5', '-map', '0:v', '-map', '1:a', '-map', '2:a',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-disposition:a:0', 'default', '-disposition:a:1', '0',
    '-metadata:s:a:0', 'language=eng', '-metadata:s:a:1', 'language=jpn',
    '-movflags', '+faststart', media], { timeout: 30_000 });
  writeFileSync(project, JSON.stringify({
    media, media_metadata: { selected_audio_track: 0 },
    // Nonzero project gain activates the real Web Audio path from a user click.
    audio_processing: { gain_db: -1 },
    segments: [
      { id: 'first', start: 200, end: 1000, text: 'First cue' },
      { id: 'second', start: 1800, end: 2800, text: 'Second cue' },
      { id: 'third', start: 8300, end: 9600, text: 'Third cue' },
    ],
  }));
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
      audioTrack: data.media_metadata?.selected_audio_track,
      serializableAudioTrack: JSON.parse(MaweJsonRepair.buildJson()).media_metadata?.selected_audio_track,
      waveform: JSON.stringify(data.waveform),
      undo: MaweHistory.editorHistory.undoLength(),
      dirty: MaweState.hasProjectChanges(),
      mediaId: config.sourceMediaId, burn: config.canBurnVideoExport, gapExport: config.canGapRemovedMediaExport,
    };
  });
}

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
  expect(await page.evaluate(() => MawePreviewAudio.active)).toBe(false);
  await play.click();
  await expect.poll(async () => Math.abs((await dominantFrequency(page)) - 440)).toBeLessThan(35);
  await play.click();
  expect(await canonicalProject(page)).toEqual(initialProject);
  expect(readFileSync(project, 'utf8')).toBe(diskProject);

  await page.setViewportSize({ width: 440, height: 800 });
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
      const { bindingGeneration, sourceMediaId } = MaweBoot.SERVER_CONFIG;
      const result = await fetch('/api/project', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: data, bindingGeneration, sourceMediaId, filename: 'other.mosp' }) });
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
    expect(await page.evaluate(() => MawePreviewAudio.active)).toBe(false);
  } finally {
    await otherServer.stop();
  }
});
