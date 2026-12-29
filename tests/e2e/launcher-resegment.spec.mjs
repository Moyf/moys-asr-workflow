import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

const launcherUrl = launcherFixtureUrl();

test('resegment exposes optional limits, persists the plan and measures field spacing', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length);
  await page.locator('#navAI').click();
  await page.locator('#toolboxResegmentTab').click();
  const options = page.locator('#postprocessResegmentOptions');
  const maximum = page.locator('#postprocessResegmentMaxChars');
  const mode = page.locator('#postprocessResegmentLimitMode');
  const settings = () => page.evaluate(() => window.MAWLauncher.getAutoPostprocessPayload().steps.find(s => s.id === 'resegment'));
  await expect(options).toBeVisible();
  await expect(mode).toHaveValue('inherit');
  await expect(maximum).toBeHidden();
  const directory = process.env.MAW_RESEGMENT_ARTIFACT_DIR;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    await options.scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(directory, 'launcher-inherit-zh.png') });
  }
  await page.evaluate(() => {
    document.getElementById('maxLen').value = '23';
    document.getElementById('maxWords').value = '9';
  });
  expect(await settings()).toMatchObject({ limitMode: 'inherit', asrMaxLen: '23', asrMaxWords: '9' });
  await mode.selectOption('custom');
  await maximum.fill('15');
  expect(await settings()).toMatchObject({ limitMode: 'custom', maxChars: '15' });
  await mode.selectOption('unlimited');
  await expect(maximum).toBeHidden();
  expect(await settings()).toMatchObject({ limitMode: 'unlimited', maxChars: 0 });
  await mode.selectOption('inherit');
  await expect(page.locator('#postprocessResegmentLimitHint')).toContainText('SRT');
  await mode.selectOption('custom');
  await expect(page.locator('#maxLen')).toHaveValue('23');
  await page.locator('#toolboxProofreadTab').click();
  await expect(options).toBeHidden();
  await page.locator('#toolboxResegmentTab').click();
  await expect(maximum).toHaveValue('15');
  await options.scrollIntoViewIfNeeded();
  const distances = await options.evaluate(node => {
    const rect = e => e.getBoundingClientRect();
    let previous = node.previousElementSibling;
    while (previous && !rect(previous).height) previous = previous.previousElementSibling;
    previous ||= node.closest('.toolbox-panel').querySelector('.llm-title-row');
    const select = node.querySelector('select');
    const label = node.querySelector('label[for="postprocessResegmentMaxChars"]');
    const input = node.querySelector('input');
    const hint = node.querySelector('.hint');
    let next = node.nextElementSibling;
    while (next && !rect(next).height) next = next.nextElementSibling;
    next ||= node.parentElement.nextElementSibling;
    return { above: rect(node).top - rect(previous).bottom, selectAfterLabel: rect(select).top - rect(node.querySelector('label')).bottom, customAfterSelect: rect(label).top - rect(select).bottom, inputAfterLabel: rect(input).top - rect(label).bottom, hintAfterInput: rect(hint).top - rect(input).bottom, below: rect(next).top - rect(node).bottom };
  });
  for (const [key, value] of Object.entries(distances)) expect(value, key).toBeGreaterThanOrEqual(8);
  if (directory) {
    writeFileSync(path.join(directory, 'ui-spacing.json'), JSON.stringify(distances, null, 2));
    await page.screenshot({ path: path.join(directory, 'launcher-resegment.png') });
  }
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(page.locator('label[for="postprocessResegmentMaxChars"]')).toHaveText('Maximum characters');
  await expect(mode.locator('option:checked')).toHaveText('Custom character limit');
  if (directory) await page.screenshot({ path: path.join(directory, 'launcher-resegment-en.png') });
  await page.setViewportSize({ width: 720, height: 900 });
  await options.scrollIntoViewIfNeeded();
  await expect(maximum).toBeVisible();
  if (directory) await page.screenshot({ path: path.join(directory, 'launcher-resegment-narrow.png') });
  await mode.selectOption('inherit');
  await expect(maximum).toBeHidden();
  await expect(page.locator('#postprocessResegmentLimitHint')).toContainText('project');
  if (directory) await page.screenshot({ path: path.join(directory, 'launcher-inherit.png') });
});

test('resegment summary compares the two actual files, follows settings and handles partial results', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length);
  const directory = process.env.MAW_RESEGMENT_ARTIFACT_DIR;
  if (directory) mkdirSync(directory, { recursive: true });
  const image = async name => {
    if (directory) await page.screenshot({ path: path.join(directory, name + '.png') });
  };
  await page.locator('#navAI').click();
  await page.locator('#toolboxResegmentTab').click();
  await page.locator('#openResegmentSettings').click();
  await expect(page.locator('#maxLen')).toBeVisible();
  await page.locator('#maxLen').fill('24');
  await page.locator('#maxWords').fill('10');
  await page.locator('#navAI').click();
  await page.locator('#toolboxResegmentTab').click();
  await expect(page.locator('#openResegmentSettings')).toContainText('24 字 / 10 词');
  await page.locator('#toolboxInputPath').fill('input.mosp');
  await page.evaluate(() => {
    const call = window.MAWLauncher.callBackend;
    window.__summaryCalls = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'run_llm_postprocess') {
        window.__summaryCalls.push({ method, payload });
        const partial = payload.generateComparison;
        return {
          ok: true, sourceProjectPath: payload.projectPath, projectPath: partial ? 'out.mosp' : 'step.mosp',
          comparisonPath: partial ? 'step.html' : '', diagnosticPath: partial ? 'record.md' : '',
          warnings: ['第 2 批请复核。'], stats: { sourceCues: 209, outputCues: 211, localChanges: 17,
            aiChanges: partial ? 2 : 0, reviewBatches: 1, fallbackBatches: partial ? 1 : 0 },
        };
      }
      if (method === 'open_compare_tool' || method === 'open_file') {
        window.__summaryCalls.push({ method, payload });
        return { ok: true };
      }
      return call(method, payload);
    };
  });
  const summary = page.locator('#toolboxResegmentSummary');
  const compare = summary.getByRole('button', { name: '查看处理前后对比' });
  const generate = page.locator('#postprocessGenerateComparison');
  await generate.uncheck();
  await page.locator('#runLlmPostprocess').click();
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('重新断句完成');
  await expect(summary).toContainText('原字幕 209 条 → 处理后 211 条');
  await expect(summary).toContainText('本地规则调整 17 处');
  await expect(summary).toContainText('AI 额外调整 0 处');
  await expect(summary).toContainText('有 1 批结果建议复核');
  await expect(summary.locator('.notes')).toBeHidden();
  await expect(compare).toBeInViewport();
  await compare.click();
  expect(await page.evaluate(() => window.__summaryCalls)).toMatchObject([
    { method: 'run_llm_postprocess', payload: { limitMode: 'inherit', asrMaxLen: '24', asrMaxWords: '10' } },
    { method: 'open_compare_tool', payload: { paths: ['input.mosp', 'step.mosp'] } },
  ]);
  const measure = () => summary.evaluate(node => {
    const [heading, counts] = node.querySelectorAll('.resegment-summary-row');
    const box = node.parentElement.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    return { top: rect.top - box.top, bottom: box.bottom - rect.bottom,
      gap: counts.getBoundingClientRect().top - heading.getBoundingClientRect().bottom,
      overflow: node.scrollWidth - node.clientWidth };
  });
  const metrics = [await measure()];
  await image('summary-zh');
  await summary.locator('summary').click();
  await expect(summary.locator('.notes')).toBeVisible();
  await page.locator('#toolboxProofreadTab').click();
  await expect(summary).toBeHidden();
  await page.locator('#toolboxResegmentTab').click();
  await generate.check();
  await page.locator('#runLlmPostprocess').click();
  await expect(summary).toContainText('重新断句部分完成');
  await expect(summary).toContainText('AI 额外调整 2 处');
  await compare.click();
  expect(await page.evaluate(() => window.__summaryCalls.at(-1))).toMatchObject({ method: 'open_file', payload: { path: 'step.html' } });
  await summary.locator('summary').click();
  await expect(summary.locator('.notes')).toContainText('record.md');
  await image('summary-partial');
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await expect(summary).toContainText('Resegmentation partially complete');
  await page.setViewportSize({ width: 720, height: 900 });
  await summary.scrollIntoViewIfNeeded();
  await expect(summary.getByRole('button', { name: 'Compare before and after' })).toBeVisible();
  metrics.push(await measure());
  await image('summary-en-narrow');
  if (directory) writeFileSync(path.join(directory, 'summary-spacing.json'), JSON.stringify(metrics));
  for (const { top, bottom, gap, overflow } of metrics) {
    expect(Math.min(top, bottom, gap)).toBeGreaterThanOrEqual(8);
    expect(overflow).toBeLessThanOrEqual(1);
  }
});

test('automatic resegmentation keeps the correct comparison through later steps and clears stale results', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  const directory = process.env.MAW_RESEGMENT_ARTIFACT_DIR;
  if (directory) mkdirSync(directory, { recursive: true });
  await page.evaluate(() => {
    const api = window.MAWLauncher;
    const dispatch = api.onBackendEvent;
    api.onBackendEvent = event => {
      if (event.type !== 'done' || event.result?.jsonPath !== 'D:\\Demo\\clip.json') dispatch(event);
    };
    const call = api.callBackend;
    api.callBackend = async (method, payload) => {
      if (method !== 'open_compare_tool') return call(method, payload);
      window.__autoCompared = payload.paths;
      return { ok: true };
    };
    api.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\one.wav' });
  });
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('test-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#settingsButton').click();
  await page.locator('#themeDark').click();
  await page.locator('#navTranscribe').click();
  await page.locator('#start').click();
  const send = event => page.evaluate(data => window.MAWLauncher.onBackendEvent(data), event);
  const summary = page.locator('#transcriptionResegmentSummary');
  await send({ type: 'postprocess_pipeline', stage: 'step_done', step: 'resegment' });
  await send({ type: 'postprocess_pipeline', stage: 'step_done', step: 'translate' });
  await send({ type: 'postprocess_pipeline', stage: 'done', resegmentSummary: {
    stats: { sourceCues: 22, outputCues: 19, localChanges: 2, aiChanges: 3, reviewBatches: 0, fallbackBatches: 0 },
    paths: ['proofread.mosp', 'resegment.mosp'],
  } });
  await send({ type: 'done', result: { jsonPath: 'translated.mosp', srtPath: 'translated.srt' } });
  await expect(summary).toContainText('AI 额外调整 3 处');
  await expect(summary).not.toContainText('建议复核');
  await summary.getByRole('button').click();
  expect(await page.evaluate(() => window.__autoCompared)).toEqual(['proofread.mosp', 'resegment.mosp']);
  const gap = await summary.evaluate(node => node.getBoundingClientRect().top
    - Math.max(...[...node.parentElement.querySelectorAll('.result-actions,.result-chain')].map(s => s.getBoundingClientRect().bottom)));
  expect(gap).toBeGreaterThanOrEqual(8);
  if (directory) {
    writeFileSync(path.join(directory, 'auto-spacing.json'), JSON.stringify({ gap }));
    await page.screenshot({ path: path.join(directory, 'summary-auto.png') });
  }
  await page.locator('#start').click();
  await send({ type: 'postprocess_pipeline', stage: 'done', resegmentSummary: { stats: { requests: 4 } } });
  await send({ type: 'done', result: { jsonPath: 'new.mosp', srtPath: 'new.srt' } });
  await expect(summary).toBeHidden();
});

test('resegment settings follow the transcription fields from the automatic drawer without overriding custom values', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length);
  await page.evaluate(() => {
    // An unconfigured provider routes to AI settings before the drawer opens.
    const api = window.MAWLauncher;
    const call = api.callBackend;
    api.config.postprocessProviders.forEach(p => Object.assign(p, { verified: true, hasApiKey: true }));
    api.callBackend = async (method, payload) => method === 'get_config' ? api.config : call(method, payload);
  });
  await page.locator('#autoPostprocessEnabled').check();
  const configure = page.locator('#configureAutoResegment');
  const drawer = page.locator('#postprocessSheet');
  await configure.click();
  await drawer.locator('#openResegmentSettings').click();
  await expect(drawer).toBeHidden();
  await expect(page.locator('#maxLen')).toBeVisible();
  await page.locator('#maxLen').fill('27');
  await page.locator('#maxWords').fill('8');
  await page.locator('#navTranscribe').click();
  await configure.click();
  await expect(drawer.locator('#openResegmentSettings')).toContainText('27 字 / 8 词');
  await drawer.locator('#postprocessResegmentLimitMode').selectOption('custom');
  await drawer.locator('#postprocessResegmentMaxChars').fill('14');
  await drawer.locator('#postprocessSheetToolbox').click();
  await expect(page.locator('#pageToolbox #postprocessResegmentMaxChars')).toHaveValue('14');
  await expect(page.locator('#maxLen')).toHaveValue('27');
  await expect(page.locator('#maxWords')).toHaveValue('8');
});

test('batch summaries stay with the matching file and its own comparison', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.addBatchPaths);
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('test-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#navBatch').click();
  await page.evaluate(() => {
    const api = window.MAWLauncher;
    const call = api.callBackend;
    api.callBackend = async (method, payload) => {
      if (method === 'open_file') window.__batchCompared = payload.path;
      else if (method !== 'start_batch_transcription') return call(method, payload);
      return { ok: true };
    };
    api.addBatchPaths(['D:\\Demo\\first.mp3', 'D:\\Demo\\second.mp3']);
  });
  await page.locator('#startBatch').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'batch_done', status: 'done', outcomes: [
      { id: 'batch-1', status: 'done', srtPath: 'first.srt', postprocessStatus: 'partial', resegmentSummary: {
        stats: { sourceCues: 6, outputCues: 8, localChanges: 1, aiChanges: 0, reviewBatches: 1, fallbackBatches: 1 },
        comparisonPath: 'first.html',
      } },
      { id: 'batch-2', status: 'done', srtPath: 'second.srt' },
    ],
  }));
  const rows = page.locator('#batchQueue .batch-row');
  const summary = rows.first().locator('.resegment-summary');
  await expect(summary).toContainText('重新断句部分完成');
  await expect(rows.first().locator('.batch-status')).toHaveClass(/partial/);
  await expect(rows.first().locator('.batch-status .i')).toHaveCount(0);
  await expect(rows.last().locator('.batch-status.done .i')).toHaveCount(1);
  await expect(rows.last().locator('.resegment-summary')).toHaveCount(0);
  await summary.getByRole('button').click();
  expect(await page.evaluate(() => window.__batchCompared)).toBe('first.html');
  const gap = await summary.evaluate(node => node.getBoundingClientRect().top - node.previousElementSibling.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  const directory = process.env.MAW_RESEGMENT_ARTIFACT_DIR;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'batch-spacing.json'), JSON.stringify({ gap }));
    await page.screenshot({ path: path.join(directory, 'summary-batch.png') });
  }
});
