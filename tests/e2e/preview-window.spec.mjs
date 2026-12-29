import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload, importProject, makeTempDir, startServer,
} from './helpers.mjs';

test('detached preview shares the video, subtitles and playhead, then restores its layout', async ({ page }, testInfo) => {
  const dir = makeTempDir('preview-window');
  let server;
  try {
    const media = join(dir, 'two-colors.webm');
    execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-nostdin', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x180:d=2:r=24',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:d=2:r=24',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-c:v', 'libvpx', media], { timeout: 15000 });
    const project = join(dir, 'two-colors.mosp');
    writeFileSync(project, JSON.stringify(importProject({
      media: '', waveform: generateWaveformPayload(4000),
      segments: [{ id: 'a', text: 'RED', start: 0, end: 1900 }, { id: 'b', text: 'BLUE', start: 2000, end: 3950 }],
    }).project));
    server = await startServer(project, media, await findFreePort());
    await disableOnboarding(page, { skipNewFeatures: true });
    await page.addInitScript(() => {
      window.pywebview = { api: { configure_video_preview: async bounds => {
        window.lastPreviewRequest = bounds;
        return true;
      } } };
    });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(server.url + '?maw-webview=1');
    await page.evaluate(() => window.MAWE_I18N.applyLanguage('zh'));
    const layout = () => page.evaluate(() => MaweCoreState.waveformEditor.getLayoutData());
    const handle = page.locator('.player-wrap .dock-handle');
    const button = handle.locator('.preview-window-detach');
    await expect(button).toBeHidden();
    await page.locator('#layout-edit-toggle').click();
    await expect(button).toBeVisible();
    const original = await layout();
    await expect(page.locator('#player')).toHaveJSProperty('tagName', 'VIDEO');
    await page.screenshot({ path: testInfo.outputPath('dock.png') });
    expect(await handle.evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el.firstChild);
      return el.lastElementChild.getBoundingClientRect().left - range.getBoundingClientRect().right;
    })).toBeGreaterThanOrEqual(8);
    const popup = page.waitForEvent('popup');
    await button.click();
    const child = await popup;
    await child.setViewportSize({ width: 920, height: 590 });
    const frame = child.locator('.preview-window-frame');
    await expect(frame).toBeVisible();
    await expect(page.locator('[data-layout-module="player"]')).toHaveCount(0);
    await expect(child.locator('audio,video')).toHaveCount(0);
    const pin = child.locator('[aria-pressed]');
    await pin.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(() => dispatchEvent(new CustomEvent('mawe-video-preview-state', {
      detail: { x: -1500, y: 50, width: 920, height: 590, maximized: false, alwaysOnTop: true },
    })));
    const saved = await layout();
    expect(saved.previewWindow).toMatchObject({ detached: true, x: -1500, y: 50, width: 920, height: 590, alwaysOnTop: true });
    const seek = time => page.locator('#media-seek').evaluate((slider, value) => {
      slider.value = String(value);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }, time);
    const pixel = channel => frame.evaluate((canvas, index) => canvas.getContext('2d').getImageData(80, 80, 1, 1).data[index], channel);
    await seek(0.5);
    await expect.poll(() => pixel(0)).toBeGreaterThan(220);
    await expect(child.locator('#overlay-main-text')).toHaveText('RED');
    await child.locator('#media-play-toggle').click();
    await expect.poll(() => page.locator('#player').evaluate(video => video.currentTime)).toBeGreaterThan(0.8);
    await child.locator('#media-play-toggle').click();
    await expect(page.locator('#player')).toHaveJSProperty('paused', true);
    // Drag the waveform while the video and subtitles are on the other page.
    const row = page.locator('.waveform-row').first();
    const { x, y, scale } = await row.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return { x: rect.left + element.clientLeft, y: rect.top + rect.height * .45,
        scale: element.clientWidth * 1000 / (element.dataset.endMs - element.dataset.startMs) };
    });
    await page.mouse.move(x + scale, y);
    await page.mouse.down();
    await page.mouse.move(x + scale * 2.5, y, { steps: 12 });
    await page.mouse.up();
    await expect.poll(() => page.locator('#player').evaluate(video => Math.abs(video.currentTime - 2.5))).toBeLessThan(.06);
    await expect.poll(() => pixel(2)).toBeGreaterThan(220);
    await expect(child.locator('#overlay-main-text')).toHaveText('BLUE');
    await expect(child.locator('#overlay-main-text')).toBeVisible();
    await child.screenshot({ path: testInfo.outputPath('preview.png') });
    await page.screenshot({ path: testInfo.outputPath('detached.png') });
    expect(await child.locator('.media-controls').evaluate(el => {
      const boxes = Array.from(el.children, item => item.getBoundingClientRect());
      return Math.min(...boxes.slice(1).map((box, i) => box.left - boxes[i].right));
    })).toBeGreaterThanOrEqual(8);
    // Canvas-only repaints do not trigger a DOM mutation. Compare their
    // actual pixels after two seeks with the same dimensions.
    await page.locator('#ass-mode-quick-toggle').click();
    const bitmap = host => host.locator('.ass-preview-canvas').evaluate(canvas => canvas.toDataURL());
    await expect(child.locator('.ass-preview-canvas')).toBeVisible();
    const blue = await bitmap(page);
    await expect.poll(async () => (await bitmap(child)) === blue).toBe(true);
    await seek(.5);
    await expect.poll(async () => {
      const red = await bitmap(page);
      return red !== blue && red === await bitmap(child);
    }).toBe(true);
    await child.getByRole('button', { name: '↙ 放回' }).click();
    await expect(button).toBeVisible();
    expect((await layout()).tree).toEqual(original.tree);
    expect((await layout()).previewWindow.detached).toBe(false);
    const reopened = page.waitForEvent('popup');
    await page.evaluate(value => MaweCoreState.waveformEditor.setLayoutData(value), saved);
    const restored = await reopened;
    await expect(restored.locator('.preview-window-frame')).toBeVisible();
    expect(await page.evaluate(() => window.lastPreviewRequest)).toMatchObject({ x: -1500, width: 920, alwaysOnTop: true });
    await restored.close();
    await expect(page.locator('.preview-window-source')).toHaveCount(0);
    await page.locator('#layout-edit-toggle').click();
    await expect(button).toBeVisible();
    const dragged = page.waitForEvent('popup');
    await handle.evaluate(node => {
      const dataTransfer = new DataTransfer();
      node.dispatchEvent(new DragEvent('dragstart', { dataTransfer }));
      node.dispatchEvent(new DragEvent('dragend', { dataTransfer, clientX: -25, clientY: 25 }));
    });
    await (await dragged).close();
    await expect(button).toBeEnabled();
    expect(await page.evaluate(() => window.lastPreviewRequest.atCursor)).toBe(true);
    await page.evaluate(() => { window.pywebview.api.configure_video_preview = async () => false; });
    await button.click();
    await expect(button).toBeEnabled();
    await expect(page.locator('[data-layout-module="player"]')).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await server?.stop();
    cleanupTempDir(dir);
  }
});
