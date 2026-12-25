import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload, importProject, makeTempDir, openSettingsPage, startServer } from './helpers.mjs';

const width = 320;
const height = 180;
const jobs = '**/api/exports/burned-video/jobs';
const frameRoute = `${jobs}/*/html-frame`;
const ffmpeg = (args, options = {}) => execFileSync('ffmpeg', ['-v', 'error', ...args],
  { timeout: 30000, maxBuffer: 4 * 1024 * 1024, ...options });
const probe = path => JSON.parse(execFileSync('ffprobe',
  ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', path], { timeout: 30000 }));

function frameDifference(source, output, frame) {
  const pixels = path => ffmpeg(['-i', path, '-vf', `select=eq(n\\,${frame})`, '-frames:v', '1',
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
  const before = pixels(source);
  const after = pixels(output);
  expect(after.length).toBe(width * height * 3);
  let changed = 0;
  for (let i = 0; i < after.length; i += 3) {
    if (Math.abs(after[i] - before[i]) > 15 || Math.abs(after[i + 1] - before[i + 1]) > 15
      || Math.abs(after[i + 2] - before[i + 2]) > 15) changed++;
  }
  return changed;
}

test('production HTML preview and burned video composite subtitle cards above overlapping stickers', async ({ page }, info) => {
  test.setTimeout(120000);
  const dir = makeTempDir('html-subtitle-layers');
  const source = join(dir, 'source.mp4');
  const project = join(dir, 'source.mosp');
  const stickers = join(dir, 'stickers');
  const output = info.outputPath('layer-order-burn.mp4');
  let server;
  try {
    mkdirSync(stickers);
    mkdirSync(dirname(output), { recursive: true });
    ffmpeg(['-f', 'lavfi', '-i', `color=black:s=${width}x${height}:r=30000/1001:d=1.6`,
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=1.6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.6',
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-metadata:s:a:0', 'language=zho',
      '-metadata:s:a:1', 'language=eng', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source]);
    ffmpeg(['-f', 'lavfi', '-i', 'color=red:s=96x54', '-frames:v', '1', '-threads', '1', join(stickers, 'red.png')]);
    writeFileSync(project, JSON.stringify(importProject({
      media: 'source.mp4', waveform: generateWaveformPayload(1600), sticker_root: stickers,
      preview: { sticker: { x: .36, y: .62, width: .27, height: .30 } },
      segments: [{ id: 'a', start: 134, end: 1167, text: 'Caption',
        sticker: { name: 'red', filename: 'red.png', rel: 'red.png', start: 134, end: 1167 } }],
    }).project));
    server = await startServer(project, source, await findFreePort(), { entrypoint: 'server-editor/serve.py' });
    await disableOnboarding(page);
    await page.addInitScript(() => {
      localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({
        autoSaveProject: false, stickerOverlayEnabled: true, safeAreaGuidesEnabled: true,
      }));
      window.showSaveFilePicker = async () => {
        const chunks = [];
        return { name: 'layer-order-burn.mp4', createWritable: async () => ({
          write: async chunk => chunks.push(chunk),
          close: async () => { window.savedBurn = URL.createObjectURL(new Blob(chunks)); },
        }) };
      };
    });
    await page.goto(server.url);
    expect(await page.evaluate(() => typeof window.MaweBoot)).toBe('undefined');
    const player = page.locator('#player');
    await expect.poll(() => player.evaluate(video => video.videoWidth)).toBe(width);
    await player.evaluate(video => new Promise(resolve => {
      video.addEventListener('seeked', resolve, { once: true });
      video.currentTime = 16 * 1001 / 30000;
    }));
    const stage = page.locator('.player-stage');
    const canvas = page.locator('#html-subtitle-layer');
    const sticker = page.locator('#sticker-overlay-layer');
    const legacy = page.locator('#overlay');
    const guide = page.locator('#safe-area-guides .safe-area-inner');
    await expect(sticker.locator('img')).toBeVisible();
    await expect(guide).toBeVisible();
    await expect(legacy).toBeVisible();
    const oldStickerStack = await sticker.evaluate(el => getComputedStyle(el).zIndex);

    const style = page.locator('#html-subtitle-style');
    const mode = style.locator('#html-subtitle-enabled');
    const setStyle = async (key, value) => {
      const input = style.locator(`[data-html-style="${key}"]`);
      await input.fill(value);
      await input.press('Tab');
    };
    await openSettingsPage(page, 'subtitle-style');
    await mode.check();
    await style.locator('select[name=preset]').selectOption('1');
    await setStyle('y', '95');
    await setStyle('opacity', '100');
    await setStyle('background', '#0000ff');
    await page.locator('#project-settings-close').click();
    await expect(canvas).toBeVisible();
    await expect(legacy).toBeHidden();

    // Compare the actual composite screenshot with the decoded FFmpeg frame.
    // Use flat interiors of both layers and avoid the text and YUV edges.
    const overlap = [140, 158], stickerOnly = [140, 130], cardOnly = [84, 158];
    const rgba = (file, frame = 0) => ffmpeg(['-i', file, '-vf', `select=eq(n\\,${frame})`,
      '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
    const readPixel = (pixels, stride, x, y) => {
      const start = (Math.floor(y) * stride + Math.floor(x)) * 4;
      return [...pixels.subarray(start, start + 4)];
    };
    const takePreview = async name => {
      const path = info.outputPath(`${name}.png`);
      await stage.screenshot({ path, scale: 'css' });
      const frame = probe(path).streams[0];
      const bounds = await stage.boundingBox();
      const video = await canvas.boundingBox();
      const pixels = rgba(path);
      return {
        source: ([x, y]) => readPixel(pixels, frame.width, video.x - bounds.x + x * video.width / width,
          video.y - bounds.y + y * video.height / height),
        screen: (x, y) => readPixel(pixels, frame.width, x - bounds.x, y - bounds.y),
      };
    };
    const opaque = await takePreview('opaque-overlap');
    expect.soft(opaque.source(overlap)).toEqual([0, 0, 255, 255]);
    expect(opaque.source(cardOnly)).toEqual([0, 0, 255, 255]);
    expect(opaque.source(stickerOnly)[0]).toBeGreaterThan(240);
    const guideRect = await guide.boundingBox();
    const guideY = guideRect.y + guideRect.height - 1;
    const border = x => [-1, 0, 1].map(dy => opaque.screen(x, guideY + dy));
    expect(border(guideRect.x + guideRect.width * .92).some(rgb => rgb.slice(0, 3).every(channel => channel > 160))).toBe(true);
    expect(border(guideRect.x + guideRect.width * .19).every(rgb => rgb[0] < 20 && rgb[2] > 240)).toBe(true);

    // The canvas must not intercept sticker geometry editing. A real handle
    // inside the opaque card is both painted above it and pointer-reachable.
    await sticker.click();
    const handle = sticker.locator('[data-handle=s]');
    await expect(handle).toBeVisible();
    const hit = await handle.evaluate(el => {
      const { x, y, width, height } = el.getBoundingClientRect();
      const point = { x: x + width / 2, y: y + height / 2 };
      return { ...point, reached: document.elementFromPoint(point.x, point.y) === el };
    });
    expect(hit.reached).toBe(true);
    const editing = await takePreview('sticker-handle-over-card');
    expect.soft(opaque.screen(hit.x, hit.y)).toEqual([0, 0, 255, 255]);
    expect.soft(editing.screen(hit.x, hit.y)).not.toEqual([0, 0, 255, 255]);
    await sticker.press('Escape');
    await openSettingsPage(page, 'subtitle-style');
    await mode.uncheck();
    await page.locator('#project-settings-close').click();
    await expect(canvas).toBeHidden();
    await expect(legacy).toBeVisible();
    expect(await sticker.evaluate(el => getComputedStyle(el).zIndex)).toBe(oldStickerStack);
    await legacy.focus();
    await expect(legacy.locator('[data-handle=s]')).toBeVisible();
    await page.screenshot({ path: info.outputPath('legacy-editing.png') });

    await openSettingsPage(page, 'subtitle-style');
    await mode.check();
    await setStyle('opacity', '50');
    const download = page.waitForEvent('download');
    await style.locator('[data-export-png]').click();
    const png = info.outputPath('subtitle-only.png');
    await (await download).saveAs(png);
    const subtitle = rgba(png);
    expect(readPixel(subtitle, width, ...overlap)).toEqual([0, 0, 255, 128]);
    expect(readPixel(subtitle, width, ...stickerOnly)).toEqual([0, 0, 0, 0]);
    await page.locator('#project-settings-close').click();
    const translucent = await takePreview('translucent-overlap');
    await page.locator('#burn-video-export-btn').click();
    await page.locator('#burn-video-encoding button[type=submit]').click();
    await expect(page.locator('.hint-burn-actions')).toBeVisible({ timeout: 90000 });
    writeFileSync(output, Buffer.from(await page.evaluate(async () =>
      Array.from(new Uint8Array(await (await fetch(window.savedBurn)).arrayBuffer())))));
    const burned = rgba(output, 16);
    const samples = [overlap, stickerOnly, cardOnly].map(point => ({
      point, preview: translucent.source(point), burn: readPixel(burned, width, ...point),
    }));
    for (const { point, preview, burn } of samples) {
      expect.soft(Math.max(...preview.slice(0, 3).map((channel, index) => Math.abs(channel - burn[index]))),
        `preview ${preview} vs burned ${burn} at ${point}`).toBeLessThan(16);
    }
    const [red, , blue] = readPixel(burned, width, ...overlap);
    expect(red).toBeGreaterThan(100);
    expect(blue).toBeGreaterThan(100);
    const frameTimes = file => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', file], { timeout: 30000 }))
      .frames.map(frame => frame.best_effort_timestamp_time);
    const inputTimes = frameTimes(source);
    const outputTimes = frameTimes(output);
    expect(inputTimes).toHaveLength(48);
    expect(outputTimes).toEqual(inputTimes);
    expect(probe(output).streams.filter(stream => stream.codec_type === 'audio').map(stream => stream.tags.language))
      .toEqual(['zho', 'eng']);
    writeFileSync(info.outputPath('layer-order-evidence.json'), JSON.stringify({
      opaqueOverlap: opaque.source(overlap), handleOnCard: editing.screen(hit.x, hit.y),
      samples, inputTimes, outputTimes,
    }, null, 2));
  } finally {
    await server?.stop();
    cleanupTempDir(dir);
  }
});

test('paused media replacement repaints HTML subtitles and moves only their active media observer', async ({ page }, info) => {
  const dir = makeTempDir('html-subtitle-media');
  let server;
  try {
    const [source, replacement, disabledReplacement] = [
      ['red', '320x180'], ['blue', '240x90'], ['green', '160x90'],
    ].map(([color, size]) => {
      const file = join(dir, `${color}.mp4`);
      ffmpeg(['-f', 'lavfi', '-i', `color=${color}:s=${size}:r=25:d=1`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
      return file;
    });
    const project = join(dir, 'source.mosp');
    writeFileSync(project, JSON.stringify(importProject({
      media: 'red.mp4', waveform: generateWaveformPayload(1000),
      segments: [{ id: 'a', start: 0, end: 300, text: 'Opening caption' }],
    }).project));
    await page.addInitScript(() => {
      const NativeObserver = window.ResizeObserver;
      window.videoObservations = new Map();
      window.ResizeObserver = class extends NativeObserver {
        observe(target, options) {
          if (target instanceof HTMLVideoElement) {
            const targets = videoObservations.get(this) || new Set();
            targets.add(target);
            videoObservations.set(this, targets);
          }
          return super.observe(target, options);
        }
        unobserve(target) {
          videoObservations.get(this)?.delete(target);
          return super.unobserve(target);
        }
        disconnect() {
          videoObservations.get(this)?.clear();
          return super.disconnect();
        }
      };
    });
    server = await startServer(project, source, await findFreePort());
    await disableOnboarding(page);
    await page.goto(server.url);
    await page.waitForFunction(() => document.getElementById('player')?.readyState >= 2);
    const read = () => page.evaluate(() => {
      const player = document.getElementById('player');
      const layer = document.getElementById('html-subtitle-layer');
      const videoPixel = document.createElement('canvas').getContext('2d');
      videoPixel.drawImage(player, 0, 0, 1, 1);
      const observing = video => [...videoObservations.values()]
        .flatMap((targets, index) => targets.has(video) ? [index] : []);
      return {
        size: [player.videoWidth, player.videoHeight], canvas: [layer.width, layer.height],
        paused: player.paused, time: player.currentTime, hidden: layer.hidden,
        sameAsOriginal: player === window.originalVideo, originalConnected: window.originalVideo.isConnected,
        watchers: observing(player), originalWatchers: observing(window.originalVideo),
        red: videoPixel.getImageData(0, 0, 1, 1).data[0],
        blue: videoPixel.getImageData(0, 0, 1, 1).data[2],
        alpha: layer.getContext('2d').getImageData(Math.round(layer.width * .32), Math.round(layer.height * .89), 1, 1).data[3],
      };
    });
    const load = (name, bytes) => page.evaluate(({ name, bytes }) =>
      MaweMediaLoad.loadMediaFile(new File([new Uint8Array(bytes)], name, { type: 'video/mp4' })),
    { name, bytes: [...bytes] });
    await page.evaluate(() => { window.originalVideo = document.getElementById('player'); });
    const initial = await read();
    await openSettingsPage(page, 'subtitle-style');
    const mode = page.locator('#html-subtitle-enabled');
    await mode.check();
    await page.locator('#project-settings-close').click();
    await expect.poll(read).toMatchObject({ size: [320, 180], canvas: [320, 180], paused: true, hidden: false });
    expect((await read()).alpha).toBeGreaterThan(100);
    const htmlObservers = (await read()).watchers.filter(id => !initial.watchers.includes(id));
    expect(htmlObservers).toHaveLength(1);

    // Leave the old video paused outside the cue. A successful replacement
    // starts at zero, where the new layer must already contain the caption.
    await page.locator('#player').evaluate(video => new Promise(resolve => {
      video.addEventListener('seeked', resolve, { once: true });
      video.currentTime = .5;
    }));
    await expect.poll(read).toMatchObject({ paused: true, time: .5, alpha: 0 });
    const beforeFailure = await read();
    expect(beforeFailure.red).toBeGreaterThan(200);
    expect(await load('invalid.mp4', Buffer.from('not a video'))).toBe(false);
    expect(await read()).toEqual(beforeFailure);

    expect(await load('blue.mp4', readFileSync(replacement))).toBe(true);
    await page.waitForFunction(() => document.getElementById('player')?.readyState >= 2);
    await expect.poll(read).toMatchObject({
      size: [240, 90], canvas: [240, 90], hidden: false, paused: true, time: 0,
      sameAsOriginal: false, originalConnected: false, originalWatchers: [],
    });
    const changed = await read();
    expect(changed.watchers.filter(id => !initial.watchers.includes(id))).toEqual(htmlObservers);
    expect(changed.blue).toBeGreaterThan(200);
    expect(changed.red).toBeLessThan(20);
    expect(changed.alpha).toBeGreaterThan(100);
    await page.locator('.player-stage').screenshot({ path: info.outputPath('paused-html-replacement.png') });

    await openSettingsPage(page, 'subtitle-style');
    await mode.uncheck();
    await expect.poll(read).toMatchObject({ hidden: true, watchers: initial.watchers });
    expect(await load('green.mp4', readFileSync(disabledReplacement))).toBe(true);
    await page.waitForFunction(() => document.getElementById('player')?.readyState >= 2);
    expect(await read()).toMatchObject({ size: [160, 90], hidden: true, paused: true, time: 0, watchers: initial.watchers });
  } finally {
    await server?.stop();
    cleanupTempDir(dir);
  }
});

test('real HTML subtitle burn reuses transparent layers and retains source frame clock and both audio streams', async ({ page }, info) => {
  test.setTimeout(120000);
  const dir = makeTempDir('html-subtitle');
  let server;
  const source = join(dir, 'source.mp4');
  const project = join(dir, 'source.mosp');
  const background = join(dir, 'design.png');
  const output = info.outputPath('html-burn.mp4');
  mkdirSync(dirname(output), { recursive: true });
  try {
    ffmpeg(['-y', '-f', 'lavfi', '-i', `color=black:s=${width}x${height}:r=30000/1001:d=1.6`,
      '-f', 'lavfi', '-i', 'sine=frequency=330:duration=1.6', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.6',
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-metadata:s:a:0', 'language=zho',
      '-metadata:s:a:1', 'language=eng', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source]);
    ffmpeg(['-y', '-f', 'lavfi', '-i', 'color=red:s=96x54', '-frames:v', '1', '-threads', '1', background]);
    writeFileSync(project, JSON.stringify(importProject({
      media: 'source.mp4', waveform: generateWaveformPayload(1600),
      segments: [
        { id: 'a', start: 0, end: 700, text: '删头<b>中文字幕</b>', items: [
          { start: 0, end: 120, text: '删头' }, { start: 134, end: 700, text: '<b>中文字幕</b>' },
        ] },
        { id: 'b', start: 1000, end: 1250, text: '<b>中文字幕</b>删尾', items: [
          { start: 1000, end: 1167, text: '<b>中文字幕</b>' }, { start: 1170, end: 1250, text: '删尾' },
        ] },
      ],
      overlay_track: { enabled: true, segments: [{ id: 'c', start: 480, end: 780, text: 'Second line' }] },
      gap_remove: { detector: 'audio_gate', provenance: { sources: { ai_cleanup: [
        { start: 0, end: 120, cleanup_scope: { segment_id: 'a', item_start: 0, item_end: 1, text: '删头' } },
        { start: 1170, end: 1250, cleanup_scope: { segment_id: 'b', item_start: 1, item_end: 2, text: '删尾' } },
      ] } } },
    }).project));
    server = await startServer(project, source, await findFreePort());
    await disableOnboarding(page);
    await page.addInitScript(() => {
      window.showSaveFilePicker = async () => {
        const chunks = [];
        return { name: 'html-burn.mp4', createWritable: async () => ({
          write: async chunk => chunks.push(chunk),
          close: async () => { window.savedBurn = URL.createObjectURL(new Blob(chunks)); },
        }) };
      };
    });
    await page.goto(server.url);
    await page.waitForFunction(() => window.MaweCoreState?.player?.videoWidth === 320);
    const openSettings = () => page.evaluate(() => MaweSettingsPanels.openEditorSettingsAtTab('editor-settings-tab-subtitle-style'));
    await openSettings();
    const style = page.locator('#html-subtitle-style');
    const htmlMode = style.locator('#html-subtitle-enabled');
    const assMode = page.locator('#ass-mode-toggle');
    await expect(style).toBeVisible();
    await expect(htmlMode).not.toBeChecked();
    await expect(style.locator('select[name=preset]')).toBeDisabled();
    await assMode.check();
    await htmlMode.check();
    await expect(assMode).not.toBeChecked();
    await assMode.check();
    await expect(htmlMode).not.toBeChecked();
    await htmlMode.check();
    await expect(style.locator('select[name=preset]')).toBeEnabled();
    await style.locator('select[name=preset]').selectOption('1');
    await style.locator('[data-html-style=opacity]').fill('50');
    await style.locator('[data-html-style=opacity]').press('Tab');
    await style.locator('input[type=file]').setInputFiles(background);
    await expect(style.locator('output')).toHaveText('design.png');
    await expect.poll(() => style.locator('fieldset').evaluate(fieldset =>
      fieldset.getBoundingClientRect().top - fieldset.previousElementSibling.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
    await style.screenshot({ path: info.outputPath('html-style.png') });
    await page.evaluate(async () => { await MaweProjectSave.saveCurrentProject(); });
    expect(JSON.parse(readFileSync(project, 'utf8')).preview.html_style.imageData).toMatch(/^data:image\/png;base64,/);
    await page.reload();
    await page.waitForFunction(() => window.MaweCoreState?.player?.videoWidth === 320);
    await openSettings();
    await expect(style.locator('#html-subtitle-enabled')).toBeChecked();
    await expect(style.locator('output')).toHaveText('design.png');
    // Compare both preview and current PNG at the half-open cleanup boundaries.
    // Check the start last so the screenshot and PNG below match burned frame 5.
    const sample = 151 * width + 140;
    const pngPixels = png => ffmpeg(['-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { input: png });
    for (const [time, visible] of [[133, false], [1166, true], [1167, false], [134, true]]) {
      await page.evaluate(time => MawePlaybackLoop.refreshSubtitlePreview(time), time);
      const alpha = await page.locator('#html-subtitle-layer').evaluate(canvas =>
        canvas.getContext('2d').getImageData(140, 151, 1, 1).data[3]);
      expect.soft(alpha > 0, `preview at ${time} ms`).toBe(visible);
      const download = page.waitForEvent('download');
      await style.locator('[data-export-png]').click();
      const pngPath = info.outputPath(time === 134 ? 'html-layer.png' : `html-layer-${time}.png`);
      await (await download).saveAs(pngPath);
      const pixels = pngPixels(readFileSync(pngPath));
      expect.soft(pixels[sample * 4 + 3] > 0, `PNG at ${time} ms`).toBe(visible);
    }
    await page.locator('#project-settings-close').click();
    await page.locator('.player-stage').screenshot({ path: info.outputPath('html-preview.png') });

    const start = async () => {
      await page.locator('#burn-video-export-btn').click();
      await page.locator('#burn-video-encoding button[type=submit]').click();
    };
    let entered = false;
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    await page.route(frameRoute, async route => {
      entered = true;
      await hold;
      await route.abort().catch(() => {});
    });
    await start();
    await expect.poll(() => entered, { timeout: 10000 }).toBe(true);
    await page.locator('#burn-video-job-stop').click();
    await expect(page.locator('#burn-video-job-stop')).toHaveCount(0);
    release();
    await page.unroute(frameRoute);
    const admissions = [];
    const uploads = [];
    await page.route(jobs, async route => {
      admissions.push(route.request().postDataJSON());
      await route.continue();
    });
    await page.route(frameRoute, async route => {
      uploads.push(route.request().postDataBuffer());
      await route.continue();
    });
    await start();
    await expect(page.locator('.hint-burn-actions')).toBeVisible({ timeout: 90000 });
    expect(admissions).toHaveLength(1);
    expect(admissions[0].htmlFrames.states).toEqual([[0, 0], [134, 1], [480, 2], [700, 3], [780, 0], [1000, 1], [1167, 0]]);
    expect(uploads).toHaveLength(4);
    writeFileSync(output, Buffer.from(await page.evaluate(async () => {
      const response = await fetch(window.savedBurn);
      return Array.from(new Uint8Array(await response.arrayBuffer()));
    })));
    const input = probe(source);
    const burned = probe(output);
    expect(burned.streams[0].avg_frame_rate).toBe('30000/1001');
    expect(burned.streams[0].nb_frames).toBe(input.streams[0].nb_frames);
    expect(burned.streams.filter(stream => stream.codec_type === 'audio').map(stream => stream.tags.language)).toEqual(['zho', 'eng']);
    expect(Math.abs(Number(burned.format.duration) - Number(input.format.duration))).toBeLessThan(.034);
    for (const frame of [4, 24, 35, 38, 47]) expect(frameDifference(source, output, frame)).toBe(0);
    for (const frame of [5, 16, 22, 31, 34]) expect(frameDifference(source, output, frame)).toBeGreaterThan(500);

    const png = readFileSync(info.outputPath('html-layer.png'));
    const overlay = pngPixels(png);
    const frame = ffmpeg(['-i', output, '-vf', 'select=eq(n\\,5)', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    // Sample the flat portion of the card away from text, rounded corners
    // and YUV420 chroma transitions.
    expect(overlay[sample * 4 + 3]).toBeCloseTo(128, -1);
    expect(Math.abs(frame[sample * 3] - overlay[sample * 4] * overlay[sample * 4 + 3] / 255)).toBeLessThan(16);
    ffmpeg(['-i', output, '-vf', 'select=eq(n\\,5)', '-frames:v', '1', '-threads', '1', info.outputPath('burned-frame.png')]);
    writeFileSync(info.outputPath('ffprobe.json'), JSON.stringify({ input, burned }, null, 2));
    copyFileSync(source, info.outputPath('source.mp4'));
    copyFileSync(background, info.outputPath('design.png'));
    const saved = JSON.parse(readFileSync(project, 'utf8'));
    saved.media = 'source.mp4';
    writeFileSync(info.outputPath('source.mosp'), JSON.stringify(saved, null, 2));

    delete saved.preview.html_style.imageData;
    await page.evaluate(async damaged => {
      await MaweMultiImport.openProjectFile(new File([JSON.stringify(damaged)], 'missing-image.mosp', {
        type: 'application/json',
      }), { suppressMediaPrompt: true });
    }, saved);
    await openSettings();
    await expect(style.locator('output')).toContainText('背景图缺失或损坏');
    await style.locator('input[type=file]').setInputFiles(background);
    await expect(style.locator('output')).toHaveText('design.png');
  } finally {
    await server?.stop();
    cleanupTempDir(dir);
  }
});

test('HTML image import cannot apply a late asset to the next project', async ({ page }) => {
  const directory = makeTempDir('html-switch');
  const path = join(directory, 'first.mosp');
  let server;
  try {
    writeFileSync(path, JSON.stringify(importProject({
      media: '', segments: [{ start: 0, end: 1000, text: 'First' }],
    }).project));
    server = await startServer(path, null, await findFreePort());
    await disableOnboarding(page);
    await page.goto(server.url);
    await openSettingsPage(page, 'subtitle-style');
    await page.locator('#html-subtitle-enabled').check();
    const png = await page.evaluate(() => {
      const decode = window.createImageBitmap.bind(window);
      const wait = new Promise(resolve => { window.resumeDecode = resolve; });
      window.createImageBitmap = async file => { await wait; return decode(file); };
      return document.createElement('canvas').toDataURL().split(',')[1];
    });
    const picker = page.locator('#html-subtitle-style input[type=file]');
    await picker.setInputFiles({ name: 'first.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await expect(picker).toBeDisabled();
    await page.evaluate(() => {
      const next = structuredClone(MaweBoot.DATA);
      MaweProjectLoad.applyCanonicalProject(next, 'second.mosp');
      window.resumeDecode();
    });
    await expect(picker).toBeEnabled();
    const style = await page.evaluate(() => MaweBoot.DATA.preview.html_style);
    expect(style.enabled).toBe(true);
    expect(style.imageData || '').toBe('');
  } finally { await server?.stop(); cleanupTempDir(directory); }
});
