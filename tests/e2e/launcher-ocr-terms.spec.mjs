import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { test, expect } from '@playwright/test';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

async function open(page, ready = true) {
  await disableLauncherStartupCard(page);
  await page.goto(ready ? launcherFixtureUrl() : new URL('../../web/launcher/index.html', import.meta.url).href);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.classList.contains('launcher-ready'));
  await page.locator('#dropZone').press('Enter');
  await expect(page.locator('#selectedMediaName')).toHaveText('clip.mp4');
  if (ready) await page.evaluate(() => {
    const config = window.MAWLauncher.config;
    config.ocrRuntime.ready = true;
    for (const model of config.ocrModels) model.offlineReady = true;
  });
  await expect(page.locator('#advancedBody')).toBeHidden();
  await page.locator('#advancedExpand').press('Enter');
}
test('both entries share evidence and edits, only explicit confirmation links the episode', async ({ page }, info) => {
  await open(page);
  const dialog = page.locator('#termsDialog');
  const list = page.locator('#termsList');
  const filter = page.locator('#termsFilter');
  const card = page.locator('#recognitionCard');
  await expect(card.locator('.asr-task-row > strong')).toHaveText(['转写配置','进阶功能','系列精校','画面热词提取','热词库','多重转写对比']);
  await card.screenshot({ path: info.outputPath('advanced.png') });
  await page.locator('#topicWordsOpen').click();
  await page.locator('#globalWordsText').fill('MAW\n[原神]\n芙宁娜 | 福宁娜');
  await page.locator('.words-topics input').check();
  await page.locator('#globalWordsUse').click();
  await page.locator('#termsOpen').click();
  await expect(page.locator('#termsTopics')).toContainText('原神');
  await page.locator('#termsScan').click();
  await expect(list.locator('article')).toHaveCount(1);
  await list.locator('input[type=checkbox]').check();
  await list.locator('input[type=text]').fill('丝柯克老师');
  await filter.selectOption('alias');
  await expect(list).toContainText('原神 → 芙宁娜');
  await expect(list.locator('input[type=checkbox]')).toBeDisabled();
  await filter.selectOption('known');
  await expect(list).toContainText('本次已生效');
  await filter.selectOption('all');
  await list.locator('button').first().click();
  await expect(list.locator('canvas')).toBeVisible();
  await expect(page.locator('#termsCount')).toHaveText('已选 1 个热词');
  await dialog.screenshot({ path: info.outputPath('review.png') });
  expect(await dialog.locator('footer').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  const gaps = await page.evaluate(() => {
    const gap = (a,b) => document.querySelector(b).getBoundingClientRect().top -
      document.querySelector(a).getBoundingClientRect().bottom;
    return [gap('#termsSearch','#termsList'), gap('#termsOptions','#termsStatus'),
      gap('#termsStatus','#termsSearch'), gap('.term-word input','.term-word span')];
  });
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await page.keyboard.press('Escape');
  await expect(page.locator('#termsOpen')).toBeFocused();
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxOcrTermsTab').click();
  await expect(page.locator('#toolboxUtilityMediaPath')).toHaveValue(/clip\.mp4/);
  await page.locator('#toolboxPanel').screenshot({ path: info.outputPath('toolbox.png') });
  await page.locator('#toolboxTermsOpen').click();
  await expect(page.locator('#termsStatus')).toContainText('已复用本地缓存');
  await expect(list.locator('input[type=text]').first()).toHaveValue('丝柯克老师');
  await expect(list.locator('input[type=checkbox]').first()).toBeChecked();
  await page.locator('#termsApply').click();
  await expect(page.locator('.words-local')).toHaveValue('丝柯克老师');
  await expect(page.locator('#globalWordsText')).toHaveValue('MAW\n[原神]\n芙宁娜 | 福宁娜');
  await page.locator('#globalWordsClose').click();
  await expect(page.locator('#topicWordsSummary')).not.toContainText('本期');
  await page.locator('#toolboxTermsOpen').click();
  await page.locator('#termsApply').click();
  await page.locator('#globalWordsUse').click();
  await expect(page.locator('#topicWordsSummary')).toContainText('本期补充');
  await page.locator('#toolboxUtilityMediaPath').fill('different.mp4');
  await page.locator('#toolboxTermsOpen').click();
  await expect(list).toBeHidden();
  await page.locator('#termsScan').click();
  await page.locator('#termsSelect').click();
  await expect(page.locator('#termsApply')).toBeDisabled();
  await expect(page.locator('#termsFeedback')).toContainText('仅可复制');
});

test('missing OCR offers settings, Escape returns to advanced features', async ({ page }) => {
  await open(page, false);
  await page.locator('#termsOpen').click();
  await expect(page.locator('#termsSetup')).toBeVisible();
  await expect(page.locator('#termsScan')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('#termsOpen')).toBeFocused();
  await page.locator('#termsOpen').click();
  await page.locator('#termsSetup').click();
  await expect(page.locator('#ocrSettingsSection')).toHaveJSProperty('open', true);
});

test('narrow review, search, rejected input, conflict and cancellation', async ({ page }, info) => {
  await page.setViewportSize({width:390, height:800});
  await open(page);
  await page.locator('#recognitionCard').screenshot({ path: info.outputPath('narrow-card.png') });
  await page.locator('#termsOpen').click();
  await page.evaluate(() => {
    const api = window.MAWLauncher;
    const original = api.callBackend;
    let cancel;
    api.callBackend = async (method, params) => {
      if (method === 'run_ocr_terms' && !cancel) return new Promise(resolve => {
        cancel = () => resolve({ok:false, code:'media_tool_cancelled'});
        api.onBackendEvent({type:'ocr_terms_status',key:'ocr_scan_frame',current:1,total:6});
      });
      if (method === 'cancel_media_tool') { cancel(); return {ok:true}; }
      return original(method,params);
    };
  });
  await page.locator('#termsScan').click();
  await expect(page.locator('#termsStatus')).toContainText('1 / 6');
  await page.locator('#termsStop').click();
  await expect(page.locator('#termsStatus')).toContainText('已取消');
  await page.locator('#termsScan').click();
  const first = page.locator('#termsList input[type=text]').first();
  await first.fill('[wrong]');
  await expect(page.locator('#termsList input[type=checkbox]').first()).toBeDisabled();
  await first.fill('ＭＡＷ');
  await expect(page.locator('#termsList')).toContainText('写法重复');
  await first.fill('丝柯克');
  await page.locator('#termsSearch').fill('丝');
  await page.locator('#termsSelect').click();
  await page.locator('#termsSearch').clear();
  await page.locator('#termsOptions summary').click();
  await page.locator('#termsDialog').screenshot({ path: info.outputPath('narrow.png') });
  expect(await page.locator('#termsDialog .terms-content').evaluate(el => el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  expect(await page.locator('#termsDialog footer').evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await page.locator('#termsPreview summary').click();
  await expect(page.locator('#termsPreview p')).toHaveText('丝柯克');
});

test('English dark mode keeps the actions reachable and rejects stale library updates', async ({page}, info) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({width: 415, height: 840});
  await open(page);
  await page.locator('#interfaceLanguage').evaluate(el => {
    el.value = 'en';
    el.dispatchEvent(new Event('change', {bubbles:true}));
  });
  await expect(page.locator('#advancedHeader strong')).toHaveText('Advanced features');
  await page.locator('#recognitionCard').screenshot({path:info.outputPath('english-card.png')});
  await page.locator('#termsOpen').click();
  await page.locator('#termsScan').click();
  await expect(page.locator('#termsStatus')).toContainText('5 candidates');
  await page.locator('#termsSelect').click();
  await page.locator('#termsDialog').screenshot({path:info.outputPath('english.png')});
  expect(await page.locator('#termsDialog .terms-content').evaluate(el => el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.MAWLauncher.callBackend('save_hotwords', {text:'New entry',revision:'0'}));
  await page.locator('#termsApply').click();
  await expect(page.locator('#termsFeedback')).not.toBeEmpty();
  await expect(page.locator('#termsDialog')).toBeVisible();
  await expect(page.locator('#termsCount')).toHaveText('4 selected');
  await page.locator('#termsClose').click();
  await page.locator('#termsOpen').click();
  await expect(page.locator('#termsStatus')).toContainText('Loaded from cache');
  await expect(page.locator('#termsCount')).toHaveText('4 selected');
  await page.locator('#termsApply').click();
  await expect(page.locator('.words-global')).not.toBeChecked();
  await expect(page.locator('#globalWordsText')).toHaveValue('New entry');
  await page.locator('#globalWordsUse').click();
  await page.locator('#advancedExpand').click();
  await expect(page.locator('#advancedSummary')).toContainText('4');
  const payload = await page.evaluate(async () => {
    const api = window.MAWLauncher;
    let sent;
    api.callBackend = async (_method, data) => { sent=data; return {ok:true}; };
    await api.startBackgroundTask('start_transcription',{mediaPath:document.querySelector('#mediaPath').value});
    return sent;
  });
  expect(payload.hotwordScope).toEqual({include_global:false,topics:[],words:'丝柯克\n芙宁娜\n福宁娜\nMAW'});
  await expect(page.locator('#advancedSummary')).toBeEmpty();
});

test('left drawer keeps scanning while transcription starts and returns via history', async ({page}, info) => {
  await page.emulateMedia({reducedMotion: 'reduce'});
  await open(page);
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('fixture');
  await page.locator('#asrModelDone').click();
  await page.evaluate(() => {
    const api = window.MAWLauncher, original = api.callBackend;
    const task = {kind:'ocr-terms', taskId:'scan-id', mediaName:'clip.mp4', state:'running'};
    window.scans = 0;
    api.callBackend = async (method, params) => {
      if (method === 'get_background_tasks') return {ok:true, tasks:[task]};
      if (method === 'start_transcription') {
        window.submitted = params;
        return {ok:true, taskId:'asr-id'};
      }
      if (method !== 'run_ocr_terms') return original(method, params);
      window.scans++;
      return new Promise(resolve => {
        const frame = {type:'ocr_terms_status', key:'ocr_scan_frame', taskId:task.taskId,
          operationId:params.operationId, current:118, total:642};
        api.onBackendEvent(frame);
        api.onBackendEvent({...frame, operationId:'old', current:15});
        window.advanceScan = () => api.onBackendEvent({...frame, current:321});
        window.finishScan = async () => {
          task.state = 'succeeded';
          resolve({...await original(method, params), taskId:task.taskId});
        };
      });
    };
  });
  const dialog = page.locator('#termsDialog'), history = page.locator('#backgroundTaskList');
  await page.locator('#termsOpen').click();
  await page.locator('#termsScan').click();
  await expect(page.locator('#termsStatus')).toContainText('118 / 642 · 18%');
  await expect(page.locator('#termsProgress')).toHaveJSProperty('value',118);
  const box = await dialog.boundingBox();
  expect(box.x).toBe(0);
  expect(box.height).toBe(page.viewportSize().height);
  expect(box.width).toBeLessThan(page.viewportSize().width);
  const gaps = await page.evaluate(() => {
    const [label, bar, hint] = ['termsStatus','termsProgress','termsTiming'].map(id =>
      document.getElementById(id).getBoundingClientRect());
    return [bar.top-label.bottom, hint.top-bar.bottom];
  });
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await dialog.screenshot({path:info.outputPath('scan.png')});
  await page.locator('#termsBackground').click();
  await expect(dialog).toBeHidden();
  await page.locator('#termsOpen').click();
  await expect(page.locator('#termsStatus')).toContainText('118 / 642');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await page.locator('#start').click();
  await expect.poll(() => page.evaluate(() => window.submitted?.mediaPath)).toContain('clip.mp4');
  expect(await page.evaluate(() => window.submitted.hotwordScope)).toBeUndefined();
  await page.locator('#backgroundTaskHistory summary').click();
  await expect(history).toContainText('画面热词提取');
  await page.evaluate(() => window.advanceScan());
  await expect(history.locator('progress')).toHaveJSProperty('position',0.5);
  await page.locator('#backgroundTaskHistory').screenshot({path:info.outputPath('history.png')});
  await history.getByText('查看提取').click();
  await expect(page.locator('#termsStatus')).toContainText('321 / 642');
  await page.mouse.click(box.width+50,100);
  await expect(dialog).toBeHidden();
  await page.evaluate(() => window.finishScan());
  await expect(page.locator('#advancedSummary')).toContainText('扫描完成');
  await expect(dialog).toBeHidden();
  await expect(history.locator('progress')).toHaveCount(0);
  await history.getByText('查看提取').click();
  await expect(page.locator('#termsReview')).toBeVisible();
  await page.locator('#termsSelect').click();
  await expect(page.locator('#termsApply')).toBeDisabled();
  await expect(page.locator('#termsCopy')).toBeEnabled();
  expect(await page.evaluate(() => window.scans)).toBe(1);
});

test('AI defaults on, filters short names, keeps evidence and only resends on request', async ({page}, info) => {
  await open(page);
  await page.evaluate(() => {
    const api = window.MAWLauncher, original = api.callBackend;
    const model = {id:'demo', label:'Test', model:'term-model', baseUrl:'https://example.invalid', selected:true};
    window.requests = [];
    let cacheRoot = 'demo/ocr-terms';
    api.callBackend = async (method, data) => {
      if (method === 'get_ocr_term_options') {
        if (data?.action === 'choose') cacheRoot = 'chosen/ocr-terms';
        return {ok:true, cacheRoot, providers:[model]};
      }
      if (method === 'open_containing_folder') {
        window.folderOpened = data.path;
        return {ok:true};
      }
      if (method !== 'run_ocr_terms') return original(method, data);
      window.requests.push(data);
      const draft = await original(method, data);
      const sentence = '在星岛的故事中还有一位叫雾姬的船长';
      const words = ['洛米娜','星岛','雾姬',sentence,'走吧！','洛米娜先生','技能：星岛'];
      if (data.aiProvider) draft.candidates.push(...structuredClone(draft.candidates.slice(0,2)));
      draft.sourceId = 'video-hash';
      draft.aiStatus = data.aiProvider ? 'done' : 'off';
      draft.candidates.forEach((item,i) => {
        item.word = words[i];
        item.events[0].evidence[0].sourceText = i ? sentence : '洛米娜，请把地图拿给我';
        item.reasons = [];
        if (data.aiProvider) {
          if (i < 3 || i >= 5) item.aiAddition = {reason:'专名'};
          else item.ai = {verdict:'reject'};
        }
      });
      return draft;
    };
  });
  await page.locator('#termsOpen').click();
  await expect(page.locator('#termsAi')).toBeChecked();
  await expect(page.locator('#termsPrivacy')).toContainText('example.invalid');
  await page.locator('#termsStorage summary').click();
  await page.locator('#termsChoose').click();
  await expect(page.locator('#termsPath')).toHaveText('chosen/ocr-terms');
  await page.locator('#termsScan').click();
  await expect(page.locator('#termsPath')).toHaveText('chosen/ocr-terms/video-hash');
  await page.locator('#termsFolder').click();
  expect(await page.evaluate(() => window.folderOpened)).toBe('chosen/ocr-terms/video-hash/ocr.json');
  await page.locator('#termsStorage summary').click();
  await page.locator('#termsLimits summary').click();
  const items = page.locator('#termsList article');
  await expect(items).toHaveCount(3);
  await expect(page.locator('#termsVerdict')).toHaveValue('keep');
  await items.first().locator('input[type=checkbox]').check();
  await page.locator('#termsFrequency').fill('5');
  await expect(items).toHaveCount(1);
  await page.locator('#termsMinimum').fill('80');
  await expect(items).toHaveCount(0);
  await page.locator('#termsReset').click();
  await expect(items.first().locator('input[type=checkbox]')).toBeChecked();
  await page.locator('#termsUnfiltered').click();
  await expect(items).toHaveCount(7);
  await expect(items.nth(5).locator('input[type=text]')).toHaveValue('洛米娜先生');
  await page.locator('#termsReset').click();
  await page.locator('#termsVerdict').selectOption('reject');
  await page.locator('#termsLength').clear();
  await page.locator('#termsSentences').uncheck();
  await expect(items).toHaveCount(2);
  await page.locator('#termsReset').click();
  await page.locator('#termsCompact').check();
  const gaps = await page.evaluate(() => {
    const rect = id => document.querySelector(id).getBoundingClientRect();
    return [rect('#termsPrivacy').top - rect('#termsProvider').bottom,
      rect('#termsStorage').top - rect('#termsPrivacy').bottom,
      rect('#termsLength').top - rect('#termsLimits label span').bottom,
      rect('#termsSentences').top - rect('#termsLength').bottom];
  });
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await page.locator('#termsDialog').screenshot({path:info.outputPath('ai.png')});
  await page.locator('#termsClose').click();
  await page.locator('#termsOpen').click();
  await expect(page.locator('#termsStatus')).toContainText('AI 已筛选');
  await page.locator('#termsAi').uncheck();
  await page.locator('#termsRefine').click();
  await expect(page.locator('#termsVerdict')).toBeDisabled();
  await expect(items).toHaveCount(3);
  const requests = await page.evaluate(() => window.requests);
  expect(requests.map(r => r.aiProvider || '')).toEqual(['demo','','']);
  expect(requests.map(r => r.cacheOnly)).toEqual([false,true,true]);
  await page.setViewportSize({width:390,height:800});
  await page.locator('#termsDialog').screenshot({path:info.outputPath('filters.png')});
  expect(await page.locator('#termsDialog .terms-content').evaluate(el => el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
});

test('partial AI review keeps verified library hits visible and labels unchecked rows', async ({page}, info) => {
  await open(page);
  await page.locator('#topicWordsOpen').click();
  await page.locator('#globalWordsText').fill('MAW');
  await page.locator('#globalWordsUse').click();
  await page.evaluate(() => {
    const api = window.MAWLauncher, original = api.callBackend;
    api.callBackend = async (method, data) => {
      if (method === 'get_ocr_term_options') return {ok:true, cacheRoot:'cache',
        providers:[{id:'demo',label:'Demo',model:'term-model',baseUrl:'https://example.invalid'}]};
      const draft = await original(method, data);
      if (method === 'run_ocr_terms') {
        draft.candidates.slice(0,4).forEach((item,i) => { item.ai = {verdict:i === 3 ? 'keep' : 'reject'}; });
        Object.assign(draft, {aiStatus:'partial',aiProcessed:4,aiTotal:5,aiError:{category:'timeout'}});
      }
      return draft;
    };
  });
  await page.locator('#termsOpen').click();
  await page.locator('#termsScan').click();
  await expect(page.locator('#termsStatus')).toContainText('已筛选 4 / 5');
  await expect(page.locator('#termsFilter')).toHaveValue('all');
  await expect(page.locator('#termsList input[type=text]')).toHaveValue('MAW');
  await page.locator('#termsLimits summary').click();
  await page.locator('#termsVerdict').selectOption('unchecked');
  await expect(page.locator('#termsList article')).toHaveCount(1);
  await expect(page.locator('#termsList')).toContainText('AI 未筛选');
  await page.locator('#termsList').scrollIntoViewIfNeeded();
  await page.locator('#termsDialog').screenshot({path:info.outputPath('partial.png')});
});

test('available offline model, download confirmation and cold cache without runtime', async ({page}, info) => {
  await open(page);
  await page.evaluate(() => {
    const api = window.MAWLauncher, original = api.callBackend;
    const [tiny, small] = api.config.ocrModels;
    tiny.offlineReady = false;
    small.offlineReady = true;
    window.downloads = [];
    api.callBackend = async (method, data) => {
      if (method !== 'prepare_ocr_term_model') return original(method, data);
      window.downloads.push(data);
      tiny.offlineReady = true;
      return {ok:true};
    };
  });
  await page.locator('#termsOpen').click();
  await expect(page.locator('#termsModel')).toHaveValue('pp-ocrv6-small');
  await expect(page.locator('#termsModel option').first()).toHaveJSProperty('disabled', true);
  await page.locator('#termsDownloads summary').click();
  await page.locator('#termsDownloadList button').click();
  await expect(page.locator('#termsDownloadQuestion')).toContainText('ModelScope');
  expect(await page.evaluate(() => window.downloads)).toHaveLength(0);
  await page.locator('#termsDialog').screenshot({path:info.outputPath('download.png')});
  await page.locator('#termsDownloadConfirm').click();
  await expect(page.locator('#termsModel')).toHaveValue('pp-ocrv6-tiny');
  expect(await page.evaluate(() => window.downloads[0])).toMatchObject({confirmed:true,modelId:'pp-ocrv6-tiny'});
  await page.locator('#termsClose').click();
  await page.evaluate(() => {
    const api = window.MAWLauncher, original = api.callBackend;
    api.config.ocrRuntime.ready = false;
    window.probes = [];
    api.callBackend = async (method, data) => {
      if (method === 'get_ocr_term_options') return {ok:true,cacheRoot:'demo',hasCache:true,
        providers:[{id:'zhipu',label:'智谱',model:'glm-5.3-flash',baseUrl:'https://example.invalid'}]};
      if (method !== 'run_ocr_terms') return original(method,data);
      window.probes.push(data);
      return {ok:true, cacheHit:true, sourceId:'source', generation:'v1', modelId:'pp-ocrv6-small',
        scan:{fps:0.2}, candidates:[], aiStatus:data.aiProvider ? 'done' : 'off'};
    };
  });
  await page.locator('#termsOpen').click();
  await expect(page.locator('#termsStatus')).toContainText('已复用本地缓存');
  await expect(page.locator('#termsScan')).toBeDisabled();
  await expect(page.locator('#termsLow')).toBeChecked();
  await page.locator('#termsRefine').click();
  await expect(page.locator('#termsStatus')).toContainText('AI 已筛选');
  const probes = await page.evaluate(() => window.probes);
  expect(probes).toHaveLength(2);
  expect(probes[0].aiProvider).toBeUndefined();
  expect(probes[1]).toMatchObject({aiProvider:'zhipu',cacheOnly:true,rescan:false,lowReasoning:true,aiParallelism:5});
  await expect(page.locator('#termsParallel')).toBeChecked();
  await expect(page.locator('#termsConcurrency option')).toHaveCount(9);
  for (const n of [2,10]) {
    await page.locator('#termsConcurrency').selectOption(String(n));
    await page.locator('#termsRefine').click();
    await expect.poll(() => page.evaluate(() => window.probes.at(-1).aiParallelism)).toBe(n);
  }
  await page.locator('#termsParallel').uncheck();
  await expect(page.locator('#termsConcurrency')).toBeHidden();
  await page.locator('#termsRefine').click();
  await expect.poll(() => page.evaluate(() => window.probes.at(-1).aiParallelism)).toBe(1);
});

test('live frame pauses in background and AI streams text while batch is at zero', async ({page}, info) => {
  await open(page);
  await page.evaluate(() => {
    const api = window.MAWLauncher, original = api.callBackend;
    window.polls = [];
    window.phase = 'frame';
    api.callBackend = async (method, data) => {
      if (method === 'get_ocr_term_options') return {ok:true,cacheRoot:'demo',
        providers:[{id:'zhipu',label:'智谱 Coding Plan',model:'glm-5.3-flash',baseUrl:'https://example.invalid'}]};
      if (method === 'get_ocr_term_live') {
        window.polls.push(data.visible);
        if (!data.visible) return {ok:true};
        if (window.phase === 'frame') {
          const canvas = document.createElement('canvas');
          canvas.width=640; canvas.height=360;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle='#26334a'; ctx.fillRect(0,0,640,360);
          ctx.fillStyle='white'; ctx.font='26px sans-serif'; ctx.fillText('前往星核城',240,230);
          return {ok:true, image:canvas.toDataURL('image/jpeg'), tMs:125000};
        }
        if (window.phase === 'multi') return {ok:true,batch:5,batches:11,completed:3,reduced:2,
          verified:['星核城','雾姬','暮光航线','洛米娜'],verifiedCount:4,
          streams:[{batch:5,batches:11,elapsed:4,idle:0,receiving:true,chunks:185,preview:['星核城','风铃草']},
            {batch:6,batches:11,elapsed:2,idle:0,receiving:true,chunks:32,text:'{"keep":[]',preview:['风铃草']}]};
        return {ok:true,batch:1,batches:11,attempt:1,elapsed:18,idle:0,chunks:128,receiving:true,
          preview:window.phase==='ai' ? [] : ['星核城'],
          text:window.phase==='ai' ? '' : '{"keep":[],"reject":[1],"additions":[{"id":1,"word":"星核城","type":"地名","reason":"城市"}]}'};
      }
      if (method !== 'run_ocr_terms') return original(method,data);
      return new Promise(resolve => {
        window.step = phase => {
          window.phase = phase;
          api.onBackendEvent({type:'ocr_terms_status',key:phase==='frame'?'ocr_scan_frame':'ocr_filter_terms',
            operationId:data.operationId,current:phase==='frame'?118:phase==='multi'?90:0,total:phase==='frame'?642:327});
        };
        window.step('frame');
        window.endTask = async () => resolve({...await original(method,data),aiStatus:'failed',
          aiError:{category:'provider_response',status:429}});
      });
    };
  });
  const dialog = page.locator('#termsDialog');
  await page.locator('#termsOpen').click();
  await page.locator('#termsScan').click();
  await expect(page.locator('#termsLiveFrame')).toBeVisible();
  await expect(page.locator('#termsLiveTime')).toContainText('00:02:05');
  expect(await page.evaluate(() => document.querySelector('#termsLive').getBoundingClientRect().top -
    document.querySelector('#termsTiming').getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await dialog.screenshot({path:info.outputPath('live-frame.png')});
  await page.locator('#termsBackground').click();
  await expect.poll(() => page.evaluate(() => window.polls.at(-1))).toBe(false);
  const before = await page.evaluate(() => window.polls.length);
  await page.waitForTimeout(1150);
  expect(await page.evaluate(() => window.polls.length)).toBe(before);
  await page.locator('#termsOpen').click();
  await page.evaluate(() => window.step('ai'));
  await expect(page.locator('#termsDuration')).toContainText('总用时 00:00:');
  await expect(page.locator('#termsDuration')).not.toContainText('00:00:00');
  await expect(page.locator('#termsLiveFrame')).toBeHidden();
  await expect(page.locator('#termsLiveMeta')).toContainText('正在思考');
  await expect(page.locator('#termsLiveMeta')).toContainText('128');
  await expect(page.locator('#termsStatus')).toContainText('0 / 327');
  await page.evaluate(() => { window.phase='content'; });
  await expect(page.locator('#termsLiveText')).toContainText('星核城');
  await expect(page.locator('#termsLiveMeta')).toContainText('1 / 11');
  await expect(page.locator('#termsChips [data-preview]')).toHaveText('星核城');
  await page.locator('#termsRaw summary').click();
  await expect(page.locator('#termsLiveText')).toBeVisible();
  await page.evaluate(() => window.step('multi'));
  await expect(page.locator('#termsChips span')).toHaveCount(5);
  await expect(page.locator('#termsChips [data-preview]')).toHaveText('风铃草');
  await expect(page.locator('#termsLiveMeta')).toContainText('服务限流');
  await expect(page.locator('#termsLiveTime')).toContainText('3 / 11');
  await expect(page.locator('#termsLiveText')).not.toContainText('星核城');
  const gaps = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    return [rect('#termsAiOptions').top - rect('#termsProvider').bottom,
      rect('#termsPrivacy').top - rect('#termsAiOptions').bottom,
      rect('#termsChips').top - rect('#termsSuggestionCount').bottom,
      rect('#termsLiveMeta').top - rect('#termsChips').bottom,
      rect('#termsRaw').top - rect('#termsLiveMeta').bottom,
      rect('#termsChips span:nth-child(2)').left - rect('#termsChips span').right];
  });
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await page.locator('#termsRaw summary').click();
  await dialog.screenshot({path:info.outputPath('live-ai.png')});
  await page.setViewportSize({width:390,height:800});
  await page.locator('#termsChips').scrollIntoViewIfNeeded();
  await dialog.screenshot({path:info.outputPath('live-narrow.png')});
  expect(await dialog.locator('.terms-content').evaluate(el => el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(() => window.endTask());
  await expect(page.locator('#termsStatus')).toContainText('HTTP 429');
  await expect(page.locator('#termsLive')).toBeHidden();
  await expect(page.locator('#termsChips span')).toHaveCount(0);
  const duration = await page.locator('#termsDuration').innerText();
  await page.waitForTimeout(1100);
  await expect(page.locator('#termsDuration')).toHaveText(duration);
});

test('nickname and full name are adjacent, searchable together, and show quoted evidence first', async ({page}, info) => {
  await open(page);
  await page.evaluate(() => {
    const api = window.MAWLauncher, original = api.callBackend;
    api.callBackend = async (method, data) => {
      const draft = await original(method, data);
      if (method !== 'run_ocr_terms') return draft;
      draft.aiStatus = 'done';
      draft.candidates = draft.candidates.slice(0, 3);
      draft.candidates.forEach((item,i) => {
        item.word = ['莱恩', '星港城', '莱恩斯'][i];
        item.ai = {type: i === 1 ? '地名' : '人物', verdict:'keep'};
      });
      const short = draft.candidates[0];
      short.aiAddition = {type:'人物', sources:['莱恩，你来了！']};
      const frames = short.events[0].evidence;
      frames[0].sourceText = '你好，莱恩。';
      frames.push({...frames[0], tMs:12000, frame:'frame-2.jpg', sourceText:'莱恩，你来了！'});
      return draft;
    };
  });
  await page.locator('#termsOpen').click();
  await page.locator('#termsScan').click();
  const rows = page.locator('#termsList article');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('可能的昵称关系 · 莱恩斯');
  await expect(rows.nth(1)).toContainText('可能的昵称关系 · 莱恩');
  await page.locator('#termsSearch').fill('莱恩斯');
  await expect(rows).toHaveCount(2);
  await rows.first().locator('input[type=checkbox]').check();
  await expect(rows.nth(1).locator('input[type=checkbox]')).not.toBeChecked();
  await page.locator('#termsList').scrollIntoViewIfNeeded();
  await page.locator('#termsDialog').screenshot({path:info.outputPath('nickname.png')});
  await rows.first().getByRole('button', {name:'画面证据'}).click();
  await expect(rows.first().locator('.term-evidence')).toContainText('00:00:12 · 莱恩，你来了！');
  await rows.first().getByRole('button', {name:'下一帧'}).click();
  await expect(rows.first().locator('.term-evidence')).toContainText('你好，莱恩。');
  await rows.first().locator('input[type=text]').fill('莱恩斯');
  await expect(rows.first()).toContainText('写法重复');
  await expect(rows.first()).not.toContainText('昵称关系');
});

test('saved episode words follow one path, survive failed admission, and can be copied to a topic', async ({page}, info) => {
  await open(page);
  const dialog = page.locator('#globalWordsDialog');
  const manage = page.locator('#topicWordsOpen');
  const words = dialog.locator('.words-local');
  const library = page.locator('#globalWordsText');
  const path = page.locator('#mediaPath');
  const initial = await path.inputValue();
  const change = value => path.evaluate((node, v) => {
    node.value = v;
    node.dispatchEvent(new Event('input', {bubbles:true}));
  }, value);
  await manage.click();
  await expect(dialog.locator('#episodeBinding')).toContainText('clip.mp4');
  await words.fill('莱恩\n莱恩斯');
  await page.locator('#topicName').fill('人物');
  await page.locator('#topicCreate').click();
  await expect(library).toHaveValue('[人物]\n');
  await page.locator('#topicCopy').click();
  await expect(library).toHaveValue(/\[人物\]\n莱恩\n莱恩斯/);
  await expect(dialog.locator('.words-topics input')).toBeChecked();
  await words.fill('本期嘉宾');
  await expect(dialog.locator('#topicManager')).toBeVisible();
  const gap = await dialog.evaluate(el => {
    const rect = selector => el.querySelector(selector).getBoundingClientRect();
    return Math.min(rect('#globalWordsText').top - rect('#topicManager').bottom,
      rect('#episodeBinding').top - rect('.words-local').bottom);
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await dialog.screenshot({path:info.outputPath('topic-manager.png')});
  await page.locator('#globalWordsUse').click();
  await expect(page.locator('#topicWordsSummary')).toContainText('本期补充');
  await change('D:/other/clip.mp4');
  await manage.click();
  await expect(words).toHaveValue('');
  await expect(library).toHaveValue('[人物]\n莱恩\n莱恩斯');
  await expect(dialog.locator('.words-topics input')).toBeChecked();
  await page.locator('#topicDestination').selectOption('人物');
  await page.locator('#topicCreate').click();
  await expect(library).toBeFocused();
  await page.locator('#globalWordsClose').click();
  await change(initial);
  await manage.click();
  await expect(words).toHaveValue('本期嘉宾');
  await page.setViewportSize({width:390,height:800});
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await dialog.screenshot({path:info.outputPath('topic-mobile.png')});
  await page.locator('#globalWordsClose').click();
  const sent = await page.evaluate(async mediaPath => {
    const api = window.MAWLauncher, sent = [];
    api.callBackend = async (method, payload) => {
      sent.push((payload.settings || payload).hotwordScope);
      return {ok:sent.length !== 2};
    };
    await api.startBackgroundTask('start_batch_transcription', {settings:{}, items:[]});
    await api.startBackgroundTask('start_transcription', {mediaPath});
    await api.startBackgroundTask('start_transcription', {mediaPath});
    return sent;
  }, initial);
  expect(sent.map(s => s.words)).toEqual(['','本期嘉宾','本期嘉宾']);
  await change('D:/other/clip.mp4');
  await change(initial);
  await manage.click();
  await expect(words).toHaveValue('');
  await expect(dialog.locator('.words-topics input')).toBeChecked();
});

test('series entry sends the current single-media configuration without starting recognition', async ({page}) => {
  await open(page);
  await page.evaluate(() => {
    const api = window.MAWLauncher, original = api.callBackend;
    api.callBackend = async (method, data) => {
      if (method !== 'open_series_review') return original(method, data);
      window.seriesRequest = { media: data.mediaPath, multi: data.seriesMulti, auto: 'autoPostprocess' in data };
      return {ok:true};
    };
  });
  await page.locator('#seriesOpen').click();
  await expect.poll(() => page.evaluate(() => window.seriesRequest)).toEqual({
    media:expect.stringMatching(/clip\.mp4$/),multi:null,auto:false
  });
  const entry = page.locator('#seriesOpen'), next = page.locator('#termsOpen');
  const a = await entry.boundingBox(), b = await next.boundingBox();
  expect(b.y-a.y-a.height).toBeGreaterThanOrEqual(8);
});
