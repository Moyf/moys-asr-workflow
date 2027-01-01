import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

test('topic links flow into single and batch jobs without copying shared terms', async ({ page }, info) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length);
  await page.locator('#advancedExpand').click();
  const open = page.locator('#topicWordsOpen'), dialog = page.locator('#globalWordsDialog');
  await open.click();
  const field = page.locator('#globalWordsText'), example = page.locator('#globalWordsExample');
  await expect(field).toHaveValue('');
  await expect(example).toBeVisible();
  expect(await example.evaluate(el => el.getBoundingClientRect().left -
    document.querySelector('#globalWordsTitle').getBoundingClientRect().right)).toBeGreaterThanOrEqual(8);
  await dialog.screenshot({ path: info.outputPath('topics-launcher-empty.png') });
  await example.click();
  await expect(example).toBeHidden();
  await expect(field).toHaveValue(await field.getAttribute('placeholder'));
  await expect(dialog.locator('.words-topics input')).toHaveCount(4);
  await dialog.locator('input[value="明日方舟"]').check();
  await expect(dialog.locator('.words-preview')).toHaveText('M3、阿米娅、凯尔希、维什戴尔、Moy、小墨、GitHub、Obsidian');
  await dialog.screenshot({ path: info.outputPath('topics-launcher-example.png') });
  await page.locator('#globalWordsClose').click();
  await open.click();
  await expect(example).toBeVisible();
  await expect(field).toHaveValue('');
  await field.fill('Moy\n[原神]\n芙宁娜 | 福宁娜\n那维莱特\n[游戏通用] 大招\n[其他]\n不共享');
  await dialog.locator('input[value="原神"]').check();
  await dialog.locator('input[value="游戏通用"]').check();
  await dialog.locator('.words-local').fill('本期嘉宾\nMoy');
  await dialog.locator('summary').click();
  await expect(dialog.locator('.words-preview')).toHaveText('本期嘉宾、Moy、芙宁娜、那维莱特、大招');
  expect(await page.locator('#globalWordsScope').evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  await dialog.screenshot({ path: info.outputPath('topics-launcher.png') });
  await page.locator('#globalWordsUse').click();
  await expect(page.locator('#topicWordsSummary')).toContainText('原神 + 游戏通用');
  await page.locator('#recognitionCard').screenshot({ path: info.outputPath('topics-card.png') });
  const scope = { include_global: true, topics: ['原神', '游戏通用'], words: '本期嘉宾\nMoy' };
  const start = () => page.evaluate(async () => {
    const api = window.MAWLauncher;
    const sent = [];
    api.callBackend = async (method, data) => { sent.push(data.settings || data); return { ok: sent.length !== 1 }; };
    await api.startBackgroundTask('start_transcription', {});
    await api.startBackgroundTask('start_batch_transcription', { settings: {}, items: [] });
    await api.startBackgroundTask('start_transcription', {});
    return sent;
  });
  const requests = await start();
  expect(requests).toHaveLength(3);
  for (const body of requests.slice(0, 2)) {
    expect(body).toMatchObject({ hotwordScope: scope, hotwordRevision: expect.any(String) });
    expect(JSON.stringify(body)).not.toContain('芙宁娜');
  }
  expect(requests[2].hotwordScope).toEqual({ ...scope, words: '' });
  await open.click();
  await expect(dialog.locator('input[value="原神"]')).toBeChecked();
  await expect(dialog.locator('.words-local')).toHaveValue('');
  await page.locator('#topicWordsClear').click();
  expect(await start()).toEqual([{}, {}, {}]);
});

test('multi-ASR shows Configure only while enabled and stays out of batch', async ({ page }, info) => {
  await disableLauncherStartupCard(page);
  await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
  await completeStaticLauncherDiscovery(page);
  await page.locator('#advancedExpand').click();
  const configure = page.getByRole('button', { name: '配置 多重转写对比' });
  const sheet = page.locator('#multiAsrSheet');
  const toggle = page.locator('#multiAsrEnabled');
  const inside = page.locator('#multiAsrSheetEnabled');
  await expect(page.locator('#multiAsrSummary')).toHaveText('比较不同模型的结果');
  const card = page.locator('#recognitionCard');
  const height = (await card.boundingBox()).height;
  await expect(page.locator('#multiAsrConfigure')).toBeHidden();
  await card.screenshot({ path: info.outputPath('multi-asr-off.png') });
  await toggle.check();
  await expect(sheet).toHaveAccessibleName('多重转写对比');
  await expect(inside).toBeChecked();
  await expect(page.locator('#multiAsrProvider1')).toBeFocused();
  await page.locator('#multiAsrWords').fill('MAW');
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(toggle).toBeFocused();
  await expect(configure).toBeVisible();
  await configure.click();
  await expect(page.locator('#multiAsrWords')).toHaveValue('MAW');
  await inside.uncheck();
  await page.locator('#multiAsrDone').click();
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeFocused();
  await expect(page.locator('#multiAsrConfigure')).toBeHidden();
  await toggle.check();
  await expect(page.locator('#multiAsrWords')).toHaveValue('MAW');
  await page.locator('#multiAsrDone').click();
  await expect(toggle).toBeChecked();
  await expect(page.locator('#multiAsrSummary')).toHaveText('2 × ASR');
  expect((await card.boundingBox()).height).toBe(height);
  await card.screenshot({ path: info.outputPath('multi-asr-card.png') });
  const gap = await toggle.evaluate(el => el.getBoundingClientRect().left -
    document.querySelector('#multiAsrConfigure').getBoundingClientRect().right);
  expect(gap).toBeGreaterThanOrEqual(8);
  await configure.click();
  await expect(inside).toBeChecked();
  await page.mouse.click(page.viewportSize().width - 8, 100);
  await expect(sheet).toBeHidden();
  await expect(configure).toBeFocused();
  await page.locator('#navBatch').click();
  await expect(toggle).toBeHidden();
  await expect(page.locator('#multiAsrConfigure')).toBeHidden();
  await page.locator('#navTranscribe').click();
  await expect(toggle).toBeChecked();
  await configure.click();
  await page.locator('#multiAsrClose').click();
  await expect(sheet).toBeHidden();
  await toggle.uncheck();
  await expect(page.locator('#multiAsrConfigure')).toBeHidden();
});

test('single media can opt into two or more distinct ASR models and preserve choices', async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length);
  await page.locator('#advancedExpand').click();
  const toggle = page.locator('#multiAsrEnabled');
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  const sheet = page.locator('#multiAsrSheet');
  const panel = page.locator('#multiAsrOptions');
  await expect(panel).toBeVisible();
  await expect(page.locator('#multiAsrSheetEnabled')).toBeChecked();
  await expect(page.locator('#multiAsrSummary')).toHaveText('2 × ASR');
  const picks = panel.locator('select[id^=multiAsrSource]');
  await expect(picks).toHaveCount(1);
  const second = panel.getByRole('combobox', { name: 'ASR 2 供应商' });
  await expect(second).toHaveValue('qwen');
  await expect(second.locator('option[value=deepseek]')).toHaveCount(0);
  await expect(panel.getByRole('combobox', { name: 'ASR 2 模型' })).toHaveValue(/qwen-audio-3\.1/);
  await expect(picks.first().locator('option')).toHaveCount(3); // excludes the base
  await page.locator('#multiAsrAdd').click();
  await expect(picks).toHaveCount(2);
  await expect(picks.first().locator('option')).toHaveCount(2); // excludes the other Qwen choice
  const third = panel.getByRole('combobox', { name: 'ASR 3 供应商' });
  await expect(third).toBeFocused();
  await third.selectOption('moss');
  await expect(third).toBeFocused();
  await expect(second.locator('option[value=moss]')).toBeDisabled();
  await expect(picks.nth(1).locator('option')).toHaveCount(1);
  await expect(picks.nth(1)).toHaveValue(/moss-transcribe/);
  await expect(picks.first().locator('option')).toHaveCount(3);
  await third.selectOption('openai');
  await expect(second.locator('option[value=moss]')).toBeEnabled();
  await picks.nth(1).selectOption({ label: 'gpt-4o-transcribe' });
  await expect(picks.nth(1)).toBeFocused();
  expect(await picks.nth(1).locator('option').evaluateAll(items => items.every(n => JSON.parse(n.value)[0] === 'openai'))).toBe(true);
  await page.locator('#multiAsrJudge').selectOption('off');
  await page.locator('#multiAsrWords').fill('Orca, MAW');
  for (const width of [1120, 640, 480]) {
    await page.setViewportSize({width, height:width === 480 ? 1300 : 850});
    await panel.scrollIntoViewIfNeeded();
    const metrics = await panel.evaluate(el => {
      const boxes = Array.from(el.children).filter(n => n.offsetHeight > 3 && n.tagName !== 'LEGEND').map(n => n.getBoundingClientRect());
      const controls = Array.from(el.querySelectorAll('#multiAsrSources select')).map(n => n.getBoundingClientRect());
      const [provider, model, next] = controls;
      const horizontal = Math.abs(provider.top - model.top) < 1;
      const gaps = boxes.slice(1).map((r,i)=>r.top-boxes[i].bottom);
      gaps.push(horizontal ? model.left - provider.right : model.top - provider.bottom, next.top - model.bottom);
      return {overflow:el.scrollWidth-el.clientWidth, gaps, horizontal};
    });
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(metrics.horizontal).toBe(width !== 480);
    expect(Math.min(...metrics.gaps)).toBeGreaterThanOrEqual(8);
    await sheet.screenshot({path:info.outputPath('models-'+width+'.png')});
    const bounds = await sheet.boundingBox();
    expect(bounds.x).toBe(0);
    expect(bounds.height).toBe(page.viewportSize().height);
    expect(bounds.width).toBeLessThan(width);
  }
  await page.locator('#multiAsrDone').click();
  await expect(toggle).toBeFocused();
  await toggle.uncheck();
  await expect(panel).toBeHidden();
  await toggle.check();
  await expect(page.locator('#multiAsrWords')).toHaveValue('Orca, MAW');
  await expect(third).toHaveValue('openai');
  await expect(picks.nth(1)).toHaveValue(/gpt-4o-transcribe/);
  await panel.locator('#multiAsrSources button').click();
  await expect(picks).toHaveCount(1);
  await expect(second).toBeFocused();
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(panel.getByRole('combobox', { name: 'ASR 2 Provider' })).toHaveValue('qwen');
  await expect(panel.getByRole('combobox', { name: 'ASR 2 Model' })).toHaveValue(/qwen-audio-3\.1/);
  expect(errors).toEqual([]);
});

test('all six lanes stay distinct when changing the base model', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.locator('#advancedExpand').click();
  await page.locator('#multiAsrEnabled').check();
  const add = page.locator('#multiAsrAdd');
  for (let i = 2; i < 6; i++) await add.click();
  await expect(add).toBeHidden();
  const picks = page.locator('select[id^=multiAsrSource]');
  const values = () => picks.evaluateAll(nodes => nodes.map(n => n.value));
  const before = await values();
  expect(new Set(before).size).toBe(5);
  await page.locator('#multiAsrDone').click();
  await page.locator('#asrConfigure').click();
  await page.locator('#model').selectOption('qwen-audio-3.1-asr-flash-filetrans');
  await page.locator('#asrModelDone').click();
  await page.locator('#multiAsrConfigure').click();
  await expect(page.locator('#multiAsrSources strong').last()).toContainText('qwen-audio-3.1-asr');
  expect(await values()).toEqual(before.slice(1));
  await expect(add).toBeVisible();
  await add.click();
  expect(new Set(await values()).size).toBe(5);
  expect(await values()).not.toContain(before[0]);
});

test('declining does not upload, accepting submits only selected model IDs, shared terms and referee', async ({ page }, info) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(cfg => {
    window.__starts = [];
    window.pywebview = { api: new Proxy({}, { get(_, method) {
      if (method === 'then') return undefined;
      if (method === 'get_config') return async () => cfg;
      if (method === 'get_recent_projects') return async () => ({ ok: true, entries: [] });
      if (method === 'default_output') return async () => ({ ok: true, path: 'C:/media/lesson.srt' });
      if (method === 'get_audio_tracks') return async () => ({ ok: false });
      if (method === 'start_transcription') return async payload => {
        window.__starts.push(payload);
        if (window.__starts.length === 1) return { ok: false, code: 'multi_asr_invalid', detail: 'ASR 2 · 演示反馈' };
        return { ok: true, outputPath: 'C:/media/lesson.srt' };
      };
      return async () => ({ ok: true });
    } }) };
  }, config);
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'C:/media/lesson.wav' }));
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('fixture');
  await page.locator('#asrModelDone').click();
  await page.locator('#advancedExpand').click();
  await page.locator('#multiAsrEnabled').check();
  await page.locator('#multiAsrAdd').click();
  await page.locator('#multiAsrWords').fill('Moy, MAW');
  await page.locator('#multiAsrJudge').selectOption('deepseek');
  await page.locator('#multiAsrProvider2').selectOption('openai');
  await page.locator('#multiAsrSource2').selectOption({ label: 'gpt-4o-mini-transcribe' });
  await page.locator('#multiAsrDone').click();
  const expected = [
    { providerId: 'qwen', modelId: 'qwen-audio-3.1-asr-flash-filetrans' },
    { providerId: 'openai', modelId: 'gpt-4o-mini-transcribe' },
  ];
  const prompt = page.locator('#batchConfirmMessage');
  await page.locator('#start').click();
  await expect(prompt).toContainText('lesson.wav');
  await expect(prompt).toContainText('3.');
  await expect(prompt).toContainText('OpenAI 格式通用接口 · gpt-4o-mini-transcribe');
  await expect(prompt).toContainText('DeepSeek');
  await page.locator('#batchConfirmModal .batch-confirm-card').screenshot({ path: info.outputPath('confirm.png') });
  expect(await page.locator('#batchConfirmYes').evaluate(el => el.getBoundingClientRect().top -
    document.querySelector('#batchConfirmMessage').getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await page.locator('#batchConfirmNo').click();
  expect(await page.evaluate(() => window.__starts)).toEqual([]);
  await page.locator('#start').click();
  await expect(prompt).toBeVisible();
  await page.evaluate(() => { document.getElementById('multiAsrWords').value = '新词'; });
  await page.locator('#batchConfirmYes').click();
  await expect(page.locator('#multiAsrWarning')).toContainText('已变化');
  await expect(page.locator('#multiAsrWarning')).toBeVisible();
  expect(await page.evaluate(() => window.__starts)).toEqual([]);
  await page.locator('#multiAsrConfigure').click();
  await page.locator('#multiAsrWords').fill('Moy, MAW');
  await page.locator('#multiAsrDone').click();
  await expect(page.locator('#multiAsrWarning')).toBeHidden();
  await page.locator('#start').click();
  await page.locator('#batchConfirmYes').click();
  await expect(page.locator('#multiAsrWarning')).toContainText('ASR 2 · 演示反馈');
  const submitted = await page.evaluate(() => window.__starts.map(item => item.multiAsr));
  expect(submitted).toEqual([{ confirmed: true, models: expected, hotwords: 'Moy, MAW', referee: 'deepseek',
    expectedModel: expect.any(String) }]);
  await page.locator('#start').click();
  await page.locator('#batchConfirmYes').click();
  await expect.poll(() => page.evaluate(() => window.__starts.length)).toBe(2);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'done', taskState: 'succeeded', result: {
    srtPath: 'C:/media/lesson.srt', jsonPath: 'C:/media/lesson.mosp', asrSmartPath: 'C:/media/lesson.smart.mosp',
    asrReportPath: 'C:/media/lesson.asr-differences.html', asrSource1Path: 'C:/media/lesson.asr-1.mosp',
  } }));
  const delivery = page.locator('#transcriptionResult');
  await expect(delivery).toBeVisible();
  await expect(delivery.locator('#multiAsrDelivery')).toContainText('各路原稿');
  await expect(delivery.getByRole('button', { name: /智能筛选版.*lesson.smart.mosp/ })).toBeVisible();
  await expect(delivery.getByRole('button', { name: /分歧报告.*lesson.asr-differences/ })).toBeVisible();
  await expect(delivery.locator('.asr-cost')).toHaveCount(0);
  await page.locator('#taskProgress').screenshot({ path: info.outputPath('delivery.png') });
  const gaps = await delivery.evaluate(el => {
    const boxes = ['.result-heading', '#multiAsrDelivery', '#transcriptionResultFiles .result-file']
      .map(id => el.querySelector(id).getBoundingClientRect());
    return boxes.slice(1).map((box, i) => box.top - boxes[i].bottom);
  });
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await page.locator('#nextTranscription').click();
  await expect(page.locator('#multiAsrDelivery')).not.toBeVisible();
});
