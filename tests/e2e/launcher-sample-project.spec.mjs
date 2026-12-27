import { expect, test } from '@playwright/test';
import { copyFileSync, readFileSync, renameSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanupTempDir, findFreePort, makeTempDir, startServer } from './helpers.mjs';

const launcher = new URL('../../web/launcher/index.html', import.meta.url).href;

test('opens a temporary sample without replacing the chosen project', async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(launcher);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(config => {
    window.sampleCalls = [];
    window.sampleFailure = true;
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'get_server_status') return { ok: true, running: false };
      if (method === 'start_sample_project') {
        window.sampleCalls.push([method, payload]);
        return window.sampleFailure ? { ok: false, code: 'sample_project_editor_active' } : {
          ok: true, projectPath: 'D:/Demo/sample.mosp', url: 'http://127.0.0.1:8250/?lang=zh',
        };
      }
      if (method === 'open_url') window.sampleCalls.push([method, payload]);
      return { ok: true, hasMedia: true, mediaExists: true, projects: [] };
    } }) };
  }, config);
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
  const button = page.getByRole('button', { name: '打开示例工程' });
  const field = page.locator('#jsonPath');
  await field.fill('D:/Demo/my-existing-project.mosp');
  await button.click();
  await expect(page.locator('#errorNoticeMessage')).toContainText('请先保存工作');
  const notice = page.locator('#errorNotice');
  const context = await page.locator('#errorNoticeContext').boundingBox();
  const actions = await page.locator('#errorNoticeActions').boundingBox();
  expect(actions.x - context.x - context.width).toBeGreaterThanOrEqual(16);
  expect(Math.abs(context.y + context.height / 2 - actions.y - actions.height / 2)).toBeLessThan(1);
  await notice.screenshot({path: testInfo.outputPath('notice.png')});
  await page.locator('#errorNoticeClose').click();
  await expect(notice).toBeHidden();
  await expect(field).toHaveValue('D:/Demo/my-existing-project.mosp');
  expect(await page.evaluate(() => window.sampleCalls.map(pair => pair[0]))).toEqual(['start_sample_project']);

  await page.evaluate(() => { window.sampleFailure = false; });
  await button.click();
  await expect(field).toHaveValue('D:/Demo/my-existing-project.mosp');
  await expect(page.locator('#stopServer')).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.sampleCalls.at(-1))).toEqual([
    'open_url', { url: 'http://127.0.0.1:8250/?lang=zh', editor: true },
  ]);
  const gap = await page.locator('#serverCard').evaluate(card => {
    const header = card.querySelector('.server-card-heading');
    return card.querySelector('#serverBody').getBoundingClientRect().top - header.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#serverCard').screenshot({ path: testInfo.outputPath('sample-project-launcher.png') });
  await page.evaluate(() => document.getElementById('langEn').click());
  await expect(page.getByRole('button', { name: 'Open sample project' })).toBeVisible();
});

test('a sample with an imported VBR MP3 exports, saves and reopens the converted recording', async ({ page }) => {
  const root = makeTempDir('sample-vbr');
  const project = join(root, 'sample.mosp');
  const media = join(root, 'sample.mp4');
  const vbr = join(root, 'recording.mp3');
  const env = { MAW_APP_DATA_ROOT: join(root, 'userdata') };
  const requested = [];
  let server, reopened;
  try {
    copyFileSync(new URL('../../assets/sample-project/sample.mosp', import.meta.url), project);
    const original = readFileSync(project, 'utf8');
    copyFileSync(new URL('../../assets/sample-project/sample.mp4', import.meta.url), media);
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=600:duration=2',
      '-c:a', 'libmp3lame', '-q:a', '2', vbr], { timeout: 15000 });
    await page.addInitScript(() => {
      window.showSaveFilePicker = async () => ({
        name: 'retained.mosp',
        createWritable: async () => ({
          write: async blob => { window.writtenProject = JSON.parse(await blob.text()); },
          close: async () => {},
        }),
      });
    });
    server = await startServer(project, media, await findFreePort(), { sampleSession: true, sampleExportMedia: media, env });
    page.on('request', request => {
      if (request.url().endsWith('/api/project/sample-media')) requested.push(request.method());
    });
    await page.goto(server.url);
    await expect.poll(() => page.evaluate(() => window.MaweBoot?.SERVER_CONFIG?.sampleSession)).toBe(true);
    await page.setInputFiles('#load-media-file', vbr);
    await expect.poll(() => page.evaluate(() => MaweBoot.DATA.media)).toMatch(/\.m4a$/);
    const audio = await page.evaluate(() => MaweBoot.SERVER_CONFIG.autoLoadedMediaPath);
    for (const action of ['exportProjectToFile', 'saveProjectAsToFile', 'saveCurrentProject']) {
      const written = await page.evaluate(async method => {
        window.writtenProject = null;
        if (!await MaweProjectSave[method]()) throw new Error(method);
        return window.writtenProject;
      }, action);
      expect(written.media).toBe(audio);
      writeFileSync(join(root, 'retained.mosp'), JSON.stringify(written));
    }
    expect(requested).toEqual([]);
    expect(audio).toContain(join(env.MAW_APP_DATA_ROOT, 'sample-media'));
    expect(readFileSync(audio).toString('ascii', 4, 8)).toBe('ftyp');
    expect(readFileSync(project, 'utf8')).toBe(original);
    await page.goto('about:blank');
    await server.stop();
    server = null;
    renameSync(media, media + '.missing');
    renameSync(vbr, vbr + '.missing');
    reopened = await startServer(join(root, 'retained.mosp'), null, await findFreePort(), { env });
    await page.goto(reopened.url);
    await expect.poll(() => page.evaluate(() => MaweBoot.SERVER_CONFIG.autoLoadedMediaPath)).toBe(audio);
    await expect.poll(() => page.evaluate(() => MaweCoreState.player.duration)).toBeCloseTo(2, 1);
    await page.evaluate(() => MaweCoreState.player.play());
    await expect.poll(() => page.evaluate(() => MaweCoreState.player.currentTime)).toBeGreaterThan(0);
  } finally {
    await reopened?.stop();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('sample edits are temporary until explicitly saved as a normal project', async ({ page }) => {
  const root = makeTempDir('sample-session');
  const project = join(root, 'sample.mosp');
  const sample = new URL('../../assets/sample-project/sample.mosp', import.meta.url);
  const media = new URL('../../assets/sample-project/sample.mp4', import.meta.url);
  copyFileSync(sample, project);
  const temporaryMedia = join(root, 'sample.mp4');
  copyFileSync(media, temporaryMedia);
  const installedMedia = join(root, 'installed.mp4');
  copyFileSync(media, installedMedia);
  const original = readFileSync(project, 'utf8');
  let server;
  try {
    await page.addInitScript(() => {
      window.sampleSaved = '';
      window.cancelSamplePicker = false;
      window.showSaveFilePicker = async () => ({
        name: 'kept.mosp',
        createWritable: async () => ({
          write: async blob => { window.sampleSaved = await blob.text(); },
          close: async () => {},
        }),
      });
    });
    server = await startServer(project, temporaryMedia, await findFreePort(), {
      sampleSession: true, sampleExportMedia: installedMedia, env: { MAW_APP_DATA_ROOT: join(root, 'userdata') },
    });
    await page.goto(server.url);
    await expect.poll(() => page.evaluate(() => window.MaweBoot?.SERVER_CONFIG?.sampleSession)).toBe(true);
    await expect.poll(() => page.evaluate(() => window.MaweBoot?.DATA?.segments?.length)).toBeGreaterThan(0);
    expect(await page.evaluate(() => window.MaweBoot.SERVER_CONFIG.recentProjects)).toEqual([]);
    await page.locator('.cue').first().click();
    await page.locator('#cue-panel-text').fill('Temporary edit');
    await page.locator('#cue-panel-target').click();
    await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text)).toBe('Temporary edit');
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(false);
    await expect(page.locator('#hint-stack')).toContainText('示例工程不会保存，请使用另存为保留修改');
    expect(readFileSync(project, 'utf8')).toBe(original);
    const rejected = await page.evaluate(async () => {
      const config = MaweBoot.SERVER_CONFIG;
      const response = await MaweHost.server.fetch(config.saveUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: MaweBoot.DATA, bindingGeneration: config.bindingGeneration,
          sourceMediaId: config.sourceMediaId }),
      });
      return { status: response.status, body: await response.json() };
    });
    expect(rejected.status).toBeGreaterThanOrEqual(400);
    expect(rejected.body.error).toContain('另存为');
    await page.evaluate(() => { window.originalPicker = window.showSaveFilePicker; window.showSaveFilePicker = async () => { throw new DOMException('cancel', 'AbortError'); }; });
    expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile())).toBe(false);
    expect(existsSync(join(root, 'userdata', 'sample-media'))).toBe(false);
    await page.evaluate(() => { window.showSaveFilePicker = window.originalPicker; });
    renameSync(installedMedia, `${installedMedia}.missing`);
    expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile())).toBe(false);
    expect(await page.evaluate(() => MaweBoot.DATA.segments[0].text)).toBe('Temporary edit');
    renameSync(`${installedMedia}.missing`, installedMedia);
    const library = join(root, 'userdata', 'sample-media');
    mkdirSync(library, { recursive: true });
    const collision = join(library, createHash('sha256').update(readFileSync(installedMedia)).digest('hex') + '.mp4');
    writeFileSync(collision, 'existing user data');
    expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile())).toBe(false);
    expect(readFileSync(collision, 'utf8')).toBe('existing user data');
    renameSync(collision, collision + '.kept');
    expect(await page.evaluate(() => MaweProjectSave.exportProjectToFile())).toBe(true);
    const directExport = await page.evaluate(() => window.sampleSaved);
    expect(await page.evaluate(() => MaweServerSave.projectFileHandle)).toBeNull();
    expect(JSON.parse(directExport).segments[0].text).toBe('Temporary edit');
    expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile())).toBe(true);
    expect(JSON.parse(await page.evaluate(() => window.sampleSaved)).segments[0].text).toBe('Temporary edit');
    const savedMedia = JSON.parse(await page.evaluate(() => window.sampleSaved)).media;
    expect(savedMedia).toContain('sample-media');
    expect(readFileSync(savedMedia)).toEqual(readFileSync(media));
    expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile())).toBe(true);
    expect(JSON.parse(await page.evaluate(() => window.sampleSaved)).media).toBe(savedMedia);
    expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(true);
    const savedProject = join(root, 'kept.mosp');
    writeFileSync(savedProject, directExport);
    renameSync(installedMedia, `${installedMedia}.missing`);
    renameSync(temporaryMedia, `${temporaryMedia}.missing`);
    const reopened = await startServer(savedProject, savedMedia, await findFreePort(), { env: { MAW_APP_DATA_ROOT: join(root, 'userdata') } });
    try {
      await page.goto(reopened.url);
      await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text)).toBe('Temporary edit');
      await expect.poll(() => page.evaluate(() => MaweCoreState.player.readyState)).toBeGreaterThan(0);
      await page.evaluate(() => MaweCoreState.player.play());
      await expect.poll(() => page.evaluate(() => MaweCoreState.player.currentTime)).toBeGreaterThan(0);
    } finally {
      await reopened.stop();
    }
    renameSync(temporaryMedia + '.missing', temporaryMedia);
    expect(readFileSync(project, 'utf8')).toBe(original);
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('sample export and save-as download fallback use persistent media', async ({ page }) => {
  test.setTimeout(60000);
  const root = makeTempDir('sample-download');
  const project = join(root, 'sample.mosp');
  const temporaryMedia = join(root, 'sample.mp4');
  const installedMedia = join(root, 'installed.mp4');
  copyFileSync(new URL('../../assets/sample-project/sample.mosp', import.meta.url), project);
  copyFileSync(new URL('../../assets/sample-project/sample.mp4', import.meta.url), temporaryMedia);
  copyFileSync(temporaryMedia, installedMedia);
  let server, reopened;
  try {
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    server = await startServer(project, temporaryMedia, await findFreePort(), {
      sampleSession: true, sampleExportMedia: installedMedia, env: { MAW_APP_DATA_ROOT: join(root, 'userdata') },
    });
    await page.goto(server.url);
    await expect.poll(() => page.evaluate(() => window.MaweBoot?.SERVER_CONFIG?.sampleSession)).toBe(true);
    await page.locator('.cue').first().click();
    await page.locator('#cue-panel-text').fill('Exported edit');
    await page.locator('#cue-panel-target').click();
    await page.evaluate(() => {
      const original = window.setTimeout;
      window.__sampleOriginalTimeout = original;
      window.setTimeout = (callback, delay, ...args) => original(callback, delay === 15000 ? 50 : delay, ...args);
    });
    await page.route('**/api/project/sample-media', async route => {
      await new Promise(resolve => setTimeout(resolve, 300));
      await route.fulfill({ json: { ok: true, mediaPath: 'late-response.mp4' } }).catch(() => {});
    });
    const before = await page.evaluate(() => MaweBoot.SERVER_CONFIG.sampleExportMedia);
    await page.locator('#download-json').click();
    await expect(page.locator('#hint-stack')).toContainText('准备示例媒体超时');
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.sampleExportMedia)).toBe(before);
    expect(await page.evaluate(() => MaweBoot.DATA.segments[0].text)).toBe('Exported edit');
    await page.unroute('**/api/project/sample-media');
    await page.evaluate(() => { window.setTimeout = window.__sampleOriginalTimeout; });
    const [exported] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.locator('#download-json').click(),
    ]);
    const content = readFileSync(await exported.path(), 'utf8');
    const exportedProject = JSON.parse(content);
    expect(exportedProject.segments[0].text).toBe('Exported edit');
    expect(exportedProject.media).toContain('sample-media');
    expect(await page.evaluate(() => MaweServerSave.projectFileHandle)).toBeNull();
    const [saved] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.keyboard.press('ControlOrMeta+Shift+s'),
    ]);
    expect(JSON.parse(readFileSync(await saved.path(), 'utf8')).media).toBe(exportedProject.media);
    const output = join(root, 'exported.mosp');
    writeFileSync(output, content);
    renameSync(installedMedia, installedMedia + '.missing');
    renameSync(temporaryMedia, temporaryMedia + '.missing');
    reopened = await startServer(output, exportedProject.media, await findFreePort(), { env: { MAW_APP_DATA_ROOT: join(root, 'userdata') } });
    await page.goto(reopened.url);
    await expect.poll(() => page.evaluate(() => MaweBoot.DATA.segments[0].text)).toBe('Exported edit');
    await page.evaluate(() => MaweCoreState.player.play());
    await expect.poll(() => page.evaluate(() => MaweCoreState.player.currentTime)).toBeGreaterThan(0);
  } finally {
    await reopened?.stop();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('sample export falls back only on picker failure, never on cancel or uncertain writes', async ({ page }) => {
  const root = makeTempDir('sample-export-picker');
  const project = join(root, 'sample.mosp');
  const media = join(root, 'sample.mp4');
  copyFileSync(new URL('../../assets/sample-project/sample.mosp', import.meta.url), project);
  copyFileSync(new URL('../../assets/sample-project/sample.mp4', import.meta.url), media);
  let server;
  try {
    await page.addInitScript(() => {
      window.pickerMode = 'failure';
      window.showSaveFilePicker = async () => {
        if (window.pickerMode === 'cancel') throw new DOMException('cancel', 'AbortError');
        if (window.pickerMode === 'failure') throw new DOMException('picker unavailable', 'SecurityError');
        return { name: 'export.mosp', createWritable: async () => ({
          write: async () => { window.written = true; },
          close: async () => { throw new Error('close failed'); },
          abort: async () => {},
        }) };
      };
    });
    server = await startServer(project, media, await findFreePort(), {
      sampleSession: true, sampleExportMedia: media, env: { MAW_APP_DATA_ROOT: join(root, 'userdata') },
    });
    await page.goto(server.url);
    await expect.poll(() => page.evaluate(() => window.MaweBoot?.SERVER_CONFIG?.sampleSession)).toBe(true);
    let downloads = 0;
    page.on('download', () => { downloads += 1; });
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 10000 }),
      page.locator('#download-json').click(),
    ]);
    const content = JSON.parse(readFileSync(await download.path(), 'utf8'));
    expect(content.media).toContain('sample-media');
    expect(readFileSync(content.media)).toEqual(readFileSync(media));
    expect(downloads).toBe(1);
    expect(await page.evaluate(() => MaweServerSave.projectFileHandle)).toBeNull();
    await page.evaluate(() => { window.pickerMode = 'cancel'; });
    expect(await page.evaluate(() => MaweProjectSave.exportProjectToFile())).toBe(false);
    expect(downloads).toBe(1);
    await page.evaluate(() => { window.pickerMode = 'write'; });
    expect(await page.evaluate(() => MaweProjectSave.exportProjectToFile())).toBe(false);
    expect(await page.evaluate(() => window.written)).toBe(true);
    expect(downloads).toBe(1);
    await page.route('**/api/project/sample-media', route => route.fulfill({ status: 500, json: { ok: false, error: 'media failed' } }));
    await page.evaluate(() => { window.pickerMode = 'failure'; });
    expect(await page.evaluate(() => MaweProjectSave.exportProjectToFile())).toBe(false);
    expect(downloads).toBe(1);
    await expect(page.locator('#hint-stack')).toContainText('media failed');
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('switching from a sample clears its media binding only after the ordinary project opens', async ({ page }) => {
  const root = makeTempDir('sample-switch');
  const project = join(root, 'sample.mosp');
  const media = join(root, 'sample.mp4');
  copyFileSync(new URL('../../assets/sample-project/sample.mosp', import.meta.url), project);
  copyFileSync(new URL('../../assets/sample-project/sample.mp4', import.meta.url), media);
  const original = readFileSync(project, 'utf8');
  const ordinaryText = 'Ordinary media-free project';
  const ordinary = {
    name: 'ordinary.mosp',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ media: '', segments: [{ start: 1000, end: 2000, text: ordinaryText }] })),
  };
  let server;
  try {
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    server = await startServer(project, media, await findFreePort(), {
      sampleSession: true, sampleExportMedia: media, env: { MAW_APP_DATA_ROOT: join(root, 'userdata') },
    });
    const sampleRequests = [];
    page.on('request', request => {
      if (new URL(request.url()).pathname === '/api/project/sample-media') sampleRequests.push(request);
    });
    await page.goto(server.url);
    const exportProject = () => page.locator('#download-json').click();
    const saveAs = () => page.keyboard.press('ControlOrMeta+Shift+s');
    const openInput = page.locator('#open-project-file');
    const downloadAfter = async action => {
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 5000 }), action()]);
      return readFileSync(await download.path(), 'utf8');
    };
    const sampleProject = JSON.parse(await downloadAfter(exportProject));
    expect(sampleProject.media).toContain('sample-media');
    expect(readFileSync(sampleProject.media)).toEqual(readFileSync(media));
    expect(sampleRequests).toHaveLength(1);

    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#open-project').click()]);
    await chooser.element().dispatchEvent('cancel');
    await openInput.setInputFiles({ ...ordinary, name: 'invalid.mosp', buffer: Buffer.from('{}') });
    await expect(page.locator('#hint-stack')).toContainText('打开了错误的文件');
    expect(await page.evaluate(() => ({
      session: MaweBoot.SERVER_CONFIG.sampleSession,
      media: MaweBoot.SERVER_CONFIG.sampleExportMedia,
    }))).toEqual({ session: true, media: sampleProject.media });
    expect(JSON.parse(await downloadAfter(saveAs)).media).toBe(sampleProject.media);
    expect(sampleRequests).toHaveLength(2);

    await openInput.setInputFiles(ordinary);
    await expect(page.locator('#json-name')).toHaveText('ordinary.mosp');
    await expect(page.locator('#editor-loading')).toBeHidden();
    const outputs = [await downloadAfter(saveAs), await downloadAfter(exportProject)];
    expect(sampleRequests).toHaveLength(2);
    expect(await page.evaluate(() => ({
      session: MaweBoot.SERVER_CONFIG.sampleSession,
      media: MaweBoot.SERVER_CONFIG.sampleExportMedia,
    }))).toEqual({ session: false, media: null });
    for (const [index, output] of outputs.entries()) {
      const saved = JSON.parse(output);
      expect(saved.media || '').toBe('');
      expect(saved.segments.map(cue => [cue.start, cue.end, cue.text])).toEqual([[1000, 2000, ordinaryText]]);
      await openInput.setInputFiles({ ...ordinary, name: `reopened-${index}.mosp`, buffer: Buffer.from(output) });
      await expect(page.locator('#json-name')).toHaveText(`reopened-${index}.mosp`);
      await expect(page.locator('.cue').first()).toContainText(ordinaryText);
    }
    expect(readFileSync(project, 'utf8')).toBe(original);
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});
