import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer } from './helpers.mjs';

test('VBR import writes one M4A and saves its reference, CBR and failed imports leave the source alone', async ({ page }) => {
  const dir = makeTempDir('mp3-seek');
  const server = await startBlankServer(await findFreePort(), dir);
  try {
    const encode = (name, options) => {
      const path = join(dir, name);
      execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=600:duration=2',
        '-c:a', 'libmp3lame', ...options, path], { timeout: 15000, windowsHide: true });
      return path;
    };
    const cbr = encode('constant.mp3', ['-b:a', '192k']);
    const vbr = encode('variable.mp3', ['-q:a', '2']);
    const original = readFileSync(vbr);
    await disableOnboarding(page);
    await page.goto(server.url);
    // Real browser filesystem, with the OS folder chooser replaced by the isolated test origin.
    await page.evaluate(async () => {
      const dir = await navigator.storage.getDirectory();
      window.showDirectoryPicker = async () => dir;
      MaweServerSave.projectFileHandle = await dir.getFileHandle('sample.mosp', { create: true });
      MaweServerSave.projectCheckpointed = true;
    });
    const select = async file => {
      const picker = page.waitForEvent('filechooser');
      await page.locator('#load-media').evaluate(button => button.click());
      await (await picker).setFiles(file);
    };
    const saved = () => page.evaluate(async () => {
      const json = await (await MaweServerSave.projectFileHandle.getFile()).text();
      return json && JSON.parse(json).media;
    });
    let encodes = 0;
    page.on('request', r => { if (r.url().endsWith('/api/media/mp3-m4a')) encodes++; });
    await select(cbr);
    await expect.poll(saved).toBe('constant.mp3');
    expect(encodes).toBe(0);
    const dialog = page.locator('#mp3-m4a-dialog');
    await select(vbr);
    await dialog.locator('.cancel').click();
    await expect(dialog).not.toBeVisible();
    expect(await saved()).toBe('constant.mp3');
    await page.route('**/api/media/mp3-m4a', route => route.fulfill({ status: 400, json: { error: '转换失败' } }), { times: 1 });
    await select(vbr);
    await dialog.locator('.primary').click();
    await expect(page.getByText('MP3 导入失败：转换失败', { exact: true }).first()).toBeVisible();
    expect(await saved()).toBe('constant.mp3');
    await select(vbr);
    await dialog.locator('.primary').click();
    await expect.poll(saved).toMatch(/^variable\.mp3-.*\.m4a$/);
    const name = await saved();
    const firstPlayer = await page.locator('#player').elementHandle();
    const result = await page.evaluate(async name => {
      const dir = await navigator.storage.getDirectory();
      const file = await (await dir.getFileHandle(name)).getFile();
      return [file.size, MaweCoreState.player.duration, MaweBoot.DATA.media];
    }, name);
    expect(result[0]).toBeGreaterThan(1000);
    expect(result[1]).toBeCloseTo(2, 1);
    expect(result[2]).toBe(name);
    await select(vbr);
    await dialog.locator('.primary').click();
    await page.waitForFunction(first => !first.isConnected, firstPlayer);
    await expect.poll(() => page.evaluate(() => !document.getElementById('mp3-m4a-dialog').open
      && !MaweServerSave.projectSaveInFlight && !MaweServerSave.projectImportDirty)).toBe(true);
    expect(await saved()).toBe(name);
    expect(encodes).toBe(2);
    expect(readFileSync(vbr).equals(original)).toBe(true);
  } finally {
    await server.stop();
    cleanupTempDir(dir);
  }
});
