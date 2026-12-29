import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

test.beforeEach(async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length);
  await page.locator('#navAI').click();
  await page.locator('#toolboxComboTab').click();
});

test('partial output offers retry against the original source and clears it on success', async ({ page }, info) => {
  await page.locator('#toolboxInputPath').fill('source.srt');
  await page.evaluate(() => {
    document.querySelector('#maxLen').value = '24';
    document.querySelector('#maxWords').value = '10';
    const runtime = window.MAWLauncher, original = runtime.callBackend;
    window.comboCalls = [];
    runtime.callBackend = async (method, payload) => {
      if (method !== 'run_llm_postprocess') return original(method, payload);
      window.comboCalls.push(payload);
      return payload.retryId ? { ok: true, projectPath: 'complete.mosp' }
        : { ok: true, projectPath: 'partial.mosp', comboPartial: { completed: 40, total: 84, pending: 44, retryId: 'ticket' } };
    };
  });
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('#toolboxResult.partial')).toContainText('40/84');
  expect(await page.evaluate(() => window.comboCalls[0])).toMatchObject({
    operation: 'combo', limitMode: 'inherit', maxChars: 0, asrMaxLen: '24', asrMaxWords: '10',
  });
  await expect(page.locator('#toolboxInputPath')).toHaveValue('partial.mosp');
  await expect(page.locator('#toolboxResult')).toHaveCSS('gap', '8px');
  await page.locator('#toolboxResult').screenshot({ path: info.outputPath('partial.png') });
  await page.locator('#retryCombo').click();
  await expect(page.locator('#retryCombo')).toBeHidden();
  await expect(page.locator('#toolboxInputPath')).toHaveValue('complete.mosp');
  expect(await page.evaluate(() => window.comboCalls[1])).toMatchObject({ srtPath: 'source.srt', retryId: 'ticket' });
});

test('a matching draft requires confirmation and never falls back to a new paid run', async ({ page }) => {
  await page.locator('#toolboxInputPath').fill('source.srt');
  await page.locator('#postprocessManualReview').check();
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, original = runtime.callBackend;
    window.comboCalls = [];
    runtime.confirm = async () => window.allowRecovery === true;
    runtime.callBackend = async (method, payload) => {
      if (method !== 'run_llm_postprocess') return original(method, payload);
      window.comboCalls.push(payload);
      return payload.restoreDraft ? { ok: false, code: 'postprocess_cancelled' }
        : { ok: false, code: 'review_draft_available' };
    };
  });
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('#toolboxResultText')).toContainText('草稿已保留');
  expect(await page.evaluate(() => window.comboCalls.length)).toBe(1);
  await page.evaluate(() => { window.allowRecovery = true; });
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('#runLlmPostprocess')).toBeEnabled();
  const calls = await page.evaluate(() => window.comboCalls);
  expect(calls).toHaveLength(3);
  expect(calls[2]).toEqual({ ...calls[1], restoreDraft: true });
});

test('an incompatible review defaults to keeping edits and only removes the confirmed draft', async ({ page }, info) => {
  await page.locator('#toolboxInputPath').fill('source.srt');
  await page.locator('#postprocessManualReview').check();
  await page.evaluate(() => {
    const runtime = window.MAWLauncher, original = runtime.callBackend;
    window.comboCalls = [];
    runtime.callBackend = async (method, payload) => {
      if (method !== 'run_llm_postprocess') return original(method, payload);
      window.comboCalls.push(payload);
      if (payload.discardDraft) return { ok: true, discarded: true };
      return payload.restoreDraft ? { ok: false, code: 'review_draft_incompatible', draftRevision: 'v1' }
        : { ok: false, code: 'review_draft_available' };
    };
  });
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('#batchConfirmMessage')).toContainText('恢复上次建议');
  await page.locator('#batchConfirmYes').dblclick({ delay: 60 });
  await expect(page.locator('#toolboxResultText')).toContainText('草稿已保留');
  expect(await page.evaluate(() => window.comboCalls.length)).toBe(2);
  for (const discard of [false, true]) {
    await page.locator('#runLlmPostprocess').click();
    await expect(page.locator('#batchConfirmMessage')).toContainText('恢复上次建议');
    await page.locator('#batchConfirmYes').click();
    await expect(page.locator('#batchConfirmMessage')).toContainText('永久删除');
    await expect(page.locator('#batchConfirmNo')).toBeFocused();
    if (!discard) {
      const keep = await page.locator('#batchConfirmNo').boundingBox();
      const remove = await page.locator('#batchConfirmYes').boundingBox();
      expect(remove.x - keep.x - keep.width).toBeGreaterThanOrEqual(8);
      await page.locator('.batch-confirm-card').screenshot({ path: info.outputPath('draft-confirm.png') });
      await page.keyboard.press('Enter');
    } else {
      await page.locator('#batchConfirmYes').click();
    }
    await expect(page.locator('#toolboxResultText')).toContainText(discard ? '草稿已删除' : '草稿已保留');
    await expect(page.locator('#toolboxInputPath')).toHaveValue('source.srt');
  }
  const calls = await page.evaluate(() => window.comboCalls);
  expect(calls).toHaveLength(7);
  expect(calls[6]).toEqual({ ...calls[5], restoreDraft: true, discardDraft: 'v1' });
});

test('visible navigation sends one combined call and preserves single-task settings', async ({ page }) => {
  await expect(page.locator('#toolboxComboTab')).toBeVisible();
  await expect(page.locator('#comboProofread')).toBeChecked();
  await expect(page.locator('#comboResegment')).toBeChecked();
  await expect(page.locator('#comboBold')).not.toBeChecked();
  await page.locator('#toolboxInputPath').fill('source.srt');
  await page.locator('#comboBold').check();
  await page.locator('#comboMaxChars').fill('18');
  await page.evaluate(() => {
    window.comboCalls = [];
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'run_llm_postprocess') {
        window.comboCalls.push(payload);
        return { ok: true, projectPath: 'result.mosp', srtPath: 'result.srt', warnings: ['fixture warning'], stats: { batches: 1, successful: 1, failed: 0, requests: 1 } };
      }
      return original(method, payload);
    };
  });
  await page.locator('#runLlmPostprocess').click();
  const calls = await page.evaluate(() => window.comboCalls);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ operation: 'combo', limitMode: 'custom', maxChars: '18', comboOptions: { proofread: true, resegment: true, bold: true } });
  await expect(page.locator('#toolboxResult')).toContainText('fixture warning');
  await expect(page.locator('#toolboxResult')).toContainText('1');
  await page.locator('#toolboxResegmentTab').click();
  await expect(page.locator('#postprocessResegmentMaxChars')).not.toHaveValue('18');
  await page.locator('#toolboxComboTab').click();
  await page.locator('#comboProofread').uncheck();
  await page.locator('#comboResegment').uncheck();
  await page.locator('#comboBold').uncheck();
  await expect(page.locator('#runLlmPostprocess')).toBeDisabled();
});

test('preset operations require confirmation and stale loads preserve edits', async ({ page }) => {
  await page.evaluate(() => { window.MAWLauncher.confirm = async () => true; });
  await page.locator('#comboPresetName').fill('我的工作流');
  await page.locator('#comboPresetSaveAs').click();
  await expect(page.locator('#comboPresetSelect')).toHaveValue('我的工作流');
  await page.locator('#comboBold').check();
  await page.locator('#comboPresetUpdate').click();
  await expect(page.locator('#comboPresetStatus')).not.toBeEmpty();
  await page.locator('#comboPresetName').fill('新名字');
  await page.locator('#comboPresetRename').click();
  await expect(page.locator('#comboPresetSelect')).toHaveValue('新名字');
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'get_combo_preset') {
        return new Promise(resolve => { window.finishComboLoad = () => original(method, payload).then(resolve); });
      }
      return original(method, payload);
    };
  });
  await page.locator('#comboPresetSelect').selectOption('');
  await page.locator('#comboPresetSelect').selectOption('新名字');
  await expect.poll(() => page.evaluate(() => typeof window.finishComboLoad)).toBe('function');
  await page.locator('#postprocessPrompt').fill('用户新的手动修改');
  await page.evaluate(() => window.finishComboLoad());
  await expect(page.locator('#postprocessPrompt')).toHaveValue('用户新的手动修改');
  await expect(page.locator('#comboPresetStatus')).not.toBeEmpty();
});

test('preset restores choices, cancelled update keeps the saved version and controls wrap', async ({ page }) => {
  await page.setViewportSize({ width: 760, height: 760 });
  await expect(page.locator('#comboPresetSaveAs')).toBeDisabled();
  await expect(page.locator('#comboPresetUpdate')).toBeDisabled();
  await page.locator('#comboPresetName').fill('预设 A');
  await page.locator('#comboBold').check();
  await page.locator('#comboPresetSaveAs').click();
  await expect(page.locator('#comboPresetSelect')).toHaveValue('预设 A');
  await expect(page.locator('#comboBoldHint')).toBeVisible();
  await page.locator('#comboBold').uncheck();
  await page.evaluate(() => { window.MAWLauncher.confirm = async () => false; });
  await page.locator('#comboPresetUpdate').click();
  await page.locator('#comboPresetSelect').selectOption('');
  await page.evaluate(() => { window.MAWLauncher.confirm = async () => true; });
  await page.locator('#comboPresetSelect').selectOption('预设 A');
  await expect(page.locator('#comboBold')).toBeChecked();
  const boxes = await page.locator('.combo-task-options .check-field').evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect(); return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
  }));
  const parent = await page.locator('.combo-task-options').boundingBox();
  expect(boxes.every(box => box.left >= parent.x && box.right <= parent.x + parent.width + 1)).toBe(true);
  for (let i = 1; i < boxes.length; i++) {
    if (Math.abs(boxes[i].top - boxes[i - 1].top) < 2) expect(boxes[i].left - boxes[i - 1].right).toBeGreaterThanOrEqual(8);
    else expect(boxes[i].top - boxes[i - 1].bottom).toBeGreaterThanOrEqual(8);
  }
});

test('combined processing shows progress and cancels its own operation', async ({ page }) => {
  await page.locator('#toolboxInputPath').fill('source.mosp');
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.comboCancels = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'run_llm_postprocess') {
        window.MAWLauncher.onPostprocessStatus({ operationId: payload.operationId, stage: 'admitted', key: 'toolbox_status_starting' });
        window.MAWLauncher.onPostprocessStatus({ operationId: payload.operationId, key: 'toolbox_status_llm_batch', current: 1, total: 2 });
        return new Promise(resolve => { window.finishCombo = resolve; });
      }
      if (method === 'cancel_postprocess') {
        window.comboCancels.push(payload.operationId);
        window.finishCombo({ ok: false, code: 'postprocess_cancelled' });
        return { ok: true, active: true, cancelled: true };
      }
      return original(method, payload);
    };
  });
  await page.locator('#runLlmPostprocess').click();
  await expect(page.locator('#stopToolboxPostprocess')).toBeVisible();
  await expect(page.locator('#toolboxResult')).toContainText('1');
  await page.locator('#stopToolboxPostprocess').click();
  await expect.poll(() => page.evaluate(() => window.comboCancels.length)).toBe(1);
  await expect(page.locator('#runLlmPostprocess')).toBeEnabled();
});

test('combined requirements and comparison do not change individual tasks or auto plan', async ({ page }) => {
  await page.locator('#toolboxProofreadTab').click();
  await page.locator('#postprocessPrompt').fill('旧校对要求');
  await page.locator('#postprocessGenerateComparison').check();
  await page.locator('#toolboxComboTab').click();
  await expect(page.locator('#postprocessPrompt')).not.toHaveValue('旧校对要求');
  await page.locator('#postprocessPrompt').fill('组合专用要求');
  await expect(page.locator('#postprocessGenerateComparison')).not.toBeChecked();
  await page.locator('#toolboxProofreadTab').click();
  await expect(page.locator('#postprocessPrompt')).toHaveValue('旧校对要求');
  await expect(page.locator('#postprocessGenerateComparison')).toBeChecked();
});

test('disabled resegment ignores old invalid maximum and requirements stay out of localStorage', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('maw.launcher.llm.prompts', JSON.stringify({ proofread: '旧要求', combo: '旧组合临时文本' })));
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length);
  await page.locator('#navAI').click();
  await page.locator('#toolboxComboTab').click();
  const initial = await page.evaluate(() => JSON.parse(localStorage.getItem('maw.launcher.llm.prompts')));
  expect(initial.proofread).toBe('旧要求');
  expect(initial).not.toHaveProperty('combo');
  await page.locator('#postprocessPrompt').fill('仅在内存的要求');
  await page.locator('#comboMaxChars').fill('999');
  await page.locator('#comboResegment').uncheck();
  await page.locator('#toolboxInputPath').fill('source.srt');
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'run_llm_postprocess') { window.comboDisabledMax = payload; return { ok: false, code: 'toolbox_failed', detail: 'fixture' }; }
      return original(method, payload);
    };
  });
  await page.locator('#runLlmPostprocess').click();
  expect(await page.evaluate(() => window.comboDisabledMax.maxChars)).toBe(0);
  const current = await page.evaluate(() => JSON.parse(localStorage.getItem('maw.launcher.llm.prompts')));
  expect(current.proofread).toBe('旧要求');
  expect(current).not.toHaveProperty('combo');
});
