import { test, expect } from '@playwright/test';
import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';

import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
async function openPlan(page, mode, {configuredRoot, rootAfterRuntime} = {}) {
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length > 0);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(({config, mode, configuredRoot, rootAfterRuntime}) => {
    localStorage.setItem('maw.new-features.launcher.v1', JSON.stringify({ enabled: false, seen: [], recent: [] }));
    const cache = '/tmp/maw-test-models';
    config.modelCacheRoot = configuredRoot ?? cache;
    const done = new Set(), calls = window.planCalls = [];
    const local = config.providers.find(p => p.id === 'local');
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'get_local_models') return {ok:true, models:local.models, runtime:{modelCachePath:cache}};
      if (method === 'get_local_runtime') return {ok:true,status: done.has('runtime') ? 'ready':'missing', ready:done.has('runtime'),modelCachePath:cache};
      if (method === 'get_alignment_models') {
        // Production relays the configured spelling here, but runtime status returns a resolved path.
        return {ok:true,modelCacheRoot:configuredRoot ?? cache,models:config.alignmentModels || []};
      }
      if (method === 'get_prepare_plan_busy') {
        if (calls.length === 1 && !done.has('runtime') && mode.startsWith('probe-')) {
          if (mode === 'probe-cancel') window.MAWLauncher.onBackendEvent({type:'localRuntimeCancelled'});
          else {
            done.add('runtime');
            window.MAWLauncher.onBackendEvent({type:'localRuntimeReady',runtime:{ready:true,status:'ready'}});
          }
        }
        return {ok:true,busy:false};
      }
      if (method === 'get_local_prepare_plan') {
        const root = done.has('runtime') && rootAfterRuntime ? rootAfterRuntime : cache;
        const rows = ['runtime', 'model'].map(a => ({kind:a === 'model' ? 'weights':a, label:a, ready:done.has(a),
          source:'ModelScope', path:root}));
        const action = ['runtime','model'].find(a => !done.has(a));
        return {ok:true,cacheRoot:root,modelId:payload.modelId, rows, ready:!action, nextStep: action && {action,target:payload.modelId}};
      }
      if (method === 'install_local_runtime' || method === 'prepare_local_model') {
        const step = method === 'install_local_runtime' ? 'runtime':'model';
        calls.push(step);
        if (step === 'runtime' && mode.startsWith('probe-')) return {ok:true};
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
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  await page.locator('#recognitionExpand').click();
  await page.locator('#provider').selectOption('local');
  await page.locator('#openLocalModelSettings').click();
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
for (const mode of ['probe-success', 'probe-cancel']) {
  test(`terminal event during liveness probe wins over idle reply: ${mode}`, async ({page}) => {
    await openPlan(page, mode);
    await page.locator('#localPlanRun').click();
    const stopped = mode === 'probe-cancel';
    await expect(page.locator('#localPlanStatus')).toContainText(stopped ? '准备已停止' : '可转写');
    expect(await page.evaluate(() => window.planCalls)).toEqual(stopped ? ['runtime'] : ['runtime','model']);
  });
}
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
