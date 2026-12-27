import {test, expect} from '@playwright/test';
import {launcherFixtureUrl} from '../helpers/launcher-browser-fixture.mjs';
import {completeStaticLauncherDiscovery} from './launcher-ready.mjs';

const pageUrl = launcherFixtureUrl();

async function openCache(page) {
  await page.addInitScript(() => localStorage.setItem('maw.new-features.launcher.v1', JSON.stringify({enabled:false, seen:[], recent:''})));
  await page.goto(pageUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(config => {
    window.cacheScans = 0;

    const localModels = config.providers.find(x => x.id === 'local').models;
    window.pywebview = {api:new Proxy({}, {get: (_, name) => name === 'then' ? undefined : async p => {
      if (name === 'get_config') return config;
      if (name === 'get_local_models') return {ok:true, models:localModels, runtime:config.localRuntime};
      if (name === 'inspect_model_cache') {
        if (p.modelPath) {
          if (p.modelPath === 'slow') await new Promise(resolve => { window.releaseScan = resolve; });
          return {ok:true, rows:[{source:'custom', path:p.modelPath}]};
        }
        const rows = [{source:'ModelScope', ref:'demo/A', version:'', path:'mixed-mirror', sizeBytes:0}];
        if (++window.cacheScans === 1) rows.push({source:'Hugging Face', version:'abc123', path:'managed-repo/snapshots/abc123',
          ref:'demo/A', sizeBytes:2048});
        return {ok:true, rows};
      }
      return {ok:true};
    }})};
  }, config);
  await page.reload();
  await page.locator('#recognitionExpand').click();
  await page.locator('#provider').selectOption('local');
  await page.locator('#openLocalModelSettings').click();
  await page.locator('#cacheInventory summary').click();
}

test('model cache scan tracks the typed directory before save and ignores late responses', async ({page}) => {
  await openCache(page);
  const rows = page.locator('#cacheInventoryRows');
  await expect(rows).toContainText('mixed-mirror');
  const input = page.locator('#localModelPath');
  await input.fill('current');
  await expect(rows).toContainText('current');
  await input.fill('slow');
  await page.waitForFunction(() => Boolean(window.releaseScan));
  await input.fill('latest');
  await expect(rows).toContainText('latest');
  await page.evaluate(() => window.releaseScan());
  await expect(rows).toContainText('latest');
  await input.fill('');
  await expect(rows).toContainText('mixed-mirror');
});

test('model cache scan distinguishes mirrors and rescans on demand', async ({page}) => {
  await openCache(page);
  const rows = page.locator('#cacheInventoryRows');
  await expect(rows).toContainText('ModelScope · demo/A · 版本未知 · 0 B · 只读');
  await expect(rows).toContainText('Hugging Face · demo/A · abc123 · 2 KiB');
  const gap = await rows.evaluate(e => e.getBoundingClientRect().top -
    document.getElementById('cacheInventoryScan').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#cacheInventoryScan').click();
  await expect(rows).not.toContainText('abc123');
  await expect(rows).toContainText('版本未知');
});
