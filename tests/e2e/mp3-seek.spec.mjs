import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer, startServer, generateWav } from './helpers.mjs';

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

test('server rebind saves beside the actual project and refresh uses the new audio', async ({ page }) => {
  const dir = makeTempDir('mp3-rebind');
  const project = join(dir, 'sample.mosp'), old = join(dir, 'old.wav'), other = join(dir, 'other');
  mkdirSync(other);
  generateWav(old, 6);
  const original = JSON.stringify({ media: 'old.wav', segments: [{ start: 80, end: 500, text: 'sample' }] });
  writeFileSync(project, original);
  writeFileSync(join(other, 'sample.mosp'), original);
  const vbr = join(other, 'new.mp3');
  execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=600:duration=2',
    '-c:a', 'libmp3lame', '-q:a', '2', vbr], { timeout: 15000, windowsHide: true });
  const server = await startServer(project, null, await findFreePort());
  try {
    await disableOnboarding(page);
    await page.addInitScript(() => {
      window.showDirectoryPicker = () => { throw Error('Server imports must not ask for a directory'); };
    });
    await page.goto(server.url);
    await page.waitForFunction(() => MaweCoreState.player.duration === 6);
    const generation = await page.evaluate(() => MaweBoot.SERVER_CONFIG.bindingGeneration);
    // A failed open changes the load generation while the server save is in flight.
    await page.route('**/api/project', async route => {
      const response = await route.fetch();
      await page.evaluate(() => MaweState.finishProjectLoad(MaweState.beginProjectLoad()));
      await route.fulfill({ response });
    }, { times: 1 });
    await page.setInputFiles('#load-media-file', vbr);
    await expect.poll(() => JSON.parse(readFileSync(project, 'utf8')).media, { timeout: 15000 }).toMatch(/\.m4a$/);
    const saved = JSON.parse(readFileSync(project, 'utf8'));
    expect(saved.segments[0]).toMatchObject({ start: 80, end: 500, text: 'sample' });
    expect(saved.browser_media_reference).toBeUndefined();
    expect(readFileSync(join(other, 'sample.mosp'), 'utf8')).toBe(original);
    expect(readdirSync(other).filter(name => name.endsWith('.m4a'))).toEqual([]);
    const bytes = readFileSync(join(dir, saved.media));
    await page.waitForFunction(g => MaweBoot.SERVER_CONFIG.bindingGeneration > g && !MaweServerSave.projectSaveInFlight, generation);
    expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson({ forFileExport: true })).media))
      .toBe(join(dir, saved.media));
    expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(true);
    await expect(page.locator('#media-link-state')).toHaveText('媒体路径已写入工程');
    // Both sources use a blob URL. Only the native conversion may retain the server path.
    await page.setInputFiles('#load-media-file', old);
    await expect.poll(() => JSON.parse(readFileSync(project, 'utf8')).browser_media_reference?.name).toBe('old.wav');
    await page.waitForFunction(() => !MaweServerSave.projectSaveInFlight && !MaweBoot.SERVER_CONFIG.autoLoadedMediaPath);
    await expect(page.locator('#media-link-state')).toHaveText('媒体仅本次预览');
    expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson({ forFileExport: true })).media)).toBe('old.wav');
    await page.setInputFiles('#load-media-file', vbr);
    await expect.poll(() => JSON.parse(readFileSync(project, 'utf8')).media).toBe(saved.media);
    await expect(page.locator('#media-link-state')).toHaveText('媒体路径已写入工程');
    expect(JSON.parse(readFileSync(project, 'utf8')).browser_media_reference).toBeUndefined();
    await page.reload();
    await page.waitForFunction(() => MaweCoreState.player.readyState >= 1);
    expect(await page.evaluate(() => MaweCoreState.player.duration)).toBeCloseTo(2, 1);
    expect((await (await page.request.get(server.url + 'media')).body()).equals(bytes)).toBe(true);
    expect(await page.evaluate(() => MaweBoot.DATA.media)).toBe(saved.media);
    // Save As must already know the native path while the first save is pending.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const pending = new Promise(resolve => {
      page.route('**/api/project', async route => {
        resolve();
        await gate;
        await route.fulfill({ response: await route.fetch() });
      }, { times: 1 });
    });
    const copy = join(other, 'copy.mosp');
    const second = join(other, 'second.mp3');
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'sine=frequency=900:duration=3',
      '-c:a', 'libmp3lame', '-q:a', '2', second], { timeout: 15000, windowsHide: true });
    try {
      await page.setInputFiles('#load-media-file', vbr);
      await pending;
      await page.setInputFiles('#load-media-file', second);
      await expect(page.getByText(/请在保存完成后重新导入/).first()).toBeVisible();
      expect(await page.evaluate(() => MaweBoot.DATA.media)).toBe(saved.media);
      expect(readdirSync(dir).filter(name => name.endsWith('.m4a'))).toEqual([saved.media]);
      const json = await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const handle = await root.getFileHandle('copy.mosp', { create: true });
        window.showSaveFilePicker = async () => handle;
        if (!await MaweProjectSave.saveProjectAsToFile()) throw Error('Save As failed');
        return (await handle.getFile()).text();
      });
      expect(JSON.parse(json).media).toBe(join(dir, saved.media));
      writeFileSync(copy, json);
    } finally {
      release();
    }
    await page.waitForFunction(() => !MaweServerSave.projectSaveInFlight);
    await expect(page.locator('#json-name')).toHaveText('copy.mosp');
    expect(await page.evaluate(() => MaweServerSave.projectFileHandle.name)).toBe('copy.mosp');
    const reopened = await startServer(copy, null, await findFreePort());
    try {
      expect((await (await page.request.get(reopened.url + 'media')).body()).equals(bytes)).toBe(true);
    } finally {
      await reopened.stop();
    }
  } finally {
    await server.stop();
    cleanupTempDir(dir);
  }
});
