import { execFileSync } from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from '@playwright/test';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload, importProject, makeTempDir, startServer } from './helpers.mjs';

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
      segments: [{ id: 'a', start: 134, end: 700, text: '<b>中文字幕</b>' },
        { id: 'b', start: 1000, end: 1167, text: '<b>中文字幕</b>' }],
      overlay_track: { enabled: true, segments: [{ id: 'c', start: 480, end: 780, text: 'Second line' }] },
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
    await style.locator('#html-subtitle-enabled').check();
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
    await page.evaluate(() => {
      MaweCoreState.player.currentTime = .2;
      MawePlaybackLoop.refreshSubtitlePreview(200);
    });
    await expect.poll(() => page.locator('#html-subtitle-layer').evaluate(canvas => (
      canvas.getContext('2d').getImageData(80, 151, 1, 1).data[3]
    ))).toBeGreaterThan(100);
    const download = page.waitForEvent('download');
    await style.locator('[data-export-png]').click();
    await (await download).saveAs(info.outputPath('html-layer.png'));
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
    for (const frame of [4, 24, 38, 47]) expect(frameDifference(source, output, frame)).toBe(0);
    for (const frame of [5, 16, 22, 31]) expect(frameDifference(source, output, frame)).toBeGreaterThan(500);

    const png = readFileSync(info.outputPath('html-layer.png'));
    const overlay = ffmpeg(['-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { input: png });
    const frame = ffmpeg(['-i', output, '-vf', 'select=eq(n\\,5)', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']);
    // Sample the flat portion of the card away from text, rounded corners
    // and YUV420 chroma transitions.
    const sample = 151 * width + 140;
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
