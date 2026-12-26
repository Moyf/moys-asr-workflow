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

async function openSecondaryOnly(page, addDraft = false) {
  await page.evaluate(addDraft => {
    MaweBoot.DATA.overlay_track.enabled = false;
    MaweBoot.DATA.multi_subtitle.display_mode = 'extension';
    MaweBoot.DATA.multi_subtitle.tracks[0].segments.splice(1);
    MaweBoot.DATA.multi_subtitle.bindings.splice(1);
    MaweCuePanel.renderAll();
    if (addDraft) MaweAddCue.addExtensionAtWaveformTime(9000);
  }, addDraft);
  if (addDraft) await page.locator('.waveform-cue-quick-edit textarea').press('ControlOrMeta+Enter');
}

async function editSecondaryInline(page, row, text, cancel = false) {
  const field = row.locator('.text');
  await row.dblclick();
  await expect(field).toHaveAttribute('contenteditable', 'plaintext-only');
  await field.press('ControlOrMeta+a');
  if (text) await page.keyboard.insertText(text);
  else await field.press('Backspace');
  if (cancel) await field.press('Escape');
  else await page.locator('#now').click();
  await expect(field).not.toHaveAttribute('contenteditable', 'plaintext-only');
}

async function expectSecondaryPanel(page, text, length, speed) {
  await expect(page.locator('#cue-panel-text')).toHaveValue(text);
  await expect(page.locator('#cue-panel-total-length, #cue-panel-chars-per-second')).toHaveText([length, speed]);
}

test('secondary inline clearing refreshes counts and exports in place and can be undone', async ({ page, editor }) => {
  await openSecondaryOnly(page);
  const row = page.locator('.multi-extension-cue[data-ext-idx="0"]');
  const secondary = page.locator('#download-multi-srt');
  const bilingual = page.locator('#download-bilingual-srt');
  await counts(page, 1, 1);
  const original = await row.elementHandle();
  await editSecondaryInline(page, row, '', true);
  await expectSecondaryPanel(page, 'sub0', '1', '0.67');
  await expect(row.locator('.text')).toHaveText('sub0');
  await counts(page, 1, 1);
  await expect(secondary).toHaveAttribute('aria-disabled', 'false');
  await editSecondaryInline(page, row, '');
  expect(await row.evaluate((el, previous) => el === previous, original)).toBe(true);
  await expect(row).toBeHidden();
  await counts(page, 0, 1);
  await expect(secondary).toHaveAttribute('aria-disabled', 'true');
  await expect(bilingual).toHaveAttribute('aria-disabled', 'true');
  await expectSecondaryPanel(page, '', '0', '0.00');
  await page.screenshot({ path: test.info().outputPath('inline-cleared.png') });
  await page.locator('#undo-btn').click();
  await counts(page, 1, 1);
  await expect(row.locator('.text')).toHaveText('sub0');
  await expect(secondary).toHaveAttribute('aria-disabled', 'false');
  await row.click();
  await expectSecondaryPanel(page, 'sub0', '1', '0.67');
  await page.locator('#redo-btn').click();
  await counts(page, 0, 1);
  await expect(bilingual).toHaveAttribute('aria-disabled', 'true');
});

test('secondary inline text retires the new draft before another inline edit', async ({ page, editor }) => {
  await openSecondaryOnly(page, true);
  const draft = page.locator('.multi-extension-cue[data-ext-idx="1"]');
  await editSecondaryInline(page, draft, 'first');
  await expectSecondaryPanel(page, 'first', '1', '1.00');
  await expect(draft.locator('.text')).toHaveText('first');
  await editSecondaryInline(page, draft, '');
  await counts(page, 1, 2);
  await expect(draft).toBeHidden();
  await page.locator('#undo-btn').click();
  await expect(draft.locator('.text')).toHaveText('first');
  await counts(page, 2, 2);
});

test('secondary draft identity stays out of a saved project with identical cue IDs', async ({ page, editor }) => {
  await openSecondaryOnly(page, true);
  await counts(page, 2, 2);
  const lastId = () => page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments[1].id);
  const id = await lastId();
  await editor.saveAndReopen();
  expect(await lastId()).toBe(id);
  await counts(page, 1, 2);
  await expect(page.locator('#undo-btn')).toBeDisabled();
});

test('secondary draft survives redo of creation and undo of another edit', async ({ page, editor }) => {
  await openSecondaryOnly(page, true);
  const draft = page.locator('.multi-extension-cue[data-ext-idx="1"]');
  await counts(page, 2, 2);
  await page.locator('#undo-btn').click();
  await counts(page, 1, 1);
  await page.locator('#redo-btn').click();
  await counts(page, 2, 2);
  await expect(draft).toBeVisible();
  await editSecondaryInline(page, page.locator('.multi-extension-cue[data-ext-idx="0"]'), 'other');
  await page.locator('#undo-btn').click();
  await counts(page, 2, 2);
  await draft.click();
  const panel = page.locator('#cue-panel-text');
  await expect(panel).toBeEditable();
  await expect(panel).toHaveValue('');
  await page.screenshot({ path: test.info().outputPath('draft-restored.png') });
  await panel.fill('restored');
  await panel.press('Tab');
  await expect(draft.locator('.text')).toHaveText('restored');
  await page.locator('#undo-btn').click();
  await counts(page, 2, 2);
  await expect(draft.locator('.text')).toHaveText('');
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
