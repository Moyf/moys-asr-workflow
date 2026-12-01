import { expect, test } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer } from './helpers.mjs';
import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';

const launcher = launcherFixtureUrl();

test('Launcher support star checks first and only writes after an explicit click', async ({ page }) => {
  await page.goto(launcher);
  await completeStaticLauncherDiscovery(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(current => {
    window.starCalls = [];
    window.pywebview = { api: {
      get_config: async () => current,
      github_star_status: async () => { window.starCalls.push('check'); return { starred: false }; },
      github_star: async () => { window.starCalls.push('write'); return { starred: true }; },
    } };
  }, config);
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.locator('#supportLink').click();
  const star = page.locator('#supportGitHubStar');
  await expect(star).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.starCalls)).toEqual(['check']);
  await star.focus();
  await star.press('Enter');
  await expect(page.locator('#supportGitHubThanks')).toBeVisible();
  await expect(page.locator('#supportGitHubThanks')).toBeFocused();
  expect(await page.evaluate(() => window.starCalls)).toEqual(['check', 'write']);
});

test('Launcher hides the write action when Star status is unknown', async ({ page }) => {
  await page.goto(launcher);
  await completeStaticLauncherDiscovery(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(current => {
    window.pywebview = { api: {
      get_config: async () => current,
      github_star_status: async () => ({ starred: null }),
      github_star: async () => { throw new Error('must not write'); },
    } };
  }, config);
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.locator('#supportLink').click();
  await expect(page.locator('#supportGitHubActions')).toBeHidden();
});

test('Editor About keeps repository navigation separate from confirmed Star writes', async ({ page }) => {
  const directory = makeTempDir('github-star-visible');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), directory);
    await disableOnboarding(page);
    const calls = [];
    await page.route('**/api/github-star**', async route => {
      const path = new URL(route.request().url()).pathname;
      calls.push([route.request().method(), path]);
      await route.fulfill({ json: { starred: path.endsWith('/status') ? false : true } });
    });
    await page.goto(server.url);
    await page.locator('#editor-settings-toggle').click();
    await page.locator('#editor-settings-tab-about').click();
    const link = page.locator('#editor-about-github-repository');
    const star = page.locator('#editor-about-github-star');
    await expect(link).toHaveAttribute('href', 'https://github.com/Moyf/moys-asr-workflow');
    await expect(star).toBeVisible();
    expect(calls).toEqual([['POST', '/api/github-star/status']]);
    await star.click();
    await expect(page.locator('#editor-about-github-thanks')).toBeVisible();
    expect(calls).toEqual([['POST', '/api/github-star/status'], ['POST', '/api/github-star']]);
  } finally {
    try { await server?.stop(); } finally { cleanupTempDir(directory); }
  }
});
