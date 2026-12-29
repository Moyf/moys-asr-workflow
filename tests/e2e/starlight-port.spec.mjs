import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

test('Starlight editor service defaults to its separate port', async ({ page }) => {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.locator('#navProjects').click();
  await expect(page.locator('#port')).toBeVisible();
  await expect(page.locator('#port')).toHaveValue('8350');
  await page.locator('#refreshServerStatus').click();
  await expect(page.locator('#port')).toHaveValue('8350');
});
