import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer } from './helpers.mjs';

let directory;
let server;
test.beforeAll(async () => {
  directory = makeTempDir('cue-count-layout');
  server = await startBlankServer(await findFreePort(), join(directory, 'settings'));
});
test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(directory);
});

test('hides the cue-list visible count at narrow widths', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  const count = page.locator('.cue-list-count');
  const settings = page.locator('#cue-list-settings-toggle');
  await expect(count).toHaveCount(1);

  for (const width of [620, 480, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(count).toHaveCSS('display', 'none');
    await expect(settings).toBeVisible();
  }
});
