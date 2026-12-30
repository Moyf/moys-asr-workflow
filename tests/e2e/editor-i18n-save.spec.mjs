import { saveReceipt } from '../helpers/editor-save-receipt.mjs';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getMainTrack,
  cleanupTempDir,
  disableOnboarding,
  DURATION_MS,
  findFreePort,
  generateProjectJson,
  generateWav,
  makeTempDir,
  startServer, closeSettingsPanels, openSettingsPage } from './helpers.mjs';

let tempDir;
let server;
let projectPath;

// These cases exercise editor controls and save errors independently of tips.
async function disableFeatureTips(page) {
  await page.route('**/api/new-features', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { enabled: false, seen: [], recent: '' } }) : route.fallback());
}

const shellTest = test.extend({
  shellServerUrl: async ({}, use) => {
    // Earlier literal-content cases may legitimately autosave Chinese text.
    // Scan a fresh real project and settings directory for untranslated UI.
    const directory = makeTempDir('editor-i18n-shell');
    let shellServer;
    try {
      const media = join(directory, 'synthetic.wav');
      generateWav(media, DURATION_MS / 1000);
      const project = generateProjectJson(join(directory, 'project.json'));
      shellServer = await startServer(project, media, await findFreePort());
      await use(shellServer.url);
    } finally {
      await shellServer?.stop();
      cleanupTempDir(directory);
    }
  },
});

test.beforeAll(async () => {
  tempDir = makeTempDir('editor-i18n-save');
  const mediaPath = join(tempDir, 'synthetic.wav');
  projectPath = join(tempDir, 'project.json');
  generateWav(mediaPath, DURATION_MS / 1000);
  generateProjectJson(projectPath);
  server = await startServer(projectPath, mediaPath, await findFreePort());
});

test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

for (const [platform, modifier, alt, eventKey] of [
  ['Win32', 'Ctrl', 'Alt', 'Control'],
  ['Linux x86_64', 'Ctrl', 'Alt', 'Control'],
  ['MacIntel', 'Cmd', 'Option', 'Meta'],
]) {
  shellTest(`editor shortcuts follow ${platform} through language and setting changes`, async ({ page, shellServerUrl }, info) => {
    await disableOnboarding(page);
    await page.addInitScript(value => Object.defineProperty(navigator, 'platform', { get: () => value }), platform);
    await page.goto(`${shellServerUrl}?lang=zh`);

    const command = page.locator('#command-palette-open');
    const undo = page.locator('#undo-btn');
    const redo = page.locator('#redo-btn');
    for (const button of [command, undo, redo]) {
      await expect(button).toHaveText('');
      await expect(button.locator(':scope > svg[aria-hidden="true"]')).toBeVisible();
      await expect(button.locator('kbd')).toHaveCount(0);
    }
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();
    await expect(command).toHaveAttribute('aria-keyshortcuts', `${eventKey}+K`);
    await expect(undo).toHaveAttribute('aria-keyshortcuts', `${eventKey}+Z`);
    await expect(redo).toHaveAttribute('aria-keyshortcuts', `${eventKey}+Shift+Z ${eventKey}+Y`);

    const shortcutHints = async (english) => {
      const commands = english ? 'Search commands' : '搜索命令';
      await expect(command).toHaveAccessibleName(commands);
      await expect(command).toHaveAttribute('data-title', `${commands} (${modifier}+K)`);
      await expect(undo).toHaveAccessibleName(english ? 'Undo' : '撤销');
      await expect(undo).toHaveAttribute('data-title', `${english ? 'Undo' : '撤销'} (${modifier}+Z)`);
      await expect(redo).toHaveAccessibleName(english ? 'Redo' : '重做');
      await expect(redo).toHaveAttribute('data-title', `${english ? 'Redo' : '重做'} (${modifier}+Shift+Z)`);
      await expect(page.locator('[data-waveform-tool="select"]')).toHaveAttribute('data-title',
        new RegExp(`^${english ? 'Select tool' : '选择工具'}.*${modifier}/Shift.*${alt}\\+`));
      await expect(page.locator('#save-project')).toHaveAttribute('data-title',
        english ? `Save to the current project file (${modifier}+S)` : `保存回当前工程文件（${modifier}+S）`);
      await expect(page.locator('#save-project-as')).toHaveAttribute('data-title',
        english ? `Save as a project file (${modifier}+Shift+S)` : `另存为工程文件（${modifier}+Shift+S）`);
      await expect(page.locator('#waveform-row-height-setting')).toHaveAttribute('data-title',
        new RegExp(`${modifier}\\+Shift\\+${english ? 'wheel' : '滚轮'}`));
      await expect(page.locator('#gap-remove-operation-mode').locator('..')).toHaveAttribute('data-title',
        new RegExp(english ? `${alt}\\+left-click.*${modifier}\\+drag` : `${alt}\\+左键点击.*${modifier}\\+拖动复制`));
      await expect(page.locator('#auto-snap-adjacent-cues-hint')).toContainText(english ? `hold ${alt}` : `按住 ${alt}`);
      await expect(page.locator('#overlay')).toHaveAttribute('aria-label', new RegExp(english ? `^Subtitle preview.*hold ${alt}` : `^字幕预览.*按住 ${alt}`));
      await expect(page.locator('#sticker-overlay-layer')).toHaveAttribute('aria-label', new RegExp(english ? `^Sticker preview.*hold ${alt}` : `^表情包预览.*按住 ${alt}`));
    };

    await shortcutHints(false);
    const actionRow = page.locator('.toolbar.row-actions');
    const projectSettings = page.locator('#project-settings-toggle');
    await expect(actionRow).toBeVisible();
    await expect(projectSettings).toBeVisible();
    const [commandBox, actionRowBox, settingsBox] = await Promise.all([
      command.boundingBox(), actionRow.boundingBox(), projectSettings.boundingBox(),
    ]);
    const toolbarBounds = {
      button: [commandBox.width, commandBox.height],
      gaps: [commandBox.y - actionRowBox.y - actionRowBox.height, settingsBox.x - commandBox.x - commandBox.width],
    };
    expect(Math.min(...toolbarBounds.gaps)).toBeGreaterThanOrEqual(8);
    expect(Math.min(...toolbarBounds.button)).toBeGreaterThanOrEqual(24);
    await info.attach('toolbar-geometry', { body: JSON.stringify(toolbarBounds), contentType: 'application/json' });
    await page.screenshot({ path: info.outputPath('toolbar-zh.png') });

    const tooltip = page.locator('.mawe-tooltip.show');
    await projectSettings.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(command).toBeFocused();
    await expect(tooltip).toHaveText(`搜索命令 (${modifier}+K)`);
    await page.keyboard.press('Escape');
    await expect(tooltip).toHaveCount(0);
    await expect(command).toBeFocused();

    await command.hover();
    await expect(tooltip).toHaveText(`搜索命令 (${modifier}+K)`);
    await page.evaluate(() => MAWE_I18N.applyLanguage('en', false));
    await shortcutHints(true);
    // Toolbar translations can change which control is under the pointer.
    await command.hover();
    await expect(tooltip).toHaveText(`Search commands (${modifier}+K)`);
    await command.focus();
    await page.keyboard.press('Enter');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await expect(palette.getByRole('combobox')).toBeFocused();
    await expect(palette.getByRole('option', { name: /Save project/ }).locator('kbd')).toHaveText(`${modifier}+S`);
    await page.keyboard.press('Escape');
    await expect(command).toBeFocused();
    await page.keyboard.press(`${eventKey}+k`);
    await expect(palette).toBeVisible();
    await page.keyboard.press('Escape');

    const splitKey = page.locator('#split-key');
    await openSettingsPage(page, 'split-merge');
    await expect(splitKey.locator('option[value="ctrl-enter"]')).toHaveText(`${modifier}+Enter`);
    await expect(splitKey.locator('..')).toHaveAttribute('data-title', new RegExp(`choose Enter or ${modifier}\\+Enter`));
    await splitKey.selectOption('ctrl-enter');
    await expect(page.locator('#help-quick-split-key')).toHaveText(`${modifier}+Enter`);
    await expect(page.locator('#help-quick-confirm-key')).toHaveText('Enter');
    await closeSettingsPanels(page);

    const cue = page.locator('.cue[data-idx="0"]');
    await cue.click({ button: 'right', modifiers: [eventKey, 'Shift'] });
    const menu = page.locator('#ctxmenu');
    await expect(menu).toContainText('Duplicate split');
    await expect(menu.locator('kbd').filter({ hasText: `${modifier}+Shift+B` })).toBeVisible();
    await expect(menu.locator('kbd').filter({ hasText: `${alt}+click` })).toBeVisible();
    await page.keyboard.press('Escape');

    await page.evaluate(() => MaweGapRemoveUi.applyManualGapRange(50, 250, true));
    const gapTips = page.locator('#gap-remove-list .gap-remove-tips');
    await expect(gapTips.locator('kbd')).toHaveText([`${alt}+left-drag`, `${alt}+click`, `${modifier}+drag`]);
    await expect(gapTips.locator('p').last()).toHaveText(`Drag a gap to move it, or ${modifier}+drag to copy it.`);
    await expect(undo).toBeEnabled();
    await page.keyboard.press(`${eventKey}+z`);
    await expect(redo).toBeEnabled();
    await page.keyboard.press(`${eventKey}+Shift+z`);
    await expect(redo).toBeDisabled();
    await page.keyboard.press(`${eventKey}+z`);
    await page.keyboard.press(`${eventKey}+y`);
    await expect(redo).toBeDisabled();
    const toasts = page.locator('.hint-card:visible');
    await page.mouse.move(4, 200);
    await expect(toasts).toHaveCount(0);
    await undo.click();
    // The history toast can overlap the buttons, and hovering pauses dismissal.
    await page.mouse.move(4, 200);
    await expect(toasts).toHaveCount(0);
    await redo.click();
    await expect(undo).toBeEnabled();
    await expect(redo).toBeDisabled();
    await page.mouse.move(4, 200);
    await expect(toasts).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('toolbar-en.png') });

    await page.evaluate(() => MAWE_I18N.applyLanguage('zh', false));
    await shortcutHints(false);
    await expect(gapTips.locator('kbd')).toHaveText([`${alt}+左键拖动`, `${alt}+点击`, `${modifier}+拖动`]);
    await expect(gapTips.locator('p').last()).toHaveText(`也可以直接拖动空隙来移动， ${modifier}+拖动 复制空隙。`);
    await expect(page.locator('#help-quick-split-key')).toHaveText(`${modifier}+Enter`);
    await openSettingsPage(page, 'split-merge');
    await splitKey.selectOption('enter');
    await expect(page.locator('#help-quick-confirm-key')).toHaveText(`${modifier}+Enter`);
  });
}

test('English markers panel translates controls and preserves project names', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mawe.language', 'en'));
  await page.goto(server.url);
  await page.locator('#markers-quick-toggle').click();
  await page.locator('#markers-manage').click();
  await expect(page.locator('#markers-panel-title')).toHaveText('Markers and regions');
  await expect(page.locator('#markers-add-current')).toHaveText('Add marker at playhead');
  await page.evaluate(() => MaweMarkerEditing.addMarkerAt(500, { name: '删除' }));
  await expect(page.locator('.markers-item-title')).toHaveText('删除');
  await expect(page.locator('.waveform-marker-label').first()).toHaveText('删除');
  await expect(page.locator('#markers-summary')).toHaveText('Total 1: markers 1 · regions 0');
  await page.locator('.markers-item-edit').click();
  await expect(page.locator('.markers-color-swatches button').first()).toHaveAttribute('aria-label', 'Use color Blue');
  await expect(page.locator('.markers-item-actions button').filter({ hasText: 'Seek and listen' })).toBeVisible();
  await expect(page.locator('#markers-search')).toHaveAttribute('placeholder', 'Search names or notes');
  await page.screenshot({ path: test.info().outputPath('markers-english.png') });
});

test('English waveform and sticker names preserve project text', async ({ page }) => {
  await disableOnboarding(page);
  await disableFeatureTips(page);
  await page.goto(`${server.url}?lang=en`);
  await page.evaluate(() => {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    segment.text = '撤销 ({mod}+Z)';
    segment.items = [];
    MaweCoreState.waveformEditor.settings.showCueTooltip = true;
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, [0, 1], 'sticker',
      { name: '保存', path: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/%3E' });
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  const waveformCue = page.locator('.waveform-cue-block[data-idx="0"]').first();
  await expect(waveformCue.locator('.waveform-cue-label')).toHaveText('撤销 ({mod}+Z)');
  await waveformCue.hover();
  const tooltip = page.locator('.mawe-tooltip.show');
  await expect(tooltip).toHaveText('撤销 ({mod}+Z)');
  await page.evaluate(() => MAWE_I18N.applyLanguage('zh', false));
  await waveformCue.hover();
  await expect(tooltip).toHaveText('撤销 ({mod}+Z)');
  await page.evaluate(() => MAWE_I18N.applyLanguage('en', false));
  const row = page.locator('.cue[data-idx="0"]');
  await expect(row.locator('.sname')).toHaveText('保存');
  await expect(row.locator('.sticker-slot img')).toHaveAttribute('data-title', '保存');
  const reference = page.locator('.cue[data-idx="1"] .sref');
  await expect(reference).toHaveText('↑ 保存');
  await expect(reference).toHaveAttribute('data-title', 'Inherits the sticker of subtitle 1');
  await row.locator('.sticker-slot img').click();
  await expect(page.locator('#sticker-preview-name')).toHaveText('保存');
  await page.evaluate(() => {
    window.MAWE_I18N.applyLanguage('zh');
    window.MAWE_I18N.applyLanguage('en');
  });
  await expect(page.locator('#sticker-preview-name')).toHaveText('保存');
  await expect(row.locator('.sname')).toHaveText('保存');
  await page.screenshot({ path: test.info().outputPath('literal-sticker-name.png') });
});

test('English overlay subtitles and the editing panel preserve literal input', async ({ page }) => {
  await disableOnboarding(page);
  await disableFeatureTips(page);
  await page.goto(`${server.url}?lang=en`);
  await page.evaluate(() => {
    {
      const overlay = AsrEditorUtils.ensureOverlayTrack(MaweBoot.DATA);
      Object.assign(overlay, { enabled: true, segments: [
          { id: 'literal-overlay', start: 1000, end: 3000, text: '删除', items: [] },
        ] });
      AsrEditorUtils.ensureStableSegmentIds(overlay.segments, overlay.id);
    }
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  const text = page.locator('.overlay-track-cue .text').first();
  await expect(text).toHaveText('删除');
  await text.click();
  const panel = page.locator('#cue-panel-text');
  await panel.fill('');
  await page.keyboard.insertText('甲');
  expect(await panel.evaluate((element) => element.selectionStart)).toBe(1);
  await page.keyboard.insertText('乙');
  await expect(panel).toHaveValue('甲乙');
  await expect(text).toHaveText('甲乙');
});

test('English timed-text differences preserve literal subtitle content', async ({ page }) => {
  await disableOnboarding(page);
  await disableFeatureTips(page);
  await page.goto(`${server.url}?lang=en`);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '删除';
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items = [];
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  await page.locator('#timed-text-edit-btn').click();
  await page.locator('#timed-text-edit-rows textarea').first().fill('保存');
  const row = page.locator('.timed-text-edit-row[data-index="0"]');
  await expect(row.locator('.timed-text-edit-diff-part').filter({ hasText: '删除' }).first()).toHaveText('删除');
  await expect(row.locator('.timed-text-edit-diff-part').filter({ hasText: '保存' }).first()).toHaveText('保存');
  await expect(row.locator('.timed-text-edit-diff-label').first()).toHaveText('Before:');
  await page.screenshot({ path: test.info().outputPath('literal-diff.png') });
});

test('English split preview preserves both subtitle halves', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(`${server.url}?lang=en`);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '删除保存';
    MaweSettings.EDITOR_SETTINGS.mainSplitModeOverride = 'continuous';
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items = [];
    MaweCuePanel.renderAll({ waveform: 'full' });
    MaweSplitCore.openMainWaveformSplitModal(0, 4000);
  });
  await expect(page.locator('.multi-subtitle-split-preview-left').first()).toHaveText('删除');
  await expect(page.locator('.multi-subtitle-split-preview-right').first()).toHaveText('保存');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.screenshot({ path: test.info().outputPath('literal-split-preview.png') });
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '主副无';
    MaweSplitCore.openMainWaveformSplitModal(0, 4000);
  });
  await expect(page.locator('#multi-subtitle-split-main-text .multi-subtitle-split-char'))
    .toHaveText(['主', '副', '无']);
});

shellTest('English locale covers the editor shell and recent-project setting stays first', async ({ page, shellServerUrl }) => {
  await page.addInitScript(() => localStorage.setItem('mawe.language', 'en'));
  await page.goto(shellServerUrl);

  await expect(page.locator('#open-project')).toHaveText('Open project');
  await expect(page.locator('#save-project')).toHaveText('Save project');
  await expect(page.locator('#recent-projects-toggle')).toHaveText('Recent projects');
  await expect(page.locator('#search')).toHaveAttribute('placeholder', 'Filter subtitles');
  await expect(page.locator('#cue-panel-text')).toHaveAttribute('placeholder', 'Select a subtitle to start editing…');
  await expect(page.locator('#ai-task-progress-retry')).toBeHidden();
  await expect(page.locator('#ai-task-progress-retry')).toHaveText('Reconnect');
  await page.locator('#recent-projects-toggle').click();
  await expect(page.locator('#server-project-settings')).toContainText('Automatically open last project');

  const firstMenuControl = await page.locator('#recent-projects-menu')
    .evaluate((menu) => menu.querySelector('input, .dropdown-item')?.id);
  expect(firstMenuControl).toBe('server-project-settings');
  await page.locator('#recent-projects-toggle').click();

  await page.locator('#editor-settings-toggle').click();
  await expect(page.locator('#editor-settings-tab-interface')).toHaveText('Interface');
  await expect(page.locator('[data-editor-theme="light"]')).toHaveText('Light');
  await expect(page.locator('[data-editor-theme="dark"]')).toHaveText('Dark');
  await expect(page.locator('[data-editor-theme="system"]')).toHaveText('Auto');
  await expect(page.locator('[data-editor-accent="brand"]')).toHaveAttribute('aria-label', 'Brand (default)');
  await expect(page.locator('[data-editor-accent="blue"]')).toHaveText('Blue');
  await expect(page.locator('[data-editor-accent="red"]')).toHaveText('Red');
  await expect(page.locator('[data-editor-accent="orange"]')).toHaveText('Orange');
  await expect(page.locator('[data-editor-accent="custom"]')).toHaveText('Custom');
  await expect(page.locator('#editor-settings-page-interface')).toContainText('Accent Color');
  await expect(page.locator('#language-toggle')).toHaveValue('en');
  await page.locator('#editor-settings-close').click();
  await page.evaluate(() => {
    MaweBoot.DATA.gap_remove = { gaps: [{ start: 2000, end: 2300, removed: true }, { start: 2400, end: 2500, removed: false }] };
    MaweGapRemoveUi.updateGapRemoveUi();
  });
  const gapExportOption = page.locator('#gap-export-option');
  await expect(gapExportOption).toHaveAttribute('data-title', /Exporting removes 1 gap.*1 restored gap will be kept/);
  const gapExportTitle = await gapExportOption.getAttribute('data-title');
  expect((gapExportTitle.match(/about/g) || []).length).toBe(1);
  await page.locator('#gap-export-checkbox').check();
  await expect(page.locator('#gap-removed-export-btn')).toHaveText('Gap-removed media & data ▾');
  await expect(page.locator('#gap-removed-export-btn')).toHaveAttribute('data-title', /reconstructed media and kept-region data/i);
  await expect(page.locator('#download-resolve-json')).toHaveText('Resolve JSON (original timeline only)');
  await expect(page.locator('#download-resolve-json')).toHaveAttribute('data-title', 'Resolve JSON supports only the original timeline');
  await page.locator('#extra-export-btn').click();
  await page.locator('[aria-controls="extra-otio-menu"]').hover();
  await expect(page.locator('#download-otio')).toHaveAttribute('data-title', /follows the toolbar Export gap-removed version switch/i);
  await expect(page.locator('#download-otioz')).toHaveAttribute('data-title', /full timeline when off, compressed timeline when on/i);
  await expect(page.locator('#download-otioz')).toHaveAttribute('data-title', /packages only the current project media file/i);
  await page.locator('#extra-export-btn').click();
  await expect(page.locator('#extra-export-dropdown')).not.toHaveClass(/open/);
  const shellText = await page.locator('body').innerText();
  const untranslatedShellLines = shellText.split('\n')
    .map((line) => line.trim())
    .filter((line) => /[\u3400-\u9fff]/u.test(line) && !['简体中文', '繁體中文', '日本語', 'Follow system (简体中文)'].includes(line));
  expect(untranslatedShellLines).toEqual([]);
  const untranslatedUiStrings = await page.evaluate(() => {
    const skip = '.cue .text, .multi-cue-column .text, #cue-panel-text, #overlay, #sticker-overlay-layer, #media-name, #json-name, #sticker-grid, #language-toggle, script, style';
    const found = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement?.closest(skip)) continue;
      const value = node.nodeValue.trim();
      if (/[\u3400-\u9fff]/u.test(value)) found.add(value);
    }
    document.querySelectorAll('[title], [placeholder], [aria-label], [data-title]').forEach((element) => {
      if (element.closest(skip)) return;
      ['title', 'placeholder', 'aria-label', 'data-title'].forEach((name) => {
        const value = element.getAttribute(name) || '';
        if (/[\u3400-\u9fff]/u.test(value)) found.add(value);
      });
    });
    return [...found];
  });
  expect(untranslatedUiStrings).toEqual([]);

  // Sticky 工具栏在部分 Chromium 版本中会被 actionability 检测误判为拦截层；
  // DOM 命中点仍在字幕行，强制派发右键只验证菜单行为。
  await page.locator('#editor-settings-toggle').click();
  await expect(page.locator('#editor-settings-panel')).toHaveClass(/show/);
  await page.locator('.cue').first().click({ button: 'right', force: true });
  await expect(page.locator('#ctxmenu')).toHaveClass(/show/);
  expect(await page.locator('#ctxmenu').innerText()).not.toMatch(/[\u3400-\u9fff]/u);
  await page.keyboard.press('Escape');
  await expect(page.locator('#ctxmenu')).not.toHaveClass(/show/);
  await expect(page.locator('#editor-settings-panel')).toHaveClass(/show/);

  await openSettingsPage(page, 'interface');
  await page.locator('#language-toggle').selectOption('zh');
  await expect(page.locator('#save-project')).toHaveText('保存工程');
  await expect(page.locator('#search')).toHaveAttribute('placeholder', '过滤字幕');
  await expect(page.locator('#cue-panel-text')).toHaveAttribute('placeholder', '选择一条字幕开始编辑…');
  expect(await page.evaluate(() => localStorage.getItem('mawe.language'))).toBe('zh');
});

test('English dynamic stored tooltips translate updates and restore Chinese without translating project names', async ({ page }) => {
  await disableOnboarding(page);
  await disableFeatureTips(page);
  await page.goto(`${server.url}?lang=en`);
  const button = page.locator('#import-btn');
  await expect(button).toHaveAttribute('data-title', 'Import media / subtitles / lyrics');
  const model = page.locator('#moy-model');
  await expect(model).toHaveAttribute('data-title', 'AI settings');
  // Change an existing tooltip store, without adding a node or a title mutation.
  await button.evaluate(element => element.dataset.title = '打开工程设置的时间与语言页');
  await expect(button).toHaveAttribute('data-title', 'Open Time & language in project settings');
  await button.hover();
  await expect(page.locator('.mawe-tooltip[aria-hidden="false"]')).toHaveText('Open Time & language in project settings');
  await page.mouse.move(0, 0);
  await expect(page.locator('.mawe-tooltip')).toHaveAttribute('aria-hidden', 'true');
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('zh'));
  await expect(button).toHaveAttribute('data-title', '打开工程设置的时间与语言页');
  await expect(model).toHaveAttribute('data-title', 'AI 设置');
  // The provider's model name is literal even if it matches a translatable label.
  await model.locator('span').evaluate(node => { node.textContent = 'AI 设置'; });
  await button.hover();
  await expect(page.locator('.mawe-tooltip[aria-hidden="false"]')).toHaveText('打开工程设置的时间与语言页');
  await page.mouse.move(0, 0);
  await expect(page.locator('.mawe-tooltip')).toHaveAttribute('aria-hidden', 'true');
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('en'));
  await expect(model).toHaveAttribute('data-title', 'AI settings');
  await expect(model).toHaveText('AI 设置');
  await button.evaluate(element => element.title = '导入媒体 / 字幕 / 歌词');
  await expect(button).not.toHaveAttribute('title');
  await expect(button).toHaveAttribute('data-title', 'Import media / subtitles / lyrics');
  await page.locator('#json-name').evaluate(element => element.setAttribute('data-title', '保存'));
  await expect(page.locator('#json-name')).toHaveAttribute('data-title', '保存');
});

test('Interface settings supports light, dark, and system themes', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('#editor-settings-toggle').click();

  await expect(page.locator('#editor-settings-tab-interface')).toHaveClass(/active/);
  await expect(page.locator('[data-editor-theme="dark"]')).toHaveAttribute('aria-pressed', 'true');
  const themeStyles = await page.evaluate(() => {
    const active = getComputedStyle(document.querySelector('[data-editor-theme="dark"]'));
    const inactive = getComputedStyle(document.querySelector('[data-editor-theme="light"]'));
    return { activeBackground: active.backgroundColor, inactiveBackground: inactive.backgroundColor };
  });
  expect(themeStyles.activeBackground).not.toBe(themeStyles.inactiveBackground);

  await page.locator('[data-editor-theme="light"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('[data-editor-theme="light"]')).toHaveAttribute('aria-pressed', 'true');

  await page.locator('[data-editor-theme="system"]').click();
  await expect(page.locator('[data-editor-theme="system"]')).toHaveAttribute('aria-pressed', 'true');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', 'light');
});

test('Interface settings applies preset and custom accent colors', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('#editor-settings-toggle').click();

  // 默认强调色是品牌色：暗色橙，与 Launcher 一致。
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'brand');
  await expect(page.locator('html')).toHaveCSS('--accent', '#f09a50');
  await expect(page.locator('[data-editor-accent="brand"]')).toHaveCSS('background-color', 'rgb(240, 154, 80)');
  const brandBackground = await page.locator('[data-editor-accent="brand"]')
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  // 选中项的圆点与底色同色时要有描边环，不能融成一片。
  const brandSwatchRing = await page.locator('[data-editor-accent="brand"] .editor-settings-accent-swatch')
    .evaluate((element) => getComputedStyle(element).boxShadow);
  expect(brandSwatchRing).not.toBe('none');

  // 每个预设选中时，按钮底色就是该强调色（等背景过渡结束再读）。
  await page.locator('[data-editor-accent="blue"]').click();
  await page.mouse.move(0, 0); // 避开 :hover（hover 底色是 --accent-hover）
  await expect(page.locator('html')).toHaveCSS('--accent', '#6ca5e8');
  await expect(page.locator('[data-editor-accent="blue"]')).toHaveCSS('background-color', 'rgb(108, 165, 232)');
  expect(brandBackground).toBe('rgb(240, 154, 80)');

  await page.locator('[data-editor-accent="red"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'red');
  await expect(page.locator('[data-editor-accent="red"]')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(0, 0);
  await expect(page.locator('html')).toHaveCSS('--accent', '#c25656');
  await expect(page.locator('[data-editor-accent="red"]')).toHaveCSS('background-color', 'rgb(194, 86, 86)');

  await page.locator('[data-editor-theme="light"]').click();
  await page.locator('[data-editor-accent="orange"]').click();
  await expect(page.locator('html')).toHaveCSS('--accent', '#d9834a');
  await page.locator('[data-editor-accent="custom"]').click();
  await expect(page.locator('#editor-accent-custom-field')).toBeVisible();
  await page.locator('#editor-accent-custom').evaluate((input) => {
    input.value = '#25a7db';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const duringDrag = await page.evaluate(() => JSON.parse(localStorage.getItem('moy.asr.editor.settings.v1') || '{}'));
  expect(duringDrag.accentColorCustom).not.toBe('#25a7db');
  await page.locator('#editor-accent-custom').evaluate((input) => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('html')).toHaveAttribute('data-accent', 'custom');
  await expect(page.locator('#editor-accent-custom-value')).toHaveText('#25a7db');
  await expect(page.locator('[data-editor-accent="custom"]')).toHaveAttribute('aria-pressed', 'true');
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('moy.asr.editor.settings.v1') || '{}'));
  expect(stored.accentColor).toBe('custom');
  expect(stored.accentColorCustom).toBe('#25a7db');
});

test('GUI launch language overrides the saved editor language for this launch only', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => localStorage.setItem('mawe.language', 'zh'));
  await page.goto(`${server.url}?lang=en`);

  await expect(page.locator('#save-project')).toHaveText('Save project');
  expect(await page.evaluate(() => localStorage.getItem('mawe.language'))).toBe('zh');
  expect(new URL(page.url()).searchParams.has('lang')).toBe(false);

  await page.reload();
  await expect(page.locator('#save-project')).toHaveText('保存工程');
});

test('Ctrl+S saves and Ctrl+Shift+S invokes save as', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('mawe.language', 'en');
    window.__saveAsCapture = null;
    window.showSaveFilePicker = async (options) => ({
      name: options.suggestedName,
      async createWritable() {
        return {
          async write(blob) {
            window.__saveAsCapture = {
              suggestedName: options.suggestedName,
              content: await blob.text(),
            };
          },
          async close() {},
        };
      },
    });
  });
  await page.goto(server.url);

  const saveResponse = page.waitForResponse((response) => (
    response.url().endsWith('/api/project') && response.request().method() === 'POST'
  ));
  await page.keyboard.press('Control+s');
  expect((await saveResponse).ok()).toBe(true);
  await expect(page.locator('.hint-card').last()).toContainText('Saved!');
  await expect(page.locator('.hint-card').last()).toHaveClass(/hint-success/);

  await page.keyboard.press('Control+Shift+s');
  await expect.poll(() => page.evaluate(() => window.__saveAsCapture)).not.toBeNull();
  const saveAsCapture = await page.evaluate(() => window.__saveAsCapture);
  expect(saveAsCapture.suggestedName).toBe('project.mosp');
  expect(getMainTrack(JSON.parse(saveAsCapture.content)).segments).toHaveLength(6);
});

test('desktop title bar keeps window controls above the clickable media and project row', async ({ page }, info) => {
  await disableOnboarding(page);
  await page.addInitScript(() => {
    window.frameActions = [];
    let maximized = false;
    window.pywebview = { api: {
      editor_title_locale: async locale => { window.frameLocale = locale; },
      window_frame: async action => {
        window.frameActions.push(action);
        if (action === 'toggle') maximized = !maximized;
        return { integrated: location.search.includes('maw-webview=1'), maximized };
      },
    } };
  });
  const bar = page.locator('#mawe-titlebar');
  const title = bar.locator('strong');
  const version = bar.locator('.mawe-version');
  const row = page.locator('body > h1');
  await page.goto(server.url);
  await expect(bar).toBeHidden();
  await expect(page.locator('#app-version')).toBeVisible();
  const original = await page.locator('#app-version').textContent();
  await expect(page.locator('.maw-caption')).toHaveCount(0);
  await page.goto(new URL('?maw-webview=1&lang=zh', server.url).href);
  await expect(bar.locator('.maw-caption button')).toHaveCount(3);
  await page.evaluate(() => window.dispatchEvent(new Event('pywebviewready')));
  await expect(page.locator('.maw-caption')).toHaveCount(1);
  await expect(title).toHaveText('墨嗷字幕编辑器');
  await expect.poll(() => page.evaluate(() => window.frameLocale)).toBe('zh-CN');
  await expect(version).toHaveText(original.match(/v[\d.]+\S*/)[0]);
  await expect(page.locator('#app-version')).toBeHidden();
  await expect(row.locator('#json-name')).toBeVisible();
  await expect(row.locator('#media-name')).toBeVisible();
  await expect(row.locator('.maw-caption')).toHaveCount(0);
  await expect(page.locator('#editor-loading')).toBeHidden();
  const projectTitle = await page.title();
  const projectNames = await row.locator('#media-name, #json-name').allTextContents();
  for (const [width, theme] of [[1280, 'dark'], [760, 'light']]) {
    await page.setViewportSize({ width, height: 720 });
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    const rect = await bar.boundingBox();
    expect(rect).toMatchObject({ x: 0, y: 0, width });
    expect((await row.boundingBox()).y - rect.height).toBeGreaterThanOrEqual(8);
    const close = await bar.locator('.maw-close').boundingBox();
    expect(close.x + close.width).toBe(width);
    expect(close.y).toBe(0);
    expect(close.height).toBe(rect.height);
    expect(await bar.evaluate(el => getComputedStyle(el).webkitAppRegion)).toBe('drag');
    expect(await row.evaluate(el => getComputedStyle(el).webkitAppRegion)).not.toBe('drag');
    await page.evaluate(() => {
      document.documentElement.dataset.toastPosition = 'top-right';
      MaweHint.flashHint('Title bar clearance', 'success', { durationMs: 0 });
    });
    expect((await page.locator('#hint-stack').boundingBox()).y - rect.height).toBeGreaterThanOrEqual(8);
    await page.evaluate(() => {
      for (const card of document.querySelectorAll('#hint-stack .hint-card')) MaweHint.dismissHintCard(card, { animate: false });
    });
    await page.screenshot({ path: info.outputPath(theme + '.png'), clip: { x: 0, y: 0, width, height: 114 } });
  }
  for (const [locale, name] of [
    ['zh-TW', '墨嗷字幕編輯器'], ['ja', 'MAWE 字幕エディター'], ['en', 'MAWE Subtitle Editor'],
  ]) {
    await page.locator('#language-toggle').selectOption(locale, { force: true });
    await expect(title).toHaveText(name);
    await expect.poll(() => page.evaluate(() => window.frameLocale)).toBe(locale);
    await expect(page).toHaveTitle(projectTitle);
    await expect(row.locator('#media-name, #json-name')).toHaveText(projectNames);
  }
  await bar.screenshot({ path: info.outputPath('en-titlebar.png') });
  await bar.getByRole('button', { name: 'Minimize' }).click();
  await bar.getByRole('button', { name: 'Maximize' }).click();
  await bar.getByRole('button', { name: 'Restore' }).click();
  await bar.getByRole('button', { name: 'Close' }).click();
  expect(await page.evaluate(() => window.frameActions.filter(action =>
    ['minimize', 'toggle', 'close'].includes(action)))).toEqual(['minimize', 'toggle', 'toggle', 'close']);
  // The desktop editor keeps its own explicit choice across Launcher handoffs.
  await page.goto(new URL('?maw-webview=1&lang=zh', server.url).href);
  await expect(title).toHaveText('MAWE Subtitle Editor');
  await expect.poll(() => page.evaluate(() => window.frameLocale)).toBe('en');
});

test('WebView Ctrl+S saves and Ctrl+Shift+S invokes save as', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('mawe.language', 'en'));
  await page.goto(new URL('?maw-webview=1', server.url).href);

  const saveResponse = page.waitForResponse((response) => (
    response.url().endsWith('/api/project') && response.request().method() === 'POST'
  ));
  await page.keyboard.press('Control+s');
  expect((await saveResponse).ok()).toBe(true);
  await expect(page.locator('.hint-card').last()).toContainText('Saved!');
  await expect(page.locator('.hint-card').last()).toHaveClass(/hint-success/);

  const config = await page.evaluate(() => MaweBoot.SERVER_CONFIG);
  let write;
  await page.route(new URL(config.saveUrl, server.url).href, async route => {
    write = route.request().postDataJSON();
    await route.fulfill({ json: saveReceipt(write, 'project.mosp') });
  });
  await page.keyboard.press('Control+Shift+s');
  await page.locator('#project-filename').press('Enter');
  await expect(page.locator('#json-name')).toHaveText('project_copy.mosp');
  expect(write).toMatchObject({ filename: 'project_copy.mosp', createNew: true });
  expect(getMainTrack(write.project).segments).toHaveLength(6);
});

test('validation save error previews the item and jumps to its subtitle', async ({ page }) => {
  await page.goto(server.url);
  await page.route('**/api/project', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 400,
      contentType: 'application/json',
      body: JSON.stringify({
        ok: false,
        error: '$.tracks[0].segments[1].items[1].start: must be >= previous item end',
      }),
    });
  });

  await page.keyboard.press('Control+s');
  const hint = page.locator('.hint-project-error');
  await expect(hint).toContainText('$.tracks[0].segments[1].items[1].start: must be >= previous item end');
  await expect(hint.locator('.hint-project-preview-value')).toHaveText('vo');
  await expect(hint.locator('.hint-project-action')).toHaveText('定位到第 2 条字幕');

  await hint.locator('.hint-project-action').click();
  await expect(page.locator('.cue[data-idx="1"]')).toHaveClass(/selected/);
  await expect(page.locator('#cue-panel-text')).toHaveValue('Bravo');
});

test('small subtitle-segment overlap can be auto-repaired and saved again', async ({ page }) => {
  await disableOnboarding(page);
  await disableFeatureTips(page);
  await page.goto(server.url);
  let saveAttempts = 0;
  await page.route('**/api/project', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    saveAttempts += 1;
    await route.continue();
  });

  await page.evaluate(() => {
    // 重叠修复 UX 针对毫秒时间基准；帧模式下 1ms 会被对齐到帧抹平。
    MaweBoot.DATA.timebase = { unit: 'milliseconds', fps: 30 };
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start + 1;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]._dirty = true;
    MaweCuePanel.renderAll({ waveform: 'overlay' });
  });
  await page.keyboard.press('Control+s');
  const hint = page.locator('.hint-project-error');
  await expect(hint.locator('.hint-project-conflict')).toContainText('重叠 1ms');
  await expect(hint.locator('.hint-project-repair-auto')).toContainText('自动修复');
  // The canonical v2 validator rejects the overlap before any HTTP write.
  expect(saveAttempts).toBe(0);

  const retry = page.waitForResponse((response) => (
    response.url().endsWith('/api/project') && response.request().method() === 'POST'
  ));
  await hint.locator('.hint-project-repair-auto').click();
  expect((await retry).ok()).toBe(true);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start)).toBe(50001);
  await expect(page.locator('.hint-card').last()).toContainText('保存成功！');
  expect(saveAttempts).toBe(1);
});

test('larger subtitle-segment overlap requires an explicit repair direction', async ({ page }) => {
  await disableOnboarding(page);
  await disableFeatureTips(page);
  await page.goto(server.url);
  await page.evaluate(() => {
    // 同上：钉住毫秒时间基准，避免对齐到帧改写时间边界。
    MaweBoot.DATA.timebase = { unit: 'milliseconds', fps: 30 };
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start + 2000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]._dirty = true;
    MaweCuePanel.renderAll({ waveform: 'overlay' });
  });

  await page.keyboard.press('Control+s');
  const hint = page.locator('.hint-project-error');
  await expect(hint.locator('.hint-project-conflict')).toContainText('重叠 2000ms');
  await expect(hint.locator('.hint-project-repair-trim')).toHaveText('缩短前一句');
  await expect(hint.locator('.hint-project-repair-shift')).toHaveText('推迟后一句');
  for (const width of [558, 320]) {
    await page.setViewportSize({ width, height: 600 });
    const stack = page.locator('#hint-stack');
    expect(await stack.evaluate(element => element.scrollWidth)).toBe(await stack.evaluate(element => element.clientWidth));
    const cardBox = await hint.boundingBox();
    const stackBox = await stack.boundingBox();
    expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(stackBox.x + stackBox.width + 1);
    await expect(hint.locator('.hint-close')).toBeInViewport({ ratio: 1 });
  }
  await hint.locator('.hint-close').click();
  await expect(hint).toHaveCount(0);
});

test('auto-saves a text edit shortly after it loses focus', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('.cue').first().click();

  const saveResponse = page.waitForResponse((response) => (
    response.url().endsWith('/api/project') && response.request().method() === 'POST'
  ));
  const panelText = page.locator('#cue-panel-text');
  await panelText.fill('Alpha autosaved');
  await page.locator('#cue-panel-target').click();

  expect((await saveResponse).ok()).toBe(true);
  const savedProject = JSON.parse(readFileSync(projectPath, 'utf8'));
  expect(savedProject.schema).toBe('moy.asr.project.v2');
  for (const field of ['segments', 'multi_subtitle', 'overlay_track']) expect(savedProject).not.toHaveProperty(field);
  expect(getMainTrack(savedProject).segments[0].text).toBe('Alpha autosaved');
});

test('a disconnected save endpoint offers a JSON fallback download', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('.cue .text').first().click();
  await page.locator('#cue-panel-text').fill('Unsaved fallback text');
  await page.route('**/api/project', (route) => route.abort('connectionrefused'));
  await page.evaluate(() => { window.showSaveFilePicker = undefined; });
  page.once('dialog', (dialog) => dialog.accept());
  const download = page.waitForEvent('download');
  await page.keyboard.press('Control+s');
  const file = await download;
  expect(file.suggestedFilename()).toBe('project_copy.mosp');
  const project = JSON.parse(readFileSync(await file.path(), 'utf8'));
  expect(getMainTrack(project).segments[0].text).toBe('Unsaved fallback text');
});

test('shows a persistent warning when the server connection is lost and clears after recovery', async ({ page }) => {
  await page.route('**/api/startup-status', (route) => route.abort('connectionrefused'));
  await page.goto(server.url);

  const banner = page.locator('#server-connection-banner');
  await expect(banner).toBeVisible({ timeout: 7000 });
  await expect(banner).toContainText('服务器连接已断开');
  await expect(banner).toContainText('请在 Launcher 中确认服务器状态；当前无法自动保存工程');

  await page.unroute('**/api/startup-status');
  await expect(banner).toBeHidden({ timeout: 7000 });
});

shellTest('all four editor locales update in place, protect project text and follow system changes', async ({ page, shellServerUrl }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => Object.defineProperty(navigator, 'languages', { configurable: true, get: () => ['fr-FR', 'zh-Hant-HK'] }));
  await page.goto(shellServerUrl + '?lang=system');
  await openSettingsPage(page, 'interface');
  const picker = page.locator('#language-toggle');
  const open = page.locator('#open-project');
  await expect(picker).toHaveValue('system');
  await expect(open).toHaveText('開啟專案');
  await page.evaluate(() => {
    const json = document.querySelector('#json-name');
    json.classList.add('empty');
    json.textContent = '未加载工程';
    // A real filename is never a UI string, even when it exactly matches one.
    const media = document.querySelector('#media-name');
    media.classList.remove('empty');
    media.textContent = '未导入媒体';
    const a = document.createElement('input');
    a.id = 'locale-attribute-fixture';
    for (const attr of ['title','data-title','placeholder','aria-label']) a.setAttribute(attr, '过滤字幕');
    a.value = '示例 {take}.mp4';
    document.body.append(a);
    const literal = document.createElement('span');
    literal.dataset.wordProjectContent = 'true';
    literal.textContent = '打开工程';
    document.body.append(literal);
  });
  const item = page.locator('#locale-attribute-fixture');
  for (const [value, html, name] of [
    ['zh','zh-CN','打开工程'], ['en','en','Open project'],
    ['ja','ja','プロジェクトを開く'], ['zh-TW','zh-TW','開啟專案'], ['en','en','Open project'], ['zh','zh-CN','打开工程'],
  ]) {
    await picker.selectOption(value);
    await expect(page.locator('html')).toHaveAttribute('lang', html);
    await expect(open).toHaveText(name);
    const translated = await page.evaluate(() => MAWE_I18N.translateText('过滤字幕'));
    for (const attr of ['placeholder','aria-label','data-title']) await expect(item).toHaveAttribute(attr, translated);
    await expect(item).toHaveValue('示例 {take}.mp4');
    await expect(page.locator('#media-name')).toHaveText('未导入媒体');
    await expect(page.locator('#json-name')).toHaveText(await page.evaluate(() => MAWE_I18N.translateText('未加载工程')));
    await expect(page.locator('span[data-word-project-content=true]').last()).toHaveText('打开工程');
  }
  await picker.selectOption('system');
  await expect(open).toHaveText('開啟專案');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'languages', {get: () => ['ja-JP']});
    window.dispatchEvent(new Event('languagechange'));
  });
  await expect(open).toHaveText('プロジェクトを開く');
  expect(await page.evaluate(() => localStorage.getItem('mawe.language'))).toBe('system');
});

shellTest('reopening the export workbench uses the current locale', async ({ page, shellServerUrl }) => {
  await disableOnboarding(page, { skipNewFeatures: true });
  await page.goto(shellServerUrl + '?lang=en');
  const dialog = page.locator('#export-workbench');
  for (const [locale, message] of [
    ['en', 'Preflight does not write files.'],
    ['ja', '事前チェックではファイルを書き込みません。'],
    ['zh-TW', '預檢不會寫入檔案。'],
    ['zh', '预检不会写文件。'],
  ]) {
    await page.evaluate(lang => window.MAWE_I18N.applyLanguage(lang, false), locale);
    await page.locator('#export-workbench-btn').click();
    await expect(dialog.locator(':scope > p.hint').first()).toContainText(message);
    await dialog.locator('header button').click();
    await expect(dialog).toHaveCount(0);
  }
});

shellTest('saved workspace names stay literal through interface language changes', async ({ page, shellServerUrl }) => {
  await disableOnboarding(page);
  await page.goto(shellServerUrl + '?lang=zh');
  const workspace = page.locator('#workspace-preset');
  await page.locator('#layout-edit-toggle').click();
  page.once('dialog', dialog => dialog.accept('Settings'));
  await page.locator('#workspace-save-as').click();
  await expect(workspace).toHaveValue('saved:Settings');
  const saved = workspace.locator('option[value="saved:Settings"]');
  await expect(saved).toHaveText('Settings');

  await openSettingsPage(page, 'interface');
  const picker = page.locator('#language-toggle');
  const builtin = workspace.locator('option[value="wave-right"]');
  const chineseLabel = await builtin.textContent();
  await picker.selectOption('en');
  await expect(builtin).not.toHaveText(chineseLabel);
  await expect(saved).toHaveText('Settings');
  await picker.selectOption('zh');
  await expect(builtin).toHaveText(chineseLabel);
  await expect(saved).toHaveText('Settings');
  await expect(workspace).toHaveValue('saved:Settings');
});

shellTest('literal project and ASS names survive language changes without translating user text', async ({ page, shellServerUrl }) => {
  await disableOnboarding(page);
  await disableFeatureTips(page);
  await page.route('**/api/ass-styles', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const library = await response.json();
    library.styles.push({ ...library.styles[0], id: 'test-style', name: '设置', builtin: false });
    library.assProfiles.push({ ...library.assProfiles[0], id: 'test-profile', name: 'Settings', builtin: false });
    await route.fulfill({ response, json: library });
  });
  await page.goto(shellServerUrl + '?lang=zh');
  await page.evaluate(() => {
    MaweBoot.SERVER_CONFIG.recentProjects = [
      { name: 'Settings', path: 'example.mosp', exists: true },
      { name: '未加载：测试.mosp', path: 'missing.mosp', exists: false },
    ];
    MaweServerSave.configureRecentProjects();
  });
  await openSettingsPage(page, 'interface');
  await page.locator('#language-toggle').selectOption('ja');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await openSettingsPage(page, 'subtitle-style');
  await page.locator('#ass-style-manager-open').click();
  const style = page.locator('#ass-style-list [data-ass-selection-id="test-style"]');
  const profile = page.locator('#ass-profile-list [data-ass-selection-id="test-profile"]');
  await style.click();
  await expect(page.locator('#ass-style-form-title')).toHaveText('设置', { timeout: 2000 });
  await profile.click();
  await expect(page.locator('#ass-profile-form-title')).toHaveText('Settings');
  await expect(style.locator('.ass-style-list-label')).toHaveText('设置');
  await expect(profile.locator('.ass-style-list-label')).toHaveText('Settings');
  await expect(page.locator('#ass-srt-default-style [value="test-style"]')).toHaveText('设置');
  await expect(page.locator('#ass-ass-default-profile [value="test-profile"]')).toHaveText('Settings');
  await expect(page.locator('.recent-project-name')).toHaveText(['Settings', '未加载：测试.mosp']);
  await expect(page.locator('.recent-project-badge').first()).not.toHaveText('上次打开');
});
