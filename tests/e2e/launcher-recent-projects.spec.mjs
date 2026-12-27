import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import {test, expect} from '@playwright/test';
import {fileURLToPath, pathToFileURL} from 'node:url';

const launcherUrl = launcherFixtureUrl();
const projects = [
  {path: 'D:/Demo/current.mosp', name: '当前工程.mosp'},
  {path: 'D:/Demo/missing.mosp', name: '已移动工程.mosp', exists: false},
];

async function openLauncher(page, entries = projects) {
  await disableLauncherStartupCard(page);
  await page.goto(launcherUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(({config, entries}) => {
    window.__recentProjects = entries;
    window.__recentReads = 0;
    window.__statusReads = 0;
    window.__projectReady = false;
    window.__serverStarted = false;
    window.__mediaChecks = [];
    window.pywebview = {api: new Proxy({}, {get: (_target, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'get_recent_projects') {
        window.__recentReads++;
        return {ok: true, enabled: true, entries: window.__recentProjects.map(entry => ({exists:true, ...entry}))};
      }
      if (method === 'check_server_media') {
        window.__mediaChecks.push(payload.jsonPath);
        if (payload.jsonPath.endsWith('/missing.mosp')) {
          return {ok: false, field: 'jsonPath', code: 'json_not_found', hasMedia: false, mediaExists: false};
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
        window.__serverStarted = true;
        return {ok: true, url: 'http://127.0.0.1:8250/'};
      }
      return {ok: true};
    }})};
  }, {config, entries});
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
  await page.locator('#navProjects').click();
  await page.waitForFunction(() => window.__recentReads > 0);
  await page.locator('#navProjects').click();
}

test('legacy sample badge remains visible and changes language', async ({page}, testInfo) => {
  await openLauncher(page, [{path: 'D:/Demo/sample.mosp', name: 'sample.mosp', isSample: true}]);
  const row = page.locator('#recentProjectList .recent-project-row');
  await expect(row).toContainText('示例');
  await row.screenshot({path: testInfo.outputPath('legacy-sample-badge.png')});
  await page.evaluate(() => document.getElementById('langEn').click());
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
  await page.evaluate(() => document.getElementById('langEn').click());
  await expect(rows.last()).toContainText('File moved or deleted');
  await page.locator('#pageProjects').screenshot({path: testInfo.outputPath('recent-projects-en.png')});
});

async function fillRecent(page, index) {
  if (await page.locator('#projectDialog').isVisible()) await page.keyboard.press('Escape');
  await page.locator('.project-more').nth(index).click();
  await page.locator('#projectMenuActions button').first().click();
}

test('project chooser routes MOSP drops on its folder button and dismisses only outside', async ({page}) => {
  await openLauncher(page);
  await page.locator('#projectChoose').click();
  const dialog = page.locator('#projectDialog');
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
  const box = await dialog.boundingBox();
  await page.mouse.click(box.x+10, box.y+20);
  await expect(dialog).toBeVisible();
  await page.mouse.click(12, 160);
  await expect(dialog).toBeHidden();
  await expect(page.locator('#projectChoose')).toBeFocused();
});

test('launcher distinguishes a missing project from missing project media', async ({page}) => {
  await openLauncher(page);
  const path = page.locator('#jsonPath');
  const projectError = page.locator('#jsonPathError');
  const mediaField = page.locator('#serverMediaField');
  const mediaError = page.locator('#serverMediaPathError');

  await page.locator('#projectChoose').click();
  await expect(page.locator('#projectOpenSelected')).toBeDisabled();
  expect(await page.evaluate(() => window.__serverStarted)).toBe(false);

  await path.fill('D:/Demo/missing.mosp');
  await page.locator('#projectOpenSelected').click();
  await expect(projectError).toHaveText('工程文件不存在，请检查路径。');
  await expect(mediaField).toBeHidden();
  await expect(mediaError).toBeEmpty();
  expect(await page.evaluate(() => window.__serverStarted)).toBe(false);

  await path.fill('D:/Demo/moved-media.mosp');
  await page.locator('#projectOpenSelected').click();
  await expect(projectError).toBeHidden();
  await expect(mediaField).toBeVisible();
  await expect(mediaError).toHaveText('工程无可用媒体，请手动选择媒体文件。');
  expect(await page.evaluate(() => window.__serverStarted)).toBe(false);
});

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
