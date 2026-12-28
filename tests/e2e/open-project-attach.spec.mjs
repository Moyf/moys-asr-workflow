// 服务器接管回归：空白服务器里打开/拖入工程时，服务器应按工程记录的媒体
// 绝对路径定位同目录同名工程并接管——媒体自动加载、保存按钮可用。
// 旧工程首次保存须另存 v2，内容不一致的同名文件不得掉包接管。
import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUtilsModule } from '../../web/shared/utils/project-tracks.js';
import {
  cleanupTempDir,
  disableOnboarding,
  DURATION_MS,
  findFreePort,
  generateWaveformPayload,
  generateWav,
  getMainTrack,
  makeTempDir,
  startBlankServer,
  startServer,
  testSegments,
} from './helpers.mjs';

let tempDir;
let server;
let projectPath;
let mediaPath;

test.beforeAll(async () => {
  tempDir = makeTempDir('attach');
  mediaPath = join(tempDir, 'synthetic.wav');
  projectPath = join(tempDir, 'project.json');
  generateWav(mediaPath, 5);
  // 工程必须记录媒体的绝对路径，服务器才能按它定位同目录同名工程。
  const project = {
    media: mediaPath,
    segments: testSegments(),
    waveform: generateWaveformPayload(DURATION_MS),
  };
  writeFileSync(projectPath, JSON.stringify(project, null, 2), 'utf-8');
  server = await startBlankServer(await findFreePort(), join(tempDir, '.settings'));
});

test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

function dropProject(page, name, content) {
  const base64 = Buffer.from(content, 'utf-8').toString('base64');
  return page.evaluateHandle(({ base64: data, name: fileName }) => {
    const dt = new DataTransfer();
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    dt.items.add(new File([bytes], fileName, { type: 'application/json' }));
    return dt;
  }, { base64, name }).then((dataTransfer) => page.dispatchEvent('body', 'drop', { dataTransfer }));
}

// 先跑掉包拒绝：此时服务器仍是空白状态，不能写回同名磁盘工程。
test('a same-named project with different content is not swapped in', async ({ page }) => {
  await page.goto(server.url);
  const tampered = JSON.parse(readFileSync(projectPath, 'utf-8'));
  tampered.segments = [{ start: 0, end: 1000, text: '不是磁盘上的内容', items: [] }];
  await dropProject(page, 'project.json', JSON.stringify(tampered));

  // 接管被拒绝：回退为手动选择媒体，保存只能记录草稿。
  await expect(page.locator('#project-media-modal')).toHaveClass(/show/);
  await expect(page.locator('#recovery-draft-banner')).toBeVisible();
  expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.canSave)).toBe(false);
});

test('a desktop drop reads the browser file only for an explicit copy or subtitle import', async ({ page }, testInfo) => {
  const folder = join(tempDir, 'native');
  mkdirSync(folder, { recursive: true });
  const original = join(folder, 'original.mosp');
  const make = text => JSON.stringify(createUtilsModule().makeProject(
    [{ start: 0, end: 1000, text }], { projectFields: { speakers: [] } },
  ));
  writeFileSync(original, make('Original'));
  const native = await startServer(original, null, await findFreePort());
  try {
    await disableOnboarding(page);
    await checkNativeDrop(page, native.url, make('Copy'), testInfo);
    expect(readFileSync(original, 'utf8')).toBe(make('Original'));
  } finally {
    await native.stop();
  }
});

async function checkNativeDrop(page, url, content, testInfo) {
  await page.goto(new URL('?maw-webview=1', url).href);
  await page.evaluate(() => {
    window.projectReads = 0;
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name === 'copy.mosp') window.projectReads++;
      return read.call(this);
    };
    const host = new EventTarget();
    host.postMessageWithAdditionalObjects = (_, [file]) => {
      host.dispatchEvent(new MessageEvent('message', {
        data: { type: 'mawe-project-drop', name: file.name, ticket: 'expired' },
      }));
    };
    window.chrome ??= {};
    window.chrome.webview = host;
  });
  const requests = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/project/attach')) requests.push(request.postDataJSON());
  });
  const confirm = page.locator('#multi-subtitle-import-result-confirm');
  await expect(page.locator('#json-name')).toHaveText('original.mosp');
  for (const names of [['first.mosp', 'second.mosp'], ['copy.mosp', 'a.wav', 'b.wav']]) {
    const dataTransfer = await page.evaluateHandle(names => {
      const data = new DataTransfer();
      for (const name of names) data.items.add(new File([''], name));
      return data;
    }, names);
    await page.dispatchEvent('body', 'drop', { dataTransfer });
    await expect(page.locator('#multi-subtitle-import-modal')).toBeHidden();
    await expect(page.locator('#hint-stack')).toContainText('一次请拖入一个工程');
  }
  expect(requests).toHaveLength(0);
  const messages = [];
  page.on('dialog', async dialog => {
    messages.push(dialog.message());
    if (messages.length <= 2) await dialog.dismiss();
    else await dialog.accept();
  });
  await dropProject(page, 'copy.mosp', content);
  await expect(page.locator('#multi-subtitle-import-preview')).toContainText('copy.mosp');
  await page.locator('#multi-subtitle-import-modal [role="dialog"]').screenshot({
    path: testInfo.outputPath('native-open-choice.png'),
  });
  await confirm.click();
  await expect.poll(() => messages.length).toBe(1);
  expect(messages[0]).toContain('本次选择已过期');
  expect(messages[0]).toContain('要改为打开副本吗');
  await expect(page.locator('#editor-loading')).toBeHidden();
  expect(await page.evaluate(() => window.projectReads)).toBe(0);
  expect(requests[0]).not.toHaveProperty('project');
  await expect(page.locator('#json-name')).toHaveText('original.mosp');
  await expect(page.locator('#recovery-draft-banner')).toBeHidden();
  expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.canSave)).toBe(true);

  // A valid empty project can still be opened even though it has no subtitles to import.
  await dropProject(page, 'empty.mosp', JSON.stringify(createUtilsModule().makeProject([])));
  await expect(confirm).toBeEnabled();
  await page.locator('#multi-subtitle-import-extension').click();
  await expect(page.locator('#multi-subtitle-import-preview')).toContainText('导入工程字幕失败');
  await expect(confirm).toBeDisabled();
  await page.locator('#multi-subtitle-import-replace').click();
  await expect(confirm).toBeEnabled();
  await page.locator('#multi-subtitle-import-result-cancel').click();

  await dropProject(page, 'copy.mosp', content);
  await page.locator('#multi-subtitle-import-extension').click();
  await expect(confirm).toHaveText('导入');
  await expect(confirm).toBeEnabled();
  expect(await page.evaluate(() => window.projectReads)).toBe(1);
  expect(requests).toHaveLength(1);
  await page.locator('#multi-subtitle-import-result-cancel').click();

  // Both the toolbar and palette use the native file input. Rejecting the
  // first selection must leave the original writable and allow a retry.
  const selected = { name: 'copy.mosp', mimeType: 'application/json', buffer: Buffer.from(content) };
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#open-project').click()]);
  await picker.setFiles(selected);
  await expect.poll(() => messages.length).toBe(2);
  await expect(page.locator('#editor-loading')).toBeHidden();
  await expect(page.locator('#json-name')).toHaveText('original.mosp');
  expect(await page.evaluate(() => window.projectReads)).toBe(1);
  expect(requests[1]).not.toHaveProperty('project');
  await page.locator('#command-palette-open').click();
  const [retry] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('#command-palette').getByRole('option', { name: /打开工程/ }).click(),
  ]);
  await retry.setFiles(selected);
  await expect(page.locator('#json-name')).toHaveText('copy.mosp');
  expect(await page.evaluate(() => window.projectReads)).toBe(2);
  expect(requests).toHaveLength(3);
  expect(requests[2]).not.toHaveProperty('project');
  await expect(page.locator('#recovery-draft-banner')).toBeVisible();
  await page.locator('#recent-projects-toggle').click();
  await expect(page.locator('#recent-projects-list .recent-project-name')).toHaveText(['original.mosp']);
}

test('dropping a legacy project lets the blank server take over after ID normalization', async ({ page }, testInfo) => {
  const original = readFileSync(projectPath);
  await page.addInitScript(() => {
    window.showSaveFilePicker = undefined;
    window.migrationFileName = null;
    window.prompt = (_message, suggestedName) => {
      window.migrationFileName = suggestedName;
      return suggestedName;
    };
  });
  await page.goto(server.url);
  const reload = page.waitForEvent('load');
  await dropProject(page, 'project.json', readFileSync(projectPath, 'utf-8'));
  await reload;

  // 接管成功：整页刷新为服务器渲染状态，媒体与保存同时恢复。
  await expect(page.locator('#media-name')).toHaveText('synthetic.wav');
  await expect(page.locator('#project-media-modal')).not.toHaveClass(/show/);
  await expect(page.locator('#save-project')).toBeEnabled();
  const recent = page.locator('#recent-projects-toggle');
  await recent.hover();
  await expect(recent).not.toHaveAttribute('title', /.+/);
  await expect(recent).not.toHaveAttribute('data-title', /.+/);
  await recent.click();
  await expect(page.locator('#recent-projects-list .recent-project-name')).toHaveText(['project.json']);
  await expect(page.locator('#recent-projects-list .recent-project-badge')).toHaveText('上次打开');
  await page.locator('#recent-projects-menu').screenshot({ path: testInfo.outputPath('recent-after-drop.png') });
  await recent.click();
  const playerSrc = await page.evaluate(() => document.getElementById('player').currentSrc);
  expect(playerSrc).toContain('/media');

  await page.evaluate(() => {
    MaweSettings.updateEditorSettings({ autoSaveProject: false });
    MaweServerSave.scheduleAutoSave();
    MaweServerSave.scheduleAutoSaveFlush();
  });
  await page.locator('.cue').first().click();
  await page.locator('#cue-panel-text').fill('AttachedSave');
  await page.locator('#cue-panel-target').click();
  expect(await page.evaluate(() => ({
    text: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text,
    dirty: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]._dirty,
    canSave: MaweBoot.SERVER_CONFIG.canSave,
  }))).toEqual({ text: 'AttachedSave', dirty: true, canSave: true });
  expect(await page.evaluate(() => MaweServerSave.requiresMigrationSaveAs)).toBe(true);
  expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject({ silent: true }))).toBe(false);
  expect(readFileSync(projectPath)).toEqual(original);
  await page.keyboard.press('Control+s');
  await expect.poll(() => page.evaluate(() => MaweServerSave.requiresMigrationSaveAs)).toBe(false);
  await expect(page.locator('#recent-projects-list .recent-project-name')).toHaveText(['project_v2.mosp', 'project.json']);
  expect(await page.evaluate(() => window.migrationFileName)).toBe('project_v2.mosp');
  const content = readFileSync(join(tempDir, 'project_v2.mosp'), 'utf8');
  await testInfo.attach('migrated-project', { body: content, contentType: 'application/json' });
  const migrated = JSON.parse(content);
  expect(migrated.schema).toBe('moy.asr.project.v2');
  expect(getMainTrack(migrated).segments[0]).toMatchObject({ id: 'main-cue-1', text: 'AttachedSave' });
  expect(readFileSync(projectPath)).toEqual(original);
});

test('opening a v2 project from the palette preserves its recent after server attach', async ({ page }) => {
  const attachedPath = join(tempDir, 'palette-attach.mosp');
  const project = createUtilsModule().makeProject([{ start: 0, end: 1000, text: 'Attached from palette' }], {
    projectFields: { media: mediaPath, speakers: [] },
  });
  writeFileSync(attachedPath, JSON.stringify(project), 'utf-8');
  // The earlier attach test leaves its server bound to a legacy project.
  const paletteServer = await startBlankServer(await findFreePort(), join(tempDir, 'palette-settings'), { production: true });
  try {
    await disableOnboarding(page);
    await page.goto(paletteServer.url);
    await page.locator('#command-palette-open').click();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'),
      page.locator('#command-palette').getByRole('option', { name: /打开工程/ }).click(),
    ]);
    await Promise.all([page.waitForEvent('load'), chooser.setFiles(attachedPath)]);

    await expect(page.locator('#json-name')).toHaveText('palette-attach.mosp');
    await expect(page.locator('#media-name')).toHaveText('synthetic.wav');
    await expect(page.locator('#save-project')).toBeEnabled();
    await expect(page.locator('#player')).toHaveJSProperty('currentSrc', new URL('media', paletteServer.url).href);
    await page.locator('#command-palette-open').click();
    await expect(page.locator('#command-palette').getByRole('option', { name: /打开工程.*最近使用/ })).toBeVisible();
  } finally {
    await paletteServer.stop();
  }
});
