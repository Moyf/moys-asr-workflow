import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  cleanupTempDir, disableOnboarding, findFreePort, generateProjectJson, generateWav,
  makeTempDir, startServer, DURATION_MS,
} from './helpers.mjs';

test('Launcher window preference, recent project, explicit fallback and browser default', async ({ page }, info) => {
  await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length);
  const originalConfig = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(config => {
    window.calls = [];
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return {
        ...config, platform: localStorage.platform || 'win32', editorWindow: localStorage.editorWindow === 'true',
      };
      if (method === 'save_prefs' && 'editorWindow' in payload) localStorage.editorWindow = payload.editorWindow;
      if (method === 'recent_projects') return { ok: true, projects: [{ path: 'D:/Demo/current.mosp', name: 'Current' }] };
      if (method === 'get_server_status') return { ok: true, running: false };
      if (method === 'start_server') return { ok: true, url: 'http://127.0.0.1:8250/?lang=zh' };
      if (method === 'open_url') {
        window.calls.push(payload);
        if (payload.editorWindow) return { ok: false, code: 'editor_window_failed', fallbackPid: 33 };
      }
      return { ok: true, hasMedia: true, mediaExists: true };
    } }) };
  }, originalConfig);
  const settings = async () => {
    await page.reload();
    await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
    await page.locator('#settingsButton').click();
  };
  await settings();
  const option = page.locator('#editorWindow');
  await expect(option).not.toBeChecked();
  await option.check();
  await expect(option).toBeEnabled();
  await settings();
  await expect(option).toBeChecked();
  const section = page.locator('#editorWindowSection');
  const gaps = await section.evaluate(el => {
    const space = (a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().bottom;
    return [space(el.previousElementSibling, el), space(el.children[0], el.children[1]),
      space(el.children[1], el.children[2]), space(el, el.nextElementSibling)];
  });
  console.log('Editor settings gaps:', gaps);
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await section.screenshot({ path: info.outputPath('settings.png') });
  await page.locator('#settingsClose').click();
  await page.locator('#recentProjectsList button').first().click();
  await page.locator('#openMawe').click();
  await expect(page.locator('#batchConfirmMessage')).toContainText('WebView2');
  await page.locator('#batchConfirmNo').click();
  const browser = { url: 'http://127.0.0.1:8250/?lang=zh', editor: true };
  expect(await page.evaluate(() => window.calls)).toEqual([{ ...browser, editorWindow: true }]);
  await page.locator('#openMawe').click();
  await page.locator('#batchConfirmYes').click();
  await expect.poll(() => page.evaluate(() => window.calls.at(-1))).toEqual({ ...browser, fallbackPid: 33 });
  await settings();
  await option.uncheck();
  await expect(option).toBeEnabled();
  await page.locator('#settingsClose').click();
  await page.locator('#recentProjectsList button').first().click();
  await page.locator('#openMawe').click();
  await expect.poll(() => page.evaluate(() => window.calls)).toEqual([browser]);
  await page.evaluate(() => { localStorage.platform = 'darwin'; });
  await settings();
  await expect(option).toBeHidden();
});

test('native close suspends real debounce, periodic saves and backups until the user decides', async ({ page }) => {
  const dir = makeTempDir('editor-window-autosave');
  let server;
  try {
    const media = join(dir, 'synthetic.wav');
    generateWav(media, DURATION_MS / 1000);
    const project = generateProjectJson(join(dir, 'project.json'));
    server = await startServer(project, media, await findFreePort());
    await disableOnboarding(page, { skipNewFeatures: true });
    await page.goto(server.url + '?lang=en&maw-window=1');
    await page.waitForFunction(() => window.MaweBoot?.DATA?.segments?.length && !window.MaweState.projectLoadPending);
    // A loopback page alone is not enough to qualify as an admitted desktop session.
    expect(await page.evaluate(() => MAWE_EDITOR_BRIDGE.windowReady())).toBe(false);
    await page.evaluate(() => {
      window.showSaveFilePicker = () => new Promise((_, reject) => {
        window.cancelPicker = () => reject(new DOMException('cancel', 'AbortError'));
      });
      window.asResult = MaweProjectSave.saveProjectAsToFile();
    });
    expect(await page.evaluate(() => MAWE_EDITOR_BRIDGE.requestWindowClose())).toBe(false);
    await page.evaluate(() => { window.cancelPicker(); return window.asResult; });
    expect(await page.evaluate(() => MaweProjectSave.saveAsInFlight)).toBe(false);
    let writes = 0;
    page.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/project') writes++;
    });
    const prompt = page.locator('#editor-window-close');
    async function editAndPause(name) {
      await page.evaluate(name => {
        Object.assign(MaweSettings.EDITOR_SETTINGS, {
          autoSaveProject: true, autoSaveIntervalSeconds: 0.15,
          projectBackupEnabled: true, projectBackupMinutes: 0.003,
        });
        MaweServerSave.scheduleAutoSave();
        MaweExportContext.syncProjectBackupControls();
        MaweMarkerEditing.addMarkerAt(500, { name });
        MaweServerSave.scheduleAutoSaveFlush();
        window.closeResult = MAWE_EDITOR_BRIDGE.requestWindowClose();
      }, name);
      await expect(prompt).toBeVisible();
      await page.keyboard.press('Control+s');
      // Deliberately outwait the 400 ms debounce plus multiple interval and backup ticks.
      await page.waitForTimeout(650);
      expect(readFileSync(project, 'utf8')).not.toContain(name);
      expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
    }
    await editAndPause('保留修改');
    expect(writes).toBe(0);
    await prompt.locator('.cancel').click();
    expect(await page.evaluate(() => window.closeResult)).toBe(false);
    await expect.poll(() => readFileSync(project, 'utf8')).toContain('保留修改');
    await page.evaluate(() => {
      MaweSettings.EDITOR_SETTINGS.projectBackupEnabled = false;
      MaweExportContext.syncProjectBackupControls();
    });
    await page.waitForFunction(() => !MaweServerSave.projectSaveInFlight);
    const before = writes;
    await editAndPause('不写入');
    await prompt.locator('.danger').click();
    expect(await page.evaluate(() => window.closeResult)).toBe(true);
    // If WebView2 loses the callback after the approved discard, a retry
    // replays it without re-enabling a deferred autosave or prompting again.
    expect(await page.evaluate(() => MAWE_EDITOR_BRIDGE.requestWindowClose())).toBe(true);
    expect(await page.evaluate(() => document.body.inert && MaweServerSave.windowClosePending)).toBe(true);
    await page.waitForTimeout(480);
    expect(writes).toBe(before);
    expect(readFileSync(project, 'utf8')).not.toContain('不写入');
  } finally {
    await server?.stop();
    cleanupTempDir(dir);
  }
});

test('native close vetoes busy and failed saves; cancel keeps edits, save writes the bound project', async ({ page }, info) => {
  const dir = makeTempDir('editor-window');
  let server;
  try {
    const media = join(dir, 'synthetic.wav');
    generateWav(media, DURATION_MS / 1000);
    const project = generateProjectJson(join(dir, 'project.json'));
    server = await startServer(project, media, await findFreePort());
    await disableOnboarding(page, { skipNewFeatures: true });
    await page.goto(server.url);
    expect(await page.evaluate(() => typeof window.MAWE_EDITOR_BRIDGE.requestWindowClose)).toBe('undefined');
    await page.goto(server.url + '?lang=zh&maw-window=1');
    await page.waitForFunction(() => window.MaweBoot?.DATA?.segments?.length && !window.MaweState.projectLoadPending);
    await page.evaluate(() => {
      MaweSettings.EDITOR_SETTINGS.autoSaveProject = false;
      MaweMarkerEditing.addMarkerAt(500, { name: '窗口测试' });
      MaweServerSave.projectSaveInFlight = true;
    });
    expect(await page.evaluate(() => MAWE_EDITOR_BRIDGE.requestWindowClose())).toBe(false);
    await page.evaluate(() => { MaweServerSave.projectSaveInFlight = false; });
    // Hold the real native-project pick request, before projectLoadPending
    // begins. Closing must veto throughout the picker/selection operation.
    let releasePicker;
    const pickerGate = new Promise(resolve => { releasePicker = resolve; });
    await page.route('**/api/project/native-pick', async route => {
      await pickerGate;
      await route.fulfill({ json: { ok: true, cancelled: true } });
    });
    await page.evaluate(() => {
      window.openPickResult = MaweServerSave.openNativeProject(Promise.resolve('test-native-session'));
    });
    try {
      await page.waitForFunction(() => MaweServerSave.nativeProjectOpening && !MaweState.projectLoadPending);
      expect(await page.evaluate(() => MAWE_EDITOR_BRIDGE.requestWindowClose())).toBe(false);
      expect(await page.evaluate(() => MaweServerSave.windowClosePending)).toBe(false);
    } finally {
      releasePicker();
    }
    expect(await page.evaluate(() => window.openPickResult)).toBe(false);
    await page.unroute('**/api/project/native-pick');
    const prompt = page.locator('#editor-window-close');
    async function close(choice) {
      await page.evaluate(() => { window.closeResult = MAWE_EDITOR_BRIDGE.requestWindowClose(); });
      await expect(prompt).toBeVisible();
      await expect(prompt.locator('.cancel')).toBeFocused();
      if (choice === 'cancel') await prompt.screenshot({ path: info.outputPath('unsaved.png') });
      await prompt.locator('.' + choice).click();
      return page.evaluate(() => window.closeResult);
    }
    expect(await close('cancel')).toBe(false);
    expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
    await page.route('**/api/project', route => route.fulfill({ status: 500, json: { error: 'Test failure' } }));
    expect(await close('primary')).toBe(false);
    expect(await page.evaluate(() => document.body.inert || MaweServerSave.windowClosePending)).toBe(false);
    await page.unroute('**/api/project');
    expect(await close('primary')).toBe(true);
    expect(readFileSync(project, 'utf8')).toContain('窗口测试');
    expect(await page.evaluate(() => MAWE_EDITOR_BRIDGE.requestWindowClose())).toBe(true);
    // A new programmatic edit supersedes a completed decision. Do not replay
    // the approval for a different dirty generation, even after a lost callback.
    await page.evaluate(() => {
      MaweMarkerEditing.addMarkerAt(600, { name: '新的修改' });
      window.closeResult = MAWE_EDITOR_BRIDGE.requestWindowClose();
    });
    await expect(prompt).toBeVisible();
    await prompt.locator('.cancel').click();
    expect(await page.evaluate(() => window.closeResult)).toBe(false);
    expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
    expect(await page.evaluate(() => document.body.inert || MaweServerSave.windowClosePending)).toBe(false);
    expect(readFileSync(project, 'utf8')).not.toContain('新的修改');
    // Save explicitly before reload; do not rely on a discarded approval.
    expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(true);
    await page.reload();
    await page.waitForFunction(() => window.MaweBoot?.DATA?.segments?.length && !window.MaweState.projectLoadPending);
    expect(await page.evaluate(() => MAWE_EDITOR_BRIDGE.requestWindowClose())).toBe(true);
  } finally {
    await server?.stop();
    cleanupTempDir(dir);
  }
});

test('save and close for a sample uses Save As without overwriting its temporary copy', async ({ page }) => {
  const dir = makeTempDir('editor-window-sample');
  let server;
  try {
    const sample = new URL('../../assets/sample-project/sample.mosp', import.meta.url);
    const sampleMedia = new URL('../../assets/sample-project/sample.mp4', import.meta.url);
    const original = readFileSync(sample, 'utf8');
    const project = join(dir, 'sample.mosp');
    const media = join(dir, 'sample.mp4');
    const sourceMedia = join(dir, 'installed.mp4');
    writeFileSync(project, original);
    writeFileSync(media, readFileSync(sampleMedia));
    writeFileSync(sourceMedia, readFileSync(sampleMedia));
    server = await startServer(project, media, await findFreePort(), {
      sampleSession: true, sampleExportMedia: sourceMedia, env: { MAW_APP_DATA_ROOT: join(dir, 'userdata') },
    });
    await disableOnboarding(page, { skipNewFeatures: true });
    await page.goto(server.url + '?lang=en&maw-window=1');
    await page.waitForFunction(() => window.MaweBoot?.DATA?.segments?.length && !window.MaweState.projectLoadPending);
    await page.evaluate(() => {
      MaweMarkerEditing.addMarkerAt(500, { name: 'Keep standalone sample edit' });
      window.showSaveFilePicker = async () => {
        if (!window.acceptSamplePicker) throw new DOMException('cancel', 'AbortError');
        return { name: 'kept.mosp', createWritable: async () => ({
          write: async blob => { window.savedSample = await blob.text(); }, close: async () => {},
        }) };
      };
    });
    async function closeWithSave() {
      await page.evaluate(() => { window.closeResult = MAWE_EDITOR_BRIDGE.requestWindowClose(); });
      const prompt = page.locator('#editor-window-close');
      await expect(prompt).toBeVisible();
      await prompt.locator('.primary').click();
      return page.evaluate(() => window.closeResult);
    }
    expect(await closeWithSave()).toBe(false);
    expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
    await page.evaluate(() => { window.acceptSamplePicker = true; });
    expect(await closeWithSave()).toBe(true);
    expect(await page.evaluate(() => window.savedSample)).toContain('Keep standalone sample edit');
    expect(readFileSync(project, 'utf8')).toBe(original);
  } finally {
    await server?.stop();
    cleanupTempDir(dir);
  }
});
