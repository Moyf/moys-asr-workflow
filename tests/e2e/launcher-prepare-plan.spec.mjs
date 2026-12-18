import { test, expect } from '@playwright/test';
import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';

const launcher = new URL('../../web/launcher/index.html', import.meta.url);
async function openPlan(page, mode, {configuredRoot, rootAfterRuntime} = {}) {
  await page.goto(launcher.href);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length > 0);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(({config, mode, configuredRoot, rootAfterRuntime}) => {
    localStorage.setItem('maw.new-features.launcher.v1', JSON.stringify({ enabled: false, seen: [], recent: [] }));
    const cache = '/tmp/maw-test-models';
    config.modelCacheRoot = configuredRoot ?? cache;
    const done = new Set(), calls = window.planCalls = [];
    window.planOpened = [];
    const local = config.providers.find(p => p.id === 'local');
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'get_local_models') return {ok:true, models:local.models, runtime:{modelCachePath:cache}};
      if (method === 'get_local_runtime') return {ok:true,status: done.has('runtime') ? 'ready':'missing', ready:done.has('runtime'),modelCachePath:cache};
      if (method === 'get_alignment_models') {
        // Production relays the configured spelling here, but runtime status returns a resolved path.
        return {ok:true,modelCacheRoot:configuredRoot ?? cache,models:config.alignmentModels || []};
      }
      if (method === 'get_prepare_plan_busy') return {ok:true,busy:false};
      if (method === 'open_local_prepare_resource') {
        window.planOpened.push(payload);
        return window.failPlanOpen ? {ok:false} : {ok:true};
      }
      if (method === 'get_local_prepare_plan') {
        const root = done.has('runtime') && rootAfterRuntime ? rootAfterRuntime : cache;
        const rows = ['runtime', 'model'].map(a => ({kind:a === 'model' ? 'weights':a, label:mode === 'long' && a === 'model' ? 'long-model-name-'.repeat(15) : a, ready:done.has(a),
          source:'ModelScope', path:root}));
        const action = ['runtime','model'].find(a => !done.has(a));
        return {ok:true,cacheRoot:root,modelId:payload.modelId, rows, ready:!action, nextStep: action && {action,target:payload.modelId}};
      }
      if (method === 'install_local_runtime' || method === 'prepare_local_model') {
        const step = method === 'install_local_runtime' ? 'runtime':'model';
        calls.push(step);
        if (mode !== 'hold') setTimeout(() => {
          if (mode !== 'no-progress') done.add(step);
          window.MAWLauncher.onBackendEvent(step === 'runtime' ? {type:'localRuntimeReady',runtime:{ready:true,status:'ready'}} :
            {type:'modelPrepared', modelId:payload.modelId});
        }, 60);
        return {ok:true};
      }
      if (method === 'cancel_local_runtime') {
        calls.push('cancel');
        setTimeout(() => window.MAWLauncher.onBackendEvent({type:'localRuntimeCancelled'}), 20);
      }
      return {ok:true};
    }})};
  }, {config, mode, configuredRoot, rootAfterRuntime});
  await page.reload();
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
  await page.locator('#provider').selectOption('local');
  await page.evaluate(() => window.MAWLauncher.openSettings('localAsrModelSettingsSection'));
  await page.locator('#localPreparePlan summary').click();
  await expect(page.locator('#localPlanRows')).toContainText('ModelScope');
  await expect.poll(() => page.evaluate(() => window.planCalls)).toEqual([]);
}
test('checklist prepares runtime then model when the configured cache path resolves to the same directory', async ({page}) => {
  await openPlan(page, 'success', {configuredRoot: './maw-test-models'});
  const run = page.locator('#localPlanRun');
  const gap = await run.evaluate(el => el.getBoundingClientRect().top - document.querySelector('#localPlanStatus').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  await run.click();
  await expect(page.locator('#localPlanStatus')).toContainText('可转写');
  await expect.poll(() => page.evaluate(() => window.planCalls)).toEqual(['runtime','model']);
  await run.click();
  await expect(run).toHaveText('重新验证');
  expect(await page.evaluate(() => window.planCalls)).toEqual(['runtime','model']);
});
test('a genuinely changed cache root stops the checklist before the next step', async ({page}) => {
  await openPlan(page, 'success', {rootAfterRuntime: '/tmp/maw-test-new-cache'});
  await page.locator('#localPlanRun').click();
  await expect(page.locator('#localPlanStatus')).toContainText('不再启动下一步');
  expect(await page.evaluate(() => window.planCalls)).toEqual(['runtime']);
});
test('cancel leaves subsequent components untouched', async ({page}) => {
  await openPlan(page, 'hold');
  await page.locator('#localPlanRun').click();
  await expect.poll(() => page.evaluate(() => window.planCalls)).toEqual(['runtime']);
  await page.locator('#localPlanRun').click();
  await expect(page.locator('#localPlanStatus')).toHaveText('准备已停止');
  expect(await page.evaluate(() => window.planCalls)).toEqual(['runtime','cancel']);
});
test('a completed callback without verified readiness never loops or advertises ready', async ({page}) => {
  await openPlan(page, 'no-progress');
  await page.locator('#localPlanRun').click();
  await expect(page.locator('#localPlanStatus')).toContainText('验证未通过');
  expect(await page.evaluate(() => window.planCalls)).toEqual(['runtime']);
});

test('resource rows show status, code and accessible path actions', async ({ page }) => {
  await page.setViewportSize({ width: 420, height: 760 });
  await openPlan(page, 'long');
  const rows = page.locator('#localPlanRows > li');
  await expect(rows.first().locator('.plan-badge')).toHaveText('待准备');
  await expect(rows.first().locator('.plan-path')).toHaveCount(0);
  await page.locator('#localPlanRun').click();
  await expect(page.locator('#localPlanStatus')).toContainText('可转写');
  await expect(rows.first().locator('.plan-badge')).toHaveText('已就绪');
  await expect(rows.nth(1)).toContainText('模型权重');
  await expect(rows.nth(1).locator('code').first()).toContainText('long-model-name-');
  await expect(rows.first().locator('code')).toHaveText(['runtime', 'ModelScope']);
  const link = rows.first().getByRole('button', { name: '本地路径' });
  await link.focus();
  await expect(rows.first().getByRole('tooltip')).toHaveText('/tmp/maw-test-models');
  await expect(rows.first().getByRole('tooltip')).toBeVisible();
  await page.screenshot({ path: '.artifacts/qa16-resource-rows.png' });
  await link.click();
  expect(await page.evaluate(() => window.planOpened.at(-1))).toMatchObject({
    resourceIndex: 0, kind: 'runtime', label: 'runtime',
  });
  await page.evaluate(() => { window.failPlanOpen = true; });
  await link.click();
  await expect(page.locator('#localPlanStatus')).toHaveText('无法打开资源目录，请重新检查资源。');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
