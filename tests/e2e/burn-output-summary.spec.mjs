import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { makeTempDir, cleanupTempDir, generateWaveformPayload, startServer, findFreePort, disableOnboarding } from './helpers.mjs';

test('burn summary describes the selected subtitle route, audio, gaps and suggested output before picking a file', async ({ page }, testInfo) => {
  const dir = makeTempDir('burn-summary');
  const project = join(dir, 'demo.mosp'), source = join(dir, 'source.mp4');
  const cue = (id, text) => ({ id, text, start: 0, end: 400 });
  let server;
  try {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=green:s=320x180:r=25:d=1',
      '-f', 'lavfi', '-i', 'sine=f=330:d=1', '-f', 'lavfi', '-i', 'sine=f=440:d=1',
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', source],
    { timeout: 30000, stdio: 'pipe' });
    fs.writeFileSync(project, JSON.stringify({ media: source, waveform: generateWaveformPayload(1000),
      segments: [cue('main', 'MAIN')], overlay_track: { enabled: true, segments: [cue('overlay', 'OVERLAY')] },
      multi_subtitle: { schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both', bindings: [],
        tracks: [{ id: 'sub', name: 'English', role: 'extension', segments: [cue('secondary', 'SECONDARY')] }] },
    }));
    server = await startServer(project, source, await findFreePort());
    await disableOnboarding(page);
    // These tests cover media/export, not the separate startup tour.
    await page.route('**/api/new-features', route => route.fulfill({ json: { enabled: false, seen: [], recent: '' } }));
    await page.addInitScript(() => {
      window.__pickNames = [];
      window.showSaveFilePicker = async ({ suggestedName }) => {
        window.__pickNames.push(suggestedName);
        let chunks = [];
        return { name: 'out.mp4', createWritable: async () => ({
          write: async data => chunks.push(data),
          close: async () => { window.__burnedBytes = Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer())); },
          abort: async () => { chunks = []; },
        }) };
      };
    });
    await page.goto(server.url);
    const button = page.locator('#burn-video-export-btn');
    await expect(button).toBeVisible();
    const mode = page.locator('#ass-mode-quick-toggle');
    if (await mode.getAttribute('aria-pressed') !== 'true') await mode.click();
    await button.click();
    const dialog = page.locator('#burn-video-encoding');
    const summary = dialog.locator('.burn-video-summary');
    await expect(summary).toContainText('ASS · 主字幕 + 副字幕 + 叠加字幕');
    await expect(summary).toContainText('保留源视频的所有音轨');
    await expect(summary).toContainText('保留完整时间线');
    await expect(summary).toContainText('下一步选择文件夹和文件名');
    expect(await page.evaluate(() => window.__pickNames)).toEqual([]);
    const layout = await dialog.evaluate(el => {
      const r = sel => el.querySelector(sel).getBoundingClientRect();
      return [r('dl').top - r('h3').bottom, r('.burn-video-encoding-fields').top - r('dl').bottom];
    });
    expect(Math.min(...layout)).toBeGreaterThanOrEqual(8);
    const rowGap = await summary.evaluate(el => Number.parseFloat(getComputedStyle(el).rowGap));
    expect(rowGap).toBeGreaterThanOrEqual(8);
    console.log(`Burn summary spacing: above=${layout[0]}px, below=${layout[1]}px, row=${rowGap}px`);
    await dialog.screenshot({ path: testInfo.outputPath('burn-summary.png') });
    await dialog.locator('[data-cancel]').click();
    await mode.click();
    await page.evaluate(() => MaweGapRemoveUi.setGapRemoveData({ detector: 'audio_gate',
      gaps: [{ start: 600, end: 800, removed: true }] }));
    await page.locator('#gap-export-checkbox').check();
    await button.click();
    await expect(summary).toContainText('SRT · 主字幕 + 叠加字幕');
    await expect(summary).toContainText('启用 ASS 才会烧录副字幕');
    await expect(summary).toContainText('移除已标记的空隙');
    const filename = await summary.locator('dt').filter({ hasText: '建议文件名' }).locator('xpath=following-sibling::dd[1]').textContent();
    expect(filename).toMatch(/去空隙.*\.mp4$/);
    const jobsUrl = await page.evaluate(() => new URL(MaweBoot.SERVER_CONFIG.burnVideoJobsUrl, location.href).href);
    const payload = page.waitForRequest(req => req.method() === 'POST' && req.url() === jobsUrl);
    await dialog.locator('[type=submit]').click();
    const request = (await payload).postDataJSON();
    expect(request.intervals).toHaveLength(2);
    expect(request.srt).toContain('MAIN');
    expect(request.srt).toContain('OVERLAY');
    expect(request.srt).not.toContain('SECONDARY');
    expect(await page.evaluate(() => window.__pickNames)).toEqual([filename]);
    await page.waitForFunction(() => window.__burnedBytes?.length);
    const output = join(dir, 'burned.mp4');
    fs.writeFileSync(output, Buffer.from(await page.evaluate(() => window.__burnedBytes)));
    const streams = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type',
      '-of', 'json', output], { encoding: 'utf8', timeout: 10000 })).streams;
    expect(streams).toHaveLength(2);
  } finally { await server?.stop(); cleanupTempDir(dir); }
});
