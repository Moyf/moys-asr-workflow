import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { buildBrowserEditorFixture, disableOnboarding, findFreePort, generateWaveformPayload, makeTempDir, startStaticServer } from './helpers.mjs';

let server;
test.beforeAll(async () => {
  const dir = makeTempDir('editor-visible-row-count');
  server = await startStaticServer(buildBrowserEditorFixture(join(dir, 'editor.html')), await findFreePort());
});
test.afterAll(async () => { await server?.stop(); });
test.beforeEach(async ({ page }) => { await disableOnboarding(page); });

async function openProject(page) {
  const cues = (prefix, count) => Array.from({ length: count }, (_, i) => ({ id: `${prefix}${i}`, start: i * 2000, end: i * 2000 + 1000, text: `${prefix}${i}`, items: [] }));
  const project = {
    schema: 'moy.asr.project.v2', annotation_mode: 'color', palette_size: 5,
    speakers: [{ id: 'a', name: '甲', color: '#808080' }, { id: 'b', name: '乙', color: '#808080' }], speaker_shortcuts: {},
    tracks: [
      { id: 'main', role: 'main', name: '主字幕', enabled: true, segments: cues('main', 4) },
      { id: 'secondary', role: 'secondary', name: '副字幕', enabled: true, segments: cues('sub', 3) },
      { id: 'overlay', role: 'overlay', name: '叠加字幕', enabled: true, segments: cues('overlay', 3) },
    ], bilingual: { display_mode: 'both', active_track_id: 'secondary' }, bindings: [],
    subtitle_groups: { next_id: 1, color: [], sticker: [] }, waveform: generateWaveformPayload(10000),
  };
  await page.goto(server.url);
  const transfer = await page.evaluateHandle(base64 => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], 'visibility.mosp', { type: 'application/json' }));
    return dt;
  }, Buffer.from(JSON.stringify(project)).toString('base64'));
  await page.dispatchEvent('body', 'drop', { dataTransfer: transfer });
  await transfer.dispose();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(4);
}
const counts = async (page, visible, total) => {
  await expect(page.locator('#visible-count')).toHaveText(String(visible));
  await expect(page.locator('#total-count')).toHaveText(String(total));
  await expect(page.locator('#cues-container > .cue:visible')).toHaveCount(visible);
};

test('rendered rows count bindings, display modes and search', async ({ page }) => {
  await openProject(page);
  await counts(page, 10, 10);
  await page.evaluate(() => {
    MaweBoot.DATA.bindings = [{ id: 'pair', source: { track_id: 'main', segment_id: 'main0' }, target: { track_id: 'secondary', segment_id: 'sub0' }, start_offset_ms: 0, end_offset_ms: 0 }];
    MaweCuePanel.renderAll();
  });
  await counts(page, 9, 9);
  await page.locator('.multi-cue-column.main[data-main-idx="0"]').click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  await page.locator('#search').fill('sub0');
  await counts(page, 1, 9);
  await page.locator('#search').fill('');
  await page.evaluate(() => { MaweBoot.DATA.bilingual.display_mode = 'main'; MaweCuePanel.renderAll(); });
  await counts(page, 7, 7);
  await page.evaluate(() => { MaweBoot.DATA.bilingual.display_mode = 'extension'; MaweCuePanel.renderAll(); });
  await counts(page, 6, 6);
});

test('empty unbound draft remains visible and editable until filtered or hidden', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[3].text = ''; MaweCuePanel.renderAll(); });
  const draft = page.locator('.multi-dual-cue[data-main-idx="3"]');
  await expect(draft).toBeVisible();
  await counts(page, 10, 10);
  await draft.locator('.multi-cue-column.main').click();
  await expect(page.locator('#sel-count')).toHaveText('1');
  await expect(page.locator('#cue-panel-text')).toBeEnabled();
  await page.locator('#cue-panel-text').fill('draft');
  await expect(page.locator('#cue-panel-text')).toHaveValue('draft');
  await page.locator('#cue-panel-text').fill('');
  await page.locator('#search').fill('no-match');
  await expect(draft).toBeHidden();
  await page.locator('#search').fill('');
  await expect(draft).toBeVisible();
  await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[3].disabled = true; MaweCuePanel.renderAll(); });
  await page.locator('#hide-disabled-toggle').evaluate(el => el.click());
  await expect(draft).toBeHidden();
  await counts(page, 9, 10);
});

test('an empty new secondary cue remains editable in secondary-only mode until its text is cleared', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => {
    MaweBoot.DATA.bilingual.display_mode = 'extension';
    MaweCuePanel.renderAll();
    MaweAddCue.addExtensionRangeFromWaveform(7000, 8000);
  });
  const draft = page.locator('.multi-extension-cue[data-ext-idx="3"]');
  await expect(draft).toBeVisible();
  await counts(page, 7, 7);
  const quickEdit = page.locator('.waveform-cue-quick-edit textarea');
  await expect(quickEdit).toHaveValue('');
  await quickEdit.press('ControlOrMeta+Enter');
  await page.locator('#search').fill('sub0');
  await counts(page, 1, 7);
  await page.locator('#search').fill('');
  await counts(page, 7, 7);
  await draft.click();
  const text = page.locator('#cue-panel-text');
  await text.fill('draft');
  await text.press('Tab');
  await expect(draft.locator('.text')).toHaveText('draft');
  await text.fill('');
  await text.press('Tab');
  await expect(draft).toBeHidden();
  await counts(page, 6, 7);
  await expect(page.locator('#download-multi-srt')).toHaveAttribute('aria-disabled', 'false');
});

async function openSecondaryOnly(page, addDraft = false) {
  await openProject(page);
  await page.evaluate(addDraft => {
    MaweBoot.DATA.tracks.find(track => track.role === 'overlay').enabled = false;
    MaweBoot.DATA.bilingual.display_mode = 'extension';
    MaweMultiSubtitleCore.getActiveExtensionTrack().segments.splice(1);
    MaweCuePanel.renderAll();
    if (addDraft) MaweAddCue.addExtensionRangeFromWaveform(7000, 8000);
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

test('secondary inline clearing refreshes counts and exports in place and can be undone', async ({ page }) => {
  await openSecondaryOnly(page);
  const row = page.locator('.multi-extension-cue[data-ext-idx="0"]');
  const secondary = page.locator('#download-multi-srt');
  const bilingual = page.locator('#download-bilingual-srt');
  await counts(page, 1, 1);
  const original = await row.elementHandle();
  await editSecondaryInline(page, row, '', true);
  await expectSecondaryPanel(page, 'sub0', '1', '1.00');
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
  await expectSecondaryPanel(page, 'sub0', '1', '1.00');
  await page.locator('#redo-btn').click();
  await counts(page, 0, 1);
  await expect(bilingual).toHaveAttribute('aria-disabled', 'true');
});

test('secondary inline text retires the new draft before another inline edit', async ({ page }) => {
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

test('secondary draft identity stays out of a saved project with identical cue IDs', async ({ page }) => {
  await openSecondaryOnly(page, true);
  await counts(page, 2, 2);
  const lastId = () => page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments[1].id);
  const id = await lastId();
  const saved = await page.evaluate(() => MaweJsonRepair.buildJson());
  expect(saved).not.toContain('extensionDrafts');
  expect(await page.evaluate(json => MaweMultiImport.openProjectFile(
    new File([json], 'other.mosp', { type: 'application/json' }), { suppressMediaPrompt: true },
  ), saved)).toBe(true);
  expect(await lastId()).toBe(id);
  await counts(page, 1, 2);
  await expect(page.locator('#undo-btn')).toBeDisabled();
});

test('secondary draft survives redo of creation and undo of another edit', async ({ page }) => {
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

test('hidden side does not match speaker or text filters', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => {
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    const sub = MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0];
    main.speaker = 'a'; main.disabled = true; sub.speaker = 'b';
    MaweBoot.DATA.bindings = [{ id: 'pair', source: { track_id: 'main', segment_id: 'main0' }, target: { track_id: 'secondary', segment_id: 'sub0' }, start_offset_ms: 0, end_offset_ms: 0 }];
    MaweCuePanel.renderAll();
  });
  const pair = page.locator('.multi-dual-cue[data-main-idx="0"]');
  await page.locator('#hide-disabled-toggle').evaluate(el => el.click());
  await expect(pair).toBeVisible();
  await page.locator('#search').fill('main0');
  await expect(pair).toBeHidden();
  await page.locator('#search').fill('');
  await page.evaluate(() => MaweColorFilter.setSpeakerFilterSelection(new Set(['a'])));
  await expect(pair).toBeHidden();
  await page.evaluate(() => MaweColorFilter.setSpeakerFilterSelection(new Set(['b'])));
  await expect(pair).toBeVisible();
});

test('hiding a disabled overlay preserves other selections and commits an active edit once', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => { AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].disabled = true; MaweCuePanel.renderAll(); });
  await page.locator('.multi-cue-column.main[data-main-idx="1"]').click();
  await page.locator('.overlay-track-cue[data-overlay-idx="0"]').click({ modifiers: ['Control'] });
  await page.locator('#cue-panel-text').fill('overlay edited');
  const before = await page.evaluate(() => {
    MaweState.selection.mainAnchor = 1; MaweState.selection.overlayAnchor = 0;
    return MaweHistory.editorHistory.undoLength();
  });
  await page.locator('#hide-disabled-toggle').evaluate(el => el.click());
  expect(await page.evaluate(() => ({
    main: [...MaweState.selection.indices('main')], overlay: [...MaweState.selection.indices('overlay')],
    mainAnchor: MaweState.selection.mainAnchor, overlayAnchor: MaweState.selection.overlayAnchor,
    target: MaweCuePanel.getCurrentCuePanelTarget()?.kind,
    mainText: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].text,
    overlayText: AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].text,
    history: MaweHistory.editorHistory.undoLength(),
  }))).toEqual({ main: [1], overlay: [], mainAnchor: 1, overlayAnchor: -1, target: 'main', mainText: 'main1', overlayText: 'overlay edited', history: before + 1 });
  await expect(page.locator('#sel-count')).toHaveText('1');
});

test('disabling a selected overlay while hiding disabled cues keeps the visible main and undoes once', async ({ page }) => {
  await openProject(page);
  await page.locator('#hide-disabled-toggle').evaluate(el => el.click());
  await page.locator('.multi-cue-column.main[data-main-idx="1"]').click();
  const overlay = page.locator('.overlay-track-cue[data-overlay-idx="0"]');
  await overlay.click({ modifiers: ['Control'] });
  await expect(page.locator('#sel-count')).toHaveText('2');
  const selection = () => page.evaluate(() => {
    const target = MaweCuePanel.getCurrentCuePanelTarget();
    return {
      count: document.querySelector('#sel-count').textContent,
      main: [...MaweState.selection.indices('main')],
      overlay: [...MaweState.selection.indices('overlay')],
      anchor: MaweState.selection.overlayAnchor,
      target: [target?.kind, target?.index],
    };
  });
  expect(await selection()).toEqual({ count: '2', main: [1], overlay: [0], anchor: 0, target: ['overlay', 0] });
  await page.evaluate(() => { MaweStickerPicker.toggleDisabled([0], 'overlay'); });
  await counts(page, 9, 10);
  await expect(overlay).toBeHidden();
  expect(await selection()).toEqual({ count: '1', main: [1], overlay: [], anchor: -1, target: ['main', 1] });
  await page.keyboard.press('ControlOrMeta+z');
  await counts(page, 10, 10);
  await expect(overlay).toBeVisible();
  expect(await page.evaluate(() => [...MaweState.selection.indices('main')])).toEqual([1]);
});

test('save validation reveals a disabled overlay, then restored preference clears it', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => { AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].disabled = true; MaweCuePanel.renderAll(); });
  await page.locator('#hide-disabled-toggle').evaluate(el => el.click());
  await counts(page, 9, 10);
  await page.locator('#search').fill('overlay0');
  await counts(page, 0, 10);
  await page.evaluate(() => { const track = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA); MaweServerSave.focusProjectValidationTarget({ kind: 'overlay', segmentIndex: 0, segment: track.segments[0], segments: track.segments, track }); });
  await counts(page, 1, 10);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toBeVisible();
  await page.locator('#cue-list-settings-toggle').click();
  await page.locator('#cue-list-show-index').click();
  await counts(page, 0, 10);
  await expect(page.locator('#sel-count')).toHaveText('0');
  expect(await page.evaluate(() => MaweCuePanel.getCurrentCuePanelTarget())).toBeNull();
});

test('save validation keeps matching speaker filter and clears a blocking speaker filter', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].speaker = 'a';
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].speaker = 'b';
    MaweCuePanel.renderAll();
    MaweColorFilter.setSpeakerFilterSelection(new Set(['a']));
  });
  await page.evaluate(() => { const track = AsrEditorUtils.getMainTrack(MaweBoot.DATA); MaweServerSave.focusProjectValidationTarget({ kind: 'main', segmentIndex: 0, segment: track.segments[0], segments: track.segments }); });
  expect(await page.evaluate(() => [...MaweColorFilter.speakerFilterSelection])).toEqual(['a']);
  await expect(page.locator('.multi-dual-cue[data-main-idx="0"]')).toBeVisible();
  await page.evaluate(() => { const track = AsrEditorUtils.getMainTrack(MaweBoot.DATA); MaweServerSave.focusProjectValidationTarget({ kind: 'main', segmentIndex: 1, segment: track.segments[1], segments: track.segments }); });
  expect(await page.evaluate(() => MaweColorFilter.speakerFilterSelection)).toBeNull();
  await expect(page.locator('.multi-dual-cue[data-main-idx="1"]')).toBeVisible();
});

test('hiding another track preserves a focused visible edit and clears only hidden anchors', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].disabled = true;
    MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].disabled = true;
    AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].disabled = true;
    MaweCuePanel.renderAll();
  });
  await page.locator('.multi-cue-column.main[data-main-idx="1"]').click();
  await page.locator('#cue-panel-text').fill('pending visible edit');
  await page.evaluate(() => {
    MaweState.selection.add('overlay', 0, { activate: false });
    MaweState.selection.mainAnchor = 0; MaweState.selection.extensionAnchor = 0; MaweState.selection.overlayAnchor = 1;
  });
  await page.locator('#hide-disabled-toggle').evaluate(el => el.click());
  await expect(page.locator('#cue-panel-text')).toBeFocused();
  await expect(page.locator('#cue-panel-text')).toHaveValue('pending visible edit');
  expect(await page.evaluate(() => ({ main: [...MaweState.selection.indices('main')], overlay: [...MaweState.selection.indices('overlay')],
    mainAnchor: MaweState.selection.mainAnchor, extensionAnchor: MaweState.selection.extensionAnchor,
    overlayAnchor: MaweState.selection.overlayAnchor, target: MaweCuePanel.getCurrentCuePanelTarget()?.index,
  }))).toEqual({ main: [1], overlay: [], mainAnchor: -1, extensionAnchor: -1, overlayAnchor: 1, target: 1 });
});
