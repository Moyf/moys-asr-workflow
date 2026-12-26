import { expect } from '@playwright/test';
import { test } from './multitrack-selection-fixture.mjs';

const turn = async (page, selector) => page.locator(selector).evaluate(el => { el.click(); el.blur(); });
const counts = async (page, visible, total) => {
  await expect(page.locator('#visible-count')).toHaveText(String(visible));
  await expect(page.locator('#total-count')).toHaveText(String(total));
  await expect(page.locator('#cues-container > .cue:visible')).toHaveCount(visible);
};

test('row counts follow binding, display modes, search and selection', async ({ page, editor }) => {
  await page.evaluate(() => {
    const d = MaweBoot.DATA;
    d.multi_subtitle.bindings = [];
    d.multi_subtitle.tracks[0].segments.pop();
    d.overlay_track.segments.pop();
    MaweCuePanel.renderAll();
  });
  await counts(page, 10, 10);
  await editor.row('main', 0).click();
  await expect(page.locator('#sel-count')).toHaveText('1');
  await page.locator('#search').fill('main0');
  await counts(page, 1, 10);
  await expect(page.locator('.multi-dual-cue[data-main-idx="1"]')).toBeHidden();
  await page.locator('#search').fill('');
  await counts(page, 10, 10);
  await page.evaluate(() => {
    MaweBoot.DATA.multi_subtitle.bindings = [{ id: 'pair', track_id: 'translation', main_segment_ids: ['main0'], extension_segment_ids: ['sub0'], start_offset_ms: 0, end_offset_ms: 0 }];
    MaweCuePanel.renderAll();
  });
  await counts(page, 9, 9);
  await editor.row('main', 0).click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  await counts(page, 9, 9);
  await page.evaluate(() => { MaweBoot.DATA.multi_subtitle.display_mode = 'main'; MaweCuePanel.renderAll(); });
  await counts(page, 7, 7);
  await page.evaluate(() => { MaweBoot.DATA.multi_subtitle.display_mode = 'extension'; MaweCuePanel.renderAll(); });
  await counts(page, 6, 6);
  await turn(page, '#overlay-track-toggle');
  await counts(page, 3, 3);
  await page.evaluate(() => {
    MaweBoot.DATA.multi_subtitle.tracks[0].segments = [];
    MaweCuePanel.renderAll();
  });
  await counts(page, 0, 0);
});

test('a new unbound empty cue stays editable in dual columns until filtered or hidden', async ({ page, editor }) => {
  await counts(page, 9, 9);
  await page.evaluate(() => MaweAddCue.addCueRangeFromWaveform(9000, 10000));
  const draft = page.locator('.multi-dual-cue[data-main-idx="4"]');
  const column = draft.locator('.multi-cue-column.main');
  await expect(draft).toBeVisible();
  await counts(page, 10, 10);
  const quickEdit = page.locator('.waveform-cue-quick-edit textarea');
  await expect(quickEdit).toHaveValue('');
  await quickEdit.press('Control+Enter');

  await editor.row('main', 0).click();
  await column.click();
  await expect(page.locator('#sel-count')).toHaveText('1');
  await expect(editor.panel).toHaveValue('');
  await editor.panel.fill('draft');
  await expect(editor.row('main', 4)).toHaveText('draft');
  await editor.panel.fill('');
  await page.locator('#search').fill('main0');
  await expect(draft).toBeHidden();
  await counts(page, 1, 10);
  await page.locator('#search').fill('');
  await expect(draft).toBeVisible();
  await counts(page, 10, 10);
  expect((await editor.snapshot()).main[4]).toBe('');

  await column.click({ modifiers: ['Alt'] });
  await expect(column).toHaveClass(/disabled/);
  await turn(page, '#hide-disabled-toggle');
  await expect(draft).toBeHidden();
  await counts(page, 9, 10);
});

test('clearing the last secondary-only text hides its row and disables export until undo', async ({ page, editor }) => {
  await page.evaluate(() => {
    const data = MaweBoot.DATA;
    data.overlay_track.enabled = false;
    data.multi_subtitle.display_mode = 'extension';
    data.multi_subtitle.tracks[0].segments.splice(1);
    data.multi_subtitle.bindings.splice(1);
    MaweCuePanel.renderAll();
  });
  const row = page.locator('.multi-extension-cue[data-ext-idx="0"]');
  const secondary = page.locator('#download-multi-srt');
  const bilingual = page.locator('#download-bilingual-srt');
  await counts(page, 1, 1);
  await expect(secondary).toHaveAttribute('aria-disabled', 'false');
  await expect(bilingual).toHaveAttribute('aria-disabled', 'false');
  const payload = () => page.evaluate(() => MaweExportSrt.buildExtensionSrt());
  const before = await payload();
  expect(before).toContain('sub0');
  await row.click();
  await expect(editor.panel).toHaveValue('sub0');
  await editor.panel.press('ControlOrMeta+a');
  await editor.panel.press('Backspace');
  await editor.panel.press('Tab');
  await expect(row).toHaveCount(1);
  await expect(row).toBeHidden();
  await counts(page, 0, 1);
  await expect(secondary).toHaveAttribute('aria-disabled', 'true');
  await expect(bilingual).toHaveAttribute('aria-disabled', 'true');
  await expect(editor.panel).toBeEditable();
  expect((await editor.snapshot()).extension).toEqual(['']);

  await page.locator('#undo-btn').click();
  await expect(row.locator('.text')).toHaveText('sub0');
  await counts(page, 1, 1);
  await expect(secondary).toHaveAttribute('aria-disabled', 'false');
  await expect(bilingual).toHaveAttribute('aria-disabled', 'false');
  expect(await payload()).toBe(before);
  await page.locator('#redo-btn').click();
  await counts(page, 0, 1);
  await expect(secondary).toHaveAttribute('aria-disabled', 'true');
});

test('a new secondary-only draft can be filtered and edited before its first commit', async ({ page, editor }) => {
  await page.evaluate(() => {
    MaweBoot.DATA.multi_subtitle.display_mode = 'extension';
    MaweCuePanel.renderAll();
    MaweAddCue.addExtensionAtWaveformTime(9000);
  });
  const draft = page.locator('.multi-extension-cue[data-ext-idx="4"]');
  await expect(draft).toBeVisible();
  await counts(page, 9, 9);
  const quickEdit = page.locator('.waveform-cue-quick-edit textarea');
  await expect(quickEdit).toHaveValue('');
  await quickEdit.press('ControlOrMeta+Enter');
  await page.locator('#search').fill('sub0');
  await counts(page, 1, 9);
  await page.locator('#search').fill('');
  await counts(page, 9, 9);
  await draft.click();
  await editor.panel.fill('draft');
  await editor.panel.press('Tab');
  await expect(draft.locator('.text')).toHaveText('draft');
  await editor.panel.fill('');
  await editor.panel.press('Tab');
  await expect(draft).toBeHidden();
  await counts(page, 8, 9);
  await expect(page.locator('#download-multi-srt')).toHaveAttribute('aria-disabled', 'false');
});

test('hidden disabled rows and search count the rows actually shown', async ({ page, editor }) => {
  await page.evaluate(() => {
    const d = MaweBoot.DATA;
    d.segments[0].disabled = true;
    d.multi_subtitle.tracks[0].segments[0].disabled = true;
    d.segments[1].disabled = true;
    d.segments[3].disabled = true;
    d.overlay_track.segments[0].disabled = true;
    MaweCuePanel.renderAll();
  });
  await turn(page, '#hide-disabled-toggle');
  await counts(page, 6, 9);
  await expect(page.locator('.multi-dual-cue[data-main-idx="3"]')).toBeHidden();
  await expect(page.locator('.multi-dual-cue[data-main-idx="0"]')).toBeHidden();
  await expect(page.locator('.multi-dual-cue[data-main-idx="1"]')).toBeVisible();
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toBeHidden();
  await page.locator('#search').fill('main1');
  await counts(page, 0, 9);
  await expect(page.locator('.multi-dual-cue[data-main-idx="1"]')).toBeHidden();
  await page.locator('#search').fill('overlay');
  await counts(page, 3, 9);
  await turn(page, '#hide-disabled-toggle');
  await counts(page, 4, 9);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"] .text mark')).toHaveText('overlay');
  await page.locator('#search').fill('');
  await counts(page, 9, 9);
});

test('save validation reveals a hidden disabled cue and refreshes counts', async ({ page, editor }) => {
  await page.evaluate(() => {
    MaweBoot.DATA.segments[3].disabled = true;
    MaweCuePanel.renderAll();
  });
  await turn(page, '#hide-disabled-toggle');
  await counts(page, 8, 9);
  await page.locator('#search').fill('main3');
  await counts(page, 0, 9);
  await page.evaluate(() => MaweServerSave.focusProjectValidationTarget({ segmentIndex: 3, segment: MaweBoot.DATA.segments[3] }));
  await expect(page.locator('#hide-disabled-toggle')).not.toBeChecked();
  await expect(page.locator('#search')).toHaveValue('main3');
  await counts(page, 1, 9);
  await expect(page.locator('.multi-dual-cue[data-main-idx="3"]')).toBeVisible();
  await turn(page, '#hide-disabled-toggle');
  await page.locator('#search').fill('main0');
  await page.evaluate(() => MaweServerSave.focusProjectValidationTarget({ segmentIndex: 3, segment: MaweBoot.DATA.segments[3] }));
  await expect(page.locator('#search')).toHaveValue('');
  await counts(page, 9, 9);

  await expect(page.locator('#sel-count')).toHaveText('1');
  await page.locator('#cue-list-settings-toggle').click();
  await page.locator('#cue-list-show-index').click();
  await expect(page.locator('#hide-disabled-toggle')).toBeChecked();
  await counts(page, 8, 9);
  expect(await page.evaluate(() => ({
    preference: MaweSettings.EDITOR_SETTINGS.cueListHideDisabled,
    selected: [...MaweSelection.selectedIdxs],
    target: MaweCuePanelState.currentCuePanelIdx,
  }))).toEqual({ preference: true, selected: [], target: -1 });
  await expect(page.locator('.multi-dual-cue[data-main-idx="3"]')).toBeHidden();
  await expect(page.locator('#sel-count')).toHaveText('0');

  await page.locator('#cue-list-settings-toggle').click();
  await page.locator('#search').fill('main3');
  await page.evaluate(() => MaweServerSave.focusProjectValidationTarget({ segmentIndex: 3, segment: MaweBoot.DATA.segments[3] }));
  await counts(page, 1, 9);
  await page.evaluate(() => MaweCuePanel.renderAll());
  await expect(page.locator('#search')).toHaveValue('main3');
  await counts(page, 0, 9);
  await expect(page.locator('#sel-count')).toHaveText('0');
});
