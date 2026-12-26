import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';
import { test, expect } from '@playwright/test';

async function openLauncher(page) {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
  await page.locator('#navAI').click();
  await page.locator('#toolboxCleanupTab').click();
  await page.locator('#toolboxAutoAvailable').check();
  await page.locator('#navTranscribe').click();
  // Simulate a successful desktop probe for the gated-step scenarios. A real
  // browser-only demo must never tell users their credentials are verified.
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    const verified = new Set();
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'test_postprocess_connection') {
        const saved = await original('save_postprocess_settings', payload);
        verified.add(payload.providerId);
        return { ...saved, verified: true, saved: true };
      }
      const result = await original(method, payload);
      if (method === 'get_config') {
        for (const provider of result.postprocessProviders) provider.verified = verified.has(provider.id);
      }
      return result;
    };
  });
  await page.locator('#autoPostprocessEnabled').check();
}

test('mock local provider stays ready after testing and refreshing another automatic step', async ({ page }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('maw.launcher.llm.provider_by_task', JSON.stringify({ cleanup: 'deepseek', proofread: 'deepseek' })));
  await openLauncher(page);
  await page.locator('#autoStepCleanup').click();
  await page.locator('#asrApiPrompt button').click();
  await expect(page.locator('#asrApiSheet')).toBeVisible();
  await page.locator('#llmProvider').selectOption('custom');
  await page.locator('#llmApiKey').fill('');
  await page.locator('#llmBaseUrl').fill('http://127.0.0.1:1234/v1');
  await page.locator('#llmModel').fill('local-model');
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#autoStepCleanup')).toBeChecked();
  await page.locator('#postprocessSheetDone').click();
  await page.locator('#autoStepProofread').click();
  await page.locator('#asrApiPrompt button').click();
  await expect(page.locator('#asrApiSheet')).toBeVisible();
  await expect(page.locator('#llmProvider')).toHaveValue('deepseek');
  await page.keyboard.press('Escape');
  await page.locator('#autoStepCleanup').uncheck();
  await page.locator('#autoStepCleanup').check();
  await expect(page.locator('#autoStepCleanup')).toBeChecked();
  await expect(page.locator('#postprocessSheet')).toBeVisible();
  await expect(page.locator('#asrApiSheet')).toBeHidden();
  await expect(page.locator('#pageSettings')).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath('local-provider-ready.png') });
});

for (const dismiss of ['sidebar', 'escape']) {
  test(`dismissed automatic setup stays disabled after an unrelated test via ${dismiss}`, async ({ page }) => {
    await openLauncher(page);
    await page.locator('#autoStepCleanup').click();
    await expect(page.locator('#asrApiPrompt')).toBeVisible();
    if (dismiss === 'sidebar') await page.locator('#navAI').click();
    if (dismiss === 'escape') {
      await page.locator('#asrApiPrompt button').click();
      await page.keyboard.press('Escape');
      await expect(page.locator('#asrApiSheet')).toBeHidden();
    }
    await expect(page.locator('#asrApiPrompt')).toBeHidden();
    await page.locator('#settingsButton').click();
    await page.locator('#settingsLlmTab').click();
    await page.locator('#llmApiKey').fill('demo-key');
    await page.locator('#testLlmConnection').click();
    await expect(page.locator('#llmSettingsSaveStatus')).toContainText('连接成功');
    await expect(page.locator('#autoStepCleanup')).not.toBeChecked();
  });
}

test('canceling a checkbox during the provider refresh does not open settings', async ({ page }) => {
  await openLauncher(page);
  await page.evaluate(() => {
    const callBackend = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = (method, payload) => method === 'get_config'
      ? new Promise(resolve => { window.finishProviderRefresh = resolve; })
      : callBackend(method, payload);
  });
  await page.locator('#autoStepCleanup').check();
  await page.waitForFunction(() => typeof window.finishProviderRefresh === 'function');
  await page.locator('#autoStepCleanup').uncheck();
  await page.evaluate(() => window.finishProviderRefresh({ postprocessProviders: window.MAWLauncher.config.postprocessProviders }));
  await expect(page.locator('#autoStepCleanup')).not.toBeChecked();
  await expect(page.locator('#pageSettings')).toBeHidden();
});

test('Escape cancels and unchecks a step before its provider refresh returns', async ({ page }) => {
  await openLauncher(page);
  await page.evaluate(() => {
    const callBackend = window.MAWLauncher.callBackend;
    window.savedCancelPlans = [];
    window.MAWLauncher.callBackend = (method, payload) => {
      if (method === 'get_config') return new Promise(resolve => { window.finishProviderRefresh = resolve; });
      if (method === 'save_postprocess_plan') window.savedCancelPlans.push(payload.plan);
      return callBackend(method, payload);
    };
  });
  await page.locator('#autoStepCleanup').check();
  await page.waitForFunction(() => typeof window.finishProviderRefresh === 'function');
  await page.keyboard.press('Escape');
  await expect(page.locator('#autoStepCleanup')).not.toBeChecked();
  await page.evaluate(() => window.finishProviderRefresh({ postprocessProviders: window.MAWLauncher.config.postprocessProviders }));
  await expect(page.locator('#pageSettings')).toBeHidden();
  await expect.poll(() => page.evaluate(() => window.savedCancelPlans.at(-1)?.steps.find(step => step.id === 'cleanup')?.enabled)).toBe(false);
});
