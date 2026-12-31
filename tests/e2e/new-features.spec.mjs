import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileFeatureCard } from '../../scripts/build-editor.mjs';
import { cleanupTempDir, disableOnboarding, findFreePort, generateProjectJson, generateWav, makeTempDir, openSettingsPage, startBlankServer, startServer } from './helpers.mjs';
import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';

const projectVersion = readFileSync(new URL('../../pyproject.toml', import.meta.url), 'utf8')
  .match(/^version\s*=\s*"([^"]+)"/m)[1];
const dialog = page => page.locator('.maw-feature-dialog');
const coach = page => page.locator('.maw-feature-coach');
const editorEntry = page => page.locator('#editor-new-features');
const rows = page => dialog(page).locator('[data-feature-row]');
const title = page => dialog(page).getByRole('heading', { level: 2 });
const autoShow = page => dialog(page).locator('footer').getByRole('checkbox');
const dots = page => dialog(page).locator('.maw-feature-dot');
const gapRow = page => dialog(page).locator('[data-feature-row="export-without-gaps"]');
const archivePager = page => dialog(page).locator('.maw-feature-archive-pager');
const rowIds = page => rows(page).evaluateAll(nodes => nodes.map(row => row.dataset.featureRow));
async function expectArchiveHint(page, label, hint) {
  const all = dialog(page).getByRole('button', { name: label, exact: true });
  const tooltip = dialog(page).locator('#maw-feature-all-tooltip');
  await expect(all).toHaveAttribute('aria-describedby', 'maw-feature-all-tooltip');
  await expect(tooltip).toBeHidden();
  await all.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(hint);
  await all.click();
  await expect(title(page)).toHaveText(label);
}
// Use Chromium's mouse for both endpoints; pointercancel is explicitly
// simulated because Playwright cannot ask the OS to cancel a mouse gesture.
async function expectBackdropGesturesKeepCard(page, outside, readSeen) {
  const insideBox = await title(page).boundingBox();
  const inside = { x: insideBox.x + insideBox.width / 2, y: insideBox.y + insideBox.height / 2 };
  const drag = async (from, to) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    await expect(dialog(page)).toBeVisible();
    expect(await readSeen()).toEqual([]);
  };
  await drag(inside, outside);
  await drag(outside, inside);
  await page.mouse.click(inside.x, inside.y);
  await expect(dialog(page)).toBeVisible();
  expect(await readSeen()).toEqual([]);
  await page.mouse.move(outside.x, outside.y);
  await page.mouse.down();
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, isPrimary: true })));
  await page.mouse.up();
  await expect(dialog(page)).toBeVisible();
  expect(await readSeen()).toEqual([]);
}

async function expectPreexistingDragKeepsCard(page, entry) {
  await page.mouse.move(4, 4);
  await page.mouse.down();
  await entry.focus();
  await page.keyboard.press('Enter');
  await expect(dialog(page)).toBeVisible();
  await page.mouse.up();
  await expect(dialog(page)).toBeVisible();
}

async function expectCardQuote(page, text) {
  const quote = dialog(page).locator('blockquote.maw-feature-quote');
  await expect(quote).toHaveText(text);
  await expect(quote).toHaveCSS('border-inline-start-width', '0px');
  await expect(quote).toHaveCSS('padding-inline-start', '0px');
  const style = await quote.evaluate(element => {
    const quoteStyle = getComputedStyle(element);
    const body = element.previousElementSibling;
    const bodyStyle = getComputedStyle(body);
    return {
      sizeDifference: parseFloat(bodyStyle.fontSize) - parseFloat(quoteStyle.fontSize),
      differentColor: quoteStyle.color !== bodyStyle.color,
      gap: element.getBoundingClientRect().top - body.getBoundingClientRect().bottom,
    };
  });
  expect(style.sizeDifference).toBe(0);
  expect(style.differentColor).toBe(true);
  expect(style.gap).toBeGreaterThanOrEqual(8);
}
const editorCardIds = [
  'new-feats-hub', 'export-without-gaps', 'subtitle-only-timeline', 'command-palette',
  'subtitle-boundary-keys', 'restore-part-of-gap', 'preview-safe-areas',
  'multi-track-drag-preview', 'text-timing', 'preview-audio-track',
  'cue-format-shortcuts', 'overlay-cue-editing', 'marker-quick-edit',
  'split-trim-preview', 'merge-forge', 'notice-stack', 'editor-performance-report',
];
const launcherCardIds = [
  'launcher-new-feats-hub', 'transcript-comparison', 'sample-project',
  'local-prepare-plan', 'launcher-updates',
];

async function useCatalogVersion(page, version = '1.14.0', runtimeVersion = version) {
  await page.addInitScript(({ version, runtimeVersion }) => {
    Object.defineProperty(window, 'MawNewFeatures', {
      configurable: true,
      set(gallery) {
        const mount = gallery.mount;
        gallery.mount = options => mount({ ...options, version, runtimeVersion });
        Object.defineProperty(window, 'MawNewFeatures', { configurable: true, writable: true, value: gallery });
      },
    });
  }, { version, runtimeVersion });
}

async function openEditorCards(page) {
  const help = page.locator('#help-toggle');
  if (await help.getAttribute('aria-expanded') !== 'true') await help.click();
  await editorEntry(page).click();
}

async function openEditorArchive(page, name = '全部新功能') {
  await openEditorCards(page);
  await dialog(page).getByRole('button', { name, exact: true }).click();
}

async function chooseEditorCard(page, id) {
  const index = editorCardIds.indexOf(id);
  const row = dialog(page).locator(`[data-feature-row="${id}"]`);
  for (let step = 0; step < editorCardIds.length && !await row.count(); step++) {
    const first = editorCardIds.indexOf((await rowIds(page))[0]);
    const buttons = archivePager(page).getByRole('button');
    await (first > index ? buttons.first() : buttons.last()).click();
  }
  await row.click();
}

async function expectEntryCoach(page, id) {
  const target = page.locator('#' + id);
  await expect(dialog(page)).toBeHidden();
  await expect(target).toBeFocused();
  await expect(target).toBeInViewport();
  await expect(target).toHaveAttribute('data-maw-coach-target', '');
  await coach(page).getByRole('button', { name: '知道了' }).click();
  await expect(coach(page)).toBeHidden();
  await expect(target).toBeFocused();
}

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

test('Editor shows its release cards and current-series badge through Help', async ({ page }) => {
  const root = makeTempDir('feature-editor');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.goto(`${server.url}?lang=zh`);
    await expect(page.locator('#editor-about-version')).toHaveText(`v${projectVersion}`);
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await openEditorArchive(page);
    const card = dialog(page).locator('[data-feature-row="subtitle-only-timeline"]');
    await expect(card).toBeVisible();
    await expect(card.locator('.maw-feature-version-badge')).toHaveAttribute('data-current-series', '');
    await card.click();
    await expect(dialog(page).locator('.maw-feature-title-row .maw-feature-version-badge'))
      .toHaveAttribute('data-current-series', '');
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const badge = dialog(page).locator('.maw-feature-title-row .maw-feature-version-badge');
      expect(await badge.evaluate(el => getComputedStyle(el).boxShadow)).toBe('none');
      await dialog(page).screenshot({ path: `.artifacts/qa35-editor-${theme}.png` });
    }
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor and Launcher card typography remains readable on wide and narrow screens', async ({ page }) => {
  const root = makeTempDir('feature-typography');
  let server;
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.goto(`${server.url}?lang=zh`);
    await page.keyboard.press('Escape');
    await openEditorArchive(page);
    await chooseEditorCard(page, 'preview-audio-track');
    await expect(title(page)).toHaveText('不改工程，换条音轨听听');
    await expect(dialog(page).locator('blockquote')).toContainText('单音轨媒体和直接拖入浏览器的文件不支持这个噢。');
    await dialog(page).screenshot({ path: '.artifacts/qa19-editor-wide.png' });
    await page.setViewportSize({ width: 390, height: 680 });
    await dialog(page).screenshot({ path: '.artifacts/qa19-editor-narrow.png' });
    await expect(dialog(page).locator('.maw-feature-content')).toHaveJSProperty('scrollLeft', 0);
    await dialog(page).getByRole('button', { name: '全部新功能' }).click();
    await chooseEditorCard(page, 'marker-quick-edit');
    const markerDescription = dialog(page).locator('.maw-feature-description');
    await expect(markerDescription.locator('strong')).toHaveText(['标记', '双击']);
    await expect(markerDescription.locator('kbd')).toHaveText(['M', 'Enter']);
    await expect(markerDescription.locator('blockquote')).toHaveText('要标出一整段区间，在标记轨的空白处拖动即可。');
    expect(await markerDescription.innerText()).toBe('按 M 或在波形工具栏开启标记轨道功能。\n把鼠标移到每行波形顶部的空白处，双击添加标记。\n\n输入名称后，按 Enter 保存并关闭快速编辑窗。\n\n要标出一整段区间，在标记轨的空白处拖动即可。');
    await dialog(page).screenshot({ path: '.artifacts/qa25-marker-narrow.png' });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
    await completeStaticLauncherDiscovery(page);
    await page.keyboard.press('Escape');
    await page.locator('#launcher-new-features').click();
    await dialog(page).getByRole('button', { name: '全部新功能' }).click();
    await dialog(page).locator('[data-feature-row="transcript-comparison"]').click();
    await page.evaluate(() => { delete document.documentElement.dataset.theme; });
    await dialog(page).screenshot({ path: '.artifacts/qa19-launcher-wide.png' });
    await page.setViewportSize({ width: 390, height: 680 });
    await dialog(page).screenshot({ path: '.artifacts/qa19-launcher-narrow.png' });
    await dialog(page).getByRole('button', { name: '下一张' }).click();
    await expect(title(page)).toHaveText('刚上手？快速尝试编辑器');
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('latest card copy preserves quote emphasis and following paragraphs', async ({ page }) => {
  const root = makeTempDir('feature-copy');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.goto(`${server.url}?lang=zh`);
    await page.keyboard.press('Escape');
    await openEditorArchive(page);
    await chooseEditorCard(page, 'text-timing');
    let description = dialog(page).locator('.maw-feature-description');
    await expect(description.locator('strong')).toHaveText(['文本打轴', '标点换行', '开始连续输入']);
    await expect(description.locator('blockquote')).toHaveCount(2);
    expect(await description.innerText()).toBe('打开文本打轴，\n粘贴文稿，每行一句。\n\n也可以粘贴后点标点换行，按拆分设置自动分句。\n\n然后开始连续输入，\n在波形上用左键拖出字幕。\n\n松手上屏后，接着拖下一句。\n\n是的，手动打轴，我最终还是加了（。');
    await expect(description.locator('blockquote').first().locator('strong')).toHaveText('标点换行');
    await expect(description.locator('blockquote').last()).toHaveText('是的，手动打轴，我最终还是加了（。');
    const accent = await description.locator('blockquote strong').evaluate(el => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--accent)';
      el.append(probe);
      const matches = getComputedStyle(el).color === getComputedStyle(probe).color;
      probe.remove();
      return matches;
    });
    expect(accent).toBe(true);
    await expect(description.locator('blockquote').first().locator('xpath=following-sibling::*[1]'))
      .toContainText('然后开始连续输入');
    await dialog(page).getByRole('button', { name: '全部新功能' }).click();
    await chooseEditorCard(page, 'notice-stack');
    description = dialog(page).locator('.maw-feature-description');
    await expect(description.locator('strong')).toHaveText(['全新改进的提示弹窗', '展开', '保持显示']);
    expect(await description.innerText()).toBe('现在有全新改进的提示弹窗！\n\n多条消息会自动叠加。\n这时候，把鼠标移到提示上，\n就能展开查看并保持显示。\n\n看完把鼠标移开，\n等待片刻，普通限时提示会自行消失\n\n在全局设置的「界面 → 消息提示」中可以配置提示显示的位置');
    await expect(description.locator('blockquote')).toHaveText('在全局设置的「界面 → 消息提示」中可以配置提示显示的位置');
    await dialog(page).getByRole('button', { name: '全部新功能' }).click();
    await chooseEditorCard(page, 'cue-format-shortcuts');
    await expect(dialog(page).locator('blockquote')).toHaveText('macOS 可使用 ⌘ 代替 Ctrl。适合单个字幕内的调整 🎨');
    await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
    await completeStaticLauncherDiscovery(page);
    await page.keyboard.press('Escape');
    await page.locator('#launcher-new-features').click();
    await dialog(page).getByRole('button', { name: '全部新功能' }).click();
    await dialog(page).locator('[data-feature-row="launcher-updates"]').click();
    description = dialog(page).locator('.maw-feature-description');
    await expect(description.locator('strong')).toHaveText(['设置 → 通用 → 版本更新', '立即检查更新', '包含预览版（Beta）', '新版本']);
    expect(await description.innerText()).toBe('在设置 → 通用 → 版本更新里，\n点立即检查更新即可查看新版本情况。\n\n默认只检查正式版；\n如果想试 Beta，可以勾选包含预览版（Beta）。\n\n右上角出现新版本时，\n点开查看更新日志，再决定是否下载。\n\n启动器不会自动下载或安装。');
    await expect(description.locator('blockquote')).toHaveText('启动器不会自动下载或安装。');
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor archive fits complete rows and links back through Help after first dismissal', async ({page}, testInfo) => {
  const root = makeTempDir('feature-archive-layout');
  const server = await startBlankServer(await findFreePort(), join(root, '.settings'));
  try {
    await disableOnboarding(page);
    await page.goto(server.url);
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(coach(page)).toContainText('可从这里重新查看新功能');
    await page.screenshot({path: testInfo.outputPath('help.png')});
    await openEditorArchive(page);
    await archivePager(page).getByRole('button', {name: '下一页'}).click();
    const row = dialog(page).locator('[data-feature-row="multi-track-drag-preview"]');
    await row.focus();
    for (const height of [360, 780]) {
      await page.setViewportSize({width: 420, height});
      await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(height);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(row).toBeFocused();
      await expect(archivePager(page).getByRole('button', {name: '上一页'})).toBeEnabled();
    }
    await page.keyboard.press('Tab');
    await expect(row).not.toBeFocused();
    for (const [width, height] of [[1205, 1149], [820, 570], [460, 660]]) {
      await page.setViewportSize({width, height});
      const filter = dialog(page).locator('header select');
      await filter.selectOption('current');
      await filter.selectOption('all');
      const ids = [];
      do {
        const content = dialog(page).locator('.maw-feature-content');
        expect(await content.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
        ids.push(...await rows(page).evaluateAll(rows => rows.map(row => row.dataset.featureRow)));
        if (ids.length <= 6) await dialog(page).screenshot({path: testInfo.outputPath('archive-' + width + '.png')});
        const next = archivePager(page).getByRole('button', {name: '下一页'});
        if (await next.isDisabled()) break;
        await next.press('Enter');
      } while (ids.length < 20);
      expect(ids).toEqual(editorCardIds);
    }
  } finally {
    await server.stop();
    cleanupTempDir(root);
  }
});

test('Archive follows keyboard playback, keeps its filter on return and refits after reopening', async ({ page }) => {
  const root = makeTempDir('feature-archive-return');
  const server = await startBlankServer(await findFreePort(), join(root, '.settings'));
  try {
    await disableOnboarding(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${server.url}?lang=zh`);
    await expect(dialog(page)).toHaveAttribute('data-card', 'new-feats-hub');
    const back = dialog(page).getByRole('button', { name: '全部新功能', exact: true });
    const filter = dialog(page).getByRole('combobox', { name: '筛选' });
    for (let i = 1; i <= 7; i++) await page.keyboard.press('ArrowRight');
    await expect(dialog(page)).toHaveAttribute('data-card', 'multi-track-drag-preview');
    await back.click();
    await expect(title(page)).toBeFocused();
    expect(await rowIds(page)).toContain('multi-track-drag-preview');

    await filter.selectOption('current');
    await chooseEditorCard(page, 'multi-track-drag-preview');
    await page.keyboard.press('ArrowRight');
    await expect(dialog(page)).toHaveAttribute('data-card', 'text-timing');
    await back.click();
    await expect(title(page)).toBeFocused();
    await expect(filter).toHaveValue('current');
    expect(await rowIds(page)).toContain('text-timing');

    await page.setViewportSize({ width: 520, height: 400 });
    await expect.poll(() => rows(page).count()).toBeLessThan(6);
    await page.keyboard.press('Escape');
    await page.setViewportSize({ width: 1280, height: 800 });
    await openEditorArchive(page);
    await expect(title(page)).toBeFocused();
    await expect(filter).toHaveValue('all');
    await expect(rows(page)).toHaveCount(6);
  } finally {
    await server.stop();
    cleanupTempDir(root);
  }
});

test('Editor cards locate tools without enabling edits or opening files in an empty project', async ({ page }) => {
  const root = makeTempDir('feature-edit-tools');
  const server = await startBlankServer(await findFreePort(), join(root, '.settings'));
  try {
    await disableOnboarding(page);
    await page.goto(`${server.url}?lang=zh`);
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    for (const [card, id] of [
      ['text-timing', 'text-timing-manage'], ['preview-audio-track', 'open-project'],
      ['overlay-cue-editing', 'overlay-quick-toggle'], ['marker-quick-edit', 'markers-quick-toggle'],
    ]) {
      const target = page.locator('#' + id);
      const pressed = await target.getAttribute('aria-pressed');
      await target.evaluate(el => el.addEventListener('click', () => el.dataset.testActivated = 'yes'));
      await openEditorArchive(page);
      await chooseEditorCard(page, card);
      if (card === 'text-timing') {
        await expect(dialog(page).locator('.maw-feature-subtitle-track span')).toHaveCount(2);
      }
      await dialog(page).getByRole('button', { name: '查看入口' }).click();
      await expectEntryCoach(page, id);
      await expect(target).not.toHaveAttribute('data-test-activated');
      expect(await target.getAttribute('aria-pressed')).toBe(pressed);
    }
    for (const [card, id] of [['split-trim-preview', 'split-trim-extra-symbols'], ['merge-forge', 'merge-forge-effect']]) {
      const target = page.locator('#' + id);
      const value = () => target.evaluate(el => el.type === 'checkbox' ? el.checked : el.value);
      const original = await value();
      await openEditorArchive(page);
      await chooseEditorCard(page, card);
      await dialog(page).getByRole('button', { name: '打开设置' }).click();
      await expectEntryCoach(page, id);
      expect(await value()).toEqual(original);
      await page.locator('#editor-settings-close').click();
    }
  } finally {
    await server.stop();
    cleanupTempDir(root);
  }
});

test('A coach takes precedence over the control under the pointer until dismissed', async ({ page }) => {
  const root = makeTempDir('feature-coach-tooltip');
  const server = await startBlankServer(await findFreePort(), join(root, '.settings'));
  try {
    await disableOnboarding(page);
    await page.goto(`${server.url}?lang=zh`);
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    const other = page.locator('#import-btn');
    const tooltip = page.locator('.mawe-tooltip.show');
    await openEditorArchive(page);
    await chooseEditorCard(page, 'text-timing');
    await dialog(page).locator('.maw-feature-primary').press('Enter');
    await expect(coach(page)).toBeVisible();
    await expect(page.locator('#text-timing-manage')).toBeFocused();
    await page.clock.install();
    await other.hover();
    await page.clock.fastForward(500); // Past the ordinary tooltip delay.
    await expect(tooltip).toHaveCount(0);
    await expect(coach(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(coach(page)).toBeHidden();
    await page.mouse.move(8, 780);
    await other.hover();
    await page.clock.fastForward(500);
    await expect(tooltip).toContainText('导入媒体');
  } finally {
    await server.stop();
    cleanupTempDir(root);
  }
});

test('Launcher cards reveal the right source and update controls without triggering them', async ({ page }) => {
  await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
  await completeStaticLauncherDiscovery(page);
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  for (const [card, id] of [
    ['sample-project', 'openSampleProject'],
    ['local-prepare-plan', 'provider'], ['launcher-updates', 'launcherCheckUpdates'],
  ]) {
    const target = page.locator('#' + id);
    await target.evaluate(el => el.addEventListener('click', () => el.dataset.testActivated = 'yes'));
    await page.locator('#launcher-new-features').click();
    await dialog(page).getByRole('button', { name: '全部新功能', exact: true }).click();
    await dialog(page).locator(`[data-feature-row="${card}"]`).click();
    await dialog(page).locator('.maw-feature-primary').click();
    if (card === 'launcher-updates') {
      await expect(page.locator('#settingsModal')).toBeVisible();
      await expect(target).toBeFocused();
    } else {
      await expectEntryCoach(page, id);
    }
    await expect(target).not.toHaveAttribute('data-test-activated');
  }
});

test('Launcher shows its release card and current-series badge through its entry', async ({ page }) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await expect(page.locator('#appVersion')).toHaveText(`v${projectVersion}`);
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('#launcher-new-features').click();
  await expectArchiveHint(page, '全部新功能', '查看过的卡片会自动隐藏，可点此重看。');
  await expect(rows(page)).toHaveCount(launcherCardIds.length);
  await expect(dialog(page).locator('[data-feature-row="test-and-save-key"]')).toHaveCount(0);
  const card = dialog(page).locator('[data-feature-row="transcript-comparison"]');
  await expect(card).toBeVisible();
  await expect(card.locator('.maw-feature-version-badge')).toHaveAttribute('data-current-series', '');
  await card.click();
  await expect(dialog(page).locator('.maw-feature-title-row .maw-feature-version-badge'))
    .toHaveAttribute('data-current-series', '');
  for (const theme of ['light', 'dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const badge = dialog(page).locator('.maw-feature-title-row .maw-feature-version-badge');
    expect(await badge.evaluate(el => getComputedStyle(el).boxShadow)).toBe('none');
    await dialog(page).screenshot({ path: `.artifacts/qa35-launcher-${theme}.png` });
  }
  const description = dialog(page).locator('.maw-feature-description');
  await expect(description.locator('strong')).toHaveText(['转写对比', '时间码对比']);
  expect(await description.locator('strong').first().evaluate(el => {
    const probe = document.createElement('span');
    probe.style.color = 'var(--accent)';
    el.append(probe);
    const match = getComputedStyle(el).color === getComputedStyle(probe).color;
    probe.remove();
    return match;
  })).toBe(true);
  await expect(dialog(page).locator('.maw-feature-story')).toHaveCSS('font-size', '16px');
  await expect(description.locator('blockquote')).toHaveText('藏了很久的实用小工具！');
  expect(await description.innerText()).toBe(
    '在工具箱处理后，\n可以在「处理结果」下方找到「对比工具」。\n\n' +
    '转写对比：\n打开时可查看转写对比，\n直观对比前后修改的内容。\n\n' +
    '时间码对比：\n专注于对比两份工程的时间码差异，\n方便查看字词时间码等细节时间。\n\n藏了很久的实用小工具！',
  );
  await page.screenshot({ path: '.artifacts/launcher-comparison-card.png' });
  await page.evaluate(() => { delete document.documentElement.dataset.theme; });
  await page.screenshot({ path: '.artifacts/launcher-comparison-card-dark.png' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  expect((await dialog(page).boundingBox()).height).toBe(520);
  await description.locator('blockquote').scrollIntoViewIfNeeded();
  await expect(description.locator('blockquote')).toBeInViewport();
  await page.screenshot({ path: '.artifacts/launcher-comparison-card-scrolled.png' });
  const panel = await dialog(page).boundingBox();
  await dialog(page).getByRole('button', { name: '下一张' }).click();
  expect(await dialog(page).boundingBox()).toEqual(panel);
});

test('Launcher detail keeps paging and footer stable while long content scrolls', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
  await completeStaticLauncherDiscovery(page);
  await expect(dialog(page)).toBeVisible();
  const next = dialog(page).getByRole('button', { name: '下一张' });
  const content = dialog(page).locator('.maw-feature-content');
  const preference = autoShow(page);
  const geometry = async () => ({
    panel: await dialog(page).boundingBox(),
    next: await next.boundingBox(),
  });
  const first = await geometry();
  expect(first.panel.height).toBe(520);
  const all = dialog(page).getByRole('button', { name: '全部新功能', exact: true });
  const pager = dialog(page).locator('.maw-feature-detail-pager');
  const pagerBox = await pager.boundingBox();
  expect(pagerBox.y + pagerBox.height).toBeLessThan((await all.boundingBox()).y);
  const preferenceBox = await preference.locator('..').boundingBox();
  const allBox = await all.boundingBox();
  expect(Math.abs(allBox.y + allBox.height / 2 - preferenceBox.y - preferenceBox.height / 2)).toBeLessThan(3);
  expect(allBox.y - pagerBox.y - pagerBox.height).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: '.artifacts/launcher-feedback-detail.png' });
  await preference.uncheck();
  await expect(preference).not.toBeChecked();
  await preference.check();
  await content.evaluate(el => {
    const paragraph = document.createElement('p');
    paragraph.textContent = '长内容测试 '.repeat(500);
    el.append(paragraph);
    el.dispatchEvent(new Event('scroll'));
  });
  await expect(content).toHaveAttribute('data-fade-bottom', '');
  await expect(content).not.toHaveAttribute('data-fade-top');
  const scrollFrame = dialog(page).locator('.maw-feature-scroll-frame');
  await expect(scrollFrame).toHaveAttribute('data-fade-bottom', '');
  expect(await scrollFrame.evaluate(el => getComputedStyle(el, '::after').backdropFilter)).toBe('blur(3px)');
  await content.evaluate(el => { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); });
  await expect(content).toHaveAttribute('data-fade-top', '');
  await expect(content).not.toHaveAttribute('data-fade-bottom');
  await expect(scrollFrame).toHaveAttribute('data-fade-top', '');
  expect(await scrollFrame.evaluate(el => getComputedStyle(el, '::before').backdropFilter)).toBe('blur(3px)');
  await page.screenshot({ path: '.artifacts/launcher-overflow-bottom-520.png' });
  expect(await content.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  for (let i = 0; i < launcherCardIds.length - 1; i++) {
    await next.click();
    const current = await geometry();
    expect(current.panel).toEqual(first.panel);
    expect(current.next).toEqual(first.next);
    expect(await content.evaluate(el => el.scrollTop)).toBe(0);
  }
  await all.click();
  await expect(title(page)).toHaveText('全部新功能');
  await rows(page).first().click();
  await page.setViewportSize({ width: 340, height: 480 });
  await page.evaluate(() => { document.documentElement.style.zoom = '1.25'; });
  await expect(next).toBeVisible();
  await expect(all).toBeVisible();
  await expect(preference).toBeVisible();
  await page.screenshot({ path: '.artifacts/launcher-feedback-small.png' });
  await next.click();
  await all.click();
  await expect(title(page)).toHaveText('全部新功能');
});

test('Launcher footer wraps only when its contents cannot fit', async ({ page }) => {
  await page.setViewportSize({ width: 450, height: 800 });
  await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
  await completeStaticLauncherDiscovery(page);
  await dialog(page).getByRole('button', { name: '下一张' }).click();
  const measure = () => dialog(page).locator('.maw-feature-footer-controls').evaluate(controls => {
    const actions = controls.querySelector('.maw-feature-actions').getBoundingClientRect();
    const pref = controls.querySelector('.maw-feature-preference').getBoundingClientRect();
    const outer = controls.getBoundingClientRect();
    return { available: outer.width, needed: actions.width + pref.width + 8,
      sameRow: Math.abs(actions.top + actions.height / 2 - pref.top - pref.height / 2) < 2 };
  });
  const zh = await measure();
  expect(zh.needed).toBeLessThanOrEqual(zh.available);
  expect(zh.sameRow).toBe(true);
  await dialog(page).screenshot({ path: '.artifacts/qa29-footer-426.png' });
  await page.evaluate(() => { document.documentElement.style.zoom = '1.1'; });
  const zoom = await measure();
  expect(zoom.sameRow).toBe(zoom.needed <= zoom.available + 0.5);
  await page.evaluate(() => document.getElementById('langEn').click());
  const en = await measure();
  expect(en.sameRow).toBe(en.needed <= en.available + 0.5);
  await page.setViewportSize({ width: 280, height: 650 });
  const narrow = await measure();
  expect(narrow.sameRow).toBe(narrow.needed <= narrow.available + 0.5);
  await expect(dialog(page).getByRole('button', { name: 'All new features' })).toBeVisible();
});

test('Editor card actions locate Help, add an undoable gap and preserve preferences across ports', async ({ page }) => {
  // Two real servers, two languages, saves, reloads and full forward/back
  // playback of the expanded catalogue. Keep the per-action timeouts intact.
  test.setTimeout(90_000);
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
    await useCatalogVersion(page);
    await observeSaveShortcuts(page);
    await page.addInitScript(() => {
      localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false }));
      window.downloadsOrCopies = 0;
      window.showSaveFilePicker = () => { window.downloadsOrCopies++; throw new Error('Must only focus'); };
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => { window.downloadsOrCopies++; } } });
    });
    server = await startServer(project, media, await findFreePort());
    await page.goto(`${server.url}?lang=zh`);
    const onboarding = page.locator('#onboarding-layer');
    const toolbarEntry = page.locator('#editor-new-features-toolbar');
    await expect(toolbarEntry).toBeVisible();
    await expect(toolbarEntry).toHaveAccessibleName('新功能');
    await expect(page.locator('#editor-new-features-toolbar + #command-palette-open')).toBeVisible();
    await expect(onboarding).toBeVisible();
    // The first-run tour owns the startup moment; dismissing it is already a
    // user operation, so the automatic card is spent for this page life and
    // is not replayed by later idle time.
    await page.keyboard.press('Escape');
    await expect(page.locator('#help-onboarding')).toHaveAttribute('data-unread', '');
    await page.waitForTimeout(2200);
    await expect(dialog(page)).toBeHidden();
    await openEditorCards(page);
    await expect(title(page)).toHaveText('新功能，从这里找');
    await expect(title(page)).toBeFocused();
    await expectModalSaveShortcutsBlocked(page);
    await expect(title(page)).toBeFocused();
    await expect(dots(page)).toHaveCount(6);
    await expect(dots(page).first()).toHaveAttribute('aria-current', 'true');
    await expect(dialog(page).getByRole('button', { name: '上一张' })).toBeDisabled();
    await expect(dialog(page).getByRole('button', { name: '下一张' })).toBeEnabled();
    await page.keyboard.press('ArrowLeft');
    await expect(title(page)).toHaveText('新功能，从这里找');
    await page.keyboard.press('Shift+Tab');
    const preference = autoShow(page);
    await expect(preference).toHaveAccessibleName('自动显示新功能');
    await expect(preference).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(dialog(page).getByRole('button', { name: '关闭' })).toBeFocused();
    await preference.uncheck();
    await expect(toolbarEntry).toBeHidden();
    const prefsUrl = base => new URL('/api/new-features', base).href;
    const prefs = async base => (await page.request.get(prefsUrl(base))).json();
    await expect.poll(async () => (await prefs(server.url)).enabled).toBe(false);
    await expect(title(page)).toHaveText('新功能，从这里找');
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await prefs(server.url)).seen).toEqual(['new-feats-hub']);
    expect((await prefs(server.url)).reviewed).toBeUndefined();
    await expect(editorEntry(page)).toHaveAttribute('data-unread', '');
    await expect(dialog(page)).toBeHidden();
    expect(projectSaves).toBe(0);
    for (const shortcut of ['Control+s', 'Meta+s']) {
      const response = page.waitForResponse(result => isProjectSave(result.request()));
      await page.keyboard.press(shortcut);
      expect((await response).ok(), shortcut).toBe(true);
    }
    expect(projectSaves).toBe(2);
    await page.reload();
    await expect(toolbarEntry).toBeHidden();
    await openSettingsPage(page, 'about');
    await expect(page.getByRole('link', { name: /更新日志/ })).toHaveAttribute('target', '_blank');
    await expect(page.locator('#editor-settings-page-about').getByRole('button', { name: '新功能' })).toHaveCount(0);
    await page.locator('#editor-settings-close').click();
    await openEditorCards(page);
    const entry = editorEntry(page);
    const unreadIcon = entry.locator('.help-unread-icon');
    await expect(entry).toHaveAccessibleName('新功能');
    await expect(entry).toHaveAccessibleDescription('未读');
    await expect(unreadIcon).toHaveText('🎉');
    await expect(unreadIcon).toHaveAttribute('aria-hidden', 'true');
    await expect(unreadIcon).toBeVisible();
    await expect(page.locator('#help-drag-handle #editor-new-features + #help-onboarding')).toBeVisible();
    await expect(title(page)).toHaveText('新功能，从这里找');
    expect((await prefs(server.url)).reviewed).toBeUndefined(); // Dismissed tips still belong to manual unread playback.
    const gap = page.locator('#gap-export-checkbox');
    const undo = page.locator('#undo-btn');
    await expect(gap).toBeHidden();
    await expect(preference).not.toBeChecked();
    await preference.check();
    await expect(toolbarEntry).toBeVisible();
    await expect.poll(async () => (await prefs(server.url)).enabled).toBe(true);
    await page.keyboard.press('Escape');
    await expect(editorEntry(page)).toBeFocused();
    await expect(editorEntry(page)).toHaveAttribute('data-unread', '');
    await toolbarEntry.click();
    await expect(title(page)).toHaveText('新功能，从这里找');
    await page.keyboard.press('Escape');
    await expect(toolbarEntry).toBeFocused();
    await toolbarEntry.click();
    await preference.uncheck();
    await expect(toolbarEntry).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(page.locator('#help-toggle')).toBeFocused();
    await openEditorCards(page);
    await preference.check();
    await page.keyboard.press('Escape');
    const helpMetrics = () => page.locator('.help-header-actions').evaluate(controls => {
      const [features, quickStart, close] = Array.from(controls.children, button => button.getBoundingClientRect());
      return {
        features: [features.width, features.height],
        quickStart: [quickStart.width, quickStart.height],
        gap: quickStart.left - features.right,
        closeGap: close.left - quickStart.right,
        fits: features.left >= 0 && close.right <= innerWidth,
      };
    });
    const unreadHelp = await helpMetrics();
    expect(unreadHelp.features).toEqual(unreadHelp.quickStart);
    expect(unreadHelp.features[0]).toBeGreaterThan(62);
    expect(unreadHelp.features[1]).toBeGreaterThan(26);
    expect(unreadHelp.gap).toBeGreaterThanOrEqual(8);
    expect(unreadHelp.closeGap).toBeGreaterThanOrEqual(8);
    await expect(entry).toHaveCSS('font-size', '13px');
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true });
      await page.screenshot({ path: join(screenshots, 'help-unread.png') });
    }
    await openEditorArchive(page);
    await expect(rows(page)).toHaveCount(6);
    expect(await rowIds(page)).toEqual(editorCardIds.slice(0, 6));
    await expect(rows(page).locator('.maw-feature-version-badge')).toHaveText(
      ['1.14.0', '1.13.0', '1.14.0', '1.14.0', '1.14.0', '1.14.0'],
    );
    await expect.poll(async () => (await prefs(server.url)).reviewed).toEqual([editorCardIds[0]]);
    const beforePaging = await prefs(server.url);
    const archiveGeometry = () => dialog(page).evaluate(node =>
      ['.maw-feature-frame', '.maw-feature-header', '.maw-feature-footer'].map(selector => {
        const { top, height } = node.querySelector(selector).getBoundingClientRect();
        return [top, height];
      }));
    const archiveDesktop = await archiveGeometry();
    const lastRow = await rows(page).last().boundingBox();
    const footerGap = archiveDesktop[2][0] - lastRow.y - lastRow.height;
    expect(footerGap).toBeGreaterThanOrEqual(8);
    expect(footerGap).toBeLessThan(48);
    await dialog(page).screenshot({ path: test.info().outputPath('editor-archive.png') });
    await expect(archivePager(page).getByRole('button', { name: '上一页' })).toBeDisabled();
    await archivePager(page).getByRole('button', { name: '下一页' }).click();
    await expect(archivePager(page)).toContainText('第 2 / 3 页');
    expect(await rowIds(page)).toEqual(editorCardIds.slice(6, 12));
    expect(await archiveGeometry()).toEqual(archiveDesktop);
    expect(await prefs(server.url)).toEqual(beforePaging);
    const desktopViewport = page.viewportSize();
    await page.setViewportSize({ width: 420, height: 360 });
    const archiveCompact = await archiveGeometry();
    await archivePager(page).getByRole('button', { name: '上一页' }).click();
    expect(await archiveGeometry()).toEqual(archiveCompact);
    expect(archiveCompact[2][0] + archiveCompact[2][1]).toBeLessThan(360);
    await page.setViewportSize(desktopViewport);
    await archivePager(page).getByRole('button', { name: '下一页' }).click();
    await archivePager(page).getByRole('button', { name: '上一页' }).click();
    const latestBadge = rows(page).first().locator('.maw-feature-row-badge');
    const unreadBadge = gapRow(page).locator('.maw-feature-row-badge');
    await expect(latestBadge).toHaveAttribute('data-feature-status', 'latest');
    await expect(latestBadge).toHaveText('上次查看');
    await expect(unreadBadge).toHaveAttribute('data-feature-status', 'unread');
    await expect(unreadBadge).toHaveText('未读');
    await expect(latestBadge).toHaveCSS('border-radius', '999px');
    await expect(unreadBadge).toHaveCSS('border-radius', '999px');
    await rows(page).first().click();
    await expect(dialog(page).locator('.maw-feature-title-row .maw-feature-version-badge')).toHaveText('1.14.0');
    await expect(dialog(page).locator('.maw-feature-description')).toContainText('右上角「新功能」');
    await expect(dialog(page).locator('.maw-feature-description strong')).toHaveText([
      '新功能卡片', '编辑器入口', '查看全部', '自动弹出',
    ]);
    await dialog(page).getByRole('button', { name: '查看入口' }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator('#help-panel')).toBeVisible();
    await expect(editorEntry(page)).toBeFocused();
    await expect(editorEntry(page)).toHaveClass(/settings-flash/);
    await expect(coach(page)).toContainText('点这里打开新功能卡片');
    await coach(page).getByRole('button', { name: '知道了' }).click();
    await expect(coach(page)).toBeHidden();
    await expect(editorEntry(page)).toBeFocused();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await openEditorCards(page);
    await expect(dialog(page)).toHaveAttribute('data-card', 'export-without-gaps');
    await expect(dialog(page).locator('.maw-feature-version')).toHaveText('1.13.0');
    const gapDemo = dialog(page).locator('.maw-feature-gap-demo');
    await expect(gapDemo).toHaveAttribute('aria-hidden', 'true');
    await expect(gapDemo).toHaveAttribute('inert', '');
    await expect(gapDemo.locator('input[type="checkbox"][tabindex="-1"]:not([id])')).toHaveCount(2);
    const fullLabels = ['完整 SRT 字幕', '完整 ASS 字幕', '完整 OTIO 工程', '烧录完整视频'];
    const trimmedLabels = ['去空隙 SRT 字幕', '去空隙 ASS 字幕', '去空隙 OTIO 工程', '烧录去空隙视频'];
    const states = await gapDemo.evaluate(stage => {
      const animations = stage.getAnimations({ subtree: true });
      const pointer = stage.querySelector('.maw-feature-gap-pointer');
      return [0, 1360, 1760, 3000, 5920, 7000, 9800].map(time => {
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = time;
        }
        const style = getComputedStyle(pointer);
        const transform = new DOMMatrixReadOnly(style.transform);
        const visible = selector => [...stage.querySelectorAll(selector)]
          .filter(node => getComputedStyle(node).visibility === 'visible');
        return {
          labels: visible('.maw-feature-gap-row span').map(node => node.textContent),
          checked: visible('.maw-feature-gap-checked').length > 0,
          pointer: Number(style.opacity),
          pointerX: transform.e,
          pointerScale: transform.a,
        };
      });
    });
    expect(states.map(state => state.labels)).toEqual([
      fullLabels, fullLabels, trimmedLabels, trimmedLabels, fullLabels, fullLabels, trimmedLabels,
    ]);
    expect(states.map(state => state.checked)).toEqual([false, false, true, true, false, false, true]);
    expect(states[0].pointer).toBe(0);
    expect(states[1].pointerX).toBeGreaterThan(states[2].pointerX);
    expect(states[2].pointerScale).toBeLessThan(0.9);
    expect(states[3].pointer).toBe(0);
    expect(states[4].pointerScale).toBeLessThan(0.9);
    const activeGapAnimations = () => page.evaluate(() => document.getAnimations()
      .filter(animation => animation.animationName?.startsWith('maw-feature-gap-')).length);
    await dialog(page).getByRole('button', { name: '全部新功能' }).click();
    await expect(gapDemo).toHaveCount(0);
    expect(await activeGapAnimations()).toBe(0);
    await gapRow(page).click();
    await expect.poll(activeGapAnimations).toBe(2);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(gapDemo.locator('.maw-feature-gap-pointer')).toBeHidden();
    await expect(gapDemo.locator('.maw-feature-gap-checked')).toBeVisible();
    await expect(gapDemo.locator('.maw-feature-gap-checked input')).toBeChecked();
    await expect(gapDemo.locator('.maw-feature-gap-trimmed:visible')).toHaveText(trimmedLabels);
    expect(await activeGapAnimations()).toBe(0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await expect.poll(activeGapAnimations).toBe(2);
    await page.keyboard.press('Escape');
    expect(await activeGapAnimations()).toBe(0);
    await expect(gap).toBeHidden();
    const gapRanges = () => page.evaluate(() => MaweGapRemoveData.getGapRemoveGaps()
      .map(({ start, end, removed }) => ({ start, end, removed })));
    const addSample = async () => {
      await openEditorArchive(page);
      await gapRow(page).click();
      await dialog(page).getByRole('button', { name: '尝试添加空隙' }).click();
    };
    const timings = () => page.evaluate(() => ({
      cues: MaweBoot.DATA.segments.map(({ start, end }) => [start, end]),
      time: MaweCoreState.player.currentTime,
    }));
    const before = await timings();
    await addSample();
    await expect(gap).toBeFocused();
    await expect(gap.locator('..')).toHaveClass(/settings-flash/);
    await expect(gap).not.toBeChecked();
    expect(await gapRanges()).toEqual([{ start: 0, end: 1000, removed: true }]);
    expect(await timings()).toEqual(before);
    await expect(undo).toBeEnabled();
    await addSample();
    expect(await gapRanges()).toEqual([{ start: 0, end: 1000, removed: true }]);
    await undo.click();
    expect(await gapRanges()).toEqual([]);
    await expect(undo).toBeDisabled();
    await expect(gap).toBeHidden();
    await expect.poll(async () => (await prefs(server.url)).reviewed).toEqual(editorCardIds.slice(0, 4));
    await openEditorCards(page);
    await expect(dialog(page)).toHaveAttribute('data-card', editorCardIds[4]);
    await expect(dialog(page).locator('.maw-feature-primary')).toHaveCount(0);
    for (const id of editorCardIds.slice(5)) {
      await page.keyboard.press('ArrowRight');
      await expect(dialog(page)).toHaveAttribute('data-card', id);
    }
    await dialog(page).getByRole('button', { name: '全部新功能' }).click();
    await expect.poll(async () => (await prefs(server.url)).reviewed).toEqual(editorCardIds);
    await expect(archivePager(page)).toContainText('第 3 / 3 页');
    await expect(rows(page).first().locator('.maw-feature-row-badge')).toBeHidden();
    await expect(rows(page).last().locator('.maw-feature-row-badge')).toHaveAttribute('data-feature-status', 'latest');
    const arrowOffsets = await dialog(page).locator('.maw-feature-row-arrow').evaluateAll(arrows =>
      arrows.map(arrow => arrow.parentElement.getBoundingClientRect().right - arrow.getBoundingClientRect().right));
    expect(Math.max(...arrowOffsets) - Math.min(...arrowOffsets)).toBeLessThan(0.5);
    await page.keyboard.press('Escape');
    await expect(entry).toHaveAccessibleName('新功能');
    await expect(entry).not.toHaveAttribute('aria-description');
    await expect(unreadIcon).toBeVisible();
    await expect(page.locator('#help-onboarding')).toHaveAttribute('data-unread', '');
    expect(await helpMetrics()).toEqual(unreadHelp);
    // The icon stays visible after reading; center the whole icon-and-label group.
    const iconBounds = await unreadIcon.boundingBox();
    const labelBounds = await entry.locator('span:last-child').boundingBox();
    const entryBounds = await entry.boundingBox();
    expect((iconBounds.x + labelBounds.x + labelBounds.width) / 2)
      .toBeCloseTo(entryBounds.x + entryBounds.width / 2, 0);
    if (screenshots) {
      await page.locator('.help-header-actions').screenshot({
        path: join(screenshots, 'help-all-read.png'), animations: 'disabled',
      });
    }

    const viewport = page.viewportSize();
    await page.locator('#help-close').click();
    await page.setViewportSize({ width: 420, height: 360 });
    await page.locator('#help-toggle').click();
    const compactHelp = await helpMetrics();
    expect(compactHelp).toEqual(unreadHelp);
    if (screenshots) await page.screenshot({ path: join(screenshots, 'help-compact.png') });
    await page.locator('#help-close').click();
    await expect(page.locator('#help-panel')).toBeHidden();
    await page.setViewportSize(viewport);

    // Seed removed-gap data, then reopen without media on a second port with
    // the same settings directory. The subtitle-only timeline can edit gaps too.
    const projectState = { segments: [
      { start: 1000, end: 3000, text: 'A short example.' },
      { start: 4500, end: 8000, text: 'The second cue.' },
    ], gap_remove: { schema: 'moy.asr.gap_remove.v1', detector: 'audio_gate', minimum_ms: 700, threshold_db: -42,
      gaps: [{ start: 3000, end: 4500, removed: true }] } };
    writeFileSync(project, JSON.stringify(projectState));
    next = await startServer(project, null, await findFreePort());
    await page.goto(`${next.url}?lang=en`);
    await openEditorCards(page);
    await expect(title(page)).toHaveText('Discover what’s new');
    await expect(dots(page)).toHaveCount(5);
    await expect(dialog(page).locator('.maw-feature-dot[aria-label*="Remove gaps"]')).toHaveCount(0);
    await expectArchiveHint(page, 'All new features', 'Viewed cards are automatically hidden. Select here to see them again.');
    await expect(rows(page)).toHaveCount(6);
    await expect(gapRow(page).locator('.maw-feature-version')).toHaveText('Release version: 1.13.0');
    await gapRow(page).click();
    await expect(title(page)).toHaveText('Remove gaps with one checkbox');
    await expect(dialog(page).locator('.maw-feature-version')).toHaveText('1.13.0');
    await expect(dialog(page).locator('.maw-feature-version-badge')).not.toHaveAttribute('data-current-series');
    await expect(dialog(page).locator('.maw-feature-title-row .maw-feature-version-badge')).toHaveText('1.13.0');
    const layout = dialog(page).locator('.maw-feature-layout');
    const metrics = () => layout.evaluate(node => {
      const [description, demo] = [...node.children].map(child => child.getBoundingClientRect());
      const box = node.closest('dialog');
      const bounds = box.getBoundingClientRect();
      const footer = box.querySelector('.maw-feature-footer').getBoundingClientRect();
      const body = node.parentElement;
      return { columns: getComputedStyle(node).gridTemplateColumns.split(' ').length,
        verticalGap: demo ? demo.top - description.bottom : null,
        horizontalGap: demo ? demo.left - description.right : null,
        overflow: box.scrollWidth - box.clientWidth,
        frameHeight: box.querySelector('.maw-feature-frame').getBoundingClientRect().height,
        dialogHeight: bounds.height, footerTop: footer.top, footerBottom: footer.bottom,
        bodyOverflow: body.scrollHeight - body.clientHeight,
        pageOverflow: document.documentElement.scrollWidth - innerWidth,
        viewportHeight: innerHeight };
    });
    const frameAndFooter = ({ frameHeight, dialogHeight, footerTop, footerBottom }) =>
      ({ frameHeight, dialogHeight, footerTop, footerBottom });
    const wide = await metrics();
    expect(wide.columns).toBe(2);
    expect(wide.horizontalGap).toBeGreaterThanOrEqual(8);
    const copy = dialog(page).locator('.maw-feature-story .maw-feature-description');
    const demo = dialog(page).locator('.maw-feature-demo');
    const primary = dialog(page).locator('.maw-feature-story > .maw-feature-primary');
    await expect(dialog(page).locator('.maw-feature-actions button')).toHaveText(['All new features']);
    await expect(demo.locator(':scope > .maw-feature-kicker')).toHaveCount(0);
    await expect(demo).toHaveAccessibleName('Illustration');
    const badge = dialog(page).locator('.maw-feature-title-row .maw-feature-version');
    const bottom = async locator => {
      const { y, height } = await locator.boundingBox();
      return y + height;
    };
    expect(await bottom(badge)).toBeCloseTo(await bottom(title(page)), 1);
    expect((await primary.boundingBox()).y - await bottom(copy)).toBeGreaterThanOrEqual(8);
    expect(await primary.evaluate(node => node.parentElement.getBoundingClientRect().right - node.getBoundingClientRect().right)).toBeCloseTo(0, 1);
    expect(wide.footerTop - await bottom(primary)).toBeCloseTo(24, 1);
    expect((await copy.boundingBox()).width).toBeGreaterThan((await demo.boundingBox()).width);
    expect((await copy.boundingBox()).y - (await demo.boundingBox()).y).toBeCloseTo(12, 0);
    await expect(copy).toHaveCSS('font-size', '16px');
    await expect(copy).toHaveCSS('line-height', '27.2px');
    await expect(copy).toHaveCSS('row-gap', '10px');
    const colors = () => dialog(page).evaluate(node => {
      const color = selector => getComputedStyle(node.querySelector(selector)).color;
      return { emphasis: color('.maw-feature-description strong'), body: color('.maw-feature-description'),
        title: color('h2'), primary: getComputedStyle(node.querySelector('.maw-feature-primary')).backgroundColor };
    });
    const dark = await colors();
    expect(dark.emphasis).toBe(dark.primary);
    expect(dark.title).toBe(dark.body);
    await page.evaluate(() => MaweTheme.applyTheme('light'));
    const light = await colors();
    expect(light.emphasis).toBe(light.primary);
    expect(light.emphasis).not.toBe(dark.emphasis);
    await page.evaluate(() => {
      MaweTheme.applyEditorAccentColor('custom');
      document.documentElement.style.setProperty('--accent-custom', '#4777a1');
    });
    const custom = await colors();
    expect(custom.emphasis).toBe('rgb(71, 119, 161)');
    expect(custom.title).toBe(light.title);
    expect(custom.body).toBe(light.body);
    await page.evaluate(() => {
      MaweTheme.applyTheme(MaweSettings.EDITOR_SETTINGS.theme);
      MaweTheme.applyEditorAccentColor(MaweSettings.EDITOR_SETTINGS.accentColor);
    });
    const mascot = dialog(page).locator('.maw-feature-mascot');
    await expect(mascot).toHaveAttribute('src', 'assets/moy_pride.png');
    await expect.poll(() => mascot.evaluate(image => [image.naturalWidth, image.naturalHeight])).toEqual([501, 384]);
    const mascotBounds = await mascot.boundingBox();
    const dialogBounds = await dialog(page).boundingBox();
    expect(dialogBounds.width).toBe(896);
    expect(mascotBounds.y).toBeGreaterThanOrEqual(0);
    expect(mascotBounds.y + mascotBounds.height - dialogBounds.y).toBeCloseTo(21, 0);
    expect(mascotBounds.x - dialogBounds.x).toBeCloseTo(109 - mascotBounds.width / 2, 0);
    await expect(mascot).toHaveCSS('pointer-events', 'none');
    await page.setViewportSize({ width: 1280, height: 1100 });
    expect((await mascot.boundingBox()).height).toBeCloseTo(184, 0);
    await page.setViewportSize({ width: 600, height: 1100 });
    expect((await dialog(page).boundingBox()).width).toBe(576);
    expect((await mascot.boundingBox()).x - (await dialog(page).boundingBox()).x).toBeCloseTo(9, 0);
    await page.setViewportSize({ width: 1280, height: 800 });
    const dotBounds = await dialog(page).locator('.maw-feature-pager').boundingBox();
    const actionBounds = await dialog(page).locator('.maw-feature-actions').boundingBox();
    const preferenceBounds = await dialog(page).locator('.maw-feature-preference').boundingBox();
    expect(dotBounds.x + dotBounds.width / 2).toBeCloseTo(dialogBounds.x + dialogBounds.width / 2, 0);
    expect(dotBounds.x - actionBounds.x - actionBounds.width).toBeGreaterThanOrEqual(8);
    expect(preferenceBounds.x - dotBounds.x - dotBounds.width).toBeGreaterThanOrEqual(8);
    const ratio = dialog(page).locator('.maw-feature-page-ratio');
    await expect(ratio).toHaveText(`2/${editorCardIds.length}`);
    await expect(ratio).toBeVisible();
    await expect(ratio).toHaveAttribute('aria-hidden', 'true');
    if (screenshots) {
      mkdirSync(screenshots, { recursive: true });
      await page.screenshot({ path: join(screenshots, 'editor-runtime-browser.png') });
    }
    await page.emulateMedia({ reducedMotion: 'reduce' });
    for (const width of [360, 420]) {
      await page.setViewportSize({ width, height: 360 });
      const [art, box] = await Promise.all([mascot.boundingBox(), dialog(page).boundingBox()]);
      expect(art.y).toBeGreaterThanOrEqual(8);
      expect(art.x + art.width / 2).toBeCloseTo(box.x + box.width / 2, 0);
      expect(art.y + art.height - box.y).toBeCloseTo(13, 0);
      await expect(dialog(page).getByRole('button', { name: 'Close' })).toBeInViewport();
    }
    await page.setViewportSize({ width: 320, height: 360 });
    await expect(mascot).toBeHidden();
    await page.setViewportSize({ width: 420, height: 360 });
    const narrow = await metrics();
    await expect(mascot).toBeVisible();
    await expect(ratio).toBeHidden();
    await expect(copy).toHaveCSS('line-height', '25.6px');
    expect(narrow.columns).toBe(1);
    expect(narrow.verticalGap).toBeGreaterThanOrEqual(8);
    expect(narrow.overflow).toBe(0);
    expect(narrow.pageOverflow).toBe(0);
    expect(narrow.bodyOverflow).toBeGreaterThan(0);
    expect(narrow.footerBottom).toBeLessThan(narrow.viewportHeight);
    const scrollBody = dialog(page).locator('.maw-feature-content');
    await scrollBody.hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => scrollBody.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await primary.scrollIntoViewIfNeeded();
    expect(await bottom(primary)).toBeLessThan(narrow.footerTop);
    if (screenshots) await page.screenshot({ path: join(screenshots, 'editor-runtime-short.png') });

    const previous = dialog(page).getByRole('button', { name: 'Previous card' });
    const nextCard = dialog(page).getByRole('button', { name: 'Next card' });
    const position = dialog(page).locator('.maw-feature-page-position');
    await expect(dots(page).first()).toBeHidden();
    await expect(position).toHaveText(`Card 2 of ${editorCardIds.length}`);
    for (let i = 2; i < editorCardIds.length; i++) await page.keyboard.press('ArrowRight');
    await expect(title(page)).toHaveText('Copy a report when the editor lags');
    await expect(position).toHaveText(`Card ${editorCardIds.length} of ${editorCardIds.length}`);
    await expect(nextCard).toBeDisabled();
    await expect(dialog(page).locator('.maw-feature-diagnostics-demo')).toBeVisible();
    await expect(dialog(page).getByRole('button', { name: 'Open settings' })).toBeVisible();
    expect(frameAndFooter(await metrics())).toEqual(frameAndFooter(narrow));
    if (screenshots) await page.screenshot({ path: join(screenshots, 'editor-text-card-short.png') });
    const alignment = await dialog(page).locator('.maw-feature-pager').evaluate(pager => {
      const position = pager.querySelector('.maw-feature-page-position').getBoundingClientRect();
      const chevrons = [...pager.querySelectorAll('svg path')].map(path => {
        const bounds = path.getBBox();
        return new DOMPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
          .matrixTransform(path.getScreenCTM()).y;
      });
      const centers = [position.top + position.height / 2, ...chevrons];
      return Math.max(...centers) - Math.min(...centers);
    });
    expect(alignment).toBeLessThan(0.5);
    await previous.click();
    for (let i = 2; i < editorCardIds.length; i++) await page.keyboard.press('ArrowLeft');
    await expect(title(page)).toHaveText('Discover what’s new');
    await expect(previous).toBeDisabled();
    expect(frameAndFooter(await metrics())).toEqual(frameAndFooter(narrow));
    await nextCard.click();
    await expect(title(page)).toHaveText('Remove gaps with one checkbox');
    expect(frameAndFooter(await metrics())).toEqual(frameAndFooter(narrow));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.keyboard.press('ArrowLeft');
    await expect(title(page)).toHaveText('Discover what’s new');
    const hubWide = await metrics();
    await expect(dialog(page).locator('.maw-feature-version')).toHaveText('1.14.0');
    expect(frameAndFooter(hubWide)).toEqual(frameAndFooter(wide));
    expect(hubWide.footerTop - await bottom(primary)).toBeCloseTo(24, 1);
    await nextCard.click();
    await nextCard.click();
    await expect(dialog(page).locator('.maw-feature-version')).toHaveText('1.14.0');
    const seriesBadge = dialog(page).locator('.maw-feature-version-badge');
    await expect(seriesBadge).toHaveAttribute('data-current-series', '');
    const seriesColors = () => seriesBadge.evaluate(badge => {
      const { borderColor, backgroundColor } = getComputedStyle(badge);
      return [borderColor, backgroundColor];
    });
    const darkSeries = await seriesColors();
    await page.evaluate(() => MaweTheme.applyTheme('light'));
    expect(await seriesColors()).not.toEqual(darkSeries);
    await page.evaluate(() => MaweTheme.applyTheme(MaweSettings.EDITOR_SETTINGS.theme));
    await dialog(page).getByRole('button', { name: 'All new features' }).click();
    await expect(title(page)).toHaveText('All new features');
    await expect(title(page)).toBeFocused();
    expect((await dialog(page).boundingBox()).width).toBe(736);
    await archivePager(page).getByRole('button', { name: 'Next page' }).click();
    await archivePager(page).getByRole('button', { name: 'Next page' }).click();
    await rows(page).last().click();
    await expect(nextCard).toBeDisabled();
    await page.keyboard.press('ArrowRight');
    await expect(title(page)).toHaveText('Copy a report when the editor lags');
    expect(frameAndFooter(await metrics())).toEqual(frameAndFooter(wide));
    if (screenshots) await page.screenshot({ path: join(screenshots, 'editor-text-card-desktop.png') });
    await dialog(page).getByRole('button', { name: 'All new features' }).click();
    await expect(archivePager(page)).toContainText('Page 3 of 3');
    await archivePager(page).getByRole('button', { name: 'Previous page' }).click();
    await archivePager(page).getByRole('button', { name: 'Previous page' }).click();
    await gapRow(page).click();
    await expect(title(page)).toHaveText('Remove gaps with one checkbox');
    await expect(dots(page).nth(1)).toHaveAttribute('aria-current', 'true');
    const layoutReport = JSON.stringify({ wide, hubWide, narrow, alignment }, null, 2);
    await test.info().attach('editor-layout', { body: layoutReport, contentType: 'application/json' });
    if (screenshots) writeFileSync(join(screenshots, 'editor-layout.json'), layoutReport);
    const gapState = () => page.evaluate(() => MaweBoot.DATA.gap_remove);
    const existing = await gapState();
    await dialog(page).getByRole('button', { name: 'Try adding a gap' }).click();
    await expect(gap).toBeFocused();
    await expect(gap).not.toBeChecked();
    expect(await gapRanges()).toEqual([
      { start: 0, end: 1000, removed: true }, { start: 3000, end: 4500, removed: true },
    ]);
    expect(await gapState()).toMatchObject({ minimum_ms: 700, threshold_db: -42 });
    await undo.click();
    expect(await gapState()).toEqual(existing);
    expect(await page.evaluate(() => window.downloadsOrCopies)).toBe(0);
    expect((await page.request.post(prefsUrl(next.url), { data: { patch: { enabled: false } } })).status()).toBe(403);
    await expect.poll(async () => (await prefs(next.url)).seen).toEqual(editorCardIds);
    await expect.poll(async () => (await prefs(next.url)).reviewed).toEqual(editorCardIds);
    await expect(editorEntry(page)).not.toHaveAttribute('data-unread');
    await expect(page.locator('#help-onboarding')).toHaveAttribute('data-unread', '');
    await expect(toolbarEntry).toBeHidden(); // Enabled, all cards deliberately read.
    await page.reload();
    await expect.poll(() => page.evaluate(() => performance.now())).toBeGreaterThan(2100);
    await expect(dialog(page)).toBeHidden();
    await page.locator('#help-toggle').click();
    await expect(editorEntry(page)).not.toHaveAttribute('data-unread');
    await expect(editorEntry(page)).toHaveAccessibleName('What’s New');
    await expect(page.locator('#help-onboarding')).toHaveAttribute('data-unread', '');
    await expect(toolbarEntry).toBeHidden();
    await openEditorCards(page);
    await preference.uncheck();
    await expect(toolbarEntry).toBeHidden(); // Disabled, all cards deliberately read.
    await expect.poll(async () => (await prefs(next.url)).enabled).toBe(false);
    let releaseViewed;
    let notifyViewed;
    const heldViewed = new Promise(resolve => { notifyViewed = resolve; });
    const allowViewed = new Promise(resolve => { releaseViewed = resolve; });
    await page.route(prefsUrl(next.url), async route => {
      if (route.request().method() === 'POST' && route.request().postDataJSON().patch.viewed === 'new-feats-hub') {
        notifyViewed();
        await allowViewed;
      }
      await route.continue();
    });
    await dialog(page).getByRole('button', { name: 'All new features' }).click();
    const restart = dialog(page).getByRole('button', { name: 'Reset read status' });
    try {
      await heldViewed;
      await restart.click();
      await expect(restart).toBeDisabled();
      await expect(title(page)).toHaveText('All new features');
    } finally {
      releaseViewed();
    }
    await expect(title(page)).toHaveText('Discover what’s new');
    await expect(dialog(page).locator('.maw-feature-page-ratio')).toHaveText(`1/${editorCardIds.length}`);
    await expect(preference).not.toBeChecked();
    await expect.poll(() => prefs(next.url)).toEqual({ enabled: false, seen: [], recent: '' });
    await expect(editorEntry(page)).toHaveAttribute('data-unread', '');
    await page.reload();
    expect(await prefs(next.url)).toEqual({ enabled: false, seen: [], recent: '' });
  } finally {
    await next?.stop();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor shows the startup card without an idle wait and closes it from the backdrop', async ({ page }) => {
  const root = makeTempDir('feature-startup-show');
  let server;
  let releaseRead;
  const holdRead = new Promise(resolve => { releaseRead = resolve; });
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.route('**/api/new-features', async route => {
      if (route.request().method() === 'GET') await holdRead;
      await route.continue();
    });
    const prefsUrl = base => new URL('/api/new-features', base).href;
    const prefs = async () => (await page.request.get(prefsUrl(server.url))).json();
    await page.goto(`${server.url}?lang=zh`);
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    // A tooltip the user is reading holds the tip back; it never cancels it.
    await page.locator('#import-btn').hover();
    await expect(page.locator('.mawe-tooltip[aria-hidden="false"]')).toHaveText('导入媒体 / 字幕 / 歌词');
    await expect(dialog(page)).toBeHidden();
    await page.mouse.move(8, 780);
    await expect(page.locator('.mawe-tooltip[aria-hidden="false"]')).toHaveCount(0);
    // The pointer keeps moving like a present user: pure movement is not an
    // operation, and the card appears once the host is ready, with no idle timer.
    releaseRead();
    let shownWhileMoving = false;
    for (let step = 0; step < 24 && !shownWhileMoving; step++) {
      await page.mouse.move(80 + (step % 4) * 40, 700);
      shownWhileMoving = await dialog(page).isVisible();
      if (!shownWhileMoving) await page.waitForTimeout(120);
    }
    expect(shownWhileMoving).toBe(true);
    await expect(title(page)).toHaveText('新功能，从这里找');
    await expect(title(page)).toBeFocused();
    // Clicking the blank area outside the card closes it like Esc, without
    // reaching the host control underneath (the help button).
    const helpButton = page.locator('#help-toggle');
    const helpBox = await helpButton.boundingBox();
    const cardBox = await dialog(page).boundingBox();
    const point = { x: helpBox.x + helpBox.width / 2, y: helpBox.y + helpBox.height / 2 };
    const inside = box => point.x >= box.x && point.x <= box.x + box.width
      && point.y >= box.y && point.y <= box.y + box.height;
    expect(inside(cardBox)).toBe(false);
    await expectBackdropGesturesKeepCard(page, point, async () => (await prefs()).seen);
    await page.mouse.click(point.x, point.y);
    await expect(dialog(page)).toBeHidden();
    await expect(helpButton).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#help-panel')).toBeHidden();
    await expect.poll(async () => (await prefs()).seen).toEqual(['new-feats-hub']);
    expect((await prefs()).reviewed ?? []).toEqual([]);
    // Blank space inside the card and its own controls never close it.
    await expectPreexistingDragKeepsCard(page, page.locator('#editor-new-features-toolbar'));
    await page.mouse.click(point.x, point.y);
    await expect(dialog(page)).toBeHidden();
    await expect(helpButton).toHaveAttribute('aria-expanded', 'false');
    await openEditorCards(page);
    await dialog(page).locator('.maw-feature-kicker').click();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editorEntry(page)).toBeFocused();
  } finally {
    releaseRead();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor misses the startup card after a focus loss and never replays it', async ({ page }) => {
  const root = makeTempDir('feature-focus-miss');
  let server;
  let releaseRead;
  const holdRead = new Promise(resolve => { releaseRead = resolve; });
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.route('**/api/new-features', async route => {
      if (route.request().method() === 'GET') await holdRead;
      await route.continue();
    });
    await page.goto(`${server.url}?lang=zh`);
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    // The window loses focus and the tab is switched away while preferences
    // are still loading: the startup moment is spent.
    await page.evaluate(() => {
      window.dispatchEvent(new Event('blur'));
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    releaseRead();
    await page.waitForTimeout(2200);
    await expect(dialog(page)).toBeHidden();
    // Coming back to the foreground must not replay the missed startup.
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });
    await page.waitForTimeout(2200);
    await expect(dialog(page)).toBeHidden();
    const prefsUrl = new URL('/api/new-features', server.url).href;
    const stored = await page.request.get(prefsUrl);
    expect((await stored.json()).seen).toEqual([]); // Skipped cards stay unread.
    await openEditorCards(page);
    await expect(title(page)).toHaveText('新功能，从这里找');
  } finally {
    releaseRead();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor opened in the background does not auto-show the startup card', async ({ page }) => {
  const root = makeTempDir('feature-background');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    // A tab restored in the background: never focused and never visible.
    await page.addInitScript(() => {
      Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    });
    await page.clock.install();
    await page.goto(`${server.url}?lang=zh`);
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    await expect(page.locator('#editor-new-features-toolbar')).toBeVisible();
    await page.clock.runFor(3400); // The focus grace passes while still away.
    await page.evaluate(() => {
      delete document.hidden;
      Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.clock.runFor(2200);
    await expect(dialog(page)).toBeHidden();
    const prefsUrl = new URL('/api/new-features', server.url).href;
    const stored = await page.request.get(prefsUrl);
    expect((await stored.json()).seen).toEqual([]);
    await openEditorCards(page);
    await expect(title(page)).toHaveText('新功能，从这里找');
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor stays quiet after startup activity and after a same-tab reload', async ({ page }) => {
  const root = makeTempDir('feature-activity');
  let server;
  let releaseRead;
  const holdRead = new Promise(resolve => { releaseRead = resolve; });
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.route('**/api/new-features', async route => {
      if (route.request().method() === 'GET') await holdRead;
      await route.continue();
    });
    await page.goto(`${server.url}?lang=zh`);
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    // The user starts operating during startup: the tip is gone for good.
    await page.keyboard.press('Shift');
    releaseRead();
    await page.waitForTimeout(2200);
    await expect(dialog(page)).toBeHidden();
    // Reloading the same tab continues the session; a project switch or a
    // refresh in the middle of work must not pop the card again.
    await page.reload();
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    await page.waitForTimeout(2200);
    await expect(dialog(page)).toBeHidden();
    const prefsUrl = new URL('/api/new-features', server.url).href;
    const stored = await page.request.get(prefsUrl);
    expect((await stored.json()).seen).toEqual([]);
    await openEditorCards(page);
    await expect(title(page)).toHaveText('新功能，从这里找');
  } finally {
    releaseRead();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor does not show the startup card again after an uninterrupted reload', async ({ page }) => {
  const root = makeTempDir('feature-reload');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.goto(`${server.url}?lang=zh`);
    await expect(dialog(page)).toBeVisible();
    await page.reload();
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    await page.waitForTimeout(3200);
    await expect(dialog(page)).toBeHidden();
    await openEditorCards(page);
    await expect(title(page)).toHaveText('新功能，从这里找');
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});


test('Editor never replays a preference read that finishes after the startup deadline', async ({ page }) => {
  const root = makeTempDir('feature-slow-preferences');
  let server;
  let release;
  const held = new Promise(resolve => { release = resolve; });
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.route('**/api/new-features', async route => {
      if (route.request().method() === 'GET') await held;
      await route.continue();
    });
    // Keep a real document clock in this same-tab reload test. Playwright's
    // installed clock would carry elapsed time across navigation, making a
    // fresh startup window look expired even if the terminal marker were lost.
    const sessionKey = 'maw.new-features.editor.session.v1';
    const readSession = () => page.evaluate(key => JSON.parse(sessionStorage.getItem(key)), sessionKey);
    await page.goto(`${server.url}?lang=zh`);
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    const initial = await readSession();
    expect(initial.state).toBe('pending');
    await page.waitForFunction(key => {
      const record = JSON.parse(sessionStorage.getItem(key));
      return record?.state === 'done' && Date.now() >= record.deadline;
    }, sessionKey);
    release();
    await expect(page.locator('#editor-new-features-toolbar')).toBeVisible();
    await page.waitForTimeout(500);
    await expect(dialog(page)).toBeHidden();
    expect((await (await page.request.get(new URL('/api/new-features', server.url).href)).json()).seen).toEqual([]);
    await page.reload();
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    await expect(page.locator('#editor-new-features-toolbar')).toBeVisible();
    const reloaded = await readSession();
    expect(reloaded).toMatchObject({ state: 'done', tab: initial.tab });
    // Suppression must already hold in the new document's unexpired window.
    expect(await page.evaluate(() => ({
      active: window.MawFeatureStartup.active(),
      beforeDeadline: performance.now() < 3000,
    }))).toEqual({ active: false, beforeDeadline: true });
    await page.waitForTimeout(3200);
    await expect(dialog(page)).toBeHidden();
    // Positive control: same preferences, same tab, only the marker removed.
    await page.evaluate(key => sessionStorage.removeItem(key), sessionKey);
    await page.reload();
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await openEditorCards(page);
    await expect(dialog(page)).toBeVisible();
  } finally {
    release();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor records a trusted key before the gallery mounts', async ({ page }) => {
  const root = makeTempDir('feature-editor-before-mount');
  let server;
  let release;
  let requested;
  const held = new Promise(resolve => { release = resolve; });
  const requestedScript = new Promise(resolve => { requested = resolve; });
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.route('**/__feature_hold.js', async route => {
      requested();
      await held;
      await route.fulfill({ contentType: 'text/javascript', body: '' });
    });
    await page.route(`${server.url}*`, async route => {
      if (route.request().resourceType() !== 'document') return route.fallback();
      const response = await route.fetch();
      const html = await response.text();
      await route.fulfill({ response, body: html.replace('</head>', '<script src="/__feature_hold.js"></script></head>') });
    });
    const navigation = page.goto(`${server.url}?lang=zh`);
    await requestedScript;
    expect(await page.evaluate(() => Boolean(window.MawFeatureStartup))).toBe(true);
    await expect(page.locator('.maw-feature-dialog')).toHaveCount(0);
    await page.keyboard.press('Shift');
    release();
    await navigation;
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    await page.waitForTimeout(2300);
    await expect(dialog(page)).toBeHidden();
    expect((await (await page.request.get(new URL('/api/new-features', server.url).href)).json()).seen).toEqual([]);
    await openEditorCards(page);
    await expect(dialog(page)).toBeVisible();
  } finally {
    release();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Launcher records a trusted key before the backend bridge is ready', async ({ page }) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await page.goto(url);
  // The bridge has not been released and the gallery has not mounted.
  await expect(page.locator('.maw-feature-dialog')).toHaveCount(0);
  await page.keyboard.press('Shift');
  await completeStaticLauncherDiscovery(page);
  await expect(page.locator('.maw-feature-dialog')).toBeAttached();
  await page.waitForTimeout(2300);
  await expect(dialog(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('maw.new-features.launcher.v1'))).toBe(null);
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await expect(page.locator('.maw-feature-dialog')).toBeAttached();
  await expect(dialog(page)).toBeHidden();
  await page.locator('#launcher-new-features').click();
  await expect(dialog(page)).toBeVisible();
});

test('Launcher never opens after a long host readiness block', async ({ page }) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await page.addInitScript(() => {
    Object.defineProperty(window, 'MawNewFeatures', {
      configurable: true,
      set(gallery) {
        const mount = gallery.mount;
        gallery.mount = options => mount({ ...options, readyAndIdle: () => window.__hostReady && options.readyAndIdle() });
        Object.defineProperty(window, 'MawNewFeatures', { configurable: true, writable: true, value: gallery });
      },
    });
  });
  await page.clock.install();
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await expect(page.locator('.maw-feature-dialog')).toBeAttached();
  await expect(page.locator('#launcher-new-features')).toBeVisible();
  await page.clock.runFor(3400);
  await page.evaluate(() => { window.__hostReady = true; });
  await page.clock.runFor(600);
  await expect(dialog(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('maw.new-features.launcher.v1'))).toBe(null);
});

test('Editor preserves an unspent startup opportunity across the project-ready reload', async ({ page }) => {
  const root = makeTempDir('feature-ready-reload');
  let server;
  let documents = 0;
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.route(`${server.url}*`, async route => {
      if (route.request().resourceType() !== 'document') return route.fallback();
      const response = await route.fetch();
      let html = await response.text();
      documents++;
      if (documents === 1) {
        expect(html).toMatch(/"startupStatus":\s*"ready"/);
        html = html.replace(/"startupStatus":\s*"ready"/, '"startupStatus": "loading"');
      }
      await route.fulfill({ response, body: html });
    });
    await page.goto(`${server.url}?lang=zh`, { waitUntil: 'commit' });
    await expect.poll(() => documents).toBe(2);
    await expect(dialog(page)).toBeVisible();
    await page.reload();
    await expect(page.locator('.maw-feature-dialog')).toBeAttached();
    await page.waitForTimeout(1800);
    await expect(dialog(page)).toBeHidden();
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor opened by another tab receives a separate startup opportunity', async ({ page, context }) => {
  const root = makeTempDir('feature-opener-tab');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.goto(`${server.url}?lang=zh`);
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    const settingsUrl = await page.evaluate(() => new URL(MaweBoot.SERVER_CONFIG.settingsUrl, location.href).href);
    expect((await page.request.post(settingsUrl, { data: { onboardingStatus: 'completed' } })).ok()).toBe(true);
    const [child] = await Promise.all([
      context.waitForEvent('page'),
      page.evaluate(() => window.open(location.href, '_blank')),
    ]);
    await child.waitForLoadState();
    await child.bringToFront();
    await expect(dialog(child)).toBeVisible();
    await child.reload();
    await expect(child.locator('.maw-feature-dialog')).toBeAttached();
    await child.waitForTimeout(1800);
    await expect(dialog(child)).toBeHidden();
    await child.close();
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor project attach reload does not replay a spent startup opportunity', async ({ page }) => {
  const root = makeTempDir('feature-project-switch');
  let server;
  try {
    const media = generateWav(join(root, 'switch.wav'), 2);
    const project = join(root, 'switch.mosp');
    writeFileSync(project, JSON.stringify({ media, segments: [{ start: 0, end: 1000, text: 'switch' }] }));
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.goto(`${server.url}?lang=zh`);
    await expect(dialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    const reloaded = page.waitForEvent('load');
    await page.locator('#open-project-file').setInputFiles(project);
    await reloaded;
    await expect(page.locator('#json-name')).toContainText('switch.mosp');
    await page.waitForTimeout(1800);
    await expect(dialog(page)).toBeHidden();
    await openEditorCards(page);
    await expect(dialog(page)).toBeVisible();
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

const sceneAt = (stage, times, selectors) => stage.evaluate((node, { times, selectors }) => {
  const animations = node.getAnimations({ subtree: true });
  return times.map(time => {
    for (const animation of animations) {
      animation.pause();
      animation.currentTime = time;
    }
    return selectors.map(selector => getComputedStyle(node.querySelector(selector)).visibility);
  });
}, { times, selectors });

test('Editor motion: each drag commits one line on release and arms the next without editing a real queue', async ({ page }) => {
  const root = makeTempDir('feature-timing');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.addInitScript(() => sessionStorage.setItem('maw.new-features.editor.session.v1', 'done'));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(server.url + '?lang=en');
    await openEditorArchive(page, 'All new features');
    await chooseEditorCard(page, 'text-timing');
    const demo = dialog(page).locator('.maw-feature-timing-demo');
    await expect(demo).toHaveAttribute('inert', '');
    await expect(demo.locator('[id]')).toHaveCount(0);
    await page.setViewportSize({ width: 600, height: 720 });
    // Inspect actual painted states within a single frame. No wall-clock sleeps or
    // mouse events on the real waveform; a second loop catches delayed cue leaks.
    const shots = await demo.evaluate(node => {
      const animations = node.getAnimations({ subtree: true });
      const visible = selector => [...node.querySelectorAll(selector)].find(el =>
        getComputedStyle(el).visibility === 'visible');
      const cues = [...node.querySelectorAll('.maw-feature-mini-cue')];
      const cursor = node.querySelector('.maw-feature-crosshair');
      return [8, 21, 36, 49, 67, 90, 108].map(percent => {
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = percent * 70;
        }
        const stage = visible('.text-timing-stage');
        const action = visible('button');
        const held = getComputedStyle(cursor, '::before').opacity === '1';
        const cueStyles = cues.map(cue => {
          const style = getComputedStyle(cue);
          return style.visibility === 'hidden' || style.opacity === '0' ? null : style.outlineStyle;
        });
        const active = cues[cueStyles.indexOf('dashed')];
        return {
          queue: stage.querySelector('.text-timing-stage-text').textContent,
          status: stage.querySelector('.text-timing-status').textContent,
          control: action.disabled ? 'done' : action.querySelector('.text-timing-toggle-label').textContent,
          cueStyles, held,
          preview: active && getComputedStyle(active, '::before').content,
          aligned: active && Math.abs(active.getBoundingClientRect().right - cursor.getBoundingClientRect().right) < 1,
        };
      });
    });
    const ready = { queue: 'At dawn\nTrain arrives', status: 'Left 2 / 2', control: 'Start continuous input',
      cueStyles: [null, null], held: false };
    const first = { queue: 'At dawn', status: 'Left 2 / 2', control: 'Pause continuous input' };
    const next = { queue: 'Train arrives', status: 'Left 1 / 2', control: 'Pause continuous input' };
    expect(shots).toMatchObject([
      ready, { ...first, cueStyles: [null, null], held: false },
      { ...first, cueStyles: ['dashed', null], held: true, aligned: true, preview: '"00:00.240"' },
      { ...next, cueStyles: ['solid', null], held: false },
      { ...next, cueStyles: ['solid', 'dashed'], held: true, aligned: true, preview: '"00:03.000"' },
      { control: 'done', status: '2 / 2', cueStyles: ['solid', 'solid'], held: false }, ready,
    ]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(demo.locator('.text-timing-stage-label:visible')).toHaveText('All lines placed');
    await expect(demo.locator('.maw-feature-mini-cue:visible')).toHaveText(['At dawn', 'Train arrives']);
    await expect(demo.locator('.maw-feature-crosshair')).toBeHidden();
    expect(await demo.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await demo.evaluate(node => [node.closest('.maw-feature-layout'), ...node.querySelectorAll('.maw-feature-mini-cue, .maw-feature-subtitle-ticks span')]
      .every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    await expect(page.locator('#text-timing-input')).toHaveValue('');
    await expect(page.locator('#text-timing-panel')).toBeHidden();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await dialog(page).getByRole('button', { name: 'All new features', exact: true }).click();
    await chooseEditorCard(page, 'subtitle-only-timeline');
    const track = dialog(page).locator('.maw-feature-subtitle-track');
    await expect(track.locator('.maw-feature-waveform')).toHaveCount(0);
    expect(await track.evaluate(node => [0, 4400, 8000].map(time => {
      for (const animation of node.getAnimations({ subtree: true })) {
        animation.pause();
        animation.currentTime = time;
      }
      const bounds = node.getBoundingClientRect();
      const end = node.querySelector('.maw-feature-mini-cue').getBoundingClientRect().right;
      return Math.round((end - bounds.left) / bounds.width * 60) / 10;
    }))).toEqual([2, 3, 2]);
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Launcher motion: opening the archive is illustrative and leaves auto-show unchanged', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
  await completeStaticLauncherDiscovery(page);
  const intro = dialog(page).locator('.maw-feature-intro-demo');
  await expect(intro).toHaveAttribute('inert', '');
  const phases = ['.maw-feature-intro-overview', '.maw-feature-intro-page-1', '.maw-feature-intro-page-2'];
  expect(await sceneAt(intro, [300, 2700, 5500], phases)).toEqual([
    ['visible', 'hidden', 'hidden'], ['hidden', 'visible', 'hidden'], ['hidden', 'hidden', 'visible'],
  ]);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(intro.locator('.maw-feature-demo-pref')).toBeVisible();
  await expect(autoShow(page)).toBeChecked();
  await expect(rows(page)).toHaveCount(0);
});

test('Editor walkthroughs: preview, edit and feedback show their own outcomes in a narrow gallery', async ({ page }) => {
  const root = makeTempDir('feature-walkthrough');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await disableOnboarding(page);
    await page.addInitScript(() => sessionStorage.setItem('maw.new-features.editor.session.v1', 'done'));
    await page.goto(server.url + '?lang=en');
    await openEditorArchive(page, 'All new features');
    await chooseEditorCard(page, 'preview-audio-track');
    await page.setViewportSize({ width: 568, height: 720 });
    const stage = dialog(page).locator('.maw-feature-lesson');
    const checkCard = async (id, result) => {
      await expect(dialog(page)).toHaveAttribute('data-card', id);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await expect(stage).toHaveAttribute('inert', '');
      await expect(stage.locator('[id], [tabindex]')).toHaveCount(0);
      await expect(stage.locator(result)).toBeVisible();
      expect(await stage.evaluate(el => [
        el.getAnimations({ subtree: true }).length, el.scrollWidth <= el.clientWidth + 1,
      ])).toEqual([0, true]);
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    };
    const next = async (id, result) => {
      await page.keyboard.press('ArrowRight');
      await checkCard(id, result);
    };
    const expectClick = async (selector, time, center = false) => {
      await sceneAt(stage, [time], []);
      const point = await stage.evaluate((node, selector) => {
        const target = node.querySelector(selector);
        const box = target.getBoundingClientRect();
        const pointer = target.querySelector('.maw-feature-demo-pointer') || target.parentElement.querySelector('.maw-feature-demo-pointer');
        // Project the SVG tip (2, 2) through the actual press transform.
        const tip = new DOMPoint(2, 2).matrixTransform(pointer.getScreenCTM());
        return {
          visible: getComputedStyle(pointer).visibility === 'visible' && getComputedStyle(pointer).opacity === '1',
          dx: Math.abs(tip.x - (box.left + box.right) / 2), dy: Math.abs(tip.y - (box.top + box.bottom) / 2),
          width: box.width,
        };
      }, selector);
      expect(point.visible).toBe(true);
      expect(point.dx).toBeLessThan(center ? 2 : point.width / 2);
      expect(point.dy).toBeLessThan(2);
    };
    const visible = 'visible', hidden = 'hidden';
    await checkCard('preview-audio-track', '.maw-feature-audio-new');
    await expectClick('.maw-feature-option-active', 3500); // Track 2, just before the menu closes
    expect(await sceneAt(stage, [500, 2400, 4100, 6200], [
      '.maw-feature-audio-options', '.maw-feature-audio-loading', '.maw-feature-audio-waves svg:nth-child(2)',
    ])).toEqual([[hidden, hidden, hidden], [visible, hidden, hidden], [hidden, visible, hidden], [hidden, hidden, visible]]);
    await expect(stage.locator('small')).toContainText('1');

    await next('cue-format-shortcuts', '.maw-feature-selection');
    const selection = stage.locator('.maw-feature-selection');
    await expect(selection).toHaveText('next');
    for (const [time, wrapped] of [[500, false], [4200, true], [6400, false]]) {
      await sceneAt(stage, [time], []);
      expect(await selection.evaluate(word => ['::before', '::after'].every(side =>
        getComputedStyle(word, side).content.includes('**')))).toBe(wrapped);
    }

    await next('overlay-cue-editing', '.maw-feature-layers');
    const cues = stage.locator('.maw-feature-mini-cue');
    const positions = [];
    for (const time of [500, 2500, 6000]) {
      await sceneAt(stage, [time], []);
      positions.push(await cues.evaluateAll(nodes => nodes.map(cue => {
        const { left, right } = cue.getBoundingClientRect();
        return [left, right];
      })));
    }
    const [initial, afterZ, afterX] = positions;
    expect(afterZ[0][0]).toBeGreaterThan(initial[0][0]);
    expect(afterZ[0][1]).toBe(initial[0][1]);
    expect(afterX[0][0]).toBe(afterZ[0][0]);
    expect(afterX[0][1]).toBeLessThan(afterZ[0][1]);
    expect([afterZ[1], afterX[1]]).toEqual([initial[1], initial[1]]);

    await next('marker-quick-edit', '.maw-feature-marker-saved');
    const markerDescription = dialog(page).locator('.maw-feature-description');
    await expect(markerDescription.locator('strong')).toHaveText(['Markers', 'double-click']);
    await expect(markerDescription.locator('kbd')).toHaveText(['M', 'Enter']);
    expect(await sceneAt(stage, [2400, 4200, 6100], [
      '.maw-feature-marker-add', '.maw-feature-marker-popup', '.maw-feature-marker-saved',
    ])).toEqual([[visible, hidden, hidden], [hidden, visible, hidden], [hidden, hidden, visible]]);

    await next('split-trim-preview', '.maw-feature-symbol-chip');
    for (const [time, count] of [[500, 0], [2500, 1], [5300, 2]]) {
      await sceneAt(stage, [time], []);
      await expect(stage.locator('.maw-feature-sample-field span:visible')).toHaveCount(count);
      await expect(stage.locator('.maw-feature-symbol-chip:visible')).toHaveCount(Math.min(count, 1));
    }

    await next('merge-forge', '.maw-feature-forge-merged');
    await expectClick('.maw-feature-forge-option i', 1540, true);
    expect(await sceneAt(stage, [2400, 5300], [
      '.maw-feature-forge-pair', '.maw-feature-forge-merged',
    ])).toEqual([[visible, hidden], [hidden, visible]]);
    await expect(stage.locator('.maw-feature-forge-option i')).toHaveCSS('color', 'rgba(0, 0, 0, 0)');

    await next('notice-stack', '.maw-feature-paused');
    await expect(stage.locator('.hint-card')).toHaveCount(3);
    expect(await sceneAt(stage, [3200, 6400], [
      '.maw-feature-paused', '.maw-feature-resumed',
    ])).toEqual([[visible, hidden], [hidden, visible]]);
    await expect(autoShow(page)).toBeChecked();
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Launcher walkthroughs: compare timestamps and verify weights without starting a real job', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
  await completeStaticLauncherDiscovery(page);
  await expect(dialog(page)).toBeVisible();
  const stage = dialog(page).locator('.maw-feature-lesson');
  await page.keyboard.press('ArrowRight');
  await expect(dialog(page)).toHaveAttribute('data-card', 'transcript-comparison');
  expect(await sceneAt(stage, [500, 5300], ['.maw-feature-compare-result'])).toEqual([['hidden'], ['visible']]);
  await expect(stage.locator('.maw-feature-compare-result')).toContainText('+200 ms / +0 ms');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(stage.locator('.maw-feature-compare-result')).toBeVisible();
  for (const id of ['sample-project', 'local-prepare-plan']) {
    await page.keyboard.press('ArrowRight');
    await expect(dialog(page)).toHaveAttribute('data-card', id);
  }
  await expect(stage.locator('.maw-feature-plan-result')).toBeVisible();
  await expect(stage).toHaveAttribute('inert', '');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await sceneAt(stage, [500, 3200, 6100], [
    '.maw-feature-plan-run', '.maw-feature-plan-working', '.maw-feature-plan-result',
  ])).toEqual([['visible', 'hidden', 'hidden'], ['hidden', 'visible', 'hidden'], ['hidden', 'hidden', 'visible']]);
  await expect(autoShow(page)).toBeChecked();
});

test('Editor demos illustrate navigation and command search without invoking real controls', async ({ page }) => {
  const root = makeTempDir('feature-demos');
  let server;
  await useCatalogVersion(page);
  await page.route('**/api/new-features', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { enabled: false, seen: [], recent: '' } }) : route.fallback());
  const allCards = () => dialog(page).getByRole('button', { name: '全部新功能' }).click();
  const chooseCard = index => chooseEditorCard(page, editorCardIds[index]);
  const cardBounds = () => dialog(page).evaluate(node => {
    const box = node.getBoundingClientRect();
    const footer = node.querySelector('.maw-feature-footer').getBoundingClientRect();
    return [box.width, box.height, footer.top, node.scrollWidth - node.clientWidth];
  });
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await page.goto(`${server.url}?lang=zh`);
    await expect(page.locator('#onboarding-layer')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.setViewportSize({ width: 420, height: 360 });
    await openEditorCards(page);
    const intro = dialog(page).locator('.maw-feature-intro-demo');
    const introBounds = await cardBounds();
    const introScenes = ['.maw-feature-intro-overview', '.maw-feature-intro-page-1', '.maw-feature-intro-page-2'];
    expect(await sceneAt(intro, [300, 2700, 5500, 8300], introScenes)).toEqual([
      ['visible', 'hidden', 'hidden'], ['hidden', 'visible', 'hidden'],
      ['hidden', 'hidden', 'visible'], ['visible', 'hidden', 'hidden'],
    ]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(intro.locator(introScenes[0])).toBeVisible();
    await expect(intro.locator('.maw-feature-demo-pointer')).toHaveCount(2);
    await expect(intro.locator('.maw-feature-demo-pointer:visible')).toHaveCount(0);
    await allCards();
    await chooseCard(2);
    const paragraphs = dialog(page).locator('.maw-feature-paragraphs > p');
    await expect(paragraphs).toHaveCount(4);
    await expect(paragraphs.first().locator('strong')).toHaveText('纯字幕');
    await expect(paragraphs.nth(1).locator('br')).toHaveCount(1);
    await expect(paragraphs.nth(1).locator('strong')).toHaveText('没有绑定媒体');
    await expect(paragraphs.last().locator('strong')).toHaveText('最好的');
    await expect(paragraphs.nth(2).locator('br')).toHaveCount(1);
    const timeline = dialog(page).locator('.maw-feature-subtitle-demo');
    await expect(timeline).toContainText('未导入媒体');
    await expect(timeline).toContainText('仅字幕时间轴');
    await expect(timeline.locator('.maw-feature-subtitle-track span')).toHaveCount(2);
    expect(await timeline.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await cardBounds()).toEqual(introBounds);
    await allCards();
    await chooseCard(4);
    await expect(paragraphs).toHaveCount(2);
    await expect(paragraphs.nth(0).locator('br')).toHaveCount(2);
    await expect(paragraphs.nth(1).locator('br')).toHaveCount(1);
    await expect(paragraphs.locator('kbd')).toHaveText(['Backspace', 'Delete', 'Enter']);
    const merge = dialog(page).locator('.maw-feature-merge-demo');
    const mergeScenes = ['.maw-feature-merge-start', '.maw-feature-merge-result', '.maw-feature-merge-end'];
    await expect(merge.locator(mergeScenes[1])).toBeVisible();
    expect(await merge.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await sceneAt(merge, [500, 2600, 4500, 7200], mergeScenes)).toEqual([
      ['visible', 'hidden', 'hidden'], ['hidden', 'visible', 'hidden'],
      ['hidden', 'hidden', 'visible'], ['hidden', 'visible', 'hidden'],
    ]);
    await allCards();
    await chooseCard(6);
    const safe = dialog(page).locator('.maw-feature-safety-stage');
    await expect(safe.locator('.safe-area-rect')).toHaveCount(2);
    await expect(safe.locator('.safe-area-guides')).toHaveCSS('animation-name', 'feature-safe-enabled');
    const safeToggle = page.locator('#safe-area-guides-toggle');
    const openSettings = dialog(page).getByRole('button', { name: '打开设置' });
    // Sample on coach attachment: browser round trips can outlast the 1.2 s ring.
    const observeFlash = (target, atStart = false) => target.evaluateHandle((control, atStart) => {
      const state = {};
      const observer = new MutationObserver(() => {
        if (!control.matches(atStart ? '.settings-flash' : '[aria-describedby~="maw-feature-coach-description"]')) return;
        observer.disconnect();
        const group = atStart ? control : control.closest('.editor-settings-group');
        if (atStart) state.coachHidden = !document.querySelector('.maw-feature-coach')?.checkVisibility();
        const style = getComputedStyle(group);
        state.visible = group.checkVisibility() && group.classList.contains('settings-flash');
        state.animation = style.animationName;
        state.running = group.getAnimations().some(a => a.playState === 'running');
        state.outline = style.outlineStyle;
      });
      observer.observe(control, { attributes: true, attributeFilter: [atStart ? 'class' : 'aria-describedby'] });
      return state;
    }, atStart);
    const safeFlash = await observeFlash(safeToggle);
    await openSettings.press('Enter');
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator('#editor-settings-page-subtitle-preview')).toBeVisible();
    await expect(coach(page)).toContainText('5% 和 10%');
    expect(await safeFlash.jsonValue()).toMatchObject({ visible: true, animation: 'settings-flash-ring', running: true });
    await expect(safeToggle).toBeFocused();
    await expect(safeToggle).not.toBeChecked();
    if (process.env.MAW_NEW_FEATURES_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.MAW_NEW_FEATURES_SCREENSHOTS, 'safe-settings-compact.png') });
    }
    await page.locator('#editor-settings-close').click();
    await expect(coach(page)).toBeHidden();
    await openEditorArchive(page);
    await chooseCard(7);
    const drag = dialog(page).locator('.maw-feature-drag-demo');
    const dragScenes = ['.maw-feature-drag-before', '.maw-feature-drag-impact', '.maw-feature-drag-result'];
    expect(await sceneAt(drag, [600, 4000, 6200], dragScenes)).toEqual([
      ['visible', 'hidden', 'hidden'], ['hidden', 'visible', 'hidden'], ['hidden', 'hidden', 'visible'],
    ]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(drag.locator(dragScenes[2])).toBeVisible();
    expect(await drag.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
    await allCards();
    await chooseCard(editorCardIds.indexOf('editor-performance-report'));
    const diagnostics = dialog(page).locator('.maw-feature-diagnostics-demo');
    await expect(diagnostics).toHaveAttribute('inert', '');
    await expect(diagnostics.locator('.editor-settings-about-entry')).toHaveText('复制诊断');
    await expect(diagnostics.locator('.maw-feature-demo-path')).toHaveText('全局设置 → 开发者');
    expect(await diagnostics.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
    expect(await cardBounds()).toEqual(introBounds);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    expect(await sceneAt(diagnostics, [200, 2600, 5600, 7700], [
      '.maw-feature-diagnostics-check input:checked', '.maw-feature-diagnostics-record', '.maw-feature-diagnostics-copied',
    ])).toEqual([
      ['hidden', 'hidden', 'hidden'], ['visible', 'visible', 'hidden'],
      ['visible', 'hidden', 'visible'], ['hidden', 'hidden', 'hidden'],
    ]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const diagnosticsFlash = await observeFlash(page.locator('#editor-performance-diagnostics'));
    await openSettings.click();
    await expect(dialog(page)).toBeHidden();
    const developer = page.locator('#editor-settings-page-developer');
    const diagnosticsToggle = developer.getByRole('checkbox', { name: '编辑器性能诊断' });
    await expect(diagnosticsToggle).toBeFocused();
    await expect(diagnosticsToggle).not.toBeChecked();
    await expect(coach(page)).toContainText('复现卡顿');
    expect(await diagnosticsFlash.jsonValue()).toEqual({ visible: true, animation: 'none', running: false, outline: 'solid' });
    await page.locator('#editor-settings-close').click();
    await openEditorArchive(page);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await chooseCard(3);
    const command = dialog(page).locator('.maw-feature-command-demo');
    const trigger = page.locator('#command-palette-open');
    const shortcut = await trigger.getAttribute('aria-keyshortcuts');
    await expect(paragraphs.locator('kbd')).toHaveText([shortcut === 'Meta+K' ? 'Cmd+K' : 'Ctrl+K', 'Enter']);
    await expect(paragraphs.last().locator('br')).toHaveCount(1);
    await expect(paragraphs.last().locator('strong')).toHaveText(['快捷键', '最近使用']);
    await expect(command.locator('button, input, [tabindex]')).toHaveCount(0);
    const commandScenes = ['.maw-feature-command-panel', '.maw-feature-command-result', '.maw-feature-command-outcome'];
    expect(await sceneAt(command, [300, 2300, 4500, 5800, 8300], commandScenes)).toEqual([
      ['hidden', 'hidden', 'hidden'], ['visible', 'hidden', 'hidden'],
      ['visible', 'visible', 'hidden'], ['hidden', 'hidden', 'visible'], ['hidden', 'hidden', 'hidden'],
    ]);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(command.locator(commandScenes[2])).toBeVisible();
    await expect(command.locator('.maw-feature-demo-pointer')).toBeHidden();
    expect(await cardBounds()).toEqual(introBounds);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    // The coach waits 280 ms after the target flashes, less than a few
    // browser round trips under load. Observe their ordering in the page.
    const commandStart = await observeFlash(trigger, true);
    await dialog(page).getByRole('button', { name: '尝试一下' }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(await commandStart.jsonValue()).toMatchObject({ visible: true, coachHidden: true });
    await expect(page.locator('#command-palette')).toBeHidden();
    await expect(page.locator('#editor-settings-panel')).toBeHidden();
    expect(await page.evaluate(() => document.getAnimations()
      .filter(animation => /maw-feature-(command|demo-click)/.test(animation.animationName)).length)).toBe(0);

    await expect(coach(page)).toContainText(shortcut === 'Meta+K' ? 'Cmd+K' : 'Ctrl+K');
    await expect(trigger).toBeFocused();
    await expect(page.locator('.mawe-tooltip.show')).toHaveCount(0);
    const anchored = await coach(page).evaluate(element => {
      const box = element.getBoundingClientRect();
      const button = document.getElementById('command-palette-open').getBoundingClientRect();
      return {
        fits: box.top >= 0 && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
        avoidsTarget: box.top >= button.bottom || box.bottom <= button.top || box.left >= button.right || box.right <= button.left,
      };
    });
    expect(anchored).toEqual({ fits: true, avoidsTarget: true });
    if (process.env.MAW_NEW_FEATURES_SCREENSHOTS) {
      await page.screenshot({ path: join(process.env.MAW_NEW_FEATURES_SCREENSHOTS, 'command-coach.png') });
    }
    await page.keyboard.press(shortcut);
    await expect(coach(page)).toBeHidden();
    await page.locator('#command-palette-query').fill('播放预览');
    await page.keyboard.press('Enter');
    await expect(page.locator('#editor-settings-page-subtitle-preview')).toBeVisible();

    await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }));
    await page.goto(`${server.url}?lang=en`);
    await openEditorArchive(page, 'All new features');
    await chooseCard(3);
    await expect(trigger).toHaveAttribute('aria-keyshortcuts', 'Meta+K');
    await expect(paragraphs.locator('kbd')).toHaveText(['Cmd+K', 'Enter']);
    const tryIt = dialog(page).getByRole('button', { name: 'Try it' });
    for (const size of [360, 350]) {
      await page.setViewportSize({ width: size, height: size });
      await tryIt.scrollIntoViewIfNeeded();
      const compactAction = await tryIt.evaluate(node => {
        const button = node.getBoundingClientRect();
        const content = node.closest('.maw-feature-content').getBoundingClientRect();
        const box = node.closest('dialog').getBoundingClientRect();
        const footer = node.closest('dialog').querySelector('footer').getBoundingClientRect();
        return { fullyVisible: button.top >= content.top - .5 && button.bottom <= content.bottom + .5,
          footerInside: footer.bottom < box.bottom };
      });
      expect(compactAction).toEqual({ fullyVisible: true, footerInside: true });
    }
    await dialog(page).getByRole('button', { name: 'All new features' }).click();
    await chooseCard(4);
    await expect(paragraphs.locator('kbd')).toHaveText(['Backspace', 'Delete', 'Enter']);
    await expect(paragraphs.last()).toContainText('Even if Enter is also your split key.');
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor demo leaves an empty workspace alone and clamps a short source', async ({ page }) => {
  const root = makeTempDir('new-features-short');
  let blank, short;
  await useCatalogVersion(page, '1.13.0');
  await page.route('**/api/new-features', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { enabled: false, seen: [], recent: '' } }) : route.fallback());
  try {
    blank = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await page.goto(`${blank.url}?lang=zh`);
    await expect(page.locator('#onboarding-layer')).toBeVisible();
    await page.keyboard.press('Escape');
    await openEditorCards(page);
    await expect(dots(page)).toHaveCount(0); // Only gap export was available in 1.13.
    await expect(dialog(page)).toHaveAttribute('data-card', 'export-without-gaps');
    await dialog(page).getByRole('button', { name: '尝试添加空隙' }).click();
    await expect(dialog(page)).toBeHidden();
    await expect(page.locator('#import-btn')).toBeFocused();
    await expect(page.locator('#undo-btn')).toBeDisabled();
    await expect(page.locator('#gap-export-checkbox')).toBeHidden();
    await expect(coach(page)).toContainText('先导入媒体');
    await expect(coach(page)).not.toContainText('勾选');

    const project = join(root, 'short.mosp');
    writeFileSync(project, JSON.stringify({ segments: [{ start: 100, end: 400, text: 'Short' }] }));
    short = await startServer(project, generateWav(join(root, 'short.wav'), 0.5), await findFreePort());
    await page.goto(`${short.url}?lang=zh`);
    await expect.poll(() => page.evaluate(() => MaweGapRemoveUi.gapRemoveMediaDurationMs())).toBe(500);
    await openEditorArchive(page);
    await gapRow(page).click();
    await dialog(page).getByRole('button', { name: '尝试添加空隙' }).click();
    const gaps = await page.evaluate(() => MaweGapRemoveData.getGapRemoveGaps()
      .map(({ start, end, removed }) => ({ start, end, removed })));
    expect(gaps).toEqual([{ start: 0, end: 500, removed: true }]);
    await expect(page.locator('#gap-export-checkbox')).not.toBeChecked();
    await expect(coach(page)).toContainText('勾选后');
  } finally {
    await short?.stop();
    await blank?.stop();
    cleanupTempDir(root);
  }
});

test('Whole-gap fill and range restore are taught by the 1.14 Editor card', async ({ page }, testInfo) => {
  const root = makeTempDir('gap-fill-preview');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    const selectRestore = () => dialog(page).locator('[data-feature-row="restore-part-of-gap"]').click();
    await useCatalogVersion(page);
    await page.goto(`${server.url}?lang=zh`);
    await expect(page.locator('#onboarding-layer')).toBeVisible();
    await page.keyboard.press('Escape');
    await openEditorArchive(page);
    const restoreRow = dialog(page).locator('[data-feature-row="restore-part-of-gap"]');
    const restoreBadge = restoreRow.locator('.maw-feature-version-badge');
    await expect(restoreRow.locator('.maw-feature-version')).toHaveText('发布版本： 1.14.0');
    await expect(restoreBadge).toHaveAttribute('data-current-series', '');
    await expect(restoreBadge).toHaveAttribute('data-title', '发布版本： 1.14.0 · 与当前应用同系列');
    const olderBadge = gapRow(page).locator('.maw-feature-version-badge');
    await expect(olderBadge).toHaveText('1.13.0');
    await expect(olderBadge).not.toHaveAttribute('data-current-series');
    await expect(olderBadge).toHaveAttribute('data-title', '发布版本： 1.13.0');
    const filter = dialog(page).getByRole('combobox', { name: '筛选' });
    await filter.focus();
    await filter.selectOption('current');
    await expect(filter).toBeFocused();
    await expect(archivePager(page)).toContainText('第 1 / 3 页');
    await expect(rows(page).first()).toHaveAttribute('data-feature-row', 'new-feats-hub');
    await archivePager(page).getByRole('button', { name: '下一页' }).click();
    expect(await rowIds(page)).toEqual(editorCardIds.slice(7, 13));
    await archivePager(page).getByRole('button', { name: '下一页' }).click();
    expect(await rowIds(page)).toEqual(editorCardIds.slice(13));
    await filter.selectOption('all');
    await expect(archivePager(page)).toContainText('第 1 / 3 页');
    await filter.selectOption('unread');
    await expect(restoreRow).toBeVisible();
    await selectRestore();
    await expect(title(page)).toHaveText('铺满空隙，再恢复要保留的片段');
    await expect(dialog(page).locator('.maw-feature-description')).toContainText('松手后只恢复划过的范围');
    await expectCardQuote(page, '两步都可撤销。');
    await expect(dialog(page).locator('.maw-feature-primary')).toHaveCount(0);
    await expect(dialog(page).locator('.maw-feature-title-row .maw-feature-version')).toHaveText('1.14.0');
    await expect(dialog(page).locator('.maw-feature-version-badge')).toHaveAttribute('data-current-series', '');
    const demo = dialog(page).locator('.maw-feature-restore-demo');
    await expect(demo).toHaveAttribute('inert', '');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const actualScenes = await demo.evaluate(node => {
      const animations = node.getAnimations({ subtree: true });
      const states = [...node.querySelectorAll('.maw-feature-restore-status > span')];
      return [500, 2400, 4600, 6400, 8500].map(time => {
        for (const animation of animations) {
          animation.pause();
          animation.currentTime = time;
        }
        return states.flatMap((state, index) => getComputedStyle(state).visibility === 'visible' ? [index] : []);
      });
    });
    expect(actualScenes).toEqual([[0], [1], [2], [3], [0]]);
    await expect(demo.locator('.maw-feature-restore-menu')).toBeVisible();
    await expect(demo.locator('.maw-feature-restore-full')).toBeHidden();
    await dialog(page).screenshot({ path: testInfo.outputPath('gap-card-desktop.png') });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(demo.locator('.waveform-gap-block.restored')).toBeVisible();
    await expect(demo.locator('.maw-feature-restore-pointer')).toBeHidden();
    expect(await demo.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
    await dialog(page).getByRole('button', { name: '全部新功能' }).click();
    await expect(filter).toHaveValue('unread');
    await expect(restoreRow).toHaveCount(0);

    // Simulate an isolated preview whose catalog is newer than the Editor.
    const preview = await page.context().newPage();
    await useCatalogVersion(preview, '1.14.0', '1.13.0');
    await preview.goto(`${server.url}?lang=zh`);
    // A fresh tab owns its own startup moment, so the next unread tip opens
    // there automatically; close it before browsing the preview catalogue.
    await preview.keyboard.press('Escape');
    await expect(dialog(preview)).toBeHidden();
    await openEditorArchive(preview);
    await expect(gapRow(preview).locator('.maw-feature-version-badge')).toHaveAttribute('data-current-series', '');
    const previewRestoreRow = dialog(preview).locator('[data-feature-row="restore-part-of-gap"]');
    await expect(previewRestoreRow.locator('.maw-feature-version-badge')).not.toHaveAttribute('data-current-series');
    await previewRestoreRow.click();
    await expect(dialog(preview).locator('.maw-feature-version-badge')).toHaveAttribute('data-title', '发布版本： 1.14.0');
    await expect(dialog(preview).locator('.maw-feature-version-badge')).not.toHaveAttribute('data-current-series');
    await expect(dialog(preview).locator('.maw-feature-description kbd')).toHaveText(['Shift', 'Option', 'Alt / Option']);
    await expect(dialog(preview).locator('.maw-feature-description')).toContainText('点击铺满空隙');
    await expect(dialog(preview).locator('.maw-feature-primary')).toHaveCount(0);

    await preview.setViewportSize({ width: 420, height: 360 });
    await preview.emulateMedia({ reducedMotion: 'reduce' });
    await preview.goto(`${server.url}?lang=en`);
    await openEditorArchive(preview, 'All new features');
    await dialog(preview).screenshot({ path: testInfo.outputPath('editor-archive-compact.png') });
    const original = await preview.evaluate(() => MaweBoot.DATA.gap_remove ?? null);
    await chooseEditorCard(preview, 'restore-part-of-gap');
    await expect(dialog(preview).locator('.maw-feature-description')).toContainText('Fill entire media with a gap');
    const compactDemo = dialog(preview).locator('.maw-feature-restore-demo');
    await compactDemo.scrollIntoViewIfNeeded();
    await expect(compactDemo).toBeInViewport();
    const rulerGap = await compactDemo.evaluate(node => {
      const ruler = node.querySelector('.maw-feature-restore-ruler').getBoundingClientRect();
      const track = node.querySelector('.maw-feature-restore-track').getBoundingClientRect();
      return track.top - ruler.bottom;
    });
    expect(rulerGap).toBeGreaterThanOrEqual(8);
    testInfo.annotations.push({ type: 'ruler-to-track', description: `${rulerGap}px` });
    await dialog(preview).screenshot({ path: testInfo.outputPath('gap-card-compact.png') });
    expect(await preview.evaluate(() => MaweBoot.DATA.gap_remove ?? null)).toEqual(original);
  } finally {
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Editor archives historical series and keeps the filter only until close', async ({ page }, testInfo) => {
  const root = makeTempDir('feature-archive-series');
  const server = await startBlankServer(await findFreePort(), join(root, '.settings'));
  try {
    await disableOnboarding(page);
    await useCatalogVersion(page);
    await page.goto(`${server.url}?lang=zh`);
    await expect(dialog(page)).toHaveAttribute('data-card', 'new-feats-hub');
    const all = dialog(page).getByRole('button', { name: '全部新功能', exact: true });
    await all.click();
    const filter = dialog(page).getByRole('combobox', { name: '筛选' });
    await expect(filter).toHaveValue('all');
    await expect(filter.locator('optgroup')).toHaveAttribute('label', '版本系列');
    await expect(filter.locator('optgroup option')).toHaveText(['1.14', '1.13']);
    await expect(rows(page)).toHaveCount(6);
    await dialog(page).screenshot({ path: testInfo.outputPath('editor-all.png') });
    await filter.focus();
    await filter.press('ArrowDown');
    await expect(filter).toHaveValue('series:1.14');
    await expect(filter).toBeFocused();
    await expect(rows(page).locator('.maw-feature-version-badge')).toHaveText(Array(6).fill('1.14.0'));
    await archivePager(page).getByRole('button', { name: '下一页' }).click();
    await filter.selectOption('series:1.13');
    await expect(archivePager(page)).toHaveCount(0);
    expect(await rowIds(page)).toEqual(['export-without-gaps']);
    await dialog(page).screenshot({ path: testInfo.outputPath('editor-1.13.png') });
    await gapRow(page).click();
    await expect(dialog(page)).toHaveAttribute('data-card', 'export-without-gaps');
    await expect(archivePager(page)).toHaveCount(0);
    await all.click();
    await expect(filter).toHaveValue('series:1.13');
    expect(await rowIds(page)).toEqual(['export-without-gaps']);
    await page.keyboard.press('Escape');
    await openEditorArchive(page);
    await expect(filter).toHaveValue('all');
    await expect(rows(page)).toHaveCount(6);
  } finally {
    await server.stop();
    cleanupTempDir(root);
  }
});

test('Launcher archive lists only version series available on the Launcher', async ({ page }, testInfo) => {
  await useCatalogVersion(page);
  await page.goto(new URL('../../web/launcher/index.html', import.meta.url).href);
  await completeStaticLauncherDiscovery(page);
  await expect(dialog(page)).toHaveAttribute('data-card', 'launcher-new-feats-hub');
  const all = dialog(page).getByRole('button', { name: '全部新功能', exact: true });
  await all.click();
  const filter = dialog(page).getByRole('combobox', { name: '筛选' });
  await expect(filter).toHaveValue('all');
  await expect(filter.locator('optgroup option')).toHaveText(['1.14']);
  await filter.selectOption('series:1.14');
  expect(await rowIds(page)).toEqual(launcherCardIds);
  await page.setViewportSize({ width: 420, height: 660 });
  await dialog(page).screenshot({ path: testInfo.outputPath('launcher-1.14.png') });
  await rows(page).last().click();
  await expect(dialog(page)).toHaveAttribute('data-card', 'launcher-updates');
  await all.click();
  await expect(filter).toHaveValue('series:1.14');
});

test('Editor does not open What’s New over a command palette opened during a preference read', async ({ page }) => {
  await useCatalogVersion(page, '1.13.0');
  const root = makeTempDir('feature-delayed-read');
  let server;
  let release;
  const holdRead = new Promise(resolve => { release = resolve; });
  try {
    server = await startBlankServer(await findFreePort(), join(root, '.settings'));
    await page.route('**/api/new-features', async route => {
      if (route.request().method() === 'GET') await holdRead;
      await route.continue();
    });
    await page.goto(`${server.url}?lang=zh`);
    await expect(page.locator('#onboarding-layer')).toBeVisible();
    await page.keyboard.press('Escape');
    await openEditorCards(page);
    await page.keyboard.press(await page.locator('#command-palette-open').getAttribute('aria-keyshortcuts'));
    const palette = page.locator('#command-palette');
    await expect(palette).toBeVisible();
    release();
    await expect(page.locator('#editor-new-features-toolbar')).toBeVisible();
    await expect(dialog(page)).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(palette).toBeHidden();
    await openEditorArchive(page);
    expect(await rowIds(page)).toEqual(['export-without-gaps']);
    await expect(rows(page).locator('.maw-feature-version-badge')).toHaveText(['1.13.0']);
  } finally {
    release();
    await server?.stop();
    cleanupTempDir(root);
  }
});

test('Launcher browses only its own cards and retains its automatic preference', async ({ page }, testInfo) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await useCatalogVersion(page, '1.14.0', '1.14.1');
  await observeSaveShortcuts(page);
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await expect(title(page)).toHaveText('新功能，从这里找');
  await expectModalSaveShortcutsBlocked(page);
  await expect(title(page)).toBeFocused();
  await expect(dots(page)).toHaveCount(launcherCardIds.length);
  await page.keyboard.press('ArrowLeft');
  await expect(title(page)).toHaveText('新功能，从这里找');
  const preference = autoShow(page);
  await expect(preference).toHaveAccessibleName('自动显示新功能');
  const checkboxSize = await preference.boundingBox();
  expect(checkboxSize.width).toBe(checkboxSize.height);
  expect(checkboxSize.width).toBeLessThanOrEqual(16);
  await preference.uncheck();
  await expect(title(page)).toHaveText('新功能，从这里找');
  await dialog(page).getByRole('button', { name: '全部新功能' }).click();
  await expect(rows(page).first().locator('.maw-feature-row-badge[data-feature-status="latest"]')).toHaveText('上次查看');
  await expect(rows(page).last().locator('.maw-feature-row-badge[data-feature-status="unread"]')).toHaveText('未读');
  const filter = dialog(page).getByRole('combobox', { name: '筛选' });
  await filter.selectOption('read');
  expect(await rowIds(page)).toEqual(['launcher-new-feats-hub']);
  await filter.selectOption('unread');
  expect(await rowIds(page)).toEqual(launcherCardIds.slice(1));
  const restart = dialog(page).getByRole('button', { name: '重置已读' });
  const hint = dialog(page).getByRole('tooltip');
  await expect(restart).toHaveAccessibleDescription(/保留「自动显示新功能」设置/);
  await restart.hover();
  await expect(hint).toBeVisible();
  const layout = await restart.evaluate(node => {
    const actions = node.parentElement;
    const toggle = actions.querySelector('label').getBoundingClientRect();
    const bounds = node.getBoundingClientRect();
    const filterRow = node.closest('dialog').querySelector('.maw-feature-filter');
    return {
      buttonGap: toggle.left - bounds.right,
      sameRow: Math.abs((toggle.top + toggle.bottom) - (bounds.top + bounds.bottom)) < 2,
      footerRightGap: actions.parentElement.getBoundingClientRect().right - toggle.right,
      filterGap: filterRow.nextElementSibling.getBoundingClientRect().top - filterRow.getBoundingClientRect().bottom,
      filterLabelGap: filterRow.lastElementChild.getBoundingClientRect().left
        - filterRow.firstElementChild.getBoundingClientRect().right,
    };
  });
  expect(layout).toEqual({ buttonGap: 8, sameRow: true, footerRightGap: 0, filterGap: 12, filterLabelGap: 8 });
  await dialog(page).screenshot({ path: testInfo.outputPath('launcher-archive-filter.png') });
  await page.keyboard.press('Escape');
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  const entry = page.locator('#launcher-new-features');
  await entry.click();
  await expect(title(page)).toHaveText('对比处理前后的文字和时间码');
  await expectCardQuote(page, '藏了很久的实用小工具！');
  await dialog(page).screenshot({ path: testInfo.outputPath('launcher-card-quote.png') });
  await expect(dots(page)).toHaveCount(launcherCardIds.length - 1);
  await expect(preference).not.toBeChecked();
  await preference.check();
  await dialog(page).getByRole('button', { name: '全部新功能' }).click();
  await expect(rows(page)).toHaveCount(launcherCardIds.length);
  const archiveBadge = rows(page).nth(1).locator('.maw-feature-version-badge');
  await expect(rows(page).locator('.maw-feature-version')).toHaveText(
    Array(launcherCardIds.length).fill('发布版本： 1.14.0'),
  );
  await expect(archiveBadge).toHaveAttribute('data-current-series', '');
  await expect(archiveBadge).toHaveAttribute('data-title', '发布版本： 1.14.0 · 与当前应用同系列');
  const badgeColor = await archiveBadge.evaluate(node => getComputedStyle(node).borderColor);
  await expect(rows(page).nth(1).locator('.maw-feature-row-badge[data-feature-status="latest"]')).toHaveText('上次查看');
  await expect(preference).toBeChecked();
  await rows(page).first().click();
  await expect(preference).toBeChecked();
  await expect(dialog(page).locator('.maw-feature-layout')).toHaveCSS('grid-template-columns', /^\d+(\.\d+)?px$/);
  await dialog(page).getByRole('button', { name: '浏览新功能' }).focus();
  await page.keyboard.press('Enter');
  await expect(title(page)).toBeFocused();
  await expect(title(page)).toHaveText('全部新功能');
  await rows(page).nth(1).click();
  await expect(title(page)).toHaveText('对比处理前后的文字和时间码');
  const detailBadge = dialog(page).locator('.maw-feature-version-badge');
  await expect(detailBadge).toHaveText('1.14.0');
  await expect(detailBadge).toHaveAttribute('data-current-series', '');
  await expect(detailBadge).toHaveCSS('border-top-color', badgeColor);
  await expect(dialog(page).locator('.maw-feature-description strong')).toHaveText(['转写对比', '时间码对比']);
  await expect(dialog(page).locator('.maw-feature-compare-demo')).toHaveAttribute('inert', '');
  await expect(dialog(page).getByRole('button', { name: '查看入口' })).toBeVisible();
  for (const id of launcherCardIds.slice(2)) {
    await page.keyboard.press('ArrowRight');
    await expect(dialog(page)).toHaveAttribute('data-card', id);
    await expect(dialog(page).locator('.maw-feature-demo')).toHaveCount(id === 'local-prepare-plan' ? 1 : 0);
  }
  await expect(dialog(page).getByRole('button', { name: '下一张' })).toBeDisabled();
  for (let i = 1; i < launcherCardIds.length; i++) await page.keyboard.press('ArrowLeft');
  await expect(title(page)).toHaveText('新功能，从这里找');
  await page.keyboard.press('Escape');
  await expect(entry).toBeFocused();
  await expect(dialog(page)).toBeHidden();
  await entry.click();
  await expect(title(page)).toHaveText('新功能，从这里找'); // Same release: keep catalogue order.
  await expect(dialog(page).locator('.maw-feature-page-position')).toHaveText('第 1 / 5 张');
  await dialog(page).getByRole('button', { name: '全部新功能' }).click();
  await filter.selectOption('unread');
  await expect(dialog(page).locator('.maw-feature-empty')).toHaveText('没有符合筛选条件的卡片。');
  await restart.click();
  await expect(title(page)).toHaveText('新功能，从这里找');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('maw.new-features.launcher.v1'))))
    .toEqual({ enabled: true, seen: [], recent: '' });
  await page.keyboard.press('Escape');
  await page.locator('#settingsButton').click();
  await page.locator('#langEn').click();
  await page.keyboard.press('Escape');
  await entry.click();
  await dialog(page).getByRole('button', { name: 'All new features' }).click();
  await expect(dialog(page).getByRole('combobox', { name: 'Filter' })).toHaveValue('all');
  await rows(page).nth(1).click();
  await expect(title(page)).toHaveText('Compare text and timing before and after processing');
  await expect(dialog(page).locator('.maw-feature-description strong')).toHaveText(['Transcript compare', 'Timestamp compare']);
  await dialog(page).getByRole('button', { name: 'Show entry' }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('#toolboxFab')).toBeFocused();
  await expect(page.locator('#toolboxFab')).toHaveAttribute('aria-expanded', 'false');
  await expect(coach(page)).toContainText('After you process subtitles');
  await coach(page).getByRole('button', { name: 'Got it' }).click();
  await expect(coach(page)).toBeHidden();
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
  await expect(rows(page)).toHaveCount(launcherCardIds.length);
  expect(await rowIds(page)).toEqual(launcherCardIds);
  await page.evaluate(() => sessionStorage.setItem('test:allow-read', 'yes'));
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await entry.click();
  const preference = dialog(page).getByRole('checkbox');
  await expect(preference).toBeEnabled();
  await preference.click();
  await expect(dialog(page).getByRole('status')).toContainText('未能保存新功能偏好');
  await expect(preference).toBeChecked();
  await dialog(page).getByRole('button', { name: '全部新功能' }).click();
  await dialog(page).getByRole('button', { name: '重置已读' }).click();
  await expect(dialog(page).getByRole('status')).toContainText('未能清空查看记录');
  await expect(title(page)).toHaveText('全部新功能');
  await page.keyboard.press('Escape');
  await expect(entry).toBeFocused();
});

// Hold the launcher preference read so a test can act during the startup
// window, then release it. The static page stores preferences in localStorage.
async function holdLauncherFeatureRead(page) {
  await page.addInitScript(() => {
    let release;
    window.__featureReadGate = new Promise(resolve => { release = resolve; });
    window.__releaseFeatureRead = () => release();
    Object.defineProperty(window, 'MawNewFeatures', {
      configurable: true,
      set(gallery) {
        const mount = gallery.mount;
        gallery.mount = options => mount({
          ...options,
          storage: {
            read: () => window.__featureReadGate.then(() => options.storage.read()),
            write: patch => options.storage.write(patch),
          },
        });
        Object.defineProperty(window, 'MawNewFeatures', { configurable: true, writable: true, value: gallery });
      },
    });
  });
}

test('Launcher closes the startup card from the backdrop without touching host controls', async ({ page }) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await expect(dialog(page)).toBeVisible(); // The startup tip owns the moment.
  await expect(title(page)).toHaveText('新功能，从这里找');
  // Click the blank backdrop right over the settings button: it closes the
  // card and must not activate the host control underneath.
  const settings = page.locator('#settingsButton');
  const settingsBox = await settings.boundingBox();
  const cardBox = await dialog(page).boundingBox();
  const point = { x: settingsBox.x + settingsBox.width / 2, y: settingsBox.y + settingsBox.height / 2 };
  const inside = box => point.x >= box.x && point.x <= box.x + box.width
    && point.y >= box.y && point.y <= box.y + box.height;
  expect(inside(cardBox)).toBe(false);
  await expectBackdropGesturesKeepCard(page, point, () => page.evaluate(
    () => JSON.parse(localStorage.getItem('maw.new-features.launcher.v1') ?? '{\"seen\":[]}').seen));
  await page.mouse.click(point.x, point.y);
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('#settingsModal')).toBeHidden();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('maw.new-features.launcher.v1') ?? '{"seen":[]}').seen))
    .toEqual(['launcher-new-feats-hub']);
  // Blank space and buttons inside the card never close it.
  await expectPreexistingDragKeepsCard(page, page.locator('#launcher-new-features'));
  await page.mouse.click(point.x, point.y);
  await expect(dialog(page)).toBeHidden();
  await expect(page.locator('#settingsModal')).toBeHidden();
  await page.locator('#launcher-new-features').click();
  await dialog(page).locator('.maw-feature-kicker').click();
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#launcher-new-features')).toBeFocused();
});

test('Launcher stays quiet after startup activity and after a same-tab reload', async ({ page }) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await holdLauncherFeatureRead(page);
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await expect(page.locator('.maw-feature-dialog')).toBeAttached();
  // The user starts operating while preferences are still loading.
  await page.keyboard.press('Shift');
  await page.evaluate(() => window.__releaseFeatureRead());
  await page.waitForTimeout(2200);
  await expect(dialog(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('maw.new-features.launcher.v1'))).toBe(null);
  // A reload of the same tab continues the session instead of restarting it.
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.evaluate(() => window.__releaseFeatureRead());
  await page.waitForTimeout(2200);
  await expect(dialog(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('maw.new-features.launcher.v1'))).toBe(null);
  await page.locator('#launcher-new-features').click();
  await expect(title(page)).toHaveText('新功能，从这里找');
  await page.keyboard.press('Escape');
  await expect(page.locator('#launcher-new-features')).toBeFocused();
});

test('Launcher opened in the background does not auto-show the startup card', async ({ page }) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await page.addInitScript(() => {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
  });
  await page.clock.install();
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await expect(page.locator('#launcher-new-features')).toBeVisible();
  await page.clock.runFor(3400); // The focus grace passes while still away.
  await page.evaluate(() => {
    delete document.hidden;
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true });
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.runFor(2200);
  await expect(dialog(page)).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('maw.new-features.launcher.v1'))).toBe(null);
  await page.locator('#launcher-new-features').click();
  await expect(title(page)).toHaveText('新功能，从这里找');
});

test('Launcher with automatic tips disabled stays quiet at startup', async ({ page }) => {
  const url = new URL('../../web/launcher/index.html', import.meta.url).href;
  await page.addInitScript(() => localStorage.setItem(
    'maw.new-features.launcher.v1', JSON.stringify({ enabled: false, seen: [], recent: '' })));
  await page.goto(url);
  await completeStaticLauncherDiscovery(page);
  await page.waitForTimeout(1200);
  await expect(dialog(page)).toBeHidden();
  await page.locator('#launcher-new-features').click();
  await expect(dialog(page)).toBeVisible();
  await expect(autoShow(page)).not.toBeChecked();
});

test('Playback retains a 24-card catalogue snapshot with a bounded adaptive pager', async ({ page }) => {
  const origin = 'http://127.0.0.1:39833';
  const modules = new Set([
    'startup.js', 'gallery.js', 'registry.js', 'copy.js', 'card-content.js', 'demos.js', 'coach-mark.js', 'gallery.css',
  ]);
  await page.route(`${origin}/**`, route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (!name) return route.fulfill({
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><script src="/startup.js" data-surface="editor"></script><link rel="stylesheet" href="/editor.css"><link rel="stylesheet" href="/gallery.css"><button id="entry">What’s New</button>',
    });
    if (name === 'editor.css') return route.fulfill({
      contentType: 'text/css',
      body: readFileSync(new URL('../../web/editor.css', import.meta.url), 'utf8'),
    });
    if (/^cards\/(?:zh-CN|en)\/[a-z0-9-]+\.md$/.test(name)) {
      const source = readFileSync(new URL(`../../web/shared/new-feats/${name}`, import.meta.url), 'utf8');
      return route.fulfill({
        contentType: 'text/javascript',
        body: `export default ${JSON.stringify(compileFeatureCard(source, name))};`,
      });
    }
    if (!modules.has(name)) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: name.endsWith('.css') ? 'text/css' : 'text/javascript',
      body: readFileSync(new URL(`../../web/shared/new-feats/${name}`, import.meta.url), 'utf8'),
    });
  });
  await page.setViewportSize({ width: 420, height: 360 });
  await page.clock.install();
  await page.goto(origin);
  await page.evaluate(async () => {
    const { features } = await import('/registry.js');
    const { mountGallery, featureBrowserStorage } = await import('/gallery.js');
    const storage = featureBrowserStorage('editor');
    localStorage.setItem('maw.new-features.editor.v1', JSON.stringify({
      enabled: true, seen: ['retired', 'scale-2'], reviewed: ['retired', 'scale-1'], recent: '',
    }));
    const cards = Array.from({ length: 24 }, (_, i) => ({
      id: `scale-${i + 1}`, surface: 'editor', sinceVersion: i === 0 ? '1.13.0' : '1.14.0',
      copy: 'editorPerformanceReport', promoted: i === 3,
    }));
    features.splice(0, features.length, ...cards,
      { ...cards[0], id: 'future', sinceVersion: '1.15.0' },
      { ...cards[0], id: 'other-host', surface: 'launcher' });
    mountGallery({
      surface: 'editor', version: '1.14.0', entry: document.getElementById('entry'), storage,
      language: () => 'en', readyAndIdle: () => true, actions: {},
    });
  });
  const entry = page.locator('#entry');
  const position = dialog(page).locator('.maw-feature-page-position');
  const ratio = dialog(page).locator('.maw-feature-page-ratio');
  const next = dialog(page).getByRole('button', { name: 'Next card' });
  const archive = dialog(page).getByRole('button', { name: 'All new features' });
  const track = dialog(page).locator('.maw-feature-dots');
  const archiveNext = archivePager(page).getByRole('button', { name: 'Next page' });
  await page.clock.runFor(2200);
  await expect(dialog(page)).toHaveAttribute('data-card', 'scale-4');
  await expect(position).toHaveText('Card 3 of 23'); // Auto-open retains recommendation priority within unread playback.
  await page.keyboard.press('Escape');
  await entry.click();
  await expect(dialog(page)).toHaveAttribute('data-card', 'scale-2'); // Seen but not deliberately read.
  await expect(position).toHaveText('Card 1 of 23');
  await expect(dots(page).first()).toBeHidden();
  await next.click();
  await expect(dialog(page)).toHaveAttribute('data-card', 'scale-3');
  await expect(position).toHaveText('Card 2 of 23'); // The page just reviewed has not disappeared.
  await page.keyboard.press('Escape');
  await entry.click();
  await expect(dialog(page)).toHaveAttribute('data-card', 'scale-3');
  await expect(position).toHaveText('Card 1 of 22');
  const compactFooter = await dialog(page).locator('footer').boundingBox();
  expect(compactFooter.y + compactFooter.height).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(ratio).toHaveText('1/22');
  const ratioWidth = (await ratio.boundingBox()).width;
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await next.focus();
  for (let index = 4; index <= 24; index++) {
    await page.keyboard.press('ArrowRight');
    await expect(dialog(page)).toHaveAttribute('data-card', `scale-${index}`);
    if (index === 4) await expect(track).toHaveCSS('animation-name', 'none');
    if (index === 14) {
      await expect(ratio).toHaveText('12/22');
      expect((await ratio.boundingBox()).width).toBeCloseTo(ratioWidth, 1);
      expect(await dots(page).evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label').split(':')[0])))
        .toEqual(['Card 10', 'Card 11', 'Card 12', 'Card 13', 'Card 14', 'Card 15']);
      await expect(dots(page).nth(2)).toHaveAttribute('aria-current', 'true');
      await expect(track).toHaveAttribute('data-shift', 'forward');
      await expect(track).toHaveCSS('animation-name', 'maw-feature-dot-window');
      await expect(next).toBeFocused();
      await page.keyboard.press('ArrowLeft');
      await expect(track).toHaveAttribute('data-shift', 'backward');
      await expect(next).toBeFocused();
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.keyboard.press('ArrowRight');
      await expect(track).toHaveCSS('animation-name', 'none');
      await expect(next).toBeFocused();
      await page.emulateMedia({ reducedMotion: 'no-preference' });
    }
  }
  await expect(dots(page)).toHaveCount(6);
  await expect(dots(page).last()).toHaveAttribute('aria-current', 'true');
  await expect(next).toBeDisabled();
  await expect(track).toHaveCSS('animation-name', 'none');
  await archive.click();
  await expect(rows(page)).toHaveCount(6);
  await expect(archivePager(page)).toContainText('Page 4 of 4');
  expect((await rowIds(page)).at(-1)).toBe('scale-24');
  if (process.env.MAW_NEW_FEATURES_SCREENSHOTS) {
    for (let i = 0; i < 3; i++) await archivePager(page).getByRole('button', { name: 'Previous page' }).click();
    await archiveNext.click();
    await rows(page).first().click();
    await page.setViewportSize({ width: 420, height: 360 });
    await expect(position).toHaveText('Card 7 of 24');
    await page.screenshot({ path: join(process.env.MAW_NEW_FEATURES_SCREENSHOTS, 'pager-24-compact.png') });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: join(process.env.MAW_NEW_FEATURES_SCREENSHOTS, 'pager-24-desktop.png') });
    await archive.click();
  }
  await page.keyboard.press('Escape');
  await entry.click();
  await expect(dialog(page)).toHaveAttribute('data-card', 'scale-2'); // Latest five skip older scale-1.
  await expect(dots(page)).toHaveCount(5);
  await dots(page).last().click();
  await expect(dialog(page)).toHaveAttribute('data-card', 'scale-6');
  await expect(next).toBeDisabled();
  await archive.click();
  await rows(page).first().click();
  await expect(dialog(page)).toHaveAttribute('data-card', 'scale-1');
  await expect(next).toBeEnabled();
  await expect(position).toHaveText('Card 1 of 24');
  await archive.click();
  await expect(rows(page)).toHaveCount(6);
  await expect(archivePager(page)).toContainText('Page 1 of 4');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('maw.new-features.editor.v1')).reviewed))
    .toContain('retired');

  await page.setViewportSize({ width: 420, height: 360 });
  for (const count of [9, 7, 6, 0]) {
    await page.keyboard.press('Escape');
    await page.evaluate(async size => {
      const { features } = await import('/registry.js');
      features.splice(size);
    }, count);
    await entry.click();
    if (count) await archive.click();
    if (count <= 6) {
      await expect(rows(page)).toHaveCount(count);
      await expect(archivePager(page)).toHaveCount(0);
      if (count === 6) {
        await rows(page).first().click();
        await page.setViewportSize({ width: 1280, height: 800 });
        await expect(dots(page)).toHaveCount(6);
        await expect(ratio).toHaveText('1/6');
        await expect(track).toHaveCSS('animation-name', 'none');
        await page.setViewportSize({ width: 420, height: 360 });
      }
      continue;
    }
    // Compact windows fit fewer than six rows. The latest-series card is
    // selected on entry; reset the filter to traverse the whole list.
    expect(await rowIds(page)).toContain('scale-2');
    const filter = dialog(page).getByRole('combobox', { name: 'Filter' });
    await filter.selectOption('current');
    await filter.selectOption('all');
    const size = await rows(page).count();
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThan(6);
    const pages = Math.ceil(count / size);
    await expect(archiveNext).toHaveAccessibleDescription(`Page 1 of ${pages}`);
    const footer = await dialog(page).locator('footer').boundingBox();
    expect(footer.y + footer.height).toBeLessThanOrEqual(360);
    const ids = await rowIds(page);
    for (let i = 2; i <= pages; i++) {
      await archiveNext.focus();
      await page.keyboard.press('Enter');
      await expect(archivePager(page)).toContainText(`Page ${i} of ${pages}`);
      ids.push(...await rowIds(page));
    }
    expect(ids).toEqual(Array.from({ length: count }, (_, i) => `scale-${i + 1}`));
    await expect(archiveNext).toBeDisabled();
    await rows(page).last().click();
    await expect(position).toHaveText(`Card ${count} of ${count}`);
    await archive.click();
    expect(await rowIds(page)).toContain(`scale-${count}`);
  }
  await expect(dialog(page).locator('.maw-feature-empty')).toBeVisible();
  await dialog(page).getByRole('button', { name: 'Reset read status' }).click();
  await expect(dialog(page).locator('.maw-feature-status')).toHaveText(
    'Viewing history cleared. There are no features to browse here.');
  await expect(dialog(page)).toHaveAttribute('data-card', '');
});
