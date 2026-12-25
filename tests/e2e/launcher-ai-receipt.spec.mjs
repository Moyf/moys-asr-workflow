import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

const edit = { host: 'launcher', trigger: 'direct', source: 'internal', policy: 'partial', status: 'applied',
  total: 3, appliedCount: 2, skippedCount: 1, taskId: 'private-id', results: [{ reason: 'private-detail' }] };
const cleared = { ...edit, policy: 'atomic', appliedCount: 0, skippedCount: 3,
  output: { mode: 'secondary', secondaryAction: 'cleared', secondaryBefore: 2, secondaryAfter: 0, mainChanged: 0 } };

test.beforeEach(async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true'
    && window.MAWLauncher?.config?.postprocessProviders?.length);
});

async function runTool(page, tab, response) {
  await page.locator('#navToolbox').click();
  await page.locator(tab).click();
  await page.locator('#toolboxInputPath').fill('source.mosp');
  await page.evaluate(data => {
    const runtime = window.MAWLauncher;
    const original = runtime.callBackend;
    runtime.callBackend = (method, payload) => method === 'run_llm_postprocess'
      ? Promise.resolve(data) : original(method, payload);
  }, response);
  await page.locator('#runLlmPostprocess').click();
  const result = page.locator('#toolboxResultText');
  await expect(result).toContainText('处理完成');
  return result;
}

test('toolbox reports a cleared track on the new project without claiming a text edit', async ({ page }, info) => {
  const result = await runTool(page, '#toolboxLlmTab', { ok: true, projectPath: 'output.mosp',
    aiReceipt: cleared, warnings: ['fixture warning'], comparisonPath: 'review.html' });
  await expect(result).toContainText('已应用译文或样式 0 句，保留 3 句');
  await expect(result).toContainText('新工程的译文副轨已清空（2 → 0 条）');
  await expect(result).toContainText('fixture warning');
  await expect(result).toContainText('review.html');
  await expect(result).not.toContainText('private-');
  await expect(page.locator('#jsonPath')).toHaveValue('output.mosp');
  await result.screenshot({ path: info.outputPath('translation-output.png') });
});

test('combined processing keeps batch statistics alongside source counts', async ({ page }) => {
  const result = await runTool(page, '#toolboxComboTab', { ok: true, projectPath: 'combo.mosp', aiReceipt: edit,
    stats: { batches: 1, successful: 1, failed: 0, unattempted: 0, requests: 1 } });
  await expect(result).toContainText('批次 1，成功 1');
  await expect(result).toContainText('按原句计，处理 2 句，保留 1 句');
  await expect(result).not.toContainText('private-');
});

test('older results keep only their existing completion and warnings', async ({ page }) => {
  const result = await runTool(page, '#toolboxProofreadTab', { ok: true, srtPath: 'older.srt', warnings: ['legacy'] });
  await expect(result).toHaveText('处理完成，已切换到新产物：\nlegacy');
});

test('automatic translation remains visible in the completed workflow after later events', async ({ page }, info) => {
  await page.evaluate(() => {
    const runtime = window.MAWLauncher;
    const dispatch = runtime.onBackendEvent;
    runtime.onBackendEvent = event => {
      if (event.type !== 'done' || event.result?.jsonPath !== 'D:\\Demo\\clip.json') dispatch(event);
    };
    runtime.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\one.wav' });
  });
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('fixture');
  await page.locator('#asrModelDone').click();
  await page.locator('#start').click();
  const send = data => page.evaluate(event => window.MAWLauncher.onBackendEvent(event), data);
  await send({ type: 'postprocess_pipeline', step: 'translate', stage: 'step_done',
    projectName: 'translated.mosp', aiReceipt: { ...cleared, trigger: 'pipeline' } });
  await send({ type: 'postprocess_pipeline', step: 'burn', stage: 'step_done' });
  await send({ type: 'postprocess_pipeline', stage: 'done', warnings: ['fixture warning'] });
  await send({ type: 'done', result: { jsonPath: 'final.mosp', srtPath: 'final.srt' } });
  const chain = page.locator('#transcriptionResultChain');
  await expect(chain).toBeVisible();
  await expect(chain).toContainText('已应用译文或样式 0 句，保留 3 句');
  await expect(chain).toContainText('新工程的译文副轨已清空（2 → 0 条）');
  await expect(chain).not.toContainText('private-');
  await expect(chain.locator('span').filter({ hasText: '2 → 0' })).toHaveCount(1);
  await chain.screenshot({ path: info.outputPath('translation-chain.png') });
  await page.setViewportSize({ width: 420, height: 800 });
  expect(await chain.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await chain.screenshot({ path: info.outputPath('translation-chain-narrow.png') });
});
