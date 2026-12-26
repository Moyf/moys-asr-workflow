import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard, openLauncherStorageFixture } from './launcher-ready.mjs';

const productionUrl = new URL('../../web/launcher/index.html', import.meta.url).href;
test.beforeEach(async ({ page }) => disableLauncherStartupCard(page));

async function general(page) {
  await page.goto(productionUrl);
  await completeStaticLauncherDiscovery(page);
  await page.locator('#settingsButton').click();
  await expect(page.locator('#settingsGeneralPanel')).toBeVisible();
}

test('settings theme swatches track system changes and manual selection', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await general(page);
  const active = page.locator('.theme-choice[aria-pressed=true]');
  const light = page.locator('html[data-theme=light]');
  await expect(active).toHaveId('themeSystem');
  await expect(light).toHaveCount(0);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(light).toHaveCount(1);
  await expect(active).toHaveId('themeSystem');
  await page.locator('#themeDark .theme-swatch').click();
  await expect(active).toHaveId('themeDark');
  await expect(light).toHaveCount(0);
  await page.locator('#themeLight').press('Enter');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(active).toHaveId('themeLight');
  await expect(light).toHaveCount(1);
  await page.locator('#themeSystem').click();
  await expect(light).toHaveCount(0);
  await expect(active).toHaveId('themeSystem');
});

test('zoom dropdown follows Ctrl shortcuts, persists and leaves the language selection intact', async ({ page }) => {
  await openLauncherStorageFixture(page, launcherFixtureUrl());
  await page.locator('#settingsButton').click();
  const zoom = page.locator('#interfaceZoom');
  const locale = page.locator('#interfaceLanguage');
  await expect(zoom).toHaveValue('100');
  await expect(zoom.locator('option')).toHaveCount(15);
  await zoom.selectOption('125');
  await expect.poll(() => page.evaluate(() => document.documentElement.style.zoom)).toBe('125%');
  await page.locator('#settingsGeneralTab').press('Control+-');
  await expect(zoom).toHaveValue('120');
  await page.evaluate(() => document.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: 100, cancelable: true })));
  await expect(zoom).toHaveValue('115');
  await locale.selectOption('ja');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(zoom).toHaveValue('115');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('MAW_GUI_ZOOM_PERCENT'))).toBe('115');
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.locator('#settingsButton').click();
  await expect(zoom).toHaveValue('115');
  await expect(locale).toHaveValue('ja');
  await page.locator('#settingsGeneralTab').press('Control+0');
  await expect(zoom).toHaveValue('100');
});

test('general settings keep preview tiles, grouped preferences and switches usable at all widths', async ({ page }, info) => {
  await general(page);
  const notify = page.locator('#notifyOnComplete');
  await expect(notify).not.toBeChecked();
  await page.locator('#notifyOnCompleteHint').click();
  await expect(notify).toBeChecked();
  await page.locator('#notifyOnCompleteLabel').click();
  await expect(notify).not.toBeChecked();
  const scroll = page.locator('.settings-scroll');
  await scroll.screenshot({ path: info.outputPath('resources.png') });
  for (const [width, theme, locale] of [[884, 'Light', 'zh'], [1040, 'Dark', 'en'], [660, 'Dark', 'ja'], [390, 'Light', 'zh-TW'], [320, 'Light', 'en']]) {
    await page.setViewportSize({ width, height: 880 });
    await page.locator('#interfaceLanguage').selectOption(locale);
    await page.locator('#theme' + theme).click();
    await scroll.evaluate(el => { el.scrollTop = 0; });
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {}))));
    const metrics = await scroll.evaluate(el => {
      const box = node => node.getBoundingClientRect();
      const cards = [...el.querySelectorAll('#settingsGeneralPanel > .settings-section')].map(box);
      const tiles = [...el.querySelectorAll('.theme-choice')].map(box);
      const rows = [...el.querySelectorAll('.settings-toggle')];
      const locale = box(el.querySelector('#interfaceLanguage')), zoom = box(el.querySelector('#interfaceZoom'));
      const gap = (first, second) => Math.max(second.left - first.right, second.top - first.bottom);
      return {
        overflow: el.scrollWidth - el.clientWidth,
        tabOverflow: document.querySelector('.settings-page').scrollWidth - document.querySelector('.settings-page').clientWidth,
        cards: cards.slice(1).map((rect, i) => rect.top - cards[i].bottom),
        tileGap: gap(tiles[0], tiles[1]),
        previewHeight: box(el.querySelector('.theme-swatch')).height,
        localeGap: gap(locale, zoom),
        startupGap: box(el.querySelector('#startupPageSettings')).top - box(el.querySelector('#interfaceZoom')).bottom,
        rows: rows.map(row => {
          const label = box(row.querySelector('.settings-toggle-copy')), toggle = box(row.querySelector('input'));
          return { gap: toggle.left - label.right, offset: Math.abs((toggle.top + toggle.bottom - label.top - label.bottom) / 2) };
        }),
      };
    });
    console.log('General settings', width, metrics);
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(metrics.tabOverflow).toBeLessThanOrEqual(1);
    expect(metrics.previewHeight).toBe(44);
    expect(Math.min(...metrics.cards, metrics.tileGap, metrics.localeGap, metrics.startupGap)).toBeGreaterThanOrEqual(8);
    expect(metrics.rows).toHaveLength(8);
    for (const row of metrics.rows) {
      expect(row.gap).toBeGreaterThanOrEqual(8);
      expect(row.offset).toBeLessThan(1);
    }
    await page.screenshot({ path: info.outputPath('general-' + width + '.png') });
  }
});
