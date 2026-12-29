import { expect } from '@playwright/test';
import { test } from './multitrack-selection-fixture.mjs';

const add = { modifiers: ['ControlOrMeta'] };
const menu = (page, label) => page.locator('#ctxmenu .item').filter({ hasText: label });
const disabled = page => page.evaluate(() => {
  const data = MaweBoot.DATA;
  return [AsrEditorUtils.getMainTrack(data), MaweMultiSubtitleCore.getActiveExtensionTrack(), AsrEditorUtils.getOverlayTrack(data)]
    .map(track => track.segments.filter(cue => cue.disabled).map(cue => cue.text));
});

for (const [kind, label, prefix] of [['extension', '副字幕', 'sub'], ['overlay', '叠加字幕', 'overlay']]) {
  test(kind + ' right click toggles only the selected track, skips disabled items and is undoable', async ({ page, editor }) => {
    const { row, saveAndReopen } = editor;
    await page.evaluate(kind => {
      const data = MaweBoot.DATA;
      const track = kind === 'overlay' ? AsrEditorUtils.getOverlayTrack(data) : MaweMultiSubtitleCore.getActiveExtensionTrack();
      track.segments[2].disabled = true;
      MaweCuePanel.renderAll();
    }, kind);
    await row('main', 3).click();
    await row(kind, 0).click(add);
    await row(kind, 2).click(add);
    const before = await disabled(page);
    const after = kind === 'extension' ? [[], ['sub0', 'sub2'], []] : [[], [], ['overlay0', 'overlay2']];
    await row(kind, 2).click({ button: 'right' });
    const action = menu(page, '禁用选中的' + label);
    await expect(action).toHaveCount(1, { timeout: 1200 });
    await expect(action).not.toContainText('Alt');
    await action.click();
    expect(await disabled(page)).toEqual(after);
    await expect(page.locator('#hint-stack')).toContainText('已禁用 1 条');
    await page.keyboard.press('ControlOrMeta+z');
    expect(await disabled(page)).toEqual(before);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await disabled(page)).toEqual(after);
    await row(kind, 0).click();
    await row(kind, 2).click(add);
    await row(kind, 0).click({ button: 'right' });
    await menu(page, '启用选中的' + label).click();
    expect(await disabled(page)).toEqual([[], [], []]);
    await expect(page.locator('#hint-stack')).toContainText('已启用 2 条');
    await page.keyboard.press('ControlOrMeta+z');
    await saveAndReopen();
    expect(await disabled(page)).toEqual(after);
  });

  test(kind + ' right click outside a multi-selection still affects one item', async ({ page, editor }) => {
    await editor.row(kind, 0).click();
    await editor.row(kind, 2).click(add);
    await editor.row(kind, 1).click({ button: 'right' });
    await menu(page, kind === 'extension' ? '禁用副字幕' : '禁用此条').click();
    expect(await disabled(page)).toEqual(kind === 'extension' ? [[], [prefix + 1], []] : [[], [], [prefix + 1]]);
  });
}

test('overlay Delete in a mixed selection keeps other tracks, restores the panel, and has a single Undo', async ({ page, editor }) => {
  const { row, panel, snapshot, saveAndReopen } = editor;
  const before = await snapshot();
  await row('main', 3).click();
  await row('overlay', 0).click(add);
  await row('overlay', 2).click(add);
  await row('overlay', 2).click({ button: 'right' });
  await expect(menu(page, '删除选中的叠加字幕')).toHaveCount(1, { timeout: 1200 });
  await menu(page, '删除选中的叠加字幕').click();
  const after = { ...before, overlay: ['overlay1', 'overlay3'] };
  expect(await snapshot()).toEqual(after);
  await expect(panel).toHaveValue('main3');
  await expect(page.locator('#sel-count')).toHaveText('1');
  await page.locator('.hint-card').filter({ hasText: '已删除 2 条叠加字幕' }).locator('.hint-undo').click();
  expect(await snapshot()).toEqual(before);
  await expect(page.locator('#sel-count')).toHaveText('3');
  await expect(panel).toHaveValue('overlay2');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect(await snapshot()).toEqual(after);
  await saveAndReopen();
  expect(await snapshot()).toEqual(after);
});

test('right click delete of an unselected overlay preserves selected identities after reindexing', async ({ page, editor }) => {
  const { row, panel } = editor;
  await row('overlay', 1).click();
  await row('overlay', 3).click(add);
  await row('overlay', 0).click({ button: 'right' });
  await menu(page, '删除此叠加字幕').click();
  await expect(panel).toHaveValue('overlay3', { timeout: 1200 });
  expect(await page.evaluate(() => [...MaweState.selection.indices('overlay')])).toEqual([0, 2]);
  await page.keyboard.press('Delete');
  expect((await editor.snapshot()).overlay).toEqual(['overlay2']);
});

test('secondary merge explains a gap or missing selection instead of asking to unbind', async ({ page, editor }) => {
  const { row } = editor;
  await row('extension', 0).click();
  await row('extension', 0).click({ button: 'right' });
  await expect(menu(page, '合并副字幕块')).toHaveAttribute('data-title', '请选择至少两个副字幕块', { timeout: 1200 });
  await page.keyboard.press('Escape');
  await row('extension', 2).click(add);
  await row('extension', 2).click({ button: 'right' });
  await expect(menu(page, '合并副字幕块')).toHaveAttribute('aria-disabled', 'true');
  await expect(menu(page, '合并副字幕块')).toHaveAttribute('data-title', '选中的副字幕必须连续');
  await page.keyboard.press('Escape');
  await row('extension', 1).click(add);
  await row('extension', 1).click({ button: 'right' });
  await expect(menu(page, '合并副字幕块')).not.toHaveAttribute('aria-disabled', 'true');
});

const stickers = page => page.evaluate(() => {
  MaweSettings.updateEditorSettings({ stickersEnabled: true });
  MaweBoot.STICKERS.push({ name: 'sample', filename: 'sample.png', rel: 'sample.png' });
});

test('T never assigns to passive main subtitles and respects the sticker setting', async ({ page, editor }) => {
  await stickers(page);
  await editor.row('extension', 0).click();
  await page.keyboard.press('t');
  expect(await page.evaluate(() => MaweDom.stickerModal.classList.contains('show'))).toBe(false);
  await editor.row('main', 3).click(add);
  await page.keyboard.press('t');
  expect(await page.evaluate(() => MaweStickerPicker.stickerTargetIdxs)).toEqual([3]);
  await page.locator('#sticker-grid .sticker-item').click();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(cue => AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, cue, "sticker")?.name ?? null))).toEqual([null, null, null, 'sample']);
  await page.evaluate(() => MaweSettings.updateEditorSettings({ stickersEnabled: false }));
  await editor.row('main', 1).click();
  await page.keyboard.press('t');
  expect(await page.evaluate(() => MaweDom.stickerModal.classList.contains('show'))).toBe(false);
});

test('overlay sticker picker clearly targets just the clicked item, while T keeps group assignment', async ({ page, editor }) => {
  await stickers(page);
  await editor.row('overlay', 0).click();
  await editor.row('overlay', 2).click(add);
  await editor.row('overlay', 2).click({ button: 'right' });
  const picker = menu(page, '仅为此条分配表情包');
  await expect(picker).toHaveCount(1, { timeout: 1200 });
  await picker.click();
  expect(await page.evaluate(() => MaweStickerPicker.stickerTargetIdxs)).toEqual([2]);
  await page.locator('#sticker-cancel').click();
  await editor.row('overlay', 0).click();
  await editor.row('overlay', 2).click(add);
  await page.keyboard.press('t');
  expect(await page.evaluate(() => MaweStickerPicker.stickerTargetIdxs)).toEqual([0, 2]);
  await page.locator('#sticker-grid .sticker-item').click();
  await editor.row('overlay', 0).click({ button: 'right' });
  await expect(menu(page, '更换此组表情包')).toHaveCount(1);
  await expect(menu(page, '仅移除此条表情包')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('en', false));
  await editor.row('overlay', 0).click({ button: 'right' });
  await menu(page, 'Remove sticker from this subtitle only').click();
  const group = () => page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments.map(
    (cue, index, cues) => {
      if (!cue.sticker_group_id) return null;
      const first = cues.findIndex(other => other.sticker_group_id === cue.sticker_group_id);
      return index === first ? AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, cue, 'sticker')?.name : first;
    },
  ));
  expect(await group()).toEqual([null, null, 'sample', null]);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await group()).toEqual(['sample', null, 0, null]);
});

test('new menu labels and the actual change count are translated', async ({ page, editor }) => {
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('en', false));
  await editor.row('overlay', 0).click();
  await editor.row('overlay', 2).click(add);
  await editor.row('overlay', 2).click({ button: 'right' });
  await expect(menu(page, 'Delete selected overlay subtitles')).toHaveCount(1, { timeout: 1200 });
  await menu(page, 'Disable selected overlay subtitles').click();
  await expect(page.locator('#hint-stack')).toContainText('Disabled 2 subtitles');
  await editor.row('extension', 0).click();
  await editor.row('extension', 2).click(add);
  await editor.row('extension', 2).click({ button: 'right' });
  await expect(page.locator('#ctxmenu .item[aria-description="The selected secondary subtitles must be contiguous."]'))
    .toHaveAttribute('aria-disabled', 'true');
});

test('batch secondary status ignores linked highlights and explicit right click can target that row alone', async ({ page, editor }) => {
  const { row } = editor;
  await row('main', 0).click();
  await row('extension', 1).click(add);
  await row('extension', 2).click(add);
  await row('extension', 1).click({ button: 'right' });
  await menu(page, '禁用选中的副字幕').click();
  expect(await disabled(page)).toEqual([[], ['sub1', 'sub2'], []]);
  const selected = () => page.evaluate(() => MaweHistory.snapshotEditorSelection());
  const before = await selected();
  await row('extension', 0).click({ button: 'right' });
  await expect(menu(page, '禁用选中的副字幕')).toHaveCount(0);
  expect(await selected()).toEqual(before);
  await page.keyboard.press('Escape');
  expect(await selected()).toEqual(before);
  await row('extension', 0).click({ button: 'right' });
  await menu(page, '禁用副字幕').click();
  expect(await disabled(page)).toEqual([[], ['sub0', 'sub1', 'sub2'], []]);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await disabled(page)).toEqual([[], ['sub1', 'sub2'], []]);
});

test('a stale secondary action cannot delete a different selection', async ({ page, editor }) => {
  const { row, snapshot } = editor;
  const before = await snapshot();
  await row('extension', 0).click();
  await row('extension', 2).click(add);
  await row('extension', 0).click({ button: 'right' });
  await page.evaluate(() => MaweSelection.selectOnly(3));
  await menu(page, '删除 2 条副字幕').click();
  expect(await snapshot()).toEqual(before);
  await expect(page.locator('#hint-stack')).toContainText('请重新打开菜单');
});

test('a stale overlay action cannot delete a different selection', async ({ page, editor }) => {
  const { row, snapshot } = editor;
  const before = await snapshot();
  await row('overlay', 0).click();
  await row('overlay', 2).click(add);
  await row('overlay', 0).click({ button: 'right' });
  await page.evaluate(() => MaweSelection.selectOnly(3));
  await menu(page, '删除选中的叠加字幕').click();
  expect(await snapshot()).toEqual(before);
  await expect(page.locator('#hint-stack')).toContainText('请重新打开菜单');
});

test('a hidden disabled member is not restored through overlay or secondary menu actions', async ({ page, editor }) => {
  const { row, panel } = editor;
  await page.evaluate(() => {
    MaweStickerPicker.toggleDisabled([1], 'extension');
    MaweStickerPicker.toggleDisabled([1], 'overlay');
    document.querySelector('#hide-disabled-toggle').click();
  });
  await row('main', 3).click();
  await row('extension', 0).click(add);
  await row('extension', 2).click(add);
  await row('extension', 2).click({ button: 'right' });
  await menu(page, '禁用选中的副字幕').click();
  await expect(panel).toHaveValue('main3');
  await expect(page.locator('#sel-count')).toHaveText('1');
  await row('overlay', 0).click(add);
  await row('overlay', 2).click(add);
  await row('overlay', 2).click({ button: 'right' });
  await menu(page, '删除选中的叠加字幕').click();
  expect((await editor.snapshot()).overlay).toEqual(['overlay1', 'overlay3']);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await disabled(page)).toEqual([[], ['sub0', 'sub1', 'sub2'], ['overlay1']]);
  await expect(page.locator('#sel-count')).toHaveText('3');
});

test('C and the secondary merge menu use only directly selected contiguous rows', async ({ page, editor }) => {
  const { row, snapshot } = editor;
  await row('main', 0).click();
  await row('extension', 1).click(add);
  await row('extension', 2).click(add);
  const original = await snapshot();
  await row('extension', 2).click({ button: 'right' });
  await menu(page, '合并副字幕块').click();
  const joined = await snapshot();
  expect(joined.main).toEqual(original.main);
  expect(joined.extension).toEqual(['sub0', expect.stringMatching(/^sub1\s*sub2$/), 'sub3']);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await snapshot()).toEqual(original);
  await row('main', 0).click();
  await row('extension', 1).click(add);
  await row('extension', 2).click(add);
  await page.keyboard.press('c');
  expect(await snapshot()).toEqual(joined);
});
