import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import {test, expect} from '@playwright/test';

const launcherUrl = launcherFixtureUrl();
const projects = [
  {path: 'D:/Demo/current.mosp', name: '当前工程.mosp'},
  {path: 'D:/Demo/missing.mosp', name: '已移动工程.mosp', exists: false},
];

async function openLauncher(page, entries = projects, webviewEditor = false) {
  await page.goto(launcherUrl);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(({config, entries}) => {
    window.__recentProjects = entries;
    window.__recentReads = 0;
    window.__statusReads = 0;
    window.__projectReady = false;
    window.__serverStarted = false;
    window.__webviewOpens = [];
    window.__browserOpens = [];
    window.__mediaChecks = [];
    window.pywebview = {api: new Proxy({}, {get: (_target, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'recent_projects') {
        window.__recentReads++;
        return {ok: true, projects: window.__recentProjects};
      }
      if (method === 'get_recent_projects' || method === 'update_recent_projects') {
        return {ok: true, enabled: true, entries: []};
      }
      if (method === 'check_server_media') {
        window.__mediaChecks.push(payload.jsonPath);
        const exists = !payload.jsonPath.includes('missing');
        return {ok: exists, hasMedia: exists, mediaExists: exists};
      }
      if (method === 'get_server_status') {
        window.__statusReads++;
        return {ok: true, running: window.__serverStarted, url: 'http://127.0.0.1:8250/', pid: 123,
          startupStatus: window.__projectReady ? 'ready' : 'loading'};
      }
      if (method === 'start_server') {
        window.__serverStarted = true;
        return {ok: true, url: 'http://127.0.0.1:8250/'};
      }
      if (method === 'open_webview_editor') {
        window.__webviewOpens.push(payload);
        if (window.__holdWebviewRequest) return new Promise(resolve => {
          window.__finishWebviewRequest = () => resolve({ok: true});
        });
        return {ok: true};
      }
      if (method === 'open_log_folder') window.__openedLogFolder = true;
      if (method === 'open_url' && payload.editor) window.__browserOpens.push(payload.url);
      return {ok: true};
    }})};
  }, {config: {...config, webviewEditor}, entries});
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
  await page.waitForFunction(() => window.__recentReads > 0);
  await page.locator('#navProjects').click();
}

test('opt-in opens the selected project in desktop mode instead of starting the browser server', async ({page}, testInfo) => {
  await openLauncher(page, projects, true);
  await page.locator('#recentProjectsList button').first().click();
  await page.locator('#projectOpenEditor').click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens)).toEqual([
    expect.objectContaining({jsonPath: projects[0].path, guiLang: 'zh', blank: false}),
  ]);
  const requestStatus = page.locator('#projectWebviewStatus');
  await expect(requestStatus).toBeVisible();
  await expect(requestStatus).toHaveText('已请求打开独立 WebView 编辑器。');
  const spacing = await requestStatus.evaluate(status => ({
    above: status.getBoundingClientRect().top - status.previousElementSibling.getBoundingClientRect().bottom,
    below: status.nextElementSibling.getBoundingClientRect().top - status.getBoundingClientRect().bottom,
  }));
  expect(spacing.above).toBeGreaterThanOrEqual(8);
  expect(spacing.below).toBeGreaterThanOrEqual(8);
  await page.locator('#pageProjects').screenshot({path: testInfo.outputPath('webview-project-request.png')});
  expect(await page.evaluate(() => window.__serverStarted)).toBe(false);
  expect(await page.evaluate(() => window.__browserOpens)).toEqual([]);
  await page.locator('#navTranscribe').click();
  await expect(page.locator('#openMawe')).toHaveText('打开 WebView 编辑器');
  await expect(page.locator('#status')).toContainText('已请求打开独立 WebView 编辑器');
});

test('explicitly opening a blank WebView does not request the selected project or last project', async ({page}) => {
  await openLauncher(page, projects, true);
  await page.locator('#recentProjectsList button').first().click();
  await page.locator('#projectOpenBlank').click();
  await expect.poll(() => page.evaluate(() => window.__webviewOpens)).toEqual([
    expect.objectContaining({jsonPath: '', mediaPath: '', blank: true}),
  ]);
});

test('a WebView startup exit stays visible even if it precedes the launch response', async ({page}) => {
  await openLauncher(page, projects, true);
  await page.locator('#settingsButton').click();
  await page.locator('#langEn').click();
  await page.keyboard.press('Escape');
  await page.evaluate(() => { window.__holdWebviewRequest = true; });
  const open = page.locator('#projectOpenEditor');
  await open.click();
  await page.waitForFunction(() => typeof window.__finishWebviewRequest === 'function');
  await page.locator('#settingsButton').click();
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('maw:backend-events', {
    detail: [{type: 'webviewEditorExited', exitCode: 1}],
  })));
  const notice = page.locator('#webviewEditorFeedback #errorNotice');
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

test('recent projects select paths, check media and translate missing badges', async ({page}, testInfo) => {
  await openLauncher(page);
  const items = page.locator('#recentProjectsList button');
  await expect(items).toHaveCount(2);
  await items.first().click();
  await expect(page.locator('#jsonPath')).toHaveValue(projects[0].path);
  await expect(page.locator('#serverMediaField')).toBeHidden();
  await items.last().click();
  await expect(page.locator('#jsonPath')).toHaveValue(projects[1].path);
  await expect(page.locator('#serverMediaField')).toBeVisible();
  await expect(items.last()).toHaveClass(/is-missing/);
  await expect(items.last()).toContainText('已失效');
  expect(await page.evaluate(() => window.__mediaChecks)).toEqual(projects.map(item => item.path));
  const spacing = await page.locator('#recentProjectsField').evaluate(field => ({
    above: field.getBoundingClientRect().top - field.previousElementSibling.getBoundingClientRect().bottom,
    below: field.nextElementSibling.getBoundingClientRect().top - field.getBoundingClientRect().bottom,
  }));
  expect(spacing.above).toBeGreaterThanOrEqual(8);
  expect(spacing.below).toBeGreaterThanOrEqual(8);
  await testInfo.attach('recent-project-spacing', {body: JSON.stringify(spacing), contentType: 'application/json'});
  await page.locator('#serverCard').screenshot({path: testInfo.outputPath('recent-projects-zh.png')});
  await page.locator('#settingsButton').click();
  await page.locator('#langEn').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#navProjects')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.recent-projects-label')).toHaveText('Recent projects');
  await expect(items.last()).toContainText('Missing');
  await page.locator('#serverCard').screenshot({path: testInfo.outputPath('recent-projects-en.png')});
});

test('recent projects refresh after slow project readiness and when the launcher regains focus', async ({page}) => {
  await openLauncher(page);
  await page.locator('#recentProjectsList button').first().click();
  await page.locator('#projectOpenEditor').click();
  await expect.poll(() => page.evaluate(() => window.__browserOpens)).toEqual(['http://127.0.0.1:8250/']);
  expect(await page.evaluate(() => window.__webviewOpens)).toEqual([]);
  const before = await page.evaluate(() => window.__recentReads);
  await page.waitForFunction(() => window.__statusReads >= 3);
  expect(await page.evaluate(() => window.__recentReads)).toBe(before);
  await page.evaluate(() => {
    window.__recentProjects = [{path: 'D:/Demo/loaded.mosp', name: '后台加载完成.mosp'}];
    window.__projectReady = true;
  });
  await expect(page.locator('#recentProjectsList')).toContainText('后台加载完成.mosp');
  await page.evaluate(() => {
    window.__recentProjects = [{path: 'D:/Demo/editor-opened.mosp', name: '编辑器中打开.mosp'}];
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page.locator('#recentProjectsList')).toContainText('编辑器中打开.mosp');
});

test('empty recent history hides the whole field', async ({page}) => {
  await openLauncher(page, []);
  await expect(page.locator('#recentProjectsField')).toBeHidden();
  await expect(page.locator('#recentProjectsList button')).toHaveCount(0);
});
