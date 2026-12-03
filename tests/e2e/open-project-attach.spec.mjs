// 服务器接管回归：空白服务器里打开/拖入工程时，服务器应按工程记录的媒体
// 绝对路径定位同目录同名工程并接管——媒体自动加载、保存按钮可用。
// 旧工程首次保存须另存 v2，内容不一致的同名文件不得掉包接管。
import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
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

// 先跑掉包拒绝：此时服务器仍是空白状态，保存按钮必须保持禁用。
test('a same-named project with different content is not swapped in', async ({ page }) => {
  await page.goto(server.url);
  const tampered = JSON.parse(readFileSync(projectPath, 'utf-8'));
  tampered.segments = [{ start: 0, end: 1000, text: '不是磁盘上的内容', items: [] }];
  await dropProject(page, 'project.json', JSON.stringify(tampered));

  // 接管被拒绝：回退为手动选择媒体，保存保持禁用。
  await expect(page.locator('#project-media-modal')).toHaveClass(/show/);
  await expect(page.locator('#save-project')).toBeDisabled();
});

test('dropping a legacy project lets the blank server take over after ID normalization', async ({ page }, testInfo) => {
  const original = readFileSync(projectPath);
  await page.addInitScript(() => {
    window.migrationFileName = null;
    window.showSaveFilePicker = async options => {
      window.migrationFileName = options.suggestedName;
      const directory = await navigator.storage.getDirectory();
      return directory.getFileHandle(options.suggestedName, { create: true });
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
  expect(await page.evaluate(() => window.migrationFileName)).toBe('project_v2.mosp');
  const content = await page.evaluate(async () => {
    const directory = await navigator.storage.getDirectory();
    const handle = await directory.getFileHandle(window.migrationFileName);
    return (await handle.getFile()).text();
  });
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
