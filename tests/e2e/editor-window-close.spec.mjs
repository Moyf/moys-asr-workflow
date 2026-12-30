import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { cleanupTempDir, disableOnboarding, findFreePort, generateProjectJson, generateWav, makeTempDir, openSettingsPage, startBlankServer, startServer } from './helpers.mjs';

let temp, server;
test.beforeAll(async () => {
  temp = makeTempDir('editor-window-close');
  const media = join(temp, 'synthetic.wav');
  generateWav(media, 4);
  server = await startServer(generateProjectJson(join(temp, 'project.mosp')), media, await findFreePort());
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(temp); });
test.beforeEach(async ({ page }) => {
  // Simulate only the native capability attestation; the close decision and
  // actual editor/save behavior run in the real browser page.
  await page.addInitScript(() => {
    window.pywebview = { api: {
      editor_close_available: async () => true,
      editor_close_ready: async () => { window.closeReady = typeof window.MAWE_WINDOW_CLOSE?.request === 'function'; },
    } };
  });
});

test('a missing hotword example button does not prevent the editor from registering close', async ({ page }) => {
  await disableOnboarding(page);
  const url = `${server.url}?lang=zh&maw-webview=1`;
  await page.route(url, async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace('id="personal-example"', 'id="legacy-example"');
    await route.fulfill({ response, body });
  });
  await page.goto(url);
  await expect(page.locator('#legacy-example')).toHaveCount(1);
  await page.waitForFunction(() => window.closeReady === true);
  await expect(page.getByRole('button', { name: '保存工程', exact: true })).toBeVisible();
});

test('desktop close protects edits, retries failed save and saves the project', async ({ page }, info) => {
  await disableOnboarding(page);
  await page.goto(`${server.url}?lang=en&maw-webview=1`);
  await page.waitForFunction(() => window.MAWE_WINDOW_CLOSE && window.MaweServerSave);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'edited before close';
    MaweState.markProjectDirty();
    window.closeResult = window.MAWE_WINDOW_CLOSE.request();
  });
  const dialog = page.locator('#editor-window-close');
  await expect(dialog).toBeVisible();
  const gaps = await dialog.locator('button').evaluateAll(buttons => buttons.slice(1).map((button, i) => button.getBoundingClientRect().left - buttons[i].getBoundingClientRect().right));
  expect(gaps.every(gap => gap >= 8)).toBe(true);
  await page.screenshot({ path: info.outputPath('close-dialog.png') });
  expect(await page.evaluate(() => window.MAWE_WINDOW_CLOSE.request())).toBe(false);
  const saveUrl = await page.evaluate(() => new URL(MaweBoot.SERVER_CONFIG.saveUrl, location.href).href);
  for (const status of [500, 409]) {
    await page.route(saveUrl, route => route.fulfill({ status, json: { ok: false, committed: false, code: status === 409 ? 'save_busy' : 'write_failed', error: 'test failure' } }));
    await page.locator('#editor-window-close').getByRole('button', { name: 'Save and close' }).click();
    expect(await page.evaluate(() => window.closeResult)).toBe(false);
    expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
    await page.unroute(saveUrl);
    await page.evaluate(() => { window.closeResult = window.MAWE_WINDOW_CLOSE.request(); });
  }
  await page.locator('#editor-window-close').getByRole('button', { name: 'Save and close' }).click();
  expect(await page.evaluate(() => window.closeResult)).toBe(true);
  expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(false);
});

test('edits made during the write keep the window open', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(`${server.url}?lang=en&maw-webview=1`);
  await page.waitForFunction(() => window.MAWE_WINDOW_CLOSE && window.MaweServerSave);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let received;
  const requestStarted = new Promise(resolve => { received = resolve; });
  const saveUrl = await page.evaluate(() => new URL(MaweBoot.SERVER_CONFIG.saveUrl, location.href).href);
  await page.route(saveUrl, async route => { received(); await held; await route.continue(); });
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'first edit';
    MaweState.markProjectDirty();
    window.closeResult = window.MAWE_WINDOW_CLOSE.request();
  });
  await page.locator('#editor-window-close').getByRole('button', { name: 'Save and close' }).click();
  await requestStarted;
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'newer edit';
    MaweState.markProjectDirty();
  });
  release();
  expect(await page.evaluate(() => window.closeResult)).toBe(false);
  expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
});

test('ordinary browser does not expose the native bridge', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => window.MaweServerSave);
  expect(await page.evaluate(() => window.MAWE_WINDOW_CLOSE)).toBeUndefined();
});

test('native compatibility host without the guarded capability exposes no close bridge', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => { window.pywebview = { api: {} }; });
  await page.goto(`${server.url}?lang=en&maw-webview=1`);
  await page.waitForFunction(() => window.MaweServerSave);
  expect(await page.evaluate(() => window.MAWE_WINDOW_CLOSE)).toBeUndefined();
});

test('rejected capability cannot expose the close bridge', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => { window.pywebview = { api: { editor_close_available: async () => false } }; });
  await page.goto(`${server.url}?lang=en&maw-webview=1`);
  await page.waitForFunction(() => window.MaweServerSave);
  expect(await page.evaluate(() => window.MAWE_WINDOW_CLOSE)).toBeUndefined();
});

test('hung style write times out while the bridge is live and does not duplicate writes', async ({ page }) => {
  test.setTimeout(90_000);
  await disableOnboarding(page);
  await page.goto(`${server.url}?lang=en&maw-webview=1`);
  await page.waitForFunction(() => window.MAWE_WINDOW_CLOSE && window.MaweServerSave);
  await openSettingsPage(page, 'subtitle-style');
  await page.locator('#ass-style-manager-open').click();
  await expect(page.locator('#ass-style-library-status')).toContainText('Synced');
  let release, observed;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { observed = resolve; });
  let posts = 0;
  await page.route('**/api/ass-styles', async route => {
    if (route.request().method() === 'POST') { posts++; observed(); await gate; }
    await route.continue();
  });
  try {
    await page.locator('#ass-style-new').click();
    await started;
    await page.evaluate(() => { window.closeResult = window.MAWE_WINDOW_CLOSE.request('hung-style'); });
    expect(await page.evaluate(() => window.MAWE_WINDOW_CLOSE.ping('hung-style'))).toBe(true);
    expect(await page.evaluate(() => window.closeResult)).toBe(false);
    await expect(page.locator('#hint-stack')).toContainText('Closing timed out');
    expect(await page.evaluate(() => MaweServerSave.windowClosePending)).toBe(false);
    await page.evaluate(() => { window.retryResult = window.MAWE_WINDOW_CLOSE.request('retry-style'); });
    await page.waitForFunction(() => window.MAWE_WINDOW_CLOSE.ping('retry-style'));
    await page.evaluate(() => window.MAWE_WINDOW_CLOSE.cancel('retry-style'));
    expect(await page.evaluate(() => window.retryResult)).toBe(false);
    expect(posts).toBe(1);
    expect(await page.evaluate(() => document.body.inert)).toBe(false);
  } finally {
    release();
    await page.unroute('**/api/ass-styles');
  }
});

test('Chinese close dialog can cancel without losing changes', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(`${server.url}?lang=zh&maw-webview=1`);
  await page.waitForFunction(() => window.MAWE_WINDOW_CLOSE && window.MaweServerSave);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '中文测试';
    MaweState.markProjectDirty();
    window.closeResult = window.MAWE_WINDOW_CLOSE.request();
  });
  const dialog = page.locator('#editor-window-close');
  await expect(dialog.getByText('关闭前保存工程修改？')).toBeVisible();
  await dialog.getByRole('button', { name: '取消' }).click();
  expect(await page.evaluate(() => window.closeResult)).toBe(false);
  expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
});

test('unbound project does not treat a recovery draft as a confirmed save', async ({ page }) => {
  const blank = await startBlankServer(await findFreePort(), join(temp, 'blank-settings'));
  try {
    await disableOnboarding(page);
    await page.goto(`${blank.url}?lang=en&maw-webview=1`);
    await page.waitForFunction(() => window.MAWE_WINDOW_CLOSE && window.MaweServerSave);
    await page.evaluate(() => {
      MaweBoot.DATA.media = 'changed.mp4';
      MaweState.markProjectDirty();
      window.closeResult = window.MAWE_WINDOW_CLOSE.request();
    });
    await page.locator('#editor-window-close').getByRole('button', { name: 'Save and close' }).click();
    expect(await page.evaluate(() => window.closeResult)).toBe(false);
    expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
    await page.evaluate(() => { window.closeResult = window.MAWE_WINDOW_CLOSE.request(); });
    await page.locator('#editor-window-close').getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate(() => window.closeResult)).toBe(false);
    await page.evaluate(() => { window.closeResult = window.MAWE_WINDOW_CLOSE.request(); });
    await page.locator('#editor-window-close').getByRole('button', { name: 'Discard' }).click();
    expect(await page.evaluate(() => window.closeResult)).toBe(true);
  } finally { await blank.stop(); }
});

test('cancelling the migration save-as keeps the source and the editor', async ({ page }, info) => {
  const path = join(temp, 'legacy-close.mosp');
  const source = JSON.stringify({ segments: [{ start: 0, end: 500, text: 'legacy' }] });
  writeFileSync(path, source);
  const legacy = await startServer(path, null, await findFreePort());
  try {
    await disableOnboarding(page);
    await page.goto(`${legacy.url}?lang=en&maw-webview=1`);
    await page.waitForFunction(() => window.MAWE_WINDOW_CLOSE && window.MaweServerSave?.requiresMigrationSaveAs);
    await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'new edit';
      MaweState.markProjectDirty();
      window.closeResult = window.MAWE_WINDOW_CLOSE.request('migration');
    });
    await page.locator('#editor-window-close').getByRole('button', { name: 'Save and close' }).click();
    const saveAs = page.locator('dialog[open]').filter({ has: page.locator('input') });
    await expect(saveAs).toBeVisible();
    await expect(page.locator('#editor-window-close')).toHaveCount(0);
    const gap = await saveAs.evaluate(dialog => dialog.querySelector('.actions').getBoundingClientRect().top - dialog.querySelector('input').getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(8);
    await page.screenshot({ path: info.outputPath('close-save-as.png') });
    // User time in Save As must not be treated as an internal I/O timeout.
    await page.waitForTimeout(16_000);
    expect(await page.evaluate(() => window.MAWE_WINDOW_CLOSE.ping('migration'))).toBe(true);
    await saveAs.getByRole('button', { name: 'Cancel' }).click();
    expect(await page.evaluate(() => window.closeResult)).toBe(false);
    expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(source);
  } finally { await legacy.stop(); }
});

test('real conflicting writers preserve the stale editor on close', async ({ page, context }) => {
  const path = generateProjectJson(join(temp, 'conflict-close.mosp'));
  const first = await startServer(path, null, await findFreePort());
  const second = await startServer(path, null, await findFreePort());
  try {
    await disableOnboarding(page);
    await page.goto(`${first.url}?lang=en&maw-webview=1`);
    await page.waitForFunction(() => window.MAWE_WINDOW_CLOSE && window.MaweProjectSave);
    const other = await context.newPage();
    await disableOnboarding(other);
    await other.goto(second.url);
    await other.waitForFunction(() => window.MaweProjectSave);
    expect(await other.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'newest';
      return MaweProjectSave.saveCurrentProject();
    })).toBe(true);
    const newest = readFileSync(path, 'utf8');
    await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'stale edit';
      MaweState.markProjectDirty();
      window.closeResult = window.MAWE_WINDOW_CLOSE.request('conflict');
    });
    const saveUrl = await page.evaluate(() => new URL(MaweBoot.SERVER_CONFIG.saveUrl, location.href).href);
    const conflict = page.waitForResponse(response => response.url() === saveUrl && response.request().method() === 'POST');
    await page.locator('#editor-window-close').getByRole('button', { name: 'Save and close' }).click();
    expect((await conflict).status()).toBe(409);
    expect(await page.evaluate(() => window.closeResult)).toBe(false);
    expect(await page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(newest);
    await page.locator('.hint-save-conflict .hint-project-action').first().click();
    await page.locator('#project-filename').fill('kept-copy.mosp');
    await page.locator('#project-filename').press('Enter');
    await expect(page.locator('#json-name')).toHaveText('kept-copy.mosp');
    await expect(page.locator('.hint-save-conflict')).toHaveCount(0);
    const copy = join(temp, 'kept-copy.mosp');
    const copyText = () => JSON.parse(readFileSync(copy, 'utf8')).tracks.find(t => t.role === 'main').segments[0].text;
    expect(copyText()).toBe('stale edit');
    expect(await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'next edit';
      return MaweProjectSave.saveCurrentProject();
    })).toBe(true);
    expect(copyText()).toBe('next edit');
    expect(readFileSync(path, 'utf8')).toBe(newest);
    await other.close();
  } finally { await second.stop(); await first.stop(); }
});
