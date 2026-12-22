// 颜色过滤下拉与「拆分时移除的标点符号」设置回归：
// - 工程存在彩色字幕时显示 🎨；点击行=只显示该颜色；勾选 checkbox=多选；清除=全部显示。
// - 拆分移除符号：前 5 个高频 chip + 「其他符号」自由文本框（空格分隔），
//   变更实时驱动共享工具层的拆分边缘修剪并持久化。
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import {
  cleanupTempDir,
  DURATION_MS,
  findFreePort,
  generateProjectJson,
  generateWav,
  disableOnboarding,
  startServer,
  makeTempDir, closeSettingsPanels, openSettingsPage } from './helpers.mjs';

let tempDir;
let server;

const FIRST_SEGMENT_END_MS = 58000;

// Color edits may autosave, so each case starts with its own uncolored project.
test.beforeEach(async ({ page }) => {
  tempDir = makeTempDir('colorfilter');
  const mediaPath = join(tempDir, 'synthetic.wav');
  generateWav(mediaPath, DURATION_MS / 1000);
  const projectPath = generateProjectJson(join(tempDir, 'project.json'));
  server = await startServer(projectPath, mediaPath, await findFreePort());
  await disableOnboarding(page);
});

test.afterEach(async () => {
  await server?.stop();
  server = undefined;
  cleanupTempDir(tempDir);
});

async function waitEditorReady(page) {
  await page.goto(server.url);
  await page.waitForFunction(() => document.querySelectorAll('.cue').length > 0);
}

async function paintFirstSegmentRed(page) {
  await page.evaluate((segmentEndMs) => {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, [0], 'color',
      { name: 'red', value: '#e74c3c' });
    MaweCuePanel.renderAll({ waveform: 'none' });
  }, FIRST_SEGMENT_END_MS);
}

test('recoloring part of an existing color group keeps the remaining head valid', async ({ page }) => {
  await waitEditorReady(page);

  const state = await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(
      0,
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
      {
        id: 'red-existing', start: 0, end: 1000, text: 'existing red', items: [],
      },
      {
        id: 'purple-head', start: 1000, end: 2000, text: 'purple head', items: [],
      },
      {
        id: 'purple-tail', start: 2000, end: 3000, text: 'purple tail', items: [],
      },
    );
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, main.segments, [0], 'color', { name: 'red', value: '#f07f6f' });
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, main.segments, [1, 2], 'color', { name: 'purple', value: '#bf89e6' });
    MaweStickerPicker.assignColor([0, 1], 'red');
    return AsrEditorUtils.materializeTrackSegments(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id).map((segment) => ({
      text: segment.text,
      colorName: segment.color?.name || null,
      colorRef: segment.color_ref
        ? { name: segment.color_ref.name, headIdx: segment.color_ref.headIdx }
        : null,
    }));
  });

  expect(state).toEqual([
    { text: 'existing red', colorName: 'red', colorRef: null },
    { text: 'purple head', colorName: null, colorRef: { name: 'red', headIdx: 0 } },
    { text: 'purple tail', colorName: 'purple', colorRef: null },
  ]);
});

test('detaches a cue from a color group while keeping its color and limiting the menu', async ({ page }) => {
  await waitEditorReady(page);

  const setColorGroup = async () => page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(
      0,
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
      { id: 'yellow-1', start: 0, end: 1000, text: '黄色1', items: [] },
      { id: 'yellow-2', start: 1000, end: 2000, text: '黄色2', items: [] },
      { id: 'yellow-3', start: 2000, end: 3000, text: '黄色3', items: [] },
    );
    MaweStickerPicker.assignColor([0, 1, 2], 'yellow');
    return AsrEditorUtils.materializeTrackSegments(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id).map(({ color, color_ref }) => ({
      color: color ? { ...color } : null,
      color_ref: color_ref ? { ...color_ref } : null,
    }));
  });
  const detachItem = page.locator('#ctxmenu .item > span')
    .filter({ hasText: /^移出颜色组$/u }).locator('..');

  // 中间 cue 脱离：前半组保留原 head，后半组提升为新 head。
  await setColorGroup();
  await page.locator('.cue[data-idx="1"]').click({ button: 'right' });
  await expect(detachItem).toBeVisible();
  await detachItem.click();
  expect(await page.evaluate(() => AsrEditorUtils.materializeTrackSegments(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id).map(({ color, color_ref }) => ({
    color: color ? { name: color.name, start: color.start, end: color.end } : null,
    color_ref: color_ref ? { ...color_ref } : null,
  })))).toEqual([
    { color: { name: 'yellow', start: 0, end: 1000 }, color_ref: null },
    { color: { name: 'yellow', start: 1000, end: 2000 }, color_ref: null },
    { color: { name: 'yellow', start: 2000, end: 3000 }, color_ref: null },
  ]);
  await page.locator('.cue[data-idx="1"]').click({ button: 'right' });
  await expect(detachItem).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await page.evaluate(() => AsrEditorUtils.materializeTrackSegments(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id).map(({ color, color_ref }) => ({
    color: color ? { name: color.name, start: color.start, end: color.end } : null,
    color_ref: color_ref ? { ...color_ref } : null,
  })))).toEqual([
    { color: { name: 'yellow', start: 0, end: 3000 }, color_ref: null },
    { color: null, color_ref: { name: 'yellow', headIdx: 0 } },
    { color: null, color_ref: { name: 'yellow', headIdx: 0 } },
  ]);

  // 组头脱离：组头本身变为独立颜色，剩余成员整体提升新 head。
  await setColorGroup();
  const originalGroupId = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].color_group_id);
  await page.locator('.cue[data-idx="0"]').click({ button: 'right' });
  await expect(detachItem).toBeVisible();
  await detachItem.click();
  expect(await page.evaluate(() => AsrEditorUtils.materializeTrackSegments(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id).map(({ color, color_ref }) => ({
    color: color ? { name: color.name, start: color.start, end: color.end } : null,
    color_ref: color_ref ? { ...color_ref } : null,
  })))).toEqual([
    { color: { name: 'yellow', start: 0, end: 1000 }, color_ref: null },
    { color: { name: 'yellow', start: 1000, end: 3000 }, color_ref: null },
    { color: null, color_ref: { name: 'yellow', headIdx: 1 } },
  ]);
  expect(await page.evaluate(() => MaweBoot.DATA.subtitle_groups.color.map(group => group.id))).not.toContain(originalGroupId);
  await page.locator('.cue[data-idx="0"]').click({ button: 'right' });
  await expect(detachItem).toHaveCount(0);
});

test('color filter button appears only for projects with colored subtitles', async ({ page }) => {
  await waitEditorReady(page);
  await expect(page.locator('#color-filter-btn')).toBeHidden();
  await paintFirstSegmentRed(page);
  await expect(page.locator('#color-filter-btn')).toBeVisible();
});

test('colored subtitle indexes remain readable against tinted rows', async ({ page }) => {
  await waitEditorReady(page);
  await paintFirstSegmentRed(page);

  const index = page.locator('.cue[data-idx="0"] .index');
  const { color, secondary, contrast } = await index.evaluate((element) => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = canvas.height = 1;
    const row = element.closest('.cue');
    const ancestors = [];
    for (let node = row; node; node = node.parentElement) ancestors.unshift(node);
    for (const node of ancestors) {
      ctx.fillStyle = getComputedStyle(node).backgroundColor;
      ctx.fillRect(0, 0, 1, 1);
    }
    const background = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const color = getComputedStyle(element).color;
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    const foreground = [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    const luminance = (rgb) => rgb.map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, channel, i) => sum + channel * [0.2126, 0.7152, 0.0722][i], 0);
    const levels = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
    const probe = document.createElement('span');
    probe.style.color = 'var(--text-secondary)';
    element.appendChild(probe);
    const secondary = getComputedStyle(probe).color;
    probe.remove();
    return { color, secondary, contrast: (levels[0] + 0.05) / (levels[1] + 0.05) };
  });
  expect(color).toBe(secondary);
  expect(contrast).toBeGreaterThanOrEqual(4.5);
});

test('clicking a row shows only that color; checkboxes multi-select; clear restores all', async ({ page }) => {
  await waitEditorReady(page);
  await paintFirstSegmentRed(page);
  const total = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length);

  await page.locator('#color-filter-btn').click();
  const rows = page.locator('#color-filter-menu .color-filter-item');
  await expect(rows).toHaveCount(2); // 默认 + 红

  // 点击“红”这一行（非 checkbox 区域）= 只显示该颜色。
  await rows.nth(1).locator('.color-name').click();
  let visibleCount = await page.locator('#visible-count').textContent();
  expect(Number(visibleCount)).toBe(1);
  await expect(page.locator('.cue:not(.hidden)')).toHaveCount(1);

  // 勾选“默认”= 多选：红色行保持勾选，无颜色的字幕重新出现。
  await rows.first().locator('input[type="checkbox"]').check();
  visibleCount = await page.locator('#visible-count').textContent();
  expect(Number(visibleCount)).toBe(total);
  await expect(rows.nth(1).locator('input[type="checkbox"]')).toBeChecked();

  // 取消“红”后只剩默认字幕。
  await rows.nth(1).locator('input[type="checkbox"]').uncheck();
  visibleCount = await page.locator('#visible-count').textContent();
  expect(Number(visibleCount)).toBe(total - 1);

  // 清除按钮恢复完整列表。
  const clearButton = page.locator('#color-filter-menu .color-filter-clear');
  await expect(clearButton).toBeVisible();
  await clearButton.click();
  await expect(clearButton).toBeHidden();
  visibleCount = await page.locator('#visible-count').textContent();
  expect(Number(visibleCount)).toBe(total);
  await expect(page.locator('#color-filter-btn')).not.toHaveClass(/filter-active/);
});

test('assigning a color keeps the subtitle list at its current scroll position', async ({ page }) => {
  await waitEditorReady(page);
  await page.evaluate(() => {
    const segments = Array.from({ length: 40 }, (_, index) => ({
      id: `filter-cue-${index + 1}`, start: index * 5000,
      end: index * 5000 + 3000,
      text: `Cue ${index + 1}`,
      items: [],
    }));
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(0, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length, ...segments);
    const clickBehavior = document.getElementById('click-behavior');
    clickBehavior.value = 'select-only';
    clickBehavior.dispatchEvent(new Event('change', { bubbles: true }));
    MaweCuePanel.renderAll({ waveform: 'none' });
  });

  const target = page.locator('.cue[data-idx="30"]');
  const list = page.locator('#cues-container');
  await target.click();
  // 普通点击使用平滑居中；等它完成后再记录稳定的视觉位置。
  await page.waitForTimeout(500);
  const before = await list.evaluate((element) => ({
    targetTop: element.querySelector('.cue[data-idx="30"]')?.getBoundingClientRect().top,
  }));
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await target.evaluate((element) => {
    element.dataset.colorUpdateSentinel = 'preserve';
  });

  await page.keyboard.press('3');

  await expect(target).toHaveAttribute('data-color-update-sentinel', 'preserve');
  await expect.poll(() => list.evaluate((element) => (
    element.querySelector('.cue[data-idx="30"]')?.getBoundingClientRect().top
  ))).toBe(before.targetTop);
  await expect(target).toHaveClass(/has-color/);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[30], 'color')?.name)).toBe('red');

  await page.keyboard.press('0');
  await expect(target).toHaveAttribute('data-color-update-sentinel', 'preserve');
  await expect.poll(() => list.evaluate((element) => (
    element.querySelector('.cue[data-idx="30"]')?.getBoundingClientRect().top
  ))).toBe(before.targetTop);
  await expect(target).not.toHaveClass(/has-color/);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[30], 'color'))).toBe(null);
});

test('assigning and clearing a sticker keeps the subtitle row in place', async ({ page }) => {
  await waitEditorReady(page);
  await page.evaluate(() => {
    const segments = Array.from({ length: 40 }, (_, index) => ({
      id: `filter-cue-${index + 1}`, start: index * 5000,
      end: index * 5000 + 3000,
      text: `Cue ${index + 1}`,
      items: [],
    }));
    MaweSettings.EDITOR_SETTINGS.cueListShowSticker = true;
    MaweSettings.EDITOR_SETTINGS.cueEditorShowSticker = true;
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, segments, [0], 'sticker', { name: 'existing', filename: 'existing.png' });
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(0, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length, ...segments);
    const clickBehavior = document.getElementById('click-behavior');
    clickBehavior.value = 'select-only';
    clickBehavior.dispatchEvent(new Event('change', { bubbles: true }));
    MaweCuePanel.renderAll({ waveform: 'none' });
  });

  const target = page.locator('.cue[data-idx="30"]');
  const list = page.locator('#cues-container');
  await target.click();
  await page.waitForTimeout(500);
  const beforeTop = await target.evaluate((element) => element.getBoundingClientRect().top);
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await target.evaluate((element) => {
    element.dataset.stickerUpdateSentinel = 'preserve';
  });

  await page.evaluate(() => {
    MaweStickerPicker.stickerTargetMode = 'single';
    MaweStickerPicker.stickerTargetIdxs = [30];
    MaweStickerPicker.assignSticker({ name: 'reaction', filename: 'reaction.png' });
  });

  await expect(target).toHaveAttribute('data-sticker-update-sentinel', 'preserve');
  await expect(target.locator('.sticker-slot .sname')).toHaveText('reaction');
  await expect.poll(() => target.evaluate((element) => element.getBoundingClientRect().top))
    .toBe(beforeTop);

  await page.evaluate(() => {
    MaweStickerPicker.stickerTargetIdxs = [30];
    MaweStickerPicker.clearStickerOnTargets();
  });
  await expect(target).toHaveAttribute('data-sticker-update-sentinel', 'preserve');
  await expect(target.locator('.sticker-slot')).toBeEmpty();
  await expect.poll(() => target.evaluate((element) => element.getBoundingClientRect().top))
    .toBe(beforeTop);
});

test('search filtering keeps the selected subtitle in the same visual position', async ({ page }) => {
  await waitEditorReady(page);
  await page.evaluate(() => {
    const segments = Array.from({ length: 40 }, (_, index) => ({
      id: `filter-cue-${index + 1}`, start: index * 5000,
      end: index * 5000 + 3000,
      text: index % 2 === 0 ? `Keep ${index + 1}` : `Other ${index + 1}`,
      items: [],
    }));
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(0, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length, ...segments);
    const clickBehavior = document.getElementById('click-behavior');
    clickBehavior.value = 'select-only';
    clickBehavior.dispatchEvent(new Event('change', { bubbles: true }));
    MaweSettings.EDITOR_SETTINGS.cueListAutoScrollOnClick = false;
    MaweCuePanel.renderAll({ waveform: 'none' });
  });

  const target = page.locator('.cue[data-idx="20"]');
  const list = page.locator('#cues-container');
  await target.click();
  await page.waitForTimeout(500);
  const beforeTop = await target.evaluate((element) => element.getBoundingClientRect().top);

  await page.evaluate(() => {
    MaweDom.searchEl.value = 'Keep';
    MaweSearch.applySearch('Keep');
  });
  await expect(page.locator('#visible-count')).toHaveText('20');
  await expect(target).not.toHaveClass(/hidden/);
  await expect.poll(() => target.evaluate((element) => element.getBoundingClientRect().top))
    .toBe(beforeTop);
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});

test('search filtering does not jump to the top when the selected subtitle is hidden', async ({ page }) => {
  await waitEditorReady(page);
  await page.evaluate(() => {
    const segments = Array.from({ length: 40 }, (_, index) => ({
      id: `filter-cue-${index + 1}`, start: index * 5000,
      end: index * 5000 + 3000,
      text: index % 2 === 0 ? `Keep ${index + 1}` : `Other ${index + 1}`,
      items: [],
    }));
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(0, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length, ...segments);
    const clickBehavior = document.getElementById('click-behavior');
    clickBehavior.value = 'select-only';
    clickBehavior.dispatchEvent(new Event('change', { bubbles: true }));
    MaweSettings.EDITOR_SETTINGS.cueListAutoScrollOnClick = false;
    MaweCuePanel.renderAll({ waveform: 'none' });
  });

  const target = page.locator('.cue[data-idx="21"]');
  const list = page.locator('#cues-container');
  await target.click();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

  await page.evaluate(() => {
    MaweDom.searchEl.value = 'Keep';
    MaweSearch.applySearch('Keep');
  });
  await expect(target).toHaveClass(/hidden/);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
});

test('split trim chips and extra input drive shared trim behavior and persist', async ({ page }) => {
  await waitEditorReady(page);
  await openSettingsPage(page, 'split-merge');
  const settingsPanel = page.locator('#split-trim-settings-panel');
  const grid = page.locator('#split-trim-symbol-grid');
  await expect(page.locator('#split-trim-settings-toggle')).toHaveCount(0);
  await expect(settingsPanel).toBeVisible();
  await expect(grid).toBeVisible();
  await expect(settingsPanel).toHaveCSS('position', 'static');
  const checked = grid.locator('input:checked');
  await expect(checked).toHaveCount(2);
  await expect(grid.locator('input[value="。"]').first()).toBeChecked();
  await expect(grid.locator('input[value="、"], input[value="！"], input[value="？"]').and(checked)).toHaveCount(0);
  const reset = page.locator('#split-trim-symbols-reset');
  await expect(reset).toBeHidden();
  const extra = page.locator('#split-trim-extra-symbols');
  const preview = page.locator('#split-trim-extra-preview');
  const chips = preview.locator('> span');
  const status = page.locator('.split-trim-extra-output');
  await expect(extra).toHaveValue('； , . ;');
  await expect(chips.locator('bdi')).toHaveText(['；', ',', '.', ';']);

  // 用键盘关闭全角逗号，拆分修剪立即更新。
  const fullwidthComma = grid.locator('input[value="，"]');
  const fullwidthCommaChip = fullwidthComma.locator('..');
  await expect(fullwidthComma).toBeChecked();
  await expect(fullwidthCommaChip).toHaveAttribute('data-title', '全角逗号');
  await fullwidthComma.focus();
  await page.keyboard.press('Space');
  await expect(fullwidthComma).not.toBeChecked();
  await expect(reset).toBeVisible();
  expect(await page.evaluate(() => window.AsrEditorUtils.applySplitEdgeTrim('世界，', 'end'))).toBe('世界，');
  expect(await page.evaluate(() => window.AsrEditorUtils.applySplitEdgeTrim('ok,', 'end'))).toBe('ok');

  // 编辑中预览按码点展开、去重，并把预设留在预设行。
  await extra.fill('… … ， .🙂‍↔️');
  await expect(chips.locator('bdi')).toHaveText(['…', '.', '🙂', 'U+200D', '↔', 'U+FE0F']);
  await expect(page.getByRole('status').filter({ hasText: '生效的其他符号' })).toContainText('U+2026');
  await extra.fill('');
  await expect(chips).toHaveCount(0);
  await extra.fill('… … ，');
  await extra.press('Tab');
  await expect(fullwidthComma).toBeChecked();
  const storedSymbols = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('moy.asr.editor.settings.v1')).splitTrimSymbols);
  expect(storedSymbols).toContain('，');
  expect(storedSymbols).toContain('。');
  expect(storedSymbols).toContain('…');
  expect(await page.evaluate(() => window.AsrEditorUtils.applySplitEdgeTrim('真的……', 'end'))).toBe('真的');

  // 旧设置在重开后仍保留；恢复默认会清除额外符号。
  await page.reload();
  await openSettingsPage(page, 'split-merge');
  await expect(extra).toHaveValue('…');
  await expect(chips.locator('bdi')).toHaveText(['…']);
  await settingsPanel.screenshot({ path: test.info().outputPath('split-trim-preview-zh.png') });
  await openSettingsPage(page, 'interface');
  await page.locator('[data-editor-theme="light"]').click();
  await page.locator('#language-toggle').selectOption('en');
  await openSettingsPage(page, 'split-merge');
  await expect(page.locator('#split-trim-settings-title')).toHaveText('Punctuation removed when splitting');
  await expect(page.locator('#split-trim-extra-preview-label')).toHaveText('Active other symbols');
  await expect(extra).toHaveAccessibleName('Other symbols');
  await expect(fullwidthCommaChip).toHaveAttribute('data-title', 'Fullwidth comma');
  await page.setViewportSize({ width: 640, height: 800 });
  await extra.fill('… . 🙂‍↔️ ! @ # $ % ^ & * ( ) [ ] { } + = ? / / ①②③④⑤⑥⑦⑧⑨⑩ ★♠♥♦♣');
  await expect(chips.first()).toBeVisible();
  const spacing = await status.evaluate((element) => {
    const field = element.previousElementSibling.getBoundingClientRect();
    const output = element.getBoundingClientRect();
    const cells = [...element.querySelectorAll('#split-trim-extra-preview > span')];
    return {
      gap: output.top - field.bottom,
      wraps: cells.at(-1).getBoundingClientRect().top > cells[0].getBoundingClientRect().top,
      fits: cells.every((cell) => cell.getBoundingClientRect().right <= output.right),
    };
  });
  expect(spacing).toEqual({ gap: 8, wraps: true, fits: true });
  await settingsPanel.screenshot({ path: test.info().outputPath('split-trim-preview-en.png') });
  await extra.press('Tab');
  await reset.click();
  await expect(checked).toHaveCount(2);
  await expect(grid.locator('input[value="。"]').first()).toBeChecked();
  await expect(grid.locator('input[value="、"], input[value="！"], input[value="？"]').and(checked)).toHaveCount(0);
  await expect(extra).toHaveValue('； , . ;');
  await expect(chips.locator('bdi')).toHaveText(['；', ',', '.', ';']);
  await expect(reset).toBeHidden();
  expect(await page.evaluate(() => window.AsrEditorUtils.applySplitEdgeTrim('世界，', 'end'))).toBe('世界');
});

test('merge join hint shows detected main type; clicking pins and syncs the multi-subtitle dropdown', async ({ page }) => {
  await waitEditorReady(page);
  await page.evaluate(() => {
    window.MAWE_EDITOR_BRIDGE.setEditorSettingsPanelOpen(true);
  });
  await openSettingsPage(page, 'timebase');
  const hintText = page.locator('#merge-join-mode-text');
  const switchButton = page.locator('#merge-join-mode-switch');
  const multiSelect = page.locator('#multi-subtitle-main-language-mode');
  const languageTypeGroup = page.locator('.split-language-type-group');
  const languageTypeHeading = page.locator('#split-language-type-title');

  await expect(languageTypeHeading).toHaveText('语言类型');
  expect(await hintText.evaluate((element) => Boolean(element.closest('.split-language-type-group')))).toBe(true);
  expect(await hintText.evaluate((element) => Boolean(element.closest('.merge-join-settings-field')))).toBe(false);
  expect(await languageTypeGroup.evaluate(el => Boolean(el.closest('#project-settings-panel')))).toBe(true);
  await expect(hintText).toHaveClass(/editor-settings-item/);

  // 英文工程 → 自动检测为单词型；短提示 + 统一的「切换为」按钮。
  await expect(hintText).toHaveText('当前字幕为「单词型」（适用于英文、俄文等语言）');
  await expect(switchButton).toHaveText('切换为字符型');
  // 与多重字幕菜单的「主字幕语言」共享同一状态（下拉框此时是检测值）。
  await expect(multiSelect).toHaveValue('word');

  // 点击 → 指定为字符型；提示统一样式并同步多重字幕下拉框。
  await switchButton.click();
  await expect(hintText).toHaveText('当前字幕为「字符型」（适用于中文、日文等语言）');
  await expect(switchButton).toHaveText('切换为单词型');
  await expect(multiSelect).toHaveValue('continuous');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).split_mode_override)).toBe('continuous');

  // 再点一次切回单词型。
  await switchButton.click();
  await expect(hintText).toHaveText('当前字幕为「单词型」（适用于英文、俄文等语言）');
  await expect(multiSelect).toHaveValue('word');

  await openSettingsPage(page, 'split-merge');
  const mergeSettingsPanel = page.locator('#merge-join-settings-panel');
  await expect(page.locator('#merge-join-settings-toggle')).toHaveCount(0);
  await expect(mergeSettingsPanel).toBeVisible();
  await expect(mergeSettingsPanel).toHaveCSS('position', 'static');

  // 两组配置直接作为页面卡片展示，垂直分隔并保留至少 8px 间距。
  const actionBoxes = await page.evaluate(() =>
    ['merge-join-settings-panel', 'split-trim-settings-panel']
      .map((id) => document.getElementById(id).getBoundingClientRect()));
  expect(actionBoxes).toHaveLength(2);
  expect(actionBoxes[1].top - actionBoxes[0].bottom).toBeGreaterThanOrEqual(8);

  // 连续型/单词型两组仍在同一行、各占约一半宽度。
  const rowBoxes = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.split-join-inline-row > .split-join-row')];
    return rows.map((el) => el.getBoundingClientRect());
  });
  expect(rowBoxes).toHaveLength(2);
  expect(rowBoxes[0].top).toBeCloseTo(rowBoxes[1].top, 0);
  expect(Math.abs(rowBoxes[0].width - rowBoxes[1].width)).toBeLessThan(24);
  const inputWidths = await page.evaluate(() =>
    [...document.querySelectorAll('.split-join-inline-row input[type="text"]')]
      .map((el) => el.getBoundingClientRect().width));
  expect(inputWidths).toHaveLength(2);
  expect(Math.max(...inputWidths)).toBeLessThanOrEqual(100.5);

  // 提示按钮在窄容器下不越界：面板已保持足够宽，这里仅确认元素可点击可见。
  await openSettingsPage(page, 'timebase');
  await expect(switchButton).toBeVisible();
});
