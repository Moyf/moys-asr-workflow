import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';

async function mockLauncher(page) {
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await expect(page.locator('body')).toHaveAttribute('data-workflow-ready','true');
}
test('Launcher tracks the OS only under System; switching preserves inputs and language preferences', async ({page}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'languages', { configurable:true, get: () => window.testLanguages || ['ja-JP'] });
  });
  await mockLauncher(page);
  await expect(page.locator('html')).toHaveAttribute('lang','ja');
  await expect(page.locator('#langSystem')).toHaveAttribute('aria-pressed','true');
  const sample = 'D:/字幕/{take} 日本語.mosp';
  await page.locator('#jsonPath').evaluate((el,path) => { el.value=path; },sample);
  const pick = id => page.locator(id).evaluate(el=>el.click());
  const change = tag => page.evaluate(value=>{window.testLanguages=[value];window.dispatchEvent(new Event('languagechange'));},tag);
  await change('zh-HK');
  await expect(page.locator('html')).toHaveAttribute('lang','zh-TW');
  await expect(page.locator('#navProjects')).toContainText('專案');
  for (const [id, lang] of [['#langZh','zh-CN'], ['#langEn','en'], ['#langJa','ja'], ['#langZhTw','zh-TW'], ['#langEn','en']]) {
    await pick(id); await expect(page.locator('html')).toHaveAttribute('lang',lang);
    await expect(page.locator(id)).toHaveAttribute('aria-pressed','true');
    await expect(page.locator('#jsonPath')).toHaveValue(sample);
  }
  await change('ja-JP');
  await expect(page.locator('html')).toHaveAttribute('lang','en');
  await page.reload(); await completeStaticLauncherDiscovery(page);
  await expect(page.locator('html')).toHaveAttribute('lang','en');
  await pick('#langSystem'); await expect(page.locator('html')).toHaveAttribute('lang','ja');
  await expect(page.locator('#navProjects')).toContainText('プロジェクト');
  await expect.poll(()=>page.evaluate(()=>window.MAWLauncher.languagePayload())).toEqual({guiLang:'system',uiLocale:'ja'});
});

for (const [returned,expected] of [
  ['http://127.0.0.1:8250/', 'http://127.0.0.1:8250/?lang=zh-TW'],
  ['http://127.0.0.1:8250/editor?lang=ja&theme=dark#cue', 'http://127.0.0.1:8250/editor?lang=zh-TW&theme=dark#cue']
]) {
  test('Launcher reuses a detected Editor with its current language: '+ returned, async ({page}) => {
    await mockLauncher(page);
    const config=await page.evaluate(()=>window.MAWLauncher.config);
    await page.addInitScript(({config,returned})=>{
      window.pywebview={api:new Proxy({}, {get:(_t,m)=>m==='then'?undefined:async p=>{
        if(m==='get_config')return {...config,guiLang:'ja'};
        if(m==='get_server_status')return {ok:true,running:true,url:returned,pid:123,startupStatus:'ready'};
        if(m==='open_url')window.openedEditor=p;
        return {ok:true};
      }})};
    },{config,returned});
    await page.reload();
    await expect(page.locator('#status a')).toHaveAttribute('href',returned);
    await page.locator('#langZhTw').evaluate(el=>el.click());
    await page.locator('#status a').evaluate(el=>el.click());
    await expect.poll(()=>page.evaluate(()=>window.openedEditor)).toEqual({url:expected,editor:true});
  });
}
