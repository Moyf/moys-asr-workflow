import { test, expect } from '@playwright/test';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';

async function openOcr(page, width = 1080, url = new URL('../../web/launcher/index.html', import.meta.url).href) {
  await page.setViewportSize({ width, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark' });
  await disableLauncherStartupCard(page);
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await page.locator('body.launcher-ready').waitFor();
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxOcrTab').click();
  await expect(page.locator('#ocrPreview')).toBeVisible({ timeout: 2000 });
}

const bounds = page => page.locator('#ocrCustomRegion input').evaluateAll(inputs => inputs.map(i => i.valueAsNumber));
const box = page => page.locator('#ocrSelection').boundingBox();

test('OCR shows preset crops and a live, reversible custom crop in the toolbox and configuration drawer', async ({ page }, info) => {
  await openOcr(page);
  const mode = page.locator('#ocrRegionMode');
  const frame = page.locator('#ocrPreview');
  const preview = await frame.boundingBox();
  expect(preview.x - (await mode.boundingBox()).x - (await mode.boundingBox()).width).toBeGreaterThanOrEqual(8);
  expect((await box(page)).height).toBeCloseTo(preview.height, 0);
  await expect(page.locator('#runOcrDedup')).toBeDisabled();
  await page.screenshot({ path: info.outputPath('full.png') });
  await mode.selectOption('bottom30');
  expect((await box(page)).height).toBeCloseTo(preview.height * 0.3, 0);
  await mode.selectOption('custom_region');
  expect(await bounds(page)).toEqual([0, 70, 100, 100]);
  const fields = page.locator('#ocrCustomRegion input');
  for (const [i, v] of [10, 55, 85, 90].entries()) await fields.nth(i).fill(String(v));
  await frame.scrollIntoViewIfNeeded();
  const r = await box(page);
  expect(r.width).toBeCloseTo(preview.width * .75, 0);
  await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
  await page.mouse.down();
  await page.mouse.move(r.x + r.width / 2 + preview.width * .1, r.y + r.height / 2 + preview.height * .05);
  expect(await bounds(page)).toEqual([20, 60, 95, 95]);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await bounds(page)).toEqual([10, 55, 85, 90]);
  await page.mouse.move(r.x + 1, r.y + 1);
  await page.mouse.down();
  await page.mouse.move(r.x + 1 + preview.width * .1, r.y + 1 + preview.height * .1);
  await page.mouse.up();
  expect(await bounds(page)).toEqual([20, 65, 85, 90]);
  await page.screenshot({ path: info.outputPath('custom.png') });
  await mode.selectOption('full');
  await mode.selectOption('custom_region');
  expect(await bounds(page)).toEqual([20, 65, 85, 90]);
  await fields.first().fill('90');
  await expect(page.locator('#ocrSelection')).toBeHidden();
  await expect(page.locator('#ocrBoundsError')).toBeVisible();
  await fields.first().fill('20');
  await page.locator('#toolboxAutoAvailable').check();
  await page.locator('#navTranscribe').click();
  await page.locator('#autoPostprocessEnabled').check();
  await page.locator('[data-auto-step-row="ocr"] button').click();
  await expect(page.locator('#postprocessSheetBody #ocrPreview')).toBeVisible();
  expect(await bounds(page)).toEqual([20, 65, 85, 90]);
  await page.locator('#postprocessSheetDone').click();
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxOcrTab').click();
  await expect(page.locator('#toolboxAutoAvailable')).toBeChecked();
});

test('OCR threshold, model status, report and settings remain usable at narrow width', async ({ page }, info) => {
  await openOcr(page, 760);
  await page.locator('#themeToggle').click();
  await page.locator('#ocrRegionMode').selectOption('custom_region');
  await page.locator('#ocrModel').selectOption('pp-ocrv6-small');
  await expect(page.locator('#ocrModelHint')).toContainText('small');
  await expect(page.locator('#ocrModelStatus')).toBeVisible();
  const threshold = page.locator('#ocrThreshold');
  const slider = page.locator('#ocrThresholdRange');
  await threshold.fill('0.75');
  await expect(slider).toHaveValue('0.75');
  await expect(page.locator('#ocrDecision')).toContainText('禁用');
  await slider.press('ArrowRight');
  await expect(threshold).toHaveValue('0.8');
  await expect(page.locator('#ocrDecision')).toContainText('保留');
  await page.locator('#ocrThresholdReset').click();
  await expect(threshold).toHaveValue('0.5');
  await expect(slider).toHaveValue('0.5');
  await page.locator('#ocrReport').check();
  await expect(page.locator('#ocrReportHint')).toBeVisible();
  expect(await page.locator('#toolboxOcrPanel').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.screenshot({ path: info.outputPath('narrow.png') });
  await page.setViewportSize({ width: 680, height: 1080 });
  const model = await page.locator('#ocrModel').boundingBox();
  expect((await page.locator('#ocrPreview').boundingBox()).y - model.y - model.height).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: info.outputPath('stacked.png') });
  await page.locator('#openOcrSettings').click();
  await expect(page.locator('#ocrSettingsSection')).toBeVisible();
  await expect(page.locator('#ocrRuntimePath')).toBeVisible();
});

test('OCR passes only valid edits to the task and localizes the preview', async ({ page }, info) => {
  await openOcr(page, 800, launcherFixtureUrl());
  await page.evaluate(() => {
    const launcher = window.MAWLauncher;
    launcher.config.ocrRuntime.ready = true;
    launcher.config.ocrModels.forEach(model => { model.installed = true; });
    launcher.onOcrRuntimeChanged();
    const call = launcher.callBackend;
    window.ocrCalls = [];
    launcher.callBackend = async (method, payload) => {
      if (method === 'run_ocr_dedup') window.ocrCalls.push(payload);
      return call(method, payload);
    };
  });
  await page.locator('#toolboxInputPath').fill('interview.mosp');
  await page.locator('#ocrVideoPath').fill('clip.mp4');
  await page.locator('#ocrModel').selectOption('pp-ocrv6-small');
  await page.locator('#ocrRegionMode').selectOption('custom_region');
  await page.locator('#ocrReport').check();
  await page.locator('#ocrThreshold').fill('0.8');
  await page.locator('#ocrRegionX1').fill('');
  await page.locator('#runOcrDedup').click();
  await expect(page.locator('#ocrRegionX1')).toBeFocused();
  expect(await page.evaluate(() => window.ocrCalls)).toEqual([]);
  await page.locator('#ocrRegionX1').fill('15');
  await page.locator('#settingsButton').click();
  await page.locator('#interfaceLanguage').selectOption('en');
  await page.locator('#navToolbox').click();
  await page.locator('#toolboxOcrTab').click();
  await expect(page.locator('#ocrDecision')).toHaveText('Keep subtitle');
  await expect(page.locator('#ocrPreview')).toHaveAccessibleName('Illustration');
  await page.locator('#ocrPreview').scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('english.png') });
  await page.locator('#runOcrDedup').click();
  expect(await page.evaluate(() => window.ocrCalls)).toEqual([expect.objectContaining({
    projectPath: 'interview.mosp', videoPath: 'clip.mp4', modelId: 'pp-ocrv6-small',
    threshold: 0.8, report: true, regionMode: 'custom', regionX1: '15', regionY1: '70',
    regionX2: '100', regionY2: '100',
  })]);
});
