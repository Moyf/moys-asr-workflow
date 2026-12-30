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
    let cache = '/tmp/maw-test-models';
    config.modelCacheRoot = configuredRoot ?? cache;
    const done = new Set(), calls = window.planCalls = [];
    window.planStarts = [];
    window.planOpened = [];
    const local = config.providers.find(p => p.id === 'local');
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'save_settings' && 'modelCacheRoot' in payload) {
        cache = payload.modelCacheRoot || '/tmp/maw-default-root';
        return {ok:true,modelCacheRoot:payload.modelCacheRoot};
      }
      if (method === 'get_local_models') return {ok:true, models:local.models, runtime:{modelCachePath:cache}};
      if (method === 'get_local_runtime') return {ok:true,status: done.has('runtime') ? 'ready':'missing', ready:done.has('runtime'),modelCachePath:cache};
      if (method === 'get_alignment_models') {
        // Production relays the configured spelling here, but runtime status returns a resolved path.
        return {ok:true,modelCacheRoot:configuredRoot ?? cache,models:config.alignmentModels || []};
      }
      if (method === 'open_local_prepare_resource') {
        window.planOpened.push(payload);
        return window.failPlanOpen ? {ok:false} : {ok:true};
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
        if (window.delayPlan) {
          window.delayPlan = false;
          await new Promise(resolve => { window.releasePlan = resolve; });
        }
        const rows = ['runtime', 'model'].map(a => ({kind:a === 'model' ? 'weights':a, label:mode === 'long' && a === 'model' ? 'long-model-name-'.repeat(15) : a, ready:done.has(a),
          source:'ModelScope', path:root}));
        const action = ['runtime','model'].find(a => !done.has(a));
        return {ok:true,cacheRoot:root,modelId:payload.modelId, rows, ready:!action, nextStep: action && {action,target:payload.modelId}};
      }
      if (['install_local_runtime', 'prepare_local_model', 'prepare_alignment_model'].includes(method)) {
        window.planStarts.push({method, cache, expected:payload.expectedCacheRoot});
        if (mode === 'changed-at-start') {
          cache = '/tmp/maw-other-root';
          return {ok:false, code:'plan_changed'};
        }
        const step = method === 'install_local_runtime' ? 'runtime':'model';
        calls.push(step);
        if (step === 'runtime' && mode.startsWith('probe-')) return {ok:true};
        if (mode !== 'hold') setTimeout(() => {
          if (mode !== 'no-progress') done.add(step);
          window.MAWLauncher.onBackendEvent(step === 'runtime' ? {type:'localRuntimeReady',runtime:{ready:true,status:'ready'}} :
            {type:'modelPrepared', modelId:payload.modelId});
        }, 60);
        return {ok:true,taskId:'a'.repeat(32)};
      }
      if (method === 'cancel_local_runtime') {
        window.cancelledRuntime = payload;
        calls.push('cancel');
        setTimeout(() => window.MAWLauncher.onBackendEvent({type:'localRuntimeCancelled'}), 20);
      }
      return {ok:true};
    }})};
  }, {config, mode, configuredRoot, rootAfterRuntime});
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  await page.evaluate(() => window.MAWLauncher.openSettings('localAsrModelSettingsSection'));
  await page.locator('#localPreparePlan summary').click();
  await expect(page.locator('#localPlanRows')).toContainText('ModelScope');
  await expect.poll(() => page.evaluate(() => window.planCalls)).toEqual([]);
}
test('a different root on the first recheck needs a new confirmation', async ({page}) => {
  await openPlan(page, 'success');
  const run = page.locator('#localPlanRun');
  await run.evaluate(button => button.addEventListener('click', () => {
    void window.pywebview.api.save_settings({modelCacheRoot:'/tmp/maw-other-root'});
  }, {capture:true, once:true}));
  await run.click();
  await expect(page.locator('#localPlanStatus')).toContainText('不再启动下一步');
  await expect(page.locator('#localPlanRows')).toContainText('/tmp/maw-other-root');
  expect(await page.evaluate(() => window.planStarts)).toEqual([]);
});
test('a host root mismatch at dispatch refreshes the preview without retrying', async ({page}) => {
  await openPlan(page, 'changed-at-start');
  await page.locator('#localPlanRun').click();
  await expect(page.locator('#localPlanRows')).toContainText('/tmp/maw-other-root');
  await expect(page.locator('#localPlanRun')).toBeEnabled();
  expect(await page.evaluate(() => window.planStarts)).toEqual([
    {method:'install_local_runtime',cache:'/tmp/maw-test-models',expected:'/tmp/maw-test-models'},
  ]);
});
for (const path of ['/tmp/maw-new-root', '']) {
  test(`saving ${path || 'the default cache'} discards a delayed checklist before any start`, async ({page}) => {
    await openPlan(page, 'success');
    const run = page.locator('#localPlanRun');
    await run.evaluate(button => button.addEventListener('click', () => { window.delayPlan = true; }, {capture:true, once:true}));
    await run.click();
    await page.waitForFunction(() => Boolean(window.releasePlan));
    const input = page.locator('#localModelCachePath');
    await input.fill(path);
    await input.blur();
    const root = path || '/tmp/maw-default-root';
    await page.waitForFunction(root => window.MAWLauncher.config.modelCacheRoot === root, root);
    await page.evaluate(() => window.releasePlan());
    await page.waitForFunction(root => window.planStarts.length || document.querySelector('#localPlanRows').textContent.includes(root), root);
    expect(await page.evaluate(() => window.planStarts)).toEqual([]);
    await expect(page.locator('#localPlanRows')).toContainText(root);
    await run.click();
    await expect(page.locator('#localPlanStatus')).toContainText('可转写');
    expect(await page.evaluate(() => window.planStarts)).toEqual([
      {method:'install_local_runtime',cache:root,expected:root},
      {method:'prepare_local_model',cache:root,expected:root},
    ]);
  });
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
  expect(await page.evaluate(() => window.cancelledRuntime)).toEqual({taskId:'a'.repeat(32)});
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
  expect(await rows.first().evaluate(first => first.nextElementSibling.getBoundingClientRect().top
    - first.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await link.evaluate(el => el.scrollIntoView({block:'center'}));
  await link.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await expect(link).toHaveAccessibleDescription('/tmp/maw-test-models');
  const tooltip = page.locator('.mawe-tooltip.show');
  await expect(tooltip.locator('.mawe-tooltip-text')).toHaveText('/tmp/maw-test-models');
  await expect(tooltip.locator('.mawe-tooltip-text')).toBeInViewport({ ratio: 1 });
  await expect(tooltip.locator('.mawe-tooltip-arrow')).toBeVisible();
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
