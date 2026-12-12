import { expect, test } from '@playwright/test';

const launcher = new URL('../../web/launcher/index.html', import.meta.url).href;

test('opens and registers a sample through the Launcher editor card', async ({ page }, testInfo) => {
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
  await expect(field).toHaveValue('D:/Demo/sample.mosp');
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
