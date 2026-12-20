// 方案 A（浏览器句柄保存）回归：新建工程走浏览器 showSaveFilePicker，
// 页面持有 FileSystemFileHandle；后续 Ctrl(Cmd)+S / 自动保存 / 导入保存
// 都写回同一句柄。服务器不再参与创建，也不得把浏览器工程写进服务器
// 绑定的旧工程文件。
import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDir,
  disableOnboarding,
  findFreePort,
  buildBrowserEditorFixture,
  generateProjectJson,
  generateWav,
  getMainTrack,
  makeTempDir,
  startServer,
  startStaticServer,
} from './helpers.mjs';

let tempDir;
let server;       // 便携版（SERVER_CONFIG = null）
let blankServer;  // 服务器空白页形态（saveUrl 存在，canSave=false）
let boundServer;  // 服务器已绑定工程形态（saveUrl + canSave=true）
let boundAttachServer;
let realBoundServer;
let mediaPath;
const boundProjectPath = 'C:\\fixture\\工程 空格\\绑定工程.mosp';
let realProjectPath;

test.beforeEach(async ({ page }) => disableOnboarding(page));

test.beforeAll(async () => {
  tempDir = makeTempDir('new-project');
  mediaPath = generateWav(join(tempDir, 'clip.wav'), 0.25);
  const portablePath = buildBrowserEditorFixture(join(tempDir, 'blank.html'));
  server = await startStaticServer(portablePath, await findFreePort());
  const makeLocalhost = async (name, config) => {
    const path = join(tempDir, name);
    let html = readFileSync(portablePath, 'utf8');
    // The editor is bundled and minified, so the source-level const name is
    // no longer present. Resolve the captured variable through the boot
    // export and replace its adjacent null initializer in the same IIFE.
    const serverConfig = html.match(/SERVER_CONFIG:([A-Za-z_$][\w$]*)/);
    if (!serverConfig) throw new Error('Could not locate the bundled server config export');
    const initializer = `${serverConfig[1]}=null,`;
    const initializerIndex = html.lastIndexOf(initializer, serverConfig.index);
    if (initializerIndex < 0) throw new Error('Could not locate the bundled server config initializer');
    html = `${html.slice(0, initializerIndex)}${serverConfig[1]}=${config},${html.slice(initializerIndex + initializer.length)}`;
    writeFileSync(path, html);
    return startStaticServer(path, await findFreePort());
  };
  blankServer = await makeLocalhost(
    'localhost-blank.html',
    '{ "saveUrl": "/api/project", "requestToken": "request-token", "canSave": false }',
  );
  boundServer = await makeLocalhost(
    'localhost-bound.html',
    JSON.stringify({
      saveUrl: '/api/project', requestToken: 'request-token', canSave: true,
      projectFilePath: boundProjectPath,
      canGapRemovedVideoExport: true, gapRemovedVideoExportUrl: '/api/exports/gap-removed-video',
      gapRemovedVideoSourceName: 'old.mp4',
    }),
  );
  boundAttachServer = await makeLocalhost(
    'localhost-bound-attach.html',
    JSON.stringify({
      saveUrl: '/api/project', requestToken: 'request-token', canSave: true,
      projectFilePath: boundProjectPath, attachUrl: '/api/project/attach', projectSwitchPageId: 'page-id',
      bindingGeneration: 1, sourceMediaId: 'old-media',
    }),
  );
  const projectDir = join(tempDir, '本地 空格');
  mkdirSync(projectDir);
  realProjectPath = generateProjectJson(join(projectDir, '真实工程.mosp'));
  realBoundServer = await startServer(realProjectPath, mediaPath, await findFreePort());
});

test.afterAll(async () => {
  await server?.stop();
  await blankServer?.stop();
  await boundServer?.stop();
  await boundAttachServer?.stop();
  await realBoundServer?.stop();
  cleanupTempDir(tempDir);
});

// 模拟浏览器保存对话框：句柄名默认取建议文件名，记录每次写回的内容。
async function installPicker(page) {
  await page.addInitScript(() => {
    window.__pickerCalls = 0;
    window.__handleWrites = [];
    window.showSaveFilePicker = async (options) => {
      window.__pickerCalls += 1;
      if (window.__pickerMode === 'cancel') {
        window.__pickerMode = null;
        throw new DOMException('cancelled', 'AbortError');
      }
      return {
        name: options?.suggestedName || 'untitled.mosp',
        async createWritable() {
          return {
            async write(blob) { window.__handleWrites.push(JSON.parse(await blob.text())); },
            async close() {},
          };
        },
      };
    };
  });
}

test('New Project binds a browser handle and later saves write the same file', async ({ page }) => {
  await installPicker(page);
  await page.goto(server.url);
  await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.push({ id: 'old', start: 0, end: 1000, text: 'old' }));
  page.once('dialog', dialog => dialog.accept());

  await page.locator('#new-project').click();

  await expect(page.locator('#json-name')).toHaveText('untitled.mosp');
  // 便携版最初隐藏保存控件；句柄绑定后出现并可用。
  await expect(page.locator('#save-project')).toBeVisible();
  await expect(page.locator('#save-project')).toBeEnabled();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments)).toEqual([]);
  expect(await page.evaluate(() => window.__handleWrites)).toHaveLength(1);
  const firstWrite = await page.evaluate(() => window.__handleWrites[0]);
  expect(getMainTrack(firstWrite).segments).toEqual([]);
  expect(await page.evaluate(project => AsrEditorUtils.importProject(project).changes, firstWrite)).toEqual([]);
  expect(firstWrite.speakers).toEqual([]);
  expect(await page.evaluate(() => MaweServerSave.requiresMigrationSaveAs)).toBe(false);

  // 编辑后 Ctrl+S 必须写回同一个句柄文件（方案 A 的核心承诺）。
  await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.push({ id: 'after', start: 0, end: 500, text: 'after', _dirty: true }));
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => window.__handleWrites.length)).toBe(2);
  const secondWrite = await page.evaluate(() => window.__handleWrites[1]);
  expect(getMainTrack(secondWrite).segments.map((segment) => segment.text)).toEqual(['after']);
  expect(await page.evaluate(() => window.__pickerCalls)).toBe(1);
});

test('server-bound page stops writing the old server project after browser New Project', async ({ page }) => {
  await installPicker(page);
  const apiSaves = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.url().includes('/api/project')) {
      apiSaves.push(request.url());
    }
  });
  await page.goto(boundServer.url);
  await expect(page.locator('#save-project')).toBeEnabled();

  await page.locator('#new-project').click();

  await expect(page.locator('#json-name')).toHaveText('untitled.mosp');
  await expect(page.locator('#save-project')).toBeEnabled();
  expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.canSave)).toBe(false);

  await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.push({ id: 'handle-save', start: 0, end: 500, text: 'handle-save', _dirty: true }));
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => window.__handleWrites.length)).toBe(2);
  expect(getMainTrack(await page.evaluate(() => window.__handleWrites[1])).segments[0].text).toBe('handle-save');
  // 服务器绑定的旧工程一次都不能被写。
  expect(apiSaves).toEqual([]);
});

test('opening a browser project detaches the previous server-bound video export', async ({ page }) => {
  await page.addInitScript(() => {
    window.__savePickerCalls = 0;
    window.showSaveFilePicker = async () => {
      window.__savePickerCalls += 1;
      return { name: 'unexpected.mp4' };
    };
  });
  const exportRequests = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/exports/gap-removed-video')) exportRequests.push(request.url());
  });
  await page.goto(boundServer.url);
  expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.canGapRemovedVideoExport)).toBe(true);

  await page.locator('#open-project-file').setInputFiles({
    name: 'browser-project.mosp',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ media: '', segments: [{ start: 0, end: 1000, text: 'Browser project' }] })),
  });

  await expect(page.locator('#json-name')).toHaveText('browser-project.mosp');
  expect(await page.evaluate(() => ({
    canSave: MaweBoot.SERVER_CONFIG.canSave,
    canExportVideo: MaweBoot.SERVER_CONFIG.canGapRemovedVideoExport,
    sourceName: MaweBoot.SERVER_CONFIG.gapRemovedVideoSourceName,
  }))).toEqual({ canSave: false, canExportVideo: false, sourceName: null });
  await page.evaluate(() => document.getElementById('download-gap-removed-video').click());
  expect(await page.evaluate(() => window.__savePickerCalls)).toBe(0);
  expect(exportRequests).toEqual([]);
});

test('project name copies only the active bound path and reports clipboard denial', async ({ page }) => {
  await page.addInitScript(() => {
    window.__copiedProjectValues = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.__copiedProjectValues.push(text); } },
    });
  });
  const installBoundProjectName = () => page.evaluate(() => {
    const name = document.getElementById('json-name');
    name.textContent = '绑定工程.mosp';
    name.classList.remove('empty');
    // Production bundle does not expose the save facade as a public global.
    // Language changes are the supported page event that refreshes this title.
    document.dispatchEvent(new Event('mawe:languagechange'));
  });
  await page.goto(boundServer.url);
  await installBoundProjectName();
  const projectName = page.locator('#json-name');
  await expect(projectName).toHaveAttribute('data-title', '点击复制工程完整路径');
  await projectName.click();
  await expect.poll(() => page.evaluate(() => window.__copiedProjectValues)).toEqual([boundProjectPath]);

  await page.locator('#open-project-file').setInputFiles({
    name: '浏览器 工程.mosp', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ media: '', segments: [{ start: 0, end: 1000, text: 'Browser project' }] })),
  });
  await expect(projectName).toHaveAttribute('data-title', /^(有未保存的修改；)?点击复制工程文件名$/);
  await projectName.click();
  await expect.poll(() => page.evaluate(() => window.__copiedProjectValues))
    .toEqual([boundProjectPath, '浏览器 工程.mosp']);

  await page.goto(boundServer.url);
  await installBoundProjectName();
  await expect(projectName).toHaveAttribute('data-title', '点击复制工程完整路径');
  await projectName.click();
  await expect.poll(() => page.evaluate(() => window.__copiedProjectValues))
    .toEqual([boundProjectPath]);
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
    window.__execCopyCalls = 0;
    const unrelated = document.createElement('span');
    unrelated.textContent = 'Unrelated selected text';
    document.body.append(unrelated);
    const selection = getSelection();
    const range = document.createRange();
    range.selectNodeContents(unrelated);
    selection.removeAllRanges();
    selection.addRange(range);
    document.execCommand = () => { window.__execCopyCalls += 1; return true; };
    for (const card of document.querySelectorAll('#hint-stack .hint-card')) {
      MaweHint.dismissHintCard(card, { animate: false });
    }
  });
  await projectName.click();
  await expect(page.locator('.hint-warning')).toContainText('复制失败，请检查剪贴板权限。');
  await expect(page.locator('.hint-success').filter({ hasText: '已复制工程完整路径' })).toHaveCount(0);
  expect(await page.evaluate(() => window.__execCopyCalls)).toBe(0);
});

test('project name never copies the old bound path while attach is pending', async ({ page }) => {
  await page.addInitScript(() => {
    window.__copiedProjectValues = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.__copiedProjectValues.push(text); } },
    });
  });
  let releaseAttach;
  const attachStarted = new Promise(resolve => { releaseAttach = resolve; });
  await page.route('**/api/project/switch-intent', route => route.fulfill({ json: { ok: true } }));
  await page.route('**/api/project/attach', async route => {
    releaseAttach();
    await new Promise(resolve => { releaseAttach = resolve; });
    await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ ok: false }) });
  });
  await page.goto(boundAttachServer.url);
  await page.evaluate(() => {
    const name = document.getElementById('json-name');
    name.textContent = 'old-bound.mosp';
    name.classList.remove('empty');
    document.dispatchEvent(new Event('mawe:languagechange'));
  });
  const projectName = page.locator('#json-name');
  const opening = page.locator('#open-project-file').setInputFiles({
    name: 'pending-attach.mosp', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ media: 'C:/fixture/pending.wav', segments: [{ start: 0, end: 1000, text: 'Pending attach' }] })),
  });
  await attachStarted;
  await expect(projectName).toHaveAttribute('data-title', /点击复制工程文件名$/);
  // 等待 attach 时加载层会拦截真实指针；直接触发已绑定的点击处理，验证即使
  // 未来加载层样式变化也不会把旧服务器路径作为复制目标。
  await page.evaluate(() => document.getElementById('json-name').click());
  await expect.poll(() => page.evaluate(() => window.__copiedProjectValues)).toEqual(['pending-attach.mosp']);
  releaseAttach();
  await opening;
  await expect(page.locator('#hint-stack')).toContainText('等待选择关联媒体：pending.wav');
  await expect(projectName).toHaveAttribute('data-title', /点击复制工程文件名$/);
  await page.evaluate(() => document.getElementById('json-name').click());
  await expect.poll(() => page.evaluate(() => window.__copiedProjectValues))
    .toEqual(['pending-attach.mosp', 'pending-attach.mosp']);
});

test('English project path hint does not repeat the project file name', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mawe.language', 'en'));
  await page.goto(boundServer.url);
  await page.evaluate(() => {
    const name = document.getElementById('json-name');
    name.textContent = 'bound-project.mosp';
    name.classList.remove('empty');
    document.dispatchEvent(new Event('mawe:languagechange'));
  });
  await expect(page.locator('#json-name')).toHaveAttribute('data-title', 'Click to copy the full project path');
});

test('a real localhost v2 project renders and copies its bound full path without page errors', async ({ page }) => {
  const errors = [];
  await page.addInitScript(() => {
    window.__copiedProjectValues = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.__copiedProjectValues.push(text); } },
    });
  });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(realBoundServer.url);
  await expect(page.locator('.cue').first()).toBeVisible();
  const projectName = page.locator('#json-name');
  await expect(projectName).toHaveText('真实工程.mosp');
  await expect(projectName).toHaveAttribute('data-title', '点击复制工程完整路径');
  await projectName.click();
  await expect.poll(() => page.evaluate(() => window.__copiedProjectValues))
    .toEqual([realpathSync(realProjectPath)]);
  expect(errors).toEqual([]);
});

test('media name copies only the trusted bound source path and falls back after browser replacement', async ({ page }) => {
  await page.addInitScript(() => {
    window.__copiedMediaValues = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.__copiedMediaValues.push(text); } },
    });
  });
  await page.goto(realBoundServer.url);
  const mediaName = page.locator('#media-name');
  await expect(mediaName).toHaveAttribute('data-title', '点击复制媒体完整路径');
  await mediaName.click();
  await expect.poll(() => page.evaluate(() => window.__copiedMediaValues))
    .toEqual([realpathSync(mediaPath)]);

  await page.locator('#load-media-file').setInputFiles({
    name: '浏览器 替换.wav', mimeType: 'audio/wav', buffer: readFileSync(mediaPath),
  });
  await expect(mediaName).toHaveAttribute('data-title', '点击复制媒体文件名');
  await mediaName.click();
  await expect.poll(() => page.evaluate(() => window.__copiedMediaValues))
    .toEqual([realpathSync(mediaPath), '浏览器 替换.wav']);

  await page.evaluate(() => MAWE_I18N.applyLanguage('en'));
  await expect(mediaName).toHaveAttribute('data-title', 'Click to copy the media file name');
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
    window.__execCopyCalls = 0;
    document.execCommand = () => { window.__execCopyCalls += 1; return true; };
    for (const card of document.querySelectorAll('#hint-stack .hint-card')) {
      MaweHint.dismissHintCard(card, { animate: false });
    }
  });
  await mediaName.click();
  await expect(page.locator('.hint-warning')).toContainText('Could not copy. Check clipboard permission.');
  expect(await page.evaluate(() => window.__execCopyCalls)).toBe(0);
});

test('blank project media label is not a copy target', async ({ page }) => {
  await page.addInitScript(() => {
    window.__copiedMediaValues = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async text => { window.__copiedMediaValues.push(text); } },
    });
  });
  await page.goto(server.url);
  const mediaName = page.locator('#media-name');
  await expect(mediaName).toHaveText('未导入媒体');
  await expect(mediaName).not.toHaveAttribute('data-title');
  await expect(mediaName).not.toHaveAttribute('title');
  await mediaName.click({ force: true });
  expect(await page.evaluate(() => window.__copiedMediaValues)).toEqual([]);
});

test('replacing media detaches the previous server-bound video export', async ({ page }) => {
  await page.addInitScript(() => {
    window.__savePickerCalls = 0;
    window.showSaveFilePicker = async () => {
      window.__savePickerCalls += 1;
      return { name: 'unexpected.mp4' };
    };
  });
  const exportRequests = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/exports/gap-removed-video')) exportRequests.push(request.url());
  });
  await page.goto(boundServer.url);
  expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.canGapRemovedVideoExport)).toBe(true);

  await page.locator('#load-media-file').setInputFiles(mediaPath);

  await expect(page.locator('#media-name')).toHaveText('clip.wav');
  expect(await page.evaluate(() => ({
    canExportVideo: MaweBoot.SERVER_CONFIG.canGapRemovedVideoExport,
    sourceName: MaweBoot.SERVER_CONFIG.gapRemovedVideoSourceName,
  }))).toEqual({ canExportVideo: false, sourceName: null });
  await page.evaluate(() => document.getElementById('download-gap-removed-video').click());
  expect(await page.evaluate(() => window.__savePickerCalls)).toBe(0);
  expect(exportRequests).toEqual([]);
});

test('picker cancel preserves the current project and keeps save disabled', async ({ page }) => {
  await installPicker(page);
  await page.goto(blankServer.url);
  await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.push({ id: 'keep', start: 0, end: 1000, text: 'keep' }));
  await page.evaluate(() => { window.__pickerMode = 'cancel'; });

  await page.locator('#new-project').click();

  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => segment.text))).toEqual(['keep']);
  await expect(page.locator('#save-project')).toBeDisabled();
  expect(await page.evaluate(() => window.__handleWrites)).toEqual([]);
});

test('English locale translates the New Project confirmation', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mawe.language', 'en'));
  await installPicker(page);
  await page.goto(blankServer.url);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.push({ id: 'dirty', start: 0, end: 1000, text: 'dirty', _dirty: true });
  });
  const dialogMessage = new Promise((resolve) => {
    page.once('dialog', async (dialog) => {
      resolve(dialog.message());
      await dialog.dismiss();
    });
  });

  await page.locator('#new-project').click();

  expect(await dialogMessage).toBe('There are unsaved changes. Create a new project and discard them?');
  expect(await page.evaluate(() => window.__pickerCalls)).toBe(0);
});

test('SRT import creates its checkpoint before mutation and saves imported state to the handle', async ({ page }) => {
  await installPicker(page);
  await page.goto(blankServer.url);

  await page.locator('#load-srt-file').setInputFiles({
    name: 'clip.srt',
    mimeType: 'text/plain',
    buffer: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nImported\n'),
  });

  await expect.poll(() => page.evaluate(() => window.__handleWrites.length)).toBe(2);
  const firstWrite = await page.evaluate(() => window.__handleWrites[0]);
  const secondWrite = await page.evaluate(() => window.__handleWrites[1]);
  expect(getMainTrack(firstWrite).segments).toEqual([]);
  expect(firstWrite.media).toBe('');
  expect(getMainTrack(secondWrite).segments.map((segment) => segment.text)).toEqual(['Imported']);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => segment.text))).toEqual(['Imported']);
  await expect(page.locator('#json-name')).toHaveText('clip.mosp');
});

test('media import creates its checkpoint before mutation and saves imported state to the handle', async ({ page }) => {
  await installPicker(page);
  await page.goto(blankServer.url);

  await page.locator('#load-media-file').setInputFiles(mediaPath);

  await expect.poll(() => page.evaluate(() => window.__handleWrites.length)).toBe(2);
  const firstWrite = await page.evaluate(() => window.__handleWrites[0]);
  const secondWrite = await page.evaluate(() => window.__handleWrites[1]);
  expect(firstWrite.media).toBe('');
  expect(secondWrite.media).toBe('clip.wav');
  expect(await page.evaluate(() => MaweBoot.DATA.media)).toBe('clip.wav');
  await expect(page.locator('#media-name')).toHaveText('clip.wav');
});

test('project open bypasses checkpoint creation', async ({ page }) => {
  await installPicker(page);
  await page.goto(blankServer.url);

  await page.locator('#open-project-file').setInputFiles({
    name: 'existing.mosp',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ media: '', segments: [{ start: 0, end: 1000, text: 'Existing' }] })),
  });

  expect(await page.evaluate(() => window.__pickerCalls)).toBe(0);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => segment.text))).toEqual(['Existing']);
});
