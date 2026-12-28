import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

test('single media can opt into two or more distinct ASR models and preserve choices', async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length);
  const toggle = page.locator('#multiAsrEnabled');
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  const panel = page.locator('#multiAsrOptions');
  await expect(panel).toBeVisible();
  await expect(page.locator('#multiAsrSummary')).toHaveText('2 × ASR');
  const picks = panel.locator('#multiAsrSources select');
  await expect(picks).toHaveCount(1);
  await page.locator('#multiAsrAdd').click();
  await expect(picks).toHaveCount(2);
  expect(new Set(await picks.evaluateAll(nodes => nodes.map(n => n.value))).size).toBe(2);
  await page.locator('#multiAsrJudge').selectOption('off');
  await page.locator('#multiAsrWords').fill('Orca, MAW');
  for (const width of [1120, 640]) {
    await page.setViewportSize({width, height:850});
    await panel.scrollIntoViewIfNeeded();
    const metrics = await panel.evaluate(el => {
      const boxes = Array.from(el.children).filter(n => n.offsetHeight > 3 && n.tagName !== 'LEGEND').map(n => n.getBoundingClientRect());
      return {overflow:el.scrollWidth-el.clientWidth, gaps:boxes.slice(1).map((r,i)=>r.top-boxes[i].bottom)};
    });
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(Math.min(...metrics.gaps)).toBeGreaterThanOrEqual(8);
    await page.locator('#recognitionCard').screenshot({path:info.outputPath('models-'+width+'.png')});
  }
  await panel.locator('#multiAsrSources button').click();
  await expect(picks).toHaveCount(1);
  await toggle.uncheck();
  await expect(panel).toBeHidden();
  await toggle.check();
  await expect(page.locator('#multiAsrWords')).toHaveValue('Orca, MAW');
  expect(errors).toEqual([]);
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
  await page.locator('#multiAsrEnabled').check();
  await page.locator('#multiAsrAdd').click();
  await page.locator('#multiAsrWords').fill('Moy, MAW');
  await page.locator('#multiAsrJudge').selectOption('deepseek');
  const expected = await page.locator('#multiAsrSources select').evaluateAll(items => items.map(item => {
    const [providerId, modelId] = JSON.parse(item.value);
    return { providerId, modelId };
  }));
  const prompt = page.locator('#batchConfirmMessage');
  await page.locator('#start').click();
  await expect(prompt).toContainText('lesson.wav');
  await expect(prompt).toContainText('3.');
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
  expect(await page.evaluate(() => window.__starts)).toEqual([]);
  await page.locator('#multiAsrWords').fill('Moy, MAW');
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
