import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';
import { test, expect } from '@playwright/test';
import fs from 'node:fs';

const launcherUrl = launcherFixtureUrl();
// 改版阶段 2：编辑器卡片移到「工程」页，转写流程只保留 1–4 号徽章。
const headings = ['mediaTitle', 'settingsTitle', 'autoPostprocessTitle', 'logTitle'];
const labels = {
  zh: ['选择媒体', '识别设置', '自动后处理', '日志'],
  en: ['Choose media', 'Recognition Settings', 'Automatic post-processing', 'Logs'],
};

test('section badges survive language changes and follow light/dark themes with measured spacing', async ({ page }, testInfo) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherUrl);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  await page.locator('#toggleTaskLog').click();
  const measurements = [];
  for (const theme of ['dark', 'light']) {
    for (const language of ['zh', 'en']) {
      await page.locator('#settingsButton').click();
      await page.locator(theme === 'dark' ? '#themeDark' : '#themeLight').click();
      await page.locator('#interfaceLanguage').selectOption(language);
      await page.locator('#navTranscribe').click();
      for (const [index, id] of headings.entries()) {
        const heading = page.locator(`#${id}`);
        await expect(heading.locator('span[data-i18n]')).toHaveText(labels[language][index]);
        await expect(heading.locator('svg.keycap use')).toHaveAttribute('href', `#keycap-${index + 1}`);
        const geometry = await heading.evaluate(element => {
          const badge = element.querySelector('svg.keycap'), text = element.querySelector('span');
          const badgeRect = badge.getBoundingClientRect(), textRect = text.getBoundingClientRect();
          const header = element.closest('.media-card-header, .asr-title, .auto-card-head') || element;
          const headingRect = header.getBoundingClientRect();
          let next = header.nextElementSibling;
          while (next && !next.getClientRects().length) next = next.nextElementSibling;
          const keycapStyle = getComputedStyle(badge);
          const symbol = document.querySelector(badge.querySelector('use').getAttribute('href'));
          return {
            width: badgeRect.width, height: badgeRect.height,
            textGap: textRect.left - badgeRect.right,
            nextGap: next ? next.getBoundingClientRect().top - headingRect.bottom : null,
            fill: getComputedStyle(symbol.querySelector('.keycap-bg')).fill,
            numberFill: getComputedStyle(symbol.querySelector('.keycap-num')).fill,
            accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
            marginRight: parseFloat(keycapStyle.marginRight),
            hidden: badge.getAttribute('aria-hidden'),
          };
        });
        expect(geometry.width).toBeGreaterThan(16);
        expect(geometry.height).toBeGreaterThan(16);
        expect(geometry.textGap).toBeGreaterThanOrEqual(6);
        // Cards can place the gap on either side of the neighbouring block.
        if (geometry.nextGap !== null) expect(geometry.nextGap, id).toBeGreaterThanOrEqual(8);
        expect(geometry.fill).toBe(theme === 'dark' ? 'rgb(240, 154, 80)' : 'rgb(200, 69, 69)');
        expect(geometry.numberFill).toBe(theme === 'dark' ? 'rgb(28, 15, 5)' : 'rgb(255, 255, 255)');
        expect(geometry.hidden).toBe('true');
        measurements.push({theme, language, id, ...geometry});
        await heading.locator('..').screenshot({path:testInfo.outputPath(`section-${index + 1}-${language}-${theme}.png`)});
      }
    }
  }
  const measurementPath = testInfo.outputPath('keycap-measurements.json');
  fs.writeFileSync(measurementPath, JSON.stringify(measurements, null, 2) + '\n');
  await testInfo.attach('keycap-measurements', {path:measurementPath, contentType:'application/json'});
  expect(await page.locator('style[data-emoji-font]').count()).toBe(0);
});
