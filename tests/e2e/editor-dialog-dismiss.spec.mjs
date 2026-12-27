import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer } from './helpers.mjs';

let directory, server;
test.use({ hasTouch: true });
test.beforeAll(async () => {
  directory = makeTempDir('dialog-dismiss');
  server = await startBlankServer(await findFreePort(), join(directory, 'settings'), {
    production: true, isolateAiSettings: true,
  });
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(directory); });
test.beforeEach(async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await expect(page.locator('#editor-loading')).toBeHidden();
});

async function openConnection(page) {
  await page.locator('#command-palette-open').click();
  await page.locator('#command-palette-query').fill('外部 AI 连接');
  await page.locator('#command-palette-results [data-command-id="agent.read-only"]').click();
  const dialog = page.locator('#agent-bridge-dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function drag(page, from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  await page.mouse.up();
}

test('external connection dismisses only a deliberate backdrop click and keeps its header reachable', async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const dialog = await openConnection(page);
  const button = dialog.locator('#agent-bridge-close');
  await expect(button).toHaveAccessibleName('关闭');
  const entry = page.locator('#command-palette-open');
  const underneath = await entry.boundingBox();
  const outside = { x: underneath.x + 5, y: underneath.y + 5 };
  const rect = await dialog.boundingBox();
  expect(outside.x > rect.x + rect.width || outside.y < rect.y).toBe(true);
  const inside = { x: rect.x + 50, y: rect.y + 36 };
  await page.mouse.click(rect.x + 4, rect.y + 100);
  await expect(dialog).toBeVisible();
  await drag(page, inside, outside);
  await expect(dialog).toBeVisible();
  await drag(page, outside, inside);
  await expect(dialog).toBeVisible();
  await page.mouse.click(outside.x, outside.y, { button: 'right' });
  await expect(dialog).toBeVisible();
  await page.mouse.move(outside.x, outside.y);
  await page.mouse.down();
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel')));
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await openConnection(page);
  await dialog.screenshot({ path: info.outputPath('external-ai.png') });
  await dialog.locator('#agent-bridge-approval').fill('unsent');
  await dialog.locator('#agent-bridge-secondary').check();
  await page.mouse.click(outside.x, outside.y);
  await expect(dialog).toBeHidden();
  await expect(page.locator('#command-palette')).toBeHidden();
  await expect(entry).toBeFocused();
  await openConnection(page);
  await expect(dialog.locator('#agent-bridge-approval')).toHaveValue('');
  await expect(dialog.locator('#agent-bridge-secondary')).not.toBeChecked();
  await page.setViewportSize({ width: 390, height: 520 });
  await dialog.locator('details').first().locator('summary').click();
  await dialog.evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(button).toBeInViewport();
  const metrics = await dialog.evaluate(el => {
    const rect = q => el.querySelector(q).getBoundingClientRect();
    const btn = rect('#agent-bridge-close');
    return [el.scrollTop, el.clientWidth - el.scrollWidth,
      btn.left - rect('h3').right, btn.top - el.getBoundingClientRect().top, btn.width, btn.height];
  });
  expect(metrics[0]).toBeGreaterThan(0);
  expect(metrics[1]).toBe(0);
  expect(Math.min(...metrics.slice(2))).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: info.outputPath('external-ai-small.png') });
  await button.click();
  await expect(dialog).toBeHidden();
  await expect(entry).toBeFocused();
  expect(errors).toEqual([]);
});

test('palette close works with the keyboard, tapping outside and legacy WebViews without requestClose', async ({ page }, info) => {
  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const close = palette.locator('#command-palette-close');
  await entry.click();
  await page.locator('#command-palette-query').fill('外部 AI');
  const queryBox = await page.locator('#command-palette-query').boundingBox();
  const closeBox = await close.boundingBox();
  expect(closeBox.x - queryBox.x - queryBox.width).toBeGreaterThanOrEqual(8);
  await palette.screenshot({ path: info.outputPath('palette-close.png') });
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(palette).toBeHidden();
  await expect(entry).toBeFocused();
  await expect(page.locator('#agent-bridge-dialog')).toBeHidden();
  await entry.click();
  await page.touchscreen.tap(4, 4);
  await expect(palette).toBeHidden();
  await expect(entry).toBeFocused();
  await page.evaluate(() => { HTMLDialogElement.prototype.requestClose = undefined; });
  const connection = await openConnection(page);
  await connection.evaluate(el => el.addEventListener('cancel', e => e.preventDefault(), { once: true }));
  await page.mouse.click(4, 4);
  await expect(connection).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(connection).toBeHidden();
  await expect(entry).toBeFocused();
});

test('close buttons stay named and reachable after a language change', async ({ page }, info) => {
  for (const [language, close] of [['en', 'Close'], ['ja', '閉じる'], ['zh-TW', '關閉']]) {
    await page.goto(server.url + '?lang=' + language);
    await expect(page.locator('#editor-loading')).toBeHidden();
    await page.keyboard.press('Control+k');
    await expect(page.locator('#command-palette-close')).toHaveAccessibleName(close);
    await page.locator('#command-palette-query').fill('agent.read-only');
    await page.keyboard.press('Enter');
    const button = page.locator('#agent-bridge-close');
    await expect(button).toHaveAccessibleName(close);
    await expect(button).toBeInViewport();
    await expect(page.locator('#agent-bridge-title')).toBeFocused();
    if (language === 'en') await page.locator('#agent-bridge-dialog').screenshot({ path: info.outputPath('external-ai-en.png') });
    await button.click();
    await expect(page.locator('#agent-bridge-dialog')).toBeHidden();
  }
});
