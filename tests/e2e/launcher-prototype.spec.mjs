import { test, expect } from '@playwright/test';

const prototype = new URL('../../docs/plans/launcher-redesign/prototype.html', import.meta.url);

test('prototype toolbox pin shows and hides an automatic step with one click each', async ({ page }) => {
  await page.goto(`${prototype.href}?page=toolbox&tool=translate&state=ready`);
  const pin = page.locator('[data-pin-sw="translate"]');
  const step = page.locator('[data-step="translate"]');
  await expect(pin).toHaveClass(/\bon\b/);
  await pin.click();
  await expect(pin).not.toHaveClass(/\bon\b/);
  await page.locator('[data-page="transcribe"]').first().click();
  await expect(step).toBeHidden();
  await page.locator('[data-page="toolbox"]').first().click();
  await pin.click();
  await expect(pin).toHaveClass(/\bon\b/);
  await page.locator('[data-page="transcribe"]').first().click();
  await expect(step).toBeVisible();
});

test('prototype bilingual switch responds in the cloned configuration drawer', async ({ page }) => {
  await page.goto(`${prototype.href}?page=transcribe&sheet=translate&state=ready`);
  const toggle = page.locator('#sheetBody .toggle-row').filter({ hasText: '合并双语字幕' }).locator('.sw');
  await expect(toggle).toHaveClass(/\bon\b/);
  await toggle.click();
  await expect(toggle).not.toHaveClass(/\bon\b/);
  await toggle.click();
  await expect(toggle).toHaveClass(/\bon\b/);
});
