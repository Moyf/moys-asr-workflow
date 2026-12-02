import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, findFreePort, generateProjectJson, generateWav, makeTempDir, openSettingsPage, startServer } from './helpers.mjs';
import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';

const dialog = page => page.locator('.maw-feature-dialog');
const editorEntry = page => page.locator('#editor-new-features');
const rows = page => dialog(page).locator('[data-feature-row]');
const title = page => dialog(page).getByRole('heading', { level: 2 });

async function observeSaveShortcuts(page) {
  await page.addInitScript(() => {
    window.addEventListener('keydown', event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') window.lastSaveShortcut = event;
    }, true);
  });
}

async function expectModalSaveShortcutsBlocked(page) {
  for (const shortcut of ['Control+s', 'Meta+s', 'Control+Shift+s', 'Meta+Shift+s']) {
    // The observer runs before the modal's capture listener, which stops propagation.
    await page.evaluate(() => { window.lastSaveShortcut = null; });
    await page.keyboard.press(shortcut);
    const event = await page.evaluate(() => {
      const received = window.lastSaveShortcut;
      return received && { trusted: received.isTrusted, prevented: received.defaultPrevented };
    });
    expect.soft(event, shortcut).toEqual({ trusted: true, prevented: true });
  }
}

test('Editor prioritizes onboarding, persists across port changes and only focuses live controls', async ({ page }) => {
  const root = makeTempDir('new-features');
  const project = join(root, 'interview.mosp');
  const media = generateWav(join(root, 'interview.wav'), 30);
  generateProjectJson(project);
  let server, next;
  const screenshots = process.env.MAW_NEW_FEATURES_SCREENSHOTS;
  try {
    const isProjectSave = request => request.method() === 'POST' && new URL(request.url()).pathname === '/api/project';
    let projectSaves = 0;
    page.on('request', request => { if (isProjectSave(request)) projectSaves++; });
    await observeSaveShortcuts(page);
    await page.addInitScript(() => {
      window.downloadsOrCopies = 0;
      window.showSaveFilePicker = () => { window.downloadsOrCopies++; throw new Error('Must only focus'); };
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => { window.downloadsOrCopies++; } } });
    });
    server = await startServer(project, media, await findFreePort());
    await page.clock.install();
    await page.goto(`${server.url}?lang=zh`);
    const onboarding = page.locator('#onboarding-layer');
    await expect(onboarding).toBeVisible();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    // Hold an open onboarding dialog past the automatic quiet period.
    await page.clock.runFor(2500);
    await expect(dialog(page)).toBeHidden();
    await page.keyboard.press('Escape');
    // Start hovering just before the idle threshold, then keep reading the tooltip.
    await page.clock.runFor(1450);
    await page.locator('#import-btn').hover();
    await page.clock.runFor(2100);
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator('.mawe-tooltip[aria-hidden="false"]')).toHaveText('导入媒体 / 字幕 / 歌词');
    await page.mouse.move(0, 0);
    await page.clock.runFor(2000);
    await expect(title(page)).toHaveText('新功能，从这里找');
    await page.clock.resume();
    await expect(title(page)).toBeFocused();
    await expectModalSaveShortcutsBlocked(page);
    await expect(title(page)).toBeFocused();
    await expect(dialog(page).getByRole('button', { name: '上一张' })).toBeDisabled();
    await page.keyboard.press('ArrowLeft');
    await expect(title(page)).toHaveText('新功能，从这里找');
    await page.keyboard.press('Shift+Tab');
    await expect(dialog(page).getByRole('button', { name: '不再自动显示' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog(page).getByRole('button', { name: '关闭' })).toBeFocused();
    await dialog(page).getByRole('button', { name: '不再自动显示' }).click();
    const prefs = async base => (await page.request.get(`${base}/api/new-features`)).json();
    await expect.poll(async () => (await prefs(server.url)).enabled).toBe(false);
    expect((await prefs(server.url)).seen).toEqual(['new-feats-hub']);
    await expect(dialog(page)).toBeHidden();
    expect(projectSaves).toBe(0);
    for (const shortcut of ['Control+s', 'Meta+s']) {
      const response = page.waitForResponse(result => isProjectSave(result.request()));
      await page.keyboard.press(shortcut);
      expect((await response).ok(), shortcut).toBe(true);
    }
    expect(projectSaves).toBe(2);
    await page.reload();
    await openSettingsPage(page, 'about');
    await expect(page.getByRole('link', { name: /更新日志/ })).toHaveAttribute('target', '_blank');
    await editorEntry(page).click();
    await expect(title(page)).toHaveText('全部新功能');
    await expect(rows(page)).toHaveCount(2); // no removed gaps: the export option cannot be used
    const preference = dialog(page).getByRole('checkbox');
    await expect(preference).not.toBeChecked();
    await preference.check();
    await expect.poll(async () => (await prefs(server.url)).enabled).toBe(true);
    await page.keyboard.press('Escape');
    await expect(editorEntry(page)).toBeFocused();

    // Seed removed-gap data in a synthetic project only, then restart on a
    // second port with the same settings directory. No export is invoked.
    const projectState = { segments: [
      { start: 1000, end: 3000, text: 'A short example.' },
      { start: 4500, end: 8000, text: 'The second cue.' },
    ], gap_remove: { schema: 'moy.asr.gap_remove.v1', detector: 'audio_gate',
      gaps: [{ start: 3000, end: 4500, removed: true }] } };
    writeFileSync(project, JSON.stringify(projectState));
    next = await startServer(project, media, await findFreePort());
    await page.goto(`${next.url}?lang=en`);
    await expect(title(page)).toHaveText('Remove gaps across exports');
    await expect(dialog(page).locator('.maw-feature-since')).toHaveText('First available in 1.13.0');
    const layout = dialog(page).locator('.maw-feature-layout');
    const metrics = () => layout.evaluate(node => {
      const [description, demo] = [...node.children].map(child => child.getBoundingClientRect());
      const box = node.closest('dialog');
      return { columns: getComputedStyle(node).gridTemplateColumns.split(' ').length,
        verticalGap: demo.top - description.bottom, horizontalGap: demo.left - description.right,
        overflow: box.scrollWidth - box.clientWidth };
    });
    const wide = await metrics();
    expect(wide.columns).toBe(2);
    expect(wide.horizontalGap).toBeGreaterThanOrEqual(8);
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true });
      await page.screenshot({ path: join(screenshots, 'editor-runtime-browser.png') });
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 420, height: 630 });
    const narrow = await metrics();
    expect(narrow.columns).toBe(1);
    expect(narrow.verticalGap).toBeGreaterThanOrEqual(8);
    expect(narrow.overflow).toBe(0);
    await test.info().attach('editor-layout', { body: JSON.stringify({ wide, narrow }), contentType: 'application/json' });
    if (screenshots) writeFileSync(join(screenshots, 'editor-layout.json'), JSON.stringify({ wide, narrow }, null, 2));

    const gap = page.locator('#gap-export-checkbox');
    await expect(gap).not.toBeChecked();
    await dialog(page).getByRole('button', { name: 'Show export option' }).click();
    await expect(gap).toBeFocused();
    await expect(gap).not.toBeChecked();
    await expect.poll(async () => (await prefs(next.url)).seen).toEqual(['new-feats-hub', 'export-without-gaps']);
    await page.setViewportSize({ width: 1280, height: 800 });
    await openSettingsPage(page, 'about');
    await editorEntry(page).click();
    await expect(rows(page)).toHaveCount(3);
    await expect(rows(page).nth(2)).toContainText('Unread');
    await rows(page).first().click();
    await dialog(page).getByRole('button', { name: 'Browse features' }).click();
    await expect(title(page)).toHaveText('All new features');
    await expect(title(page)).toBeFocused();
    // If the underlying capability disappears after opening, the card stays
    // open and explains why it cannot focus the target.
    await rows(page).nth(1).click();
    await gap.evaluate(node => { node.disabled = true; });
    await dialog(page).getByRole('button', { name: 'Show export option' }).click();
    await expect(dialog(page).getByRole('status')).toContainText('isn’t available here');
    await gap.evaluate(node => { node.disabled = false; });
    await dialog(page).getByRole('button', { name: 'All new features' }).click();
    await rows(page).nth(1).click();
    await page.keyboard.press('ArrowRight');
    await expect(title(page)).toHaveText('Click a file name to copy its path');
    await expect(dialog(page).getByRole('button', { name: 'Next' })).toBeDisabled();
    await page.keyboard.press('ArrowLeft');
    await expect(title(page)).toHaveText('Remove gaps across exports');
    await page.keyboard.press('ArrowRight');
    await dialog(page).getByRole('button', { name: 'Show file name' }).click();
    await expect(page.locator('#json-name')).toBeFocused();
    expect(await page.evaluate(() => window.downloadsOrCopies)).toBe(0);
    expect((await page.request.post(`${next.url}/api/new-features`, { data: { patch: { enabled: false } } })).status()).toBe(403);
    await expect.poll(async () => (await prefs(next.url)).seen).toEqual(['new-feats-hub', 'export-without-gaps', 'copy-file-path']);
    await page.reload();
    await expect.poll(() => page.evaluate(() => performance.now())).toBeGreaterThan(2100);
    await expect(dialog(page)).toBeHidden();
  } finally {
    await next?.stop();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Launcher uses its own list, hides one-card paging and retains its automatic preference', async ({ page }) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await observeSaveShortcuts(page);
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await expect(title(page)).toHaveText('新功能，从这里找');
  await expectModalSaveShortcutsBlocked(page);
  await expect(title(page)).toBeFocused();
  await expect(dialog(page).locator('.maw-feature-pager')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  await expect(title(page)).toHaveText('新功能，从这里找');
  await dialog(page).getByRole('button', { name: '不再自动显示' }).click();
  await expect(page.getByRole('status').filter({ hasText: '已关闭自动显示' })).toBeVisible();
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  const entry = page.locator('#launcher-new-features');
  await entry.click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page)).toContainText('上次查看');
  const preference = dialog(page).getByRole('checkbox');
  await expect(preference).not.toBeChecked();
  await preference.check();
  await expect(preference).toBeChecked();
  await rows(page).click();
  await expect(dialog(page).locator('.maw-feature-layout')).toHaveCSS('grid-template-columns', /^\d+(\.\d+)?px$/);
  await dialog(page).getByRole('button', { name: '浏览新功能' }).focus();
  await page.keyboard.press('Enter');
  await expect(title(page)).toBeFocused();
  await expect(title(page)).toHaveText('全部新功能');
  await page.keyboard.press('Escape');
  await expect(entry).toBeFocused();
  await expect(dialog(page)).toBeHidden();
});

test('Launcher stays manual on preference read failure and reports an unsuccessful write', async ({ page }) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await page.addInitScript(() => {
    const original = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === 'maw.new-features.launcher.v1' && !sessionStorage.getItem('test:allow-read')) throw new Error('read error');
      return original.call(this, key);
    };
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'maw.new-features.launcher.v1') throw new Error('write error');
      return set.call(this, key, value);
    };
  });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  const entry = page.locator('#launcher-new-features');
  await expect(entry).toBeVisible();
  await expect.poll(() => page.evaluate(() => performance.now())).toBeGreaterThan(2100);
  await expect(dialog(page)).toBeHidden();
  await entry.click();
  await expect(dialog(page).getByRole('checkbox')).toBeDisabled();
  await expect(dialog(page).getByRole('status')).toContainText('无法读取新功能偏好');
  await expect(rows(page)).toHaveCount(1);
  await page.evaluate(() => sessionStorage.setItem('test:allow-read', 'yes'));
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await entry.click();
  const preference = dialog(page).getByRole('checkbox');
  await expect(preference).toBeEnabled();
  await preference.click();
  await expect(dialog(page).getByRole('status')).toContainText('未能保存新功能偏好');
  await expect(preference).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(entry).toBeFocused();
});
