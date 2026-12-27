import { expect } from '@playwright/test';
import { test } from './multitrack-selection-fixture.mjs';

const add = { modifiers: ['ControlOrMeta'] };
const turn = async (page, selector) => {
  // These settings can live in a collapsed panel. Use the real checkbox and
  // change handlers, then return keyboard focus to the editing surface.
  await page.locator(selector).evaluate(el => { el.click(); el.blur(); });
};

test('all and none follow open tracks without treating a single-column layout as closing a track', async ({ page, editor }) => {
  const { row, panel, snapshot } = editor;
  const original = await snapshot();
  await row('overlay', 1).click();
  await page.keyboard.press('ControlOrMeta+d');
  await expect(page.locator('#sel-count')).toHaveText('0');
  await expect(panel).toHaveValue('');
  await page.evaluate(() => {
    MaweBoot.DATA.bilingual.display_mode = 'main';
    MaweCuePanel.renderAll();
  });
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('#sel-count')).toHaveText('12');
  await turn(page, '#overlay-track-toggle');
  await expect(page.locator('#sel-count')).toHaveText('8');
  await turn(page, '#multi-subtitle-toggle');
  await expect(page.locator('#sel-count')).toHaveText('4');
  await page.keyboard.press('ControlOrMeta+d');
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('#sel-count')).toHaveText('4');
  await page.keyboard.press('Delete');
  expect(await snapshot()).toEqual(original);
});

test('closing a track clears its selected and linked cues, not the explicit cue on a remaining track', async ({ page, editor }) => {
  const { row, panel, snapshot } = editor;
  const original = await snapshot();
  await row('main', 3).click();
  await row('extension', 0).click(add);
  await row('overlay', 2).click(add);
  await expect(page.locator('#sel-count')).toHaveText('4');
  await turn(page, '#multi-subtitle-toggle');
  await expect(page.locator('#sel-count')).toHaveText('2');
  await expect(panel).toHaveValue('overlay2');
  await turn(page, '#overlay-track-toggle');
  await expect(page.locator('#sel-count')).toHaveText('1');
  await expect(panel).toHaveValue('main3');
  await page.keyboard.press('Delete');
  expect(await snapshot()).toEqual({ ...original, main: original.main.slice(0, 3) });
  await page.keyboard.press('ControlOrMeta+z');
  expect(await snapshot()).toEqual(original);
});

test('hiding disabled cues releases hidden overlay and passive pairs before Delete and on undo', async ({ page, editor }) => {
  const { row, panel, snapshot } = editor;
  const original = await snapshot();
  await page.evaluate(() => {
    MaweStickerPicker.toggleDisabled([1], 'extension');
    MaweStickerPicker.toggleDisabled([2], 'overlay');
  });
  await row('main', 3).click();
  await row('extension', 1).click(add);
  await row('overlay', 2).click(add);
  await expect(page.locator('#sel-count')).toHaveText('4');
  await page.keyboard.press('Delete');
  await turn(page, '#hide-disabled-toggle');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await snapshot()).toEqual(original);
  await expect(page.locator('#sel-count')).toHaveText('1');
  await expect(panel).toHaveValue('main3');
  await turn(page, '#hide-disabled-toggle');
  await row('extension', 1).click(add);
  await row('overlay', 2).click(add);
  await turn(page, '#hide-disabled-toggle');
  await expect(row('overlay', 2)).toBeHidden();
  await expect(page.locator('#sel-count')).toHaveText('1');
  await expect(panel).toHaveValue('main3');
  await page.keyboard.press('Delete');
  expect(await snapshot()).toEqual({ ...original, main: original.main.slice(0, 3) });
});

test('disabling the last visible selection clears the editor, and all can select overlay alone', async ({ page, editor }) => {
  const { panel, snapshot } = editor;
  const original = await snapshot();
  await turn(page, '#hide-disabled-toggle');
  await page.evaluate(() => {
    MaweStickerPicker.toggleDisabled([0, 1, 2, 3], 'main');
    MaweStickerPicker.toggleDisabled([3], 'extension');
    MaweStickerPicker.toggleDisabled([0, 1, 2], 'overlay');
  });
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('#sel-count')).toHaveText('1');
  await expect(panel).toHaveValue('overlay3');
  await page.evaluate(() => MaweStickerPicker.toggleDisabled([3], 'overlay'));
  await expect(page.locator('#sel-count')).toHaveText('0');
  await expect(panel).toHaveValue('');
  await page.keyboard.press('Delete');
  expect(await snapshot()).toEqual(original);
});

for (const withMain of [true, false]) {
  test(`Delete removes just the visible ${withMain ? 'three-track' : 'secondary + overlay'} selection in one undo step`, async ({ page, editor }) => {
    const { row, snapshot, saveAndReopen } = editor;
    await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false }));
    const original = await snapshot();
    await row('extension', 1).click();
    if (withMain) await row('main', 0).click(add);
    await row('overlay', 0).click(add);
    await row('overlay', 2).click(add);
    const count = String(withMain ? 4 : 3);
    await expect(page.locator('#sel-count')).toHaveText(count);
    await page.keyboard.press('Delete');
    await expect(page.locator('.hint-card').filter({ hasText: `已删除 ${count} 条字幕` }).locator('.hint-undo')).toBeVisible();
    const after = {
      main: withMain ? original.main.slice(1) : original.main,
      extension: ['sub0', 'sub2', 'sub3'],
      overlay: ['overlay1', 'overlay3'],
      bindings: withMain ? ['binding2'] : ['binding0', 'binding2'],
    };
    expect(await snapshot()).toEqual(after);
    await expect(page.locator('#sel-count')).toHaveText('0');
    await page.keyboard.press('ControlOrMeta+z');
    expect(await snapshot()).toEqual(original);
    await expect(page.locator('#sel-count')).toHaveText(count);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await snapshot()).toEqual(after);
    await saveAndReopen();
    expect(await snapshot()).toEqual(after);
  });
}

test('all-main protection does not partially delete another displayed track', async ({ page, editor }) => {
  const original = await editor.snapshot();
  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('#sel-count')).toHaveText('12');
  await page.keyboard.press('Delete');
  expect(await editor.snapshot()).toEqual(original);
  await expect(page.locator('#sel-count')).toHaveText('12');
});

test('deleting a grouped overlay head keeps unselected styling and one toast Undo restores the exact batch', async ({ page, editor }) => {
  const { row, snapshot } = editor;
  const original = await snapshot();
  await page.evaluate(() => {
    const cues = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments;
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, cues, [0, 1, 2], 'color', { name: 'red', value: '#FF0000' });
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, cues, [0, 1, 2], 'sticker', { name: 'sample', filename: 'sample.png', rel: 'sample.png' });
    MaweCuePanel.renderAll();
  });
  const styles = () => page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments.map((cue, index, cues) =>
    ['color', 'sticker'].map(kind => {
      const key = kind + '_group_id';
      if (!cue[key]) return null;
      const first = cues.findIndex(other => other[key] === cue[key]);
      return index === first ? AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, cue, kind)?.name : first;
    })));
  const before = await styles();
  await row('main', 3).click();
  await row('overlay', 0).click(add);
  await page.keyboard.press('Delete');
  expect(await styles()).toEqual([['red', 'sample'], [0, 0], [null, null]]);
  await page.locator('.hint-card').filter({ hasText: '已删除 2 条' }).locator('.hint-undo').click();
  expect(await snapshot()).toEqual(original);
  expect(await styles()).toEqual(before);
});

test('showing disabled rows again clears the old selection highlight in single-track mode', async ({ page, editor }) => {
  await expect(editor.panel).toHaveValue('');
  await turn(page, '#multi-subtitle-toggle');
  await page.evaluate(() => MaweStickerPicker.toggleDisabled([3], 'main'));
  const row = page.locator('#cues-container > .cue[data-idx="3"]');
  await row.locator('.text').click();
  await expect(row).toHaveClass(/selected/);
  await turn(page, '#hide-disabled-toggle');
  await expect(page.locator('#sel-count')).toHaveText('0');
  await turn(page, '#hide-disabled-toggle');
  await expect(row).toBeVisible();
  await expect(row).not.toHaveClass(/selected/);
});
