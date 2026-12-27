import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUtilsModule } from '../../web/shared/utils/project-tracks.js';
import { cleanupTempDir, disableOnboarding, downloadProjectCopy, findFreePort, generateWav,
  makeTempDir, mockBoundProjectWrite, startBlankServer } from './helpers.mjs';

let directory, server;
const projectFile = {
  name: 'palette-open.mosp', mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify(createUtilsModule().makeProject([], {
    projectFields: { media: '', speakers: [] },
  }))),
};
test.beforeAll(async () => {
  directory = makeTempDir('editor-command-palette');
  server = await startBlankServer(await findFreePort(), join(directory, 'settings'));
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(directory); });
test.beforeEach(async ({ page }) => {
  // Palette tests exercise commands and picker lifecycles rather than tips.
  await page.route('**/api/new-features', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { enabled: false, seen: [], recent: '' } }) : route.fallback());
});

test('command palette searches and executes, persists recents, and isolates editor shortcuts', async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await disableOnboarding(page);
  await page.goto(server.url);
  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const search = palette.getByRole('combobox');
  const options = palette.getByRole('option');
  const toolbarControl = page.locator('#workspace-preset');
  const toolbarGaps = await entry.evaluate(el => {
    const toolbar = el.closest('.main-toolbar');
    const bounds = el.getBoundingClientRect();
    return [bounds.top - toolbar.previousElementSibling.getBoundingClientRect().bottom,
      el.nextElementSibling.getBoundingClientRect().left - bounds.right];
  });
  expect(Math.min(...toolbarGaps)).toBeGreaterThanOrEqual(8);
  await info.attach('command-palette-entry', { body: await page.screenshot(), contentType: 'image/png' });
  await toolbarControl.focus();
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await expect(options.first()).toHaveText(/打开工程/);
  await expect(palette.getByRole('option', { name: /播放\/暂停/ })).toHaveCount(0);
  await expect(palette.getByRole('option', { name: /保存工程/ })).toHaveCount(0);
  await search.fill('纯文本编辑');
  await expect(options.first()).toHaveAttribute('aria-disabled', 'true');
  await expect(options.first()).toContainText('请先导入字幕');
  await search.press('Enter');
  await expect(search).toBeFocused();
  await search.fill('');
  const gaps = await palette.evaluate(el => {
    const list = el.querySelector('ul');
    const rect = item => item.getBoundingClientRect();
    return [rect(list).top - rect(el.querySelector('input')).bottom,
      rect(list.children[1]).top - rect(list.children[0]).bottom,
      rect(el.querySelector('footer')).top - rect(list).bottom];
  });
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await info.attach('command-palette', { body: await page.screenshot(), contentType: 'image/png' });

  await page.evaluate(() => {
    window.documentKeyCount = 0;
    document.addEventListener('keydown', () => window.documentKeyCount++, true);
  });
  await page.keyboard.press('End');
  await expect(options.last()).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true');
  const canceled = await search.evaluate(el => ['s', 'S', 'v'].map(key => !el.dispatchEvent(new KeyboardEvent('keydown', {
    key, ctrlKey: true, shiftKey: key === 'S', bubbles: true, cancelable: true,
  }))));
  expect(canceled).toEqual([true, true, false]);
  await page.keyboard.press('Escape');
  await expect(palette).not.toBeVisible();
  await expect(toolbarControl).toBeFocused();
  expect(await page.evaluate(() => window.documentKeyCount)).toBe(0);

  await entry.click();
  await page.keyboard.press('Escape');
  await expect(entry).toBeFocused();
  // Arm Chromium's file picker interception before reopening the palette.
  // Enter can otherwise reach showPicker before the listener is installed.
  const choosing = page.waitForEvent('filechooser');
  await entry.click();
  await expect(search).toBeFocused();
  await page.keyboard.press('Enter');
  const chooser = await choosing;
  expect(chooser.isMultiple()).toBe(false);
  await chooser.setFiles(projectFile);
  await expect(page.locator('#json-name')).toHaveText(projectFile.name);

  await entry.click();
  await search.fill('shortcuts');
  await expect(options.first()).toHaveText(/快捷操作/);
  await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(palette).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(palette).not.toBeVisible();
  await expect(page.locator('#help-tab-shortcuts')).toHaveAttribute('aria-selected', 'true');

  await page.reload();
  await page.keyboard.press('Meta+k');
  await expect(options.first()).toHaveText(/快捷操作.*最近使用/);
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('en', false));
  await expect(search).toHaveAttribute('placeholder', 'Search commands…');
  await expect(options.first()).toHaveText(/Shortcuts.*Recent/);
  await search.fill('快捷操作');
  await expect(options.first()).toHaveText(/Shortcuts/);
  await search.fill('no-such-command');
  await expect(palette.getByRole('status')).toHaveText('No matching commands');
  await page.evaluate(() => window.MaweCommandPalette.register({ id: 'test.removable', title: 'Disposable test action',
    category: 'Test', run: () => { throw new Error('Removed command must not run'); } }));
  await search.fill('disposable test action');
  await expect(options.first()).toHaveText(/Disposable test action/);
  await page.evaluate(() => window.MaweCommandPalette.unregister('test.removable'));
  await page.keyboard.press('Enter');
  await expect(palette.getByRole('status')).toHaveText('No matching commands');
  await search.fill('global settings');
  await options.first().click();
  await expect(page.locator('#editor-settings-panel')).toHaveAttribute('aria-hidden', 'false');

  await page.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.id = 'blocking-dialog';
    document.body.append(dialog);
    dialog.showModal();
  });
  await page.keyboard.press('Control+k');
  await expect(palette).not.toBeVisible();
  await expect(page.locator('#blocking-dialog')).toBeVisible();
  expect(errors).toEqual([]);
});

test('narrowing long results keeps matching rows and follows current command data', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(() => {
    window.commandVersion = 1;
    MaweCommandPalette.registerProvider(() => Array.from({ length: 120 }, (_, i) => {
      const version = window.commandVersion;
      return { id: 'guest.' + i, title: '嘉宾名单', category: '测试', detail: '人物 ' + i,
        run: () => { window.executedGuest = [i, version]; } };
    }));
  });
  await page.keyboard.press('Control+k');
  const query = page.locator('#command-palette-query');
  const results = page.locator('#command-palette-results');
  await query.fill('嘉宾');
  const kept = await results.locator('[data-command-id="guest.119"]').elementHandle();
  await query.press('End');
  await expect(results.locator('[aria-selected="true"]')).toHaveAttribute('data-command-id', 'guest.119');
  await expect(results.locator('[aria-selected="true"]')).toBeInViewport();
  await page.evaluate(() => { window.commandVersion = 2; });
  await query.fill('嘉宾 119');
  await expect(results.locator('li')).toHaveCount(1);
  expect(await kept.evaluate(node => node.isConnected && node === document.querySelector('#command-palette-results li'))).toBe(true);
  await expect(query).toHaveAttribute('aria-activedescendant', 'command-palette-option-0');
  await expect(results.locator('li')).toBeInViewport();
  await query.press('Enter');
  expect(await page.evaluate(() => window.executedGuest)).toEqual([119, 2]);
});

async function chooseFromPalette(page, title) {
  await page.locator('#command-palette-open').click();
  const palette = page.locator('#command-palette');
  await palette.getByRole('combobox').fill(title);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    palette.getByRole('option', { name: new RegExp(title) }).click(),
  ]);
  return chooser;
}

function commandRecent(page, id) {
  return page.evaluate(id => window.MaweCommandPalette.list().find(row => row.command.id === id).recent >= 0, id);
}

test('color, speaker and AI context searches open the matching settings tab in either language', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  const search = page.locator('#command-palette').getByRole('combobox');
  const first = page.locator('#command-palette').getByRole('option').first();
  for (const [query, label, tab] of [
    ['颜色', '颜色与说话人', 'project-color'],
    ['说话', '颜色与说话人', 'project-color'],
    ['调色板', '调色板', 'subtitle-color'],
    ['AI 上下文', 'AI 上下文', 'project-ai'],
    ['speaker', 'Colors and speakers', 'project-color'],
    ['说话', 'Colors and speakers', 'project-color'],
    ['custom colors', 'Palette', 'subtitle-color'],
    ['glossary', 'AI context', 'project-ai'],
  ]) {
    if (query === 'speaker') await page.evaluate(() => window.MAWE_I18N.applyLanguage('en', false));
    await page.keyboard.press('Control+k');
    await expect(search).toBeFocused();
    await search.fill(query);
    await expect(first).toContainText(label);
    await search.press('Enter');
    await expect(page.locator('#editor-settings-tab-' + tab)).toHaveAttribute('aria-selected', 'true');
    const panel = page.locator('#editor-settings-page-' + tab);
    await expect(panel).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
  }
});

async function runCommand(page, query, label) {
  await page.keyboard.press('Control+k');
  const root = page.locator('#command-palette');
  const search = root.getByRole('combobox');
  await expect(search).toBeFocused();
  await search.fill(query);
  await expect(root.getByRole('option').first()).toContainText(label);
  await search.press('Enter');
  await expect(root).toBeHidden();
}

async function loadPaletteCues(page) {
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await disableOnboarding(page);
  await page.goto(server.url);
  const chooser = await chooseFromPalette(page, '导入字幕');
  await chooser.setFiles({ name: 'commands.srt', mimeType: 'text/plain',
    buffer: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nFirst\n\n2\n00:00:02,500 --> 00:00:03,500\nSecond\n') });
  await expect(page.locator('.cue[data-idx]')).toHaveCount(2);
}

test('cue commands show prerequisites, open plain text, split, merge and undo from the keyboard', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.shortcuts.v1', JSON.stringify({ merge: ['Mod+Shift+u'] })));
  await loadPaletteCues(page);
  const cues = page.locator('.cue[data-idx]');
  const search = page.locator('#command-palette-query');
  const first = page.locator('#command-palette-results li').first();
  await page.keyboard.press('Control+k');
  await search.fill('合并字幕');
  await expect(first).toHaveAttribute('aria-disabled', 'true');
  await expect(first).toContainText('连续');
  await search.press('Enter');
  await expect(search).toBeFocused();
  await search.fill('纯文本编辑');
  await search.press('Enter');
  await expect(page.locator('#timed-text-edit-modal')).toBeVisible();
  await page.locator('#timed-text-edit-close').click();
  await cues.first().click();
  await runCommand(page, '拆分字幕', '拆分字幕');
  await expect(page.locator('#multi-subtitle-split-modal')).toBeVisible();
  await page.locator('#multi-subtitle-split-cancel').click();
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Control+k');
  await expect(first).toHaveAttribute('data-command-id', 'edit.merge');
  await expect(page.locator('[data-command-id="edit.merge"] kbd')).toContainText('Ctrl+Shift+U');
  await page.locator('#command-palette').screenshot({ path: info.outputPath('selected.png') });
  await search.fill('合并字幕');
  await expect(first).toHaveAttribute('data-command-id', 'edit.merge');
  await search.press('Enter');
  await expect(cues).toHaveCount(1);
  await expect(cues).toContainText('Second');
  await runCommand(page, '撤销', '撤销');
  await expect(cues).toHaveCount(2);
  await cues.first().click();
  await runCommand(page, '合并下一条', '合并后一条字幕');
  await expect(cues).toHaveCount(1);
});

test('cue commands assign a named speaker independently of color marks and support undo', async ({ page }, info) => {
  await loadPaletteCues(page);
  await runCommand(page, '说话人颜色', '管理说话人');
  await expect(page.locator('#speaker-new-name')).toBeFocused();
  await page.locator('#speaker-new-name').fill('主持人');
  await page.locator('#speaker-new-name').press('Enter');
  await expect(page.locator('#speaker-palette-extended')).not.toBeChecked();
  await page.locator('#speaker-palette-extended').check();
  await page.locator('[data-speaker-shortcut="2"]').selectOption({ index: 1 });
  const color = page.locator('[data-speaker-field="hex"]');
  await color.fill('#13579b');
  await color.press('Tab');
  await expect(page.locator('[data-speaker-shortcut="2"]').locator('..').locator('i'))
    .toHaveCSS('background-color', 'rgb(19, 87, 155)');
  await page.locator('#project-settings-close').click();
  await runCommand(page, '全选', '选中所有字幕');
  await runCommand(page, '紫红色', '标记颜色');
  const snapshot = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(cue =>
    [cue.color_group_id, cue.speaker ?? null]));
  const before = await snapshot();
  expect(before.every(([group]) => !!group)).toBe(true);
  await page.keyboard.press('Control+k');
  await page.locator('#command-palette-query').fill('主持人');
  await expect(page.locator('#command-palette-results li').first()).toContainText('分配说话人');
  await page.locator('#command-palette').screenshot({ path: info.outputPath('speaker-search.png') });
  await page.keyboard.press('Enter');
  expect(await snapshot()).toEqual(before.map(([group]) => [group, 'spk-001']));
  await runCommand(page, '撤销', '撤销');
  expect(await snapshot()).toEqual(before);
  await runCommand(page, '收起为 5 色', '收起为 5 色');
  expect(await page.evaluate(() => MaweBoot.DATA.palette_size)).toBe(5);
  await runCommand(page, '按颜色筛选 紫红', '按颜色筛选');
  await expect(page.locator('#color-filter-btn')).toHaveClass(/filter-active/);
  await runCommand(page, '清除颜色过滤', '清除颜色过滤');
  await runCommand(page, '切换到说话人分配', '切换到说话人分配');
  await runCommand(page, '主持人', '分配说话人');
  await runCommand(page, '清除说话人', '清除说话人');
  expect(await snapshot()).toEqual(before);
});

test('palette requires media to audition, plays the selected interval and adds at the playhead', async ({ page }) => {
  await loadPaletteCues(page);
  const cues = page.locator('.cue[data-idx]');
  await cues.first().click();
  await page.keyboard.press('Control+k');
  await page.locator('#command-palette-query').fill('试听');
  const preview = page.locator('[data-command-id="edit.preview"]');
  await expect(preview).toHaveAttribute('aria-disabled', 'true');
  await expect(preview).toContainText('请先导入媒体');
  await page.keyboard.press('Escape');
  const audio = join(directory, 'palette-preview.wav');
  generateWav(audio, 5);
  const chooser = await chooseFromPalette(page, '导入媒体');
  await chooser.setFiles(audio);
  await expect(page.locator('#media-name')).toHaveText('palette-preview.wav');
  await cues.first().click();
  await runCommand(page, '试听', '跳转并播放选中字幕');
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBeGreaterThan(1);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').paused)).toBe(true);
  await runCommand(page, '跳到开头', '跳到开头');
  await runCommand(page, '创建字幕', '在播放头创建主字幕');
  await expect(cues).toHaveCount(3);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start)).toBe(0);
});

test('palette edits and deletes only the selected cue, with undo', async ({ page }) => {
  await loadPaletteCues(page);
  const cues = page.locator('.cue[data-idx]');
  await cues.first().click();
  await runCommand(page, '编辑字幕', '激活字幕编辑区');
  await expect(page.locator('#cue-panel-text')).toBeFocused();
  await runCommand(page, '删除选中字幕', '删除选中字幕');
  await expect(cues).toHaveCount(1);
  await expect(cues).toContainText('Second');
  await runCommand(page, '撤销', '撤销');
  await expect(cues).toHaveCount(2);
});

test('expanded palette keeps valid custom colors, including after invalid HEX input', async ({ page }, info) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await runCommand(page, '调色板', '调色板');
  await page.locator('#subtitle-color-palette-enabled').check();
  const hex = page.locator('#subtitle-color-palette-cyan-hex');
  await hex.fill('#123456');
  await hex.press('Tab');
  await expect(page.locator('#subtitle-color-palette-cyan')).toHaveValue('#123456');
  await hex.fill('invalid');
  await hex.press('Tab');
  await expect(hex).toHaveValue('#123456');
  await page.locator('#subtitle-color-palette-grid').screenshot({ path: info.outputPath('nine-colors.png') });
  await page.reload();
  await runCommand(page, '调色板', '调色板');
  await expect(hex).toHaveValue('#123456');
  await page.locator('#subtitle-color-palette-reset').click();
  await expect(hex).toHaveValue('#49c5c1');
});

test('palette expansion opens settings, workspaces, help and search', async ({ page }, info) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  for (const [query, label, id] of [
    ['fps', '时间与语言', 'editor-settings-page-timebase'],
    ['字号', '字幕样式', 'editor-settings-page-subtitle-style'],
    ['自动保存', '保存与备份', 'editor-settings-page-save'],
    ['改键', '快捷键设置', 'editor-settings-page-shortcuts'],
    ['批量操作', '批量操作', 'help-tab-panel-batch'],
  ]) {
    await runCommand(page, query, label);
    await expect(page.locator('#' + id)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#' + id)).toBeHidden();
  }
  await runCommand(page, 'cinema', '大荧幕布局');
  await expect(page.locator('#workspace-preset')).toHaveValue('cinema');
  await runCommand(page, 'classic', '字幕列表编辑');
  await expect(page.locator('#workspace-preset')).toHaveValue('classic');
  await runCommand(page, '搜索字幕', '过滤字幕');
  await expect(page.locator('#search')).toBeFocused();
  await page.keyboard.press('Control+k');
  await page.locator('#command-palette-query').fill('导出');
  await page.locator('#command-palette').screenshot({ path: info.outputPath('palette-export.png') });
});

test('palette expansion uses custom key bindings and opens regional settings by mouse', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.shortcuts.v1',
    JSON.stringify({ 'save-as': ['Mod+Shift+u'] })));
  await page.goto(server.url);
  await page.keyboard.press('Control+k');
  const search = page.locator('#command-palette-query');
  const first = page.locator('#command-palette').getByRole('option').first();
  await search.fill('Ctrl+Shift+U');
  await expect(first).toContainText('另存为');
  await expect(first.locator('kbd')).toHaveText(/(Ctrl|Cmd)\+Shift\+U/);
  await search.fill('字幕列表设置');
  await first.click();
  await expect(page.locator('#cue-list-settings-panel')).toBeVisible();
});

test('palette expansion respects selection, undo, redo and export cancellation', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto(server.url);
  const chooser = await chooseFromPalette(page, '导入字幕');
  await chooser.setFiles({ name: 'palette.srt', mimeType: 'text/plain',
    buffer: Buffer.from('1\n00:00:01,000 --> 00:00:02,000\nFirst\n\n2\n00:00:02,500 --> 00:00:03,500\nSecond\n') });
  await expect(page.locator('.cue').first()).toContainText('First');
  await runCommand(page, '全选', '选中所有字幕');
  const offsetAvailable = () => page.evaluate(() => window.MaweCommandPalette.list()
    .some(r => r.command.id === 'edit.offset'));
  expect(await offsetAvailable()).toBe(false);
  const audio = join(directory, 'palette-timing.wav');
  generateWav(audio, 5);
  const media = await chooseFromPalette(page, '导入媒体');
  await media.setFiles(audio);
  await expect(page.locator('#media-name')).toHaveText('palette-timing.wav');
  await runCommand(page, '全选', '选中所有字幕');
  await expect.poll(offsetAvailable).toBe(true);
  await runCommand(page, '多行波形', '多行波形');
  const rowLength = page.locator('#waveform-seconds-per-row');
  const originalLength = await rowLength.inputValue();
  await runCommand(page, '放大波形', '放大时间轴');
  expect(Number(await rowLength.inputValue())).toBeLessThan(Number(originalLength));
  await runCommand(page, '缩小波形', '缩小时间轴');
  await expect(rowLength).toHaveValue(originalLength);
  await runCommand(page, '单行波形', '单行波形');
  const zoom = page.locator('#waveform-window-label');
  const originalZoom = await zoom.textContent();
  await runCommand(page, '放大波形', '放大时间轴');
  await expect(zoom).not.toHaveText(originalZoom);
  const beforeDismiss = await page.evaluate(() => window.MaweBoot.DATA.tracks[0].segments.map(s => s.start));
  await runCommand(page, '整体平移', '调整主字幕时间');
  await page.locator('#subtitle-time-offset-ms').fill('-300');
  await page.mouse.click(4, 4);
  await expect(page.locator('#subtitle-time-offset-dialog')).toBeHidden();
  expect(await page.evaluate(() => window.MaweBoot.DATA.tracks[0].segments.map(s => s.start))).toEqual(beforeDismiss);
  await runCommand(page, '整体平移', '调整主字幕时间');
  await expect(page.locator('#subtitle-time-offset-ms')).toHaveValue('0');
  await page.locator('#subtitle-time-offset-ms').fill('-300');
  await page.locator('#subtitle-time-offset-apply').click();
  const times = () => page.evaluate(() => window.MaweBoot.DATA.tracks[0].segments.map(s => s.start));
  const shifted = await times();
  expect(shifted).toEqual([700, 2200]);
  await runCommand(page, '撤销', '撤销');
  expect(await times()).toEqual([1000, 2500]);
  await runCommand(page, '重做', '重做');
  expect(await times()).toEqual(shifted);
  await runCommand(page, '全选', '选中所有字幕');
  await runCommand(page, '取消选择', '取消选择');
  expect(await offsetAvailable()).toBe(false);
  await page.evaluate(() => {
    window.picked = [];
    window.showSaveFilePicker = async options => {
      window.picked.push(options.suggestedName);
      throw new DOMException('Cancel', 'AbortError');
    };
  });
  for (const type of ['srt', 'ass', 'txt']) {
    await runCommand(page, '导出 ' + type, type.toUpperCase());
    await expect.poll(() => page.evaluate(() => window.picked.at(-1))).toMatch(new RegExp('\\.' + type + '$'));
    expect(await commandRecent(page, 'export.' + type)).toBe(false);
  }
});

test('File picker commands are not recent while waiting or after cancellation', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  for (const [id, title] of [
    ['file.open', '打开工程'],
    ['file.import-media', '导入媒体'],
    ['file.import-subtitles', '导入字幕'],
    ['file.import-lyrics', '导入歌词'],
  ]) {
    const chooser = await chooseFromPalette(page, title);
    const recentWhileWaiting = await commandRecent(page, id);
    // Playwright intercepts the native chooser; deliver the browser's cancel event.
    await chooser.element().dispatchEvent('cancel', { bubbles: true });
    expect(await commandRecent(page, id), id).toBe(false);
    expect(recentWhileWaiting, id).toBe(false);
  }
  const chooser = await chooseFromPalette(page, '打开工程');
  await chooser.setFiles(projectFile);
  await expect(page.locator('#json-name')).toHaveText(projectFile.name);
  await expect.poll(() => commandRecent(page, 'file.open')).toBe(true);
});

test('New Project is recent only after creating a project, not after cancelling', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(() => {
    window.newProjectPickerCalls = 0;
    window.showSaveFilePicker = async () => {
      window.newProjectPickerCalls++;
      throw new DOMException('Save picker cancelled', 'AbortError');
    };
  });
  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const newProject = palette.getByRole('option', { name: /新建工程/ });
  await entry.click();
  await newProject.click();
  await expect(palette).not.toBeVisible();
  expect(await page.evaluate(() => window.newProjectPickerCalls)).toBe(1);
  expect(await commandRecent(page, 'file.new')).toBe(false);

  await page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      name: 'palette-new.mosp',
      createWritable: async () => ({ write: async () => {}, close: async () => {} }),
    });
  });
  await entry.click();
  await newProject.click();
  await expect(page.locator('#json-name')).toHaveText('palette-new.mosp');
  await expect.poll(() => commandRecent(page, 'file.new')).toBe(true);
});

test('WebView New Project is recent only after creating a project, not after cancelling', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(new URL('?maw-webview=1', server.url).href);
  await page.locator('#open-project-file').setInputFiles({
    ...projectFile,
    buffer: Buffer.from(JSON.stringify(createUtilsModule().makeProject([
      { id: 'cue', start: 0, end: 1000, text: 'Original subtitle' },
    ]))),
  });
  await expect(page.locator('#json-name')).toHaveText(projectFile.name);
  const cue = page.locator('.cue[data-idx="0"]');
  await cue.click();
  await page.locator('#cue-panel-text').fill('Unsaved subtitle edit');
  await expect(cue).toContainText('Unsaved subtitle edit');
  await page.evaluate(() => {
    window.newProjectPickerCalls = 0;
    window.showSaveFilePicker = async () => {
      window.newProjectPickerCalls++;
      throw new DOMException('Save picker cancelled', 'AbortError');
    };
  });
  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const newProject = palette.getByRole('option', { name: /新建工程/ });
  const confirmations = [];
  page.once('dialog', dialog => {
    confirmations.push(dialog.type());
    return dialog.dismiss();
  });
  await entry.click();
  await newProject.click();
  await expect(palette).not.toBeVisible();
  await expect(page.locator('#json-name')).toHaveText(projectFile.name);
  await expect(cue).toContainText('Unsaved subtitle edit');
  expect(await commandRecent(page, 'file.new')).toBe(false);

  page.once('dialog', dialog => {
    confirmations.push(dialog.type());
    return dialog.accept();
  });
  await entry.click();
  await newProject.click();
  await expect(page.locator('#json-name')).toHaveText('untitled.mosp');
  await expect(cue).toHaveCount(0);
  expect(confirmations).toEqual(['confirm', 'confirm']);
  expect(await page.evaluate(() => window.newProjectPickerCalls)).toBe(0);
  await expect.poll(() => commandRecent(page, 'file.new')).toBe(true);
});

test('Failed Open Project and subsequent toolbar open do not record a command recent', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  const chooser = await chooseFromPalette(page, '打开工程');
  await chooser.setFiles({ ...projectFile, buffer: Buffer.from('invalid JSON') });
  await expect(page.locator('.hint-warning').filter({ hasText: '打开了错误的文件' })).toBeVisible();
  expect(await commandRecent(page, 'file.open')).toBe(false);

  const [toolbarChooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#open-project').click()]);
  await toolbarChooser.setFiles({ ...projectFile, name: 'toolbar-open.mosp' });
  await expect(page.locator('#json-name')).toHaveText('toolbar-open.mosp');
  expect(await commandRecent(page, 'file.open')).toBe(false);
});

test('A refused showPicker lets Open Project retry from the toolbar and palette', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(() => {
    const input = document.getElementById('open-project-file');
    const click = input.click.bind(input);
    const showPicker = input.showPicker.bind(input);
    window.projectPickerCalls = { showPicker: 0, click: 0 };
    input.click = () => {
      window.projectPickerCalls.click++;
      click();
    };
    input.showPicker = () => {
      if (++window.projectPickerCalls.showPicker === 1) throw new DOMException('Picker refused', 'NotAllowedError');
      showPicker();
    };
  });

  await page.locator('#command-palette-open').click();
  await page.locator('#command-palette').getByRole('option', { name: /打开工程/ }).click();
  await expect(page.locator('.hint-warning').filter({ hasText: '无法执行命令' })).toBeVisible();
  expect(await commandRecent(page, 'file.open')).toBe(false);
  expect(await page.evaluate(() => window.projectPickerCalls)).toEqual({ showPicker: 1, click: 0 });

  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#open-project').click()]);
  await chooser.setFiles({ ...projectFile, name: 'toolbar-retry.mosp' });
  await expect(page.locator('#json-name')).toHaveText('toolbar-retry.mosp');
  expect(await commandRecent(page, 'file.open')).toBe(false);
  expect(await page.evaluate(() => window.projectPickerCalls)).toEqual({ showPicker: 1, click: 1 });

  const retry = await chooseFromPalette(page, '打开工程');
  await retry.setFiles(projectFile);
  await expect(page.locator('#json-name')).toHaveText(projectFile.name);
  await expect.poll(() => commandRecent(page, 'file.open')).toBe(true);
});

test('Open Project can retry directly from the palette after a silent legacy click', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(() => {
    const input = document.getElementById('open-project-file');
    const click = input.click.bind(input);
    window.legacyOpenCalls = 0;
    input.showPicker = undefined;
    input.click = () => { if (++window.legacyOpenCalls > 1) click(); };
  });
  const entry = page.locator('#command-palette-open');
  const openProject = page.locator('#command-palette').getByRole('option', { name: /打开工程/ });
  await entry.click();
  await openProject.click();
  expect(await commandRecent(page, 'file.open')).toBe(false);
  await entry.click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 4_000 }), openProject.click()]);
  expect(await page.evaluate(() => window.legacyOpenCalls)).toBe(2);
  await chooser.setFiles(projectFile);
  await expect(page.locator('#json-name')).toHaveText(projectFile.name);
  await expect.poll(() => commandRecent(page, 'file.open')).toBe(true);
});

test('Selecting associated media does not complete a stale palette import', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(() => {
    const input = document.getElementById('load-media-file');
    const click = input.click.bind(input);
    window.legacyMediaCalls = 0;
    input.showPicker = undefined;
    input.click = () => { if (++window.legacyMediaCalls > 1) click(); };
  });
  await page.locator('#command-palette-open').click();
  await page.locator('#command-palette').getByRole('option', { name: /导入媒体/ }).click();
  expect(await commandRecent(page, 'file.import-media')).toBe(false);

  const { makeProject } = createUtilsModule();
  const project = makeProject([{ start: 0, end: 1000, text: 'Associated cue' }], {
    projectFields: { media: 'associated.wav', speakers: [] },
  });
  const open = await chooseFromPalette(page, '打开工程');
  await open.setFiles({ ...projectFile, buffer: Buffer.from(JSON.stringify(project)) });
  await expect(page.locator('#project-media-modal')).toHaveClass(/show/);
  // Neither a new checkpoint nor an implicit write is needed for the associated file.
  await page.evaluate(() => {
    window.associatedSaveCalls = 0;
    window.showSaveFilePicker = async () => {
      window.associatedSaveCalls++;
      throw new DOMException('Unexpected save picker', 'AbortError');
    };
  });
  const audio = join(directory, 'associated.wav');
  generateWav(audio, 2);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('#project-media-select').click(),
  ]);
  expect(await page.evaluate(() => window.MaweProjectMediaInputs.pendingProjectMediaSelection)).toEqual({ projectReady: true });
  await chooser.setFiles(audio);
  await expect(page.locator('#media-name')).toHaveText('associated.wav');
  await expect(page.locator('.cue').first()).toContainText('Associated cue');
  expect(await page.evaluate(() => window.associatedSaveCalls)).toBe(0);
  expect(await commandRecent(page, 'file.import-media')).toBe(false);
});

test('Palette checks transient activation after confirming project replacement', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(() => {
    window.confirmedReplacement = false;
    window.showPickerCalls = 0;
    // v2 uses the saved project checkpoint, not the legacy dirty flag.
    window.MaweState.establishProjectCheckpoint({ repaired: true });
    window.confirm = () => {
      window.confirmedReplacement = true;
      Object.defineProperty(navigator, 'userActivation', { value: { isActive: false } });
      return true;
    };
    document.getElementById('open-project-file').showPicker = () => { window.showPickerCalls++; };
  });
  expect(await page.evaluate(() => window.MaweServerSave.hasUnsavedProjectChanges())).toBe(true);
  await page.locator('#command-palette-open').click();
  await page.locator('#command-palette').getByRole('option', { name: /打开工程/ }).click();
  expect(await page.evaluate(() => [window.confirmedReplacement, window.showPickerCalls])).toEqual([true, 0]);
  expect(await commandRecent(page, 'file.open')).toBe(false);
});

test('Media and lyrics can be imported from the palette after cancelling their pickers', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto(server.url);
  const audio = join(directory, 'palette-audio.wav');
  generateWav(audio, 2);
  const mediaChooser = await chooseFromPalette(page, '导入媒体');
  await mediaChooser.element().dispatchEvent('cancel', { bubbles: true });
  const mediaRetry = await chooseFromPalette(page, '导入媒体');
  await mediaRetry.setFiles(audio);
  await expect(page.locator('#media-name')).toHaveText('palette-audio.wav');
  await expect.poll(() => commandRecent(page, 'file.import-media')).toBe(true);

  // Exercise click() when neither showPicker nor the activation API is available.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'userActivation', { value: undefined });
    document.getElementById('load-lrc-file').showPicker = undefined;
    window.confirm = () => true;
  });
  const lyricsChooser = await chooseFromPalette(page, '导入歌词');
  await lyricsChooser.element().dispatchEvent('cancel', { bubbles: true });
  const lyricsRetry = await chooseFromPalette(page, '导入歌词');
  await lyricsRetry.setFiles({
    name: 'palette.lrc', mimeType: 'text/plain', buffer: Buffer.from('[00:00.10]Palette lyric\n[00:01.00]Second line\n'),
  });
  await expect(page.locator('.cue').first()).toContainText('Palette lyric');
  await expect.poll(() => commandRecent(page, 'file.import-lyrics')).toBe(true);
});

for (const [id, title, rejectedName, validName, text] of [
  ['file.import-subtitles', '导入字幕', 'palette.ass', 'palette.srt', '1\n00:00:00,000 --> 00:00:01,000\nPalette cue\n'],
  ['file.import-lyrics', '导入歌词', 'palette.SSA', 'palette.lrc', '[00:00.10]Palette cue\n'],
]) {
  test(`Unsupported format does not add a palette recent for ${id}`, async ({ page }) => {
    await disableOnboarding(page);
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    await page.goto(server.url);
    const rejected = await chooseFromPalette(page, title);
    await rejected.setFiles({ name: rejectedName, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await expect(page.getByText('编辑器不支持导入 ASS/SSA 字幕。可在 Launcher 的「烧录字幕」中使用。', { exact: true })).toBeVisible();
    expect(await commandRecent(page, id)).toBe(false);
    await expect(page.locator('#cues-container > .cue')).toHaveCount(0);

    const accepted = await chooseFromPalette(page, title);
    await accepted.setFiles({ name: validName, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await expect(page.locator('#cues-container > .cue')).toContainText('Palette cue');
    await expect.poll(() => commandRecent(page, id)).toBe(true);
  });
}

test('Subtitle import becomes recent after applying the selected file', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto(server.url);
  await page.evaluate(() => {
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = async function () {
      if (this.name === 'palette.srt') await new Promise(resolve => { window.releasePaletteRead = resolve; });
      return read.call(this);
    };
  });
  const chooser = await chooseFromPalette(page, '导入字幕');
  await chooser.setFiles({
    name: 'palette.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:00,000 --> 00:00:01,000\nPalette subtitle\n'),
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.releasePaletteRead))).toBe(true);
  expect(await commandRecent(page, 'file.import-subtitles')).toBe(false);
  expect(await page.evaluate(() => window.MaweCommandPalette.list()
    .find(row => row.command.id === 'file.import-subtitles').command.run() === false)).toBe(true);
  await page.evaluate(() => window.releasePaletteRead());
  await expect(page.locator('.cue').first()).toContainText('Palette subtitle');
  await expect.poll(() => commandRecent(page, 'file.import-subtitles')).toBe(true);
});

test('Save As is recent only after a successful write, not after cancelling', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(() => {
    window.savePickerCalls = 0;
    window.showSaveFilePicker = async () => {
      window.savePickerCalls++;
      throw new DOMException('Save picker cancelled', 'AbortError');
    };
  });

  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const saveAs = palette.getByRole('option', { name: /另存为/ });
  const recentSaveAs = saveAs.getByText('最近使用', { exact: true });
  const runSaveAs = async () => {
    await entry.click();
    await palette.getByRole('combobox').fill('另存为');
    await saveAs.click();
    await expect(palette).not.toBeVisible();
  };

  await runSaveAs();
  expect(await page.evaluate(() => window.savePickerCalls)).toBe(1);
  await entry.click();
  await expect(saveAs).toBeVisible();
  await expect(recentSaveAs).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.evaluate(() => {
    window.showSaveFilePicker = async () => ({
      name: 'palette-save.mosp',
      createWritable: async () => ({
        write: async blob => { window.paletteSavedProject = JSON.parse(await blob.text()); },
        close: async () => {},
      }),
    });
  });
  await runSaveAs();
  await expect(page.locator('#json-name')).toHaveText('palette-save.mosp');
  expect(await page.evaluate(() => window.paletteSavedProject)).toBeTruthy();
  await entry.click();
  await expect(recentSaveAs).toBeVisible();
});

test('WebView Save As is recent only after a successful write, not after cancelling', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(new URL('?maw-webview=1', server.url).href);
  await page.evaluate(() => {
    MaweBoot.SERVER_CONFIG.canSave = true;
    window.saveAsPrompts = 0;
    window.prompt = () => {
      window.saveAsPrompts++;
      return null;
    };
  });

  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const saveAs = palette.getByRole('option', { name: /另存为/ });
  const recentSaveAs = saveAs.getByText('最近使用', { exact: true });
  const runSaveAs = async () => {
    await entry.click();
    await palette.getByRole('combobox').fill('另存为');
    await saveAs.click();
    await expect(palette).not.toBeVisible();
  };

  await runSaveAs();
  expect(await page.evaluate(() => window.saveAsPrompts)).toBe(1);
  await entry.click();
  await expect(saveAs).toBeVisible();
  await expect(recentSaveAs).toHaveCount(0);
  await page.keyboard.press('Escape');

  let savedProject;
  await mockBoundProjectWrite(page, ({ project }) => { savedProject = project; });
  await page.evaluate(() => { window.prompt = () => 'palette-save.mosp'; });
  await runSaveAs();
  await expect(page.locator('#json-name')).toHaveText('palette-save.mosp');
  expect(savedProject).toBeTruthy();
  await entry.click();
  await expect(recentSaveAs).toBeVisible();
});

test('Save As is recent after an unbound project copy download', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto(server.url);

  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const saveAs = palette.getByRole('option', { name: /另存为/ });
  await entry.click();
  await palette.getByRole('combobox').fill('另存为');
  const [download] = await Promise.all([page.waitForEvent('download'), saveAs.click()]);
  expect(download.suggestedFilename()).toMatch(/\.mosp$/);
  expect(await download.failure()).toBeNull();

  await entry.click();
  await expect(saveAs.getByText('最近使用', { exact: true })).toBeVisible();
});

test('Export project records recent only after a download, and button shares export behavior', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(() => {
    window.exportPickerCalls = 0;
    window.showSaveFilePicker = async options => {
      window.exportPickerCalls++;
      window.exportPickerOptions = options;
      throw new DOMException('Save picker cancelled', 'AbortError');
    };
  });

  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const exportProject = palette.getByRole('option', { name: /导出工程/ });
  const recent = exportProject.getByText('最近使用', { exact: true });
  const runExport = async () => {
    await entry.click();
    await palette.getByRole('combobox').fill('导出工程');
    await exportProject.click();
    await expect(palette).not.toBeVisible();
  };

  await runExport();
  await expect.poll(() => page.evaluate(() => window.exportPickerCalls)).toBe(1);
  await entry.click();
  await expect(recent).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.evaluate(() => {
    window.exportedProjects = [];
    window.showSaveFilePicker = async options => {
      window.exportPickerOptions = options;
      return { createWritable: async () => ({
        write: async blob => window.exportedProjects.push(JSON.parse(await blob.text())),
        close: async () => {},
      }) };
    };
  });
  await runExport();
  await expect.poll(() => page.evaluate(() => window.exportedProjects.length)).toBe(1);
  await entry.click();
  await expect(recent).toBeVisible();
  await page.keyboard.press('Escape');

  await page.locator('#download-json').dispatchEvent('click');
  await expect.poll(() => page.evaluate(() => window.exportedProjects.length)).toBe(2);
  const result = await page.evaluate(() => ({ projects: window.exportedProjects, options: window.exportPickerOptions }));
  expect(result.projects[1]).toEqual(result.projects[0]);
  expect(result.options.suggestedName).toMatch(/\.mosp$/);
});

test('WebView Export project records recent only after a download, and button shares export behavior', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(new URL('?maw-webview=1', server.url).href);
  await page.evaluate(() => {
    const create = URL.createObjectURL;
    window.restoreProjectDownload = () => { URL.createObjectURL = create; };
    URL.createObjectURL = blob => {
      if (blob.type.startsWith('application/json')) throw new Error('Download unavailable');
      return create(blob);
    };
  });

  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const exportProject = palette.getByRole('option', { name: /导出工程/ });
  const recent = exportProject.getByText('最近使用', { exact: true });
  const runExport = async () => {
    await entry.click();
    await palette.getByRole('combobox').fill('导出工程');
    await exportProject.click();
    await expect(palette).not.toBeVisible();
  };

  await runExport();
  await expect(page.locator('#hint-stack')).toContainText('Download unavailable');
  await entry.click();
  await expect(recent).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.evaluate(() => window.restoreProjectDownload());
  const [download] = await Promise.all([page.waitForEvent('download'), runExport()]);
  const exported = JSON.parse(readFileSync(await download.path(), 'utf8'));
  await entry.click();
  await expect(recent).toBeVisible();
  await page.keyboard.press('Escape');

  expect(await downloadProjectCopy(page)).toEqual(exported);
});


test('Export project records recent after a fallback download', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
  await page.goto(server.url);

  const entry = page.locator('#command-palette-open');
  const palette = page.locator('#command-palette');
  const exportProject = palette.getByRole('option', { name: /导出工程/ });
  await entry.click();
  await palette.getByRole('combobox').fill('导出工程');
  const [download] = await Promise.all([page.waitForEvent('download'), exportProject.click()]);
  expect(download.suggestedFilename()).toMatch(/\.mosp$/);
  expect(await download.failure()).toBeNull();
  await entry.click();
  await expect(exportProject.getByText('最近使用', { exact: true })).toBeVisible();
});

test('Ctrl+K synchronously tracks blocking dialogs without repeatedly scanning the cue list', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await expect(page.locator('#editor-loading')).toBeHidden();
  const result = await page.evaluate(() => {
    const palette = document.getElementById('command-palette');
    const input = document.getElementById('command-palette-query');
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    const dialog = document.createElement('dialog');
    const opened = [];
    const scans = [];
    const query = document.querySelector;
    // Count synchronous work rather than timing a heavily loaded CI browser.
    document.querySelector = function (selector) {
      if (/dialog\[open\]|\.modal-mask\.show/.test(selector)) scans.push(selector);
      return query.call(this, selector);
    };
    function press() {
      for (const key of ['Control', 'k']) document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
        key, code: key === 'k' ? 'KeyK' : 'ControlLeft', ctrlKey: true, bubbles: true, cancelable: true,
      }));
      opened.push(palette.open && document.activeElement === input);
      if (palette.open) MaweCommandPalette.close();
    }
    try {
      press();
      document.body.append(mask);
      mask.classList.add('show');
      press();
      mask.classList.remove('show');
      press();
      document.body.append(dialog);
      dialog.showModal();
      press();
      dialog.close();
      press();
      return { scans, opened };
    } finally {
      document.querySelector = query;
      dialog.remove();
      mask.remove();
    }
  });
  expect(result.opened).toEqual([true, false, true, false, true]);
  expect(result.scans).toEqual([]);
});
