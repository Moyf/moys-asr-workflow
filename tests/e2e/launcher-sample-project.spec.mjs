import { expect, test } from '@playwright/test';

import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

test('opens and registers a sample through the Launcher editor card', async ({ page }, testInfo) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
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
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  await page.locator('#navProjects').click();
  const button = page.getByRole('button', { name: '打开示例工程' });
  const field = page.locator('#jsonPath');
  await page.locator('#projectChoose').click();
  await field.fill('D:/Demo/my-existing-project.mosp');
  await page.keyboard.press('Escape');
  await button.click();
  await expect(page.locator('#errorNoticeMessage')).toContainText('请先保存工作');
  await expect(field).toHaveValue('D:/Demo/my-existing-project.mosp');
  expect(await page.evaluate(() => window.sampleCalls.map(pair => pair[0]))).toEqual(['start_sample_project']);

  await page.evaluate(() => { window.sampleFailure = false; });
  await button.click();
  await expect(field).toHaveValue('D:/Demo/sample.mosp');
  await expect.poll(() => page.evaluate(() => window.sampleCalls.at(-1))).toEqual([
    'open_url', { url: 'http://127.0.0.1:8250/?lang=zh', editor: true },
  ]);
  const gap = await page.locator('#pageProjects').evaluate(card => {
    const header = card.querySelector('.project-toolbar');
    return card.querySelector('.recent-projects-card').getBoundingClientRect().top - header.getBoundingClientRect().bottom;
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#pageProjects').screenshot({ path: testInfo.outputPath('sample-project-launcher.png') });
  await page.evaluate(() => document.getElementById('langEn').click());
  await expect(page.getByRole('button', { name: 'Open sample project' })).toBeVisible();
  await page.locator('#navTranscribe').click();
  await expect(page.locator('#stopServer')).toBeVisible();
});
