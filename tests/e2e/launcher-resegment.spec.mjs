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
  await page.locator('#navToolbox').click();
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
  await page.evaluate(() => document.getElementById('langEn').click());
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
