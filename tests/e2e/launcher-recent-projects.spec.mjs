import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import {test, expect} from '@playwright/test';

const launcherUrl = launcherFixtureUrl();
const projects = [
  {path: 'D:/Demo/current.mosp', name: '当前工程.mosp'},
  {path: 'D:/Demo/missing.mosp', name: '已移动工程.mosp', exists: false},
];

async function openLauncher(page, entries = projects, webviewEditor = false, projectAssociation = false) {
  await disableLauncherStartupCard(page);
  await page.goto(launcherUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(({config, entries}) => {
    window.__recentProjects = entries;
    window.__recentReads = 0;
    window.__recentPrefs = {enabled: true, reopenLast: true, lastEditedPath: ''};
    window.__statusReads = 0;
    window.__projectReady = false;
    window.__serverStarted = false;
    window.__recentUpdates = [];
    window.__webviewOpens = [];
    window.__browserOpens = [];
    window.__mediaChecks = [];
    window.pywebview = {api: new Proxy({}, {get: (_target, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'open_project_defaults') window.__defaultSettings = payload;
      if (method === 'get_recent_projects') {
        window.__recentReads++;
        return {ok: true, ...window.__recentPrefs, entries: window.__recentProjects.map(entry => ({exists:true, ...entry}))};
      }
      if (method === 'update_recent_projects') {
        window.__recentUpdates.push(payload);
        if (['reopenLast', 'enabled'].includes(payload.action)) {
          window.__recentPrefs[payload.action] = payload.enabled;
          return {ok: true, ...window.__recentPrefs, entries: window.__recentProjects};
        }
        return {ok: true, enabled: true, entries: []};
      }
      if (method === 'check_server_media') {
        window.__mediaChecks.push(payload.jsonPath);
        if (payload.jsonPath.endsWith('/missing.mosp')) {
          return {ok: false, field: 'jsonPath', code: 'json_not_found', hasMedia: false, mediaExists: false};
        }
        if (/\/(captions|offline)\.mosp$/.test(payload.jsonPath)) {
          return {ok: false, status: 'missing', canEditWithoutMedia: true,
            hasMedia: payload.jsonPath.endsWith('/offline.mosp'), mediaExists: false};
        }
        if (payload.jsonPath.endsWith('/moved-media.mosp')) {
          return {ok: false, status: 'missing', hasMedia: true, mediaExists: false};
        }
        return {ok: true, hasMedia: true, mediaExists: true};
      }
      if (method === 'get_server_status') {
        window.__statusReads++;
        return {ok: true, running: window.__serverStarted, url: 'http://127.0.0.1:8250/', pid: 123,
          startupStatus: window.__projectReady ? 'ready' : 'loading'};
      }
      if (method === 'start_server') {
        window.__browserRequest = payload;
        window.__serverStarted = true;
        return {ok: true, url: 'http://127.0.0.1:8250/'};
      }
      if (method === 'open_webview_editor') {
        window.__webviewOpens.push(payload);
        if (window.__holdWebviewRequest) return new Promise(resolve => {
          window.__finishWebviewRequest = result => resolve(result || {ok: true});
        });
        return {ok: true};
      }
      if (method === 'open_log_folder') window.__openedLogFolder = true;
      if (method === 'open_url' && payload.editor) window.__browserOpens.push(payload.url);
      return {ok: true};
    }})};
  }, {config: {...config, webviewEditor, projectAssociation}, entries});
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
  await page.locator('#navProjects').click();
  await page.waitForFunction(() => window.__recentReads > 0);
}

test('registered Windows installation offers the system .mosp picker', async ({page}, testInfo) => {
  await openLauncher(page, projects, true, true);
  await page.locator('#manageHistory').click();
  const defaults = page.locator('#projectDefaults');
  await expect(defaults).toHaveText('设置 .mosp 默认应用');
  await defaults.scrollIntoViewIfNeeded();
  const clear = await page.locator('#clearRecentProjects').boundingBox();
  const button = await defaults.boundingBox();
  expect(Math.max(button.x - clear.x - clear.width, button.y - clear.y - clear.height)).toBeGreaterThanOrEqual(8);
  await page.locator('#recentProjectsSettings').screenshot({path: testInfo.outputPath('project-defaults.png')});
  await defaults.click();
  await expect.poll(() => page.evaluate(() => window.__defaultSettings)).toEqual({});
});

async function closeDesktopEditor(page) {
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('maw:backend-events', {
    detail: [{type: 'webviewEditorExited', exitCode: 0, requestId: window.__webviewOpens.at(-1).requestId}],
  })));
}

for (const desktop of [false, true]) {
  test('default editor resumes the last opened project, preserving an explicit blank request ' + desktop, async ({page}) => {
    const last = 'D:/Demo/captions.mosp';
    await openLauncher(page, [...projects, {path: last}], desktop);
    await page.evaluate(path => { window.__recentPrefs.lastEditedPath = path; }, last);
    await page.locator('#navWorkbench').click();
    await expect(page.locator('#workbenchProjectName')).toHaveText('captions.mosp');
    await page.locator('#navTranscribe').click();
    await page.locator('#openMawe').click();
    const request = () => page.evaluate(() => window.__webviewOpens.at(-1) || window.__browserRequest);
    await expect.poll(request).toMatchObject({jsonPath: last, mediaPath: '', rememberMedia: false});
    await expect(page.locator('#jsonPath')).toHaveValue('');
    if (desktop) await closeDesktopEditor(page);
    if (!desktop) {
      await page.locator('#openMawe').click();
      await expect.poll(() => page.evaluate(() => window.__browserOpens.length)).toBe(2);
      expect(await page.evaluate(() => window.__mediaChecks)).toEqual([last]);
    }
    await page.locator('#navProjects').click();
    await page.locator('#projectOpenBlank').click();
    if (!desktop) await page.locator('#batchConfirmYes').click({timeout: 2500});
    await expect.poll(request).toMatchObject({blank: true, jsonPath: ''});
    if (!desktop) expect((await request()).replaceOpenProject).toBe(true);
  });
}

test('default editor opens blank when history is off, the target is unavailable, or resume is off', async ({page}, testInfo) => {
  await openLauncher(page, projects, true);
  await page.evaluate(() => { window.__recentPrefs.lastEditedPath = 'D:/Demo/missing.mosp'; });
  await page.locator('#navTranscribe').click();
  await page.locator('#openMawe').click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens[0])).toMatchObject({blank: true, jsonPath: ''});
  await closeDesktopEditor(page);
  await page.evaluate(() => { window.__recentPrefs.lastEditedPath = 'D:/Demo/current.mosp'; });
  await page.locator('#navProjects').click();
  await page.locator('#manageHistory').click();
  const toggle = page.locator('#reopenLastProject');
  await expect(page.locator('#projectDefaults')).toBeHidden();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(page.locator('#reopenLastProjectHint')).toHaveText('没有指定工程时，直接打开空白编辑器。');
  await page.locator('#recordRecentProjects').uncheck();
  await expect(toggle).toBeDisabled();
  await expect(toggle).not.toBeChecked();
  await expect(page.locator('#reopenLastProjectHint')).toContainText('先开启');
  await page.locator('#recentProjectsSettings').screenshot({path: testInfo.outputPath('history-off.png')});
  await page.locator('#navTranscribe').click();
  await page.locator('#openMawe').click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens[1])).toMatchObject({blank: true, jsonPath: ''});
  await closeDesktopEditor(page);
  await page.locator('#navProjects').click();
  await page.locator('#manageHistory').click();
  await page.locator('#recordRecentProjects').check();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await page.locator('#navTranscribe').click();
  await page.locator('#openMawe').click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens[2])).toMatchObject({blank: true, jsonPath: ''});
  expect(await page.evaluate(() => window.__mediaChecks)).toEqual(['D:/Demo/missing.mosp']);
});

test('opt-in opens the selected project in desktop mode instead of starting the browser server', async ({page}, testInfo) => {
  await openLauncher(page, projects, true);
  await fillRecent(page, 0);
  await page.locator('#projectOpenSelected').click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens)).toEqual([
    expect.objectContaining({jsonPath: projects[0].path, guiLang: 'system', uiLocale: 'zh', blank: false}),
  ]);
  const requestStatus = page.locator('#projectWebviewStatus');
  await expect(requestStatus).toBeVisible();
  await expect(requestStatus).toHaveText('从启动器打开其他工程前，请关闭当前编辑器窗口。');
  const spacing = await requestStatus.evaluate(status => ({
    above: status.getBoundingClientRect().top - status.previousElementSibling.getBoundingClientRect().bottom,
    below: status.nextElementSibling.getBoundingClientRect().top - status.getBoundingClientRect().bottom,
  }));
  expect(spacing.above).toBeGreaterThanOrEqual(8);
  expect(spacing.below).toBeGreaterThanOrEqual(8);
  await page.locator('#pageProjects').screenshot({path: testInfo.outputPath('webview-project-request.png')});
  expect(await page.evaluate(() => window.__serverStarted)).toBe(false);
  expect(await page.evaluate(() => window.__browserOpens)).toEqual([]);
  expect(await page.evaluate(() => window.__recentUpdates)).toEqual([]);
  const beforeRefresh = await page.evaluate(() => window.__recentReads);
  await page.evaluate(path => {
    // The child records it after its editor server loads the project.
    window.__recentProjects = [{path, name: "current.mosp", openedAt: new Date().toISOString(), exists: true}];
    window.dispatchEvent(new Event('focus'));
  }, projects[0].path);
  await page.waitForFunction(before => window.__recentReads > before, beforeRefresh);
  await expect(page.locator('#recentProjectList')).toContainText('current.mosp');
  await page.locator('#navTranscribe').click();
  const editor = page.locator('#openMawe');
  await expect(editor).toHaveText('打开编辑器');
  await page.locator('#interfaceZoom').selectOption('150', {force: true});
  await expect(editor).toHaveText('打开编辑器');
  const gap = await editor.evaluate(button => {
    const box = button.getBoundingClientRect();
    return Math.min(...[...button.children].map(child => {
      const rect = child.getBoundingClientRect();
      return Math.min(rect.left - box.left, box.right - rect.right);
    }));
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('footer.actions').screenshot({path:testInfo.outputPath('editor-button.png')});
  await expect(page.locator('#status')).toBeHidden();
  await expect(editor).toHaveAccessibleDescription('当前编辑器已打开');
});

test('open editor explains the disabled button on hover without resizing the footer', async ({page}, info) => {
  await page.setViewportSize({width: 1008, height: 720});
  await openLauncher(page, projects, true);
  await page.locator('#navTranscribe').click();
  const footer = page.locator('footer.actions');
  const editor = footer.locator('#openMawe');
  const tooltip = page.locator('.mawe-tooltip.show');
  const before = await footer.boundingBox();
  await editor.click();
  await page.mouse.move(10, 10);
  await expect(editor).toHaveAccessibleDescription('当前编辑器已打开');
  await expect(editor).toBeDisabled();
  await expect(tooltip).toBeHidden();
  await expect(page.locator('#status')).toBeHidden();
  expect(await footer.boundingBox()).toEqual(before);
  await editor.hover();
  await expect(tooltip).toHaveText('当前编辑器已打开');
  expect(await footer.boundingBox()).toEqual(before);
  await page.screenshot({path: info.outputPath('editor-hover.png'), animations: 'disabled',
    clip: {x: 0, y: before.y - 80, width: 1008, height: before.height + 80}});
  await closeDesktopEditor(page);
  await expect(editor).toBeEnabled();
  await expect(editor).not.toHaveAttribute('data-title');
  await expect(editor).not.toHaveAttribute('aria-description');
  await expect(tooltip).toBeHidden();
  expect(await footer.boundingBox()).toEqual(before);
});

test('explicitly opening a blank WebView does not request the selected project or last project', async ({page}) => {
  await openLauncher(page, projects, true);
  await fillRecent(page, 0);
  await page.keyboard.press('Escape');
  await page.locator('#projectOpenBlank').click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens)).toEqual([
    expect.objectContaining({jsonPath: '', mediaPath: '', blank: true}),
  ]);
});

test('Workbench subtitle import opens a blank WebView without a selected project', async ({ page }) => {
  await openLauncher(page, projects, true);
  await fillRecent(page, 0);
  await page.keyboard.press('Escape');
  await page.locator('#navWorkbench').click();
  await page.locator('#pageWorkbench [data-intent="project"]').click();
  await page.locator('#workbenchImportCaptions').click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens)).toEqual([
    expect.objectContaining({jsonPath: '', mediaPath: '', blank: true}),
  ]);
  expect(await page.evaluate(() => window.__browserOpens)).toEqual([]);
});

test('a WebView startup exit stays visible even if it precedes the launch response', async ({page}) => {
  await openLauncher(page, projects, true);
  await page.locator('#settingsButton').click();
  await page.locator('#interfaceLanguage').selectOption('en');
  await page.keyboard.press('Escape');
  const open = page.locator('#projectOpenBlank');
  await open.click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens.length)).toBe(1);
  await expect(open).toBeDisabled();
  await closeDesktopEditor(page);
  await expect(open).toBeEnabled();
  await page.evaluate(() => { window.__holdWebviewRequest = true; });
  await open.click();
  await page.waitForFunction(() => typeof window.__finishWebviewRequest === 'function');
  await page.locator('#settingsButton').click();
  const notice = page.locator('#webviewEditorFeedback #errorNotice');
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('maw:backend-events', {
    detail: [{type: 'webviewEditorExited', exitCode: 1, requestId: window.__webviewOpens[0].requestId}],
  })));
  await expect(notice).toBeHidden();
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('maw:backend-events', {
    detail: [{type: 'webviewEditorExited', exitCode: 1, requestId: window.__webviewOpens[1].requestId}],
  })));
  await expect(notice).toBeVisible();
  await expect(page.locator('#projectWebviewStatus')).toBeHidden();
  await expect(page.locator('#settingsButton')).toHaveAttribute('aria-current', 'page');
  await expect(notice.locator('#errorNoticeMessage')).toContainText('The WebView editor exited unexpectedly (exit code 1)');
  await page.locator('#navToolbox').click();
  await expect(notice).toBeVisible();
  await notice.getByRole('button', {name: 'Open log folder'}).click();
  await expect.poll(() => page.evaluate(() => window.__openedLogFolder)).toBe(true);
  await page.evaluate(() => window.__finishWebviewRequest());
  await page.locator('#navProjects').click();
  await expect(open).toBeEnabled();
  await expect(page.locator('#projectWebviewStatus')).toBeHidden();
  await page.locator('#navTranscribe').click();
  await expect(page.locator('#status')).toContainText('The WebView editor exited unexpectedly');
  expect(await page.evaluate(() => window.__browserOpens)).toEqual([]);
});

test('blank editor stays locked across launch and page changes until close, and retries after failure', async ({page}, info) => {
  await openLauncher(page, projects, true);
  const open = page.locator('#projectOpenBlank');
  await page.evaluate(() => { window.__holdWebviewRequest = true; });
  await open.evaluate(button => { button.click(); button.click(); });
  await page.waitForFunction(() => typeof window.__finishWebviewRequest === 'function');
  await expect(open).toBeDisabled();
  await expect(open).toContainText('启动中');
  await page.evaluate(() => window.__finishWebviewRequest());
  await expect(page.locator('#projectServerState')).toHaveText('编辑器运行中');
  await expect(open).toBeDisabled();
  await page.locator('#navWorkbench').click();
  await expect(page.locator('#workbenchImportCaptions')).toBeDisabled();
  await page.locator('#navProjects').click();
  await expect(open).toBeDisabled();
  await expect(page.locator('#recentProjectList .recent-project-row').first().getByRole('button', {name: '打开', exact: true})).toBeDisabled();
  await page.locator('#pageProjects').screenshot({path: info.outputPath('editor-running.png')});
  await open.evaluate(button => button.click());
  expect(await page.evaluate(() => window.__webviewOpens.length)).toBe(1);

  await closeDesktopEditor(page);
  await expect(open).toBeEnabled();
  await expect(open).toHaveText('打开空白编辑器');
  await expect(page.locator('#projectServerState')).toHaveText('编辑器服务未启动');
  await expect(page.locator('#errorNotice')).toBeHidden();
  await open.click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens.length)).toBe(2);
  await page.evaluate(() => window.__finishWebviewRequest({ok: false, code: 'webview_editor_already_open'}));
  await expect(open).toBeEnabled();
  await expect(page.locator('#errorNotice')).toContainText('编辑器已打开');
});

test('recent project preview expands, searches all files and routes the inline drop area', async ({page}, info) => {
  const now = new Date();
  const entries = [...projects, ...Array.from({length: 10}, (_,i) => ({
    path: 'D:/Demo/long-folder-name/课程-第' + i + '讲-很长的工程名称-长文件名.mosp', exists: true,
    openedAt: new Date(now.getTime() - i * 86400000).toISOString(),
  }))];
  await page.setViewportSize({width: 1120, height: 950});
  await openLauncher(page, entries);
  const rows = page.locator('.recent-project-row');
  const more = page.locator('#showMoreProjects');
  await expect(rows).toHaveCount(4);
  await expect(more).toHaveText('显示更多（12）');
  await expect(page.locator('#serverMediaPath')).toBeDisabled();
  await expect(page.locator('#projectDrop')).toBeVisible();
  const layout = await page.locator('#pageProjects').evaluate(node => {
    const rect = selector => node.querySelector(selector).getBoundingClientRect();
    return {
      width: rect('#serverCard').width,
      gaps: [
        rect('.recent-projects-card').top - rect('.project-server-strip').bottom,
        rect('#serverCard').top - rect('.recent-projects-card').bottom,
        rect('#projectDrop').top - rect('.server-card-heading').bottom,
        rect('#serverMediaField').top - rect('#projectDrop').bottom,
        rect('.project-open-actions').top - rect('#serverMediaField').bottom,
        rect('#pickServerMedia').left - rect('#serverMediaPath').right,
      ],
    };
  });
  expect(layout.width).toBe(760);
  for (const gap of layout.gaps) expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#pageProjects').screenshot({animations: 'disabled', path: info.outputPath('project-preview-light.png')});
  await more.click();
  await expect(rows).toHaveCount(12);
  await expect(more).toHaveAttribute('aria-expanded','true');
  await more.click();
  await expect(rows).toHaveCount(4);
  await page.locator('#recentProjectSearch').fill('第9讲');
  await expect(rows).toHaveCount(1);
  await expect(more).toBeHidden();
  await page.locator('#recentProjectSearch').clear();
  await expect(rows).toHaveCount(4);
  await page.locator('#themeToggle').click();
  await page.locator('#pageProjects').screenshot({animations: 'disabled', path: info.outputPath('project-preview-dark.png')});
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'dropJson', path: 'D:/Demo/offline.mosp', fileCount: 1, targetId: 'projectDrop',
  }));
  await expect(page.locator('#jsonPath')).toHaveValue('D:/Demo/offline.mosp');
  await expect(page.locator('#projectDrop')).toBeHidden();
  await expect(page.locator('#serverMediaPath')).toBeEnabled();
  await expect(page.locator('#serverMediaHint')).toContainText('未找到关联媒体');
  await page.locator('#serviceSettings').click();
  await expect(page.locator('#projectServiceTarget')).toHaveText('D:/Demo/offline.mosp');
  await expect(page.locator('#projectOpenSelectedAgent')).toBeVisible();
  await expect(page.locator('#projectOpenAgentEditor')).toBeHidden();
  await page.keyboard.press('Escape');
  await page.setViewportSize({width: 460, height: 780});
  for (const lang of ['zh','en','ja','zh-TW']) {
    await page.locator('#interfaceLanguage').selectOption(lang, { force: true });
    await expect(page.locator('#projectOpenSelected')).toBeEnabled();
    const overflow = await page.locator('#pageProjects .page-scroll').evaluate(node =>
      [node,...node.querySelectorAll('.card,.recent-project-actions,.path-row,.project-port')]
        .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.className));
    expect(overflow, lang).toEqual([]);
  }
  await page.locator('#serverCard').scrollIntoViewIfNeeded();
  await page.screenshot({animations: 'disabled', path: info.outputPath('project-preview-narrow.png')});
  expect(await page.evaluate(() => window.__serverStarted)).toBe(false);
  await rows.nth(1).locator('.project-icon').first().click();
  await expect.poll(() => page.evaluate(() => window.__recentUpdates.at(-1))).toEqual({action: 'remove', path: projects[1].path});
});

test('legacy sample badge remains visible and changes language', async ({page}, testInfo) => {
  await openLauncher(page, [{path: 'D:/Demo/sample.mosp', name: 'sample.mosp', isSample: true}]);
  const row = page.locator('#recentProjectList .recent-project-row');
  await expect(row).toContainText('示例');
  await row.screenshot({path: testInfo.outputPath('legacy-sample-badge.png')});
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(row).toContainText('Sample');
});

test('recent projects select paths, check media and translate missing badges', async ({page}, testInfo) => {
  await openLauncher(page);
  const rows = page.locator('#recentProjectList .recent-project-row');
  await expect(rows).toHaveCount(2);
  await expect(rows.last()).toContainText('文件已移动或删除');
  await expect(rows.last().getByText('重新定位')).toBeVisible();
  await page.locator('#recentProjectSearch').fill('当前工程');
  await expect(rows).toHaveCount(1);
  await page.locator('#recentProjectSearch').clear();
  await rows.first().locator('.project-more').click();
  await page.mouse.click(25, 200);
  await expect(page.locator('#projectMenu')).toBeHidden();
  await expect(page.locator('#pageProjects')).toBeVisible();
  await fillRecent(page, 0);
  await expect(page.locator('#jsonPath')).toHaveValue(projects[0].path);
  await expect(page.locator('#serverMediaField')).toBeHidden();
  await page.keyboard.press('Escape');
  await fillRecent(page, 1);
  await expect(page.locator('#jsonPath')).toHaveValue(projects[1].path);
  await expect(page.locator('#jsonPathError')).toHaveText('工程文件不存在，请检查路径。');
  await expect(page.locator('#serverMediaField')).toBeHidden();
  expect(await page.evaluate(() => window.__mediaChecks)).toEqual(projects.map(item => item.path));
  await page.keyboard.press('Escape');
  await page.locator('#pageProjects').screenshot({path: testInfo.outputPath('recent-projects-zh.png')});
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(rows.last()).toContainText('File moved or deleted');
  await page.locator('#pageProjects').screenshot({path: testInfo.outputPath('recent-projects-en.png')});
});

async function fillRecent(page, index) {
  await page.locator('.project-more').nth(index).click();
  await page.locator('#projectMenuActions button').first().click();
}

test('inline project chooser supports keyboard dismissal when empty and keeps a dropped target', async ({page}) => {
  await openLauncher(page);
  await page.locator('#projectChoose').click();
  const form = page.locator('#projectPathField');
  await expect(page.locator('#jsonPath')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(form).toBeHidden();
  await expect(page.locator('#projectChoose')).toBeFocused();
  await page.locator('#projectChoose').click();
  const picker = page.getByRole('button', { name: '选择工程文件' });
  await expect(picker.locator('svg')).toBeVisible();
  const gap = await picker.evaluate(node =>
    node.getBoundingClientRect().left - document.querySelector('#jsonPath').getBoundingClientRect().right);
  expect(gap).toBeGreaterThanOrEqual(8);
  await picker.evaluate(node => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([], 'demo.mosp'));
    for (const type of ['dragenter','dragover','drop']) node.dispatchEvent(new DragEvent(type, { bubbles:true, cancelable:true, dataTransfer:transfer }));
    window.MAWLauncher.onBackendEvent({ type:'dropJson', path:'D:/Demo/demo.mosp', fileCount:1, targetId:'pickJson' });
  });
  await expect(page.locator('#jsonPath')).toHaveValue('D:/Demo/demo.mosp');
  await expect(page.locator('#projectOpenSelected')).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(form).toBeVisible();
  await expect(page.locator('#projectDrop')).toBeHidden();
  await expect(page.locator('#jsonPath')).toHaveValue('D:/Demo/demo.mosp');
});

for (const webviewEditor of [false, true]) {
  test(`${webviewEditor ? 'WebView' : 'browser'} entry distinguishes project and media errors`, async ({page}) => {
    await openLauncher(page, projects, webviewEditor);
    const path = page.locator('#jsonPath');
    const projectError = page.locator('#jsonPathError');
    const mediaField = page.locator('#serverMediaField');
    const mediaError = page.locator('#serverMediaPathError');
    const launched = () => page.evaluate(() => window.__serverStarted || window.__webviewOpens.length > 0);
    await page.locator('#projectChoose').click();
    await expect(page.locator('#projectOpenSelected')).toBeDisabled();
    expect(await launched()).toBe(false);

    await path.fill('D:/Demo/missing.mosp');
    await page.locator('#projectOpenSelected').click();
    await expect(projectError).toHaveText('工程文件不存在，请检查路径。');
    await expect(mediaField).toBeHidden();
    await expect(mediaError).toBeEmpty();
    expect(await launched()).toBe(false);

    await path.fill('D:/Demo/moved-media.mosp');
    await page.locator('#projectOpenSelected').click();
    await expect(projectError).toBeHidden();
    await expect(mediaField).toBeVisible();
    await expect(mediaError).toHaveText('工程无可用媒体，请手动选择媒体文件。');
    expect(await launched()).toBe(false);
  });
}

for (const desktop of [false,true]) {
  test('caption-only handoff and optional media in ' + (desktop ? 'WebView' : 'browser'), async ({page}, info) => {
    await openLauncher(page, projects, desktop);
    await page.locator('#projectChoose').click();
    const path = page.locator('#jsonPath');
    await path.fill('D:/Demo/offline.mosp');
    await path.press('Tab');
    await expect(page.locator('#serverMediaHint')).toContainText('未找到关联媒体');
    await expect(page.locator('#serverRememberMedia')).toBeHidden();
    await page.locator('#serverMediaPath').fill('D:/Demo/source.mp4');
    await page.locator('#serverRememberMedia').check();
    await path.fill('D:/Demo/captions.mosp');
    await path.press('Tab');
    await expect(page.locator('#serverMediaPath')).toHaveValue('');
    await expect(page.locator('#serverRememberMedia')).not.toBeChecked();
    await expect(page.locator('#serverRememberMedia')).toBeHidden();
    await expect(page.locator('#serverMediaHint')).toContainText('纯字幕工程可直接打开');
    await page.screenshot({path: info.outputPath('captions-only.png'), animations:'disabled'});
    await page.locator('#projectOpenSelected').click();
    await expect.poll(() => page.evaluate(() => window.__webviewOpens[0] || window.__browserRequest))
      .toMatchObject({jsonPath: 'D:/Demo/captions.mosp', mediaPath:'', rememberMedia:false});
  });
}

test('a toolbox-style project path update clears a previous project error', async ({page}) => {
  await openLauncher(page);
  const path = page.locator('#jsonPath');
  const error = page.locator('#jsonPathError');
  const updatePath = (value) => path.evaluate((input, next) => {
    input.value = next;
    input.dispatchEvent(new Event('change', {bubbles: true}));
  }, value);

  await fillRecent(page, 1);
  await expect(error).toBeVisible();
  await updatePath('D:/Demo/moved-media.mosp');
  await expect(page.locator('#serverMediaField')).toBeVisible();
  await expect(error).toBeHidden();
  await expect(path).not.toHaveClass(/invalid/);

  await fillRecent(page, 1);
  await expect(error).toBeVisible();
  await updatePath('D:/Demo/current.mosp');
  await expect(error).toBeHidden();
  await expect(path).not.toHaveClass(/invalid/);

  await fillRecent(page, 1);
  await expect(error).toBeVisible();
  await updatePath('');
  await expect(error).toBeHidden();
  await expect(page.locator('#projectOpenSelected')).toBeDisabled();
});

test('recent projects refresh after slow project readiness and when the launcher regains focus', async ({page}) => {
  await openLauncher(page);
  await fillRecent(page, 0);
  await page.locator('#projectOpenSelected').click();
  const before = await page.evaluate(() => window.__recentReads);
  await page.waitForFunction(() => window.__statusReads >= 3);
  expect(await page.evaluate(() => window.__recentReads)).toBe(before);
  await page.evaluate(() => {
    window.__recentProjects = [{path: 'D:/Demo/loaded.mosp', name: '后台加载完成.mosp'}];
    window.__projectReady = true;
  });
  await expect(page.locator('#recentProjectList')).toContainText('后台加载完成.mosp');
  await page.evaluate(() => {
    window.__recentProjects = [{path: 'D:/Demo/editor-opened.mosp', name: '编辑器中打开.mosp'}];
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.locator('#recentProjectList')).toContainText('编辑器中打开.mosp');
});

test('empty recent history shows a single empty state', async ({page}) => {
  await openLauncher(page, []);
  await expect(page.locator('#recentProjectEmpty')).toBeVisible();
  await expect(page.locator('#recentProjectList button')).toHaveCount(0);
});
