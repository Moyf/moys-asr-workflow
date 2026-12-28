import { expect } from '@playwright/test';
import { test } from './multitrack-selection-fixture.mjs';

const toggle = { modifiers: ['ControlOrMeta'] };

for (const kind of ['main', 'extension', 'overlay']) {
  test(`deselecting the ${kind} cue retargets editing and persists only the remaining cue`, async ({ page, editor }) => {
    const { row, panel, snapshot, saveAndReopen } = editor;
    const original = await snapshot();
    await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false }));
    await row(kind, 0).click();
    await row(kind, 2).click(toggle);
    await expect(panel).toHaveValue(original[kind][2]);
    await row(kind, 2).click(toggle);
    await expect(page.locator('#sel-count')).toHaveText('1');
    await expect(panel).toHaveValue(original[kind][0]);
    await panel.fill('changed');
    await page.locator('#cue-panel-target').click();
    const updated = structuredClone(original);
    updated[kind][0] = 'changed';
    expect(await snapshot()).toEqual(updated);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await snapshot()).toEqual(original);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await snapshot()).toEqual(updated);
    await saveAndReopen();
    expect(await snapshot()).toEqual(updated);
  });
}

for (const kind of ['main', 'extension']) {
  test(`removing the ${kind} selection also releases its linked cue before Delete, even after undo`, async ({ page, editor }) => {
    const { row, panel, snapshot } = editor;
    const original = await snapshot();
    await row(kind, 0).click();
    await row(kind, 2).click(toggle);
    await expect(page.locator('#sel-count')).toHaveText('4');
    await page.keyboard.press('Delete');
    await page.keyboard.press('ControlOrMeta+z');
    expect(await snapshot()).toEqual(original);
    await expect(page.locator('#sel-count')).toHaveText('4');
    await row(kind, 2).click(toggle);
    await expect(page.locator('#sel-count')).toHaveText('2');
    await expect(page.locator('.multi-cue-column.selected')).toHaveCount(2);
    await expect(panel).toHaveValue(original[kind][0]);
    await page.keyboard.press('Delete');
    expect(await snapshot()).toEqual({
      main: original.main.slice(1), extension: original.extension.slice(1),
      overlay: original.overlay, bindings: original.bindings.slice(1),
    });
    await page.keyboard.press('ControlOrMeta+z');
    await row(kind, 0).click(toggle);
    await expect(page.locator('#sel-count')).toHaveText('0');
    await expect(panel).toHaveValue('');
    await page.keyboard.press('Delete');
    expect(await snapshot()).toEqual(original);
  });
}

test('keeps explicit selections and their partners through a reverse Shift range', async ({ page, editor }) => {
  const { row, panel } = editor;
  await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false }));
  await row('main', 1).click();
  await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: true }));
  await row('extension', 1).click(toggle);
  await row('extension', 1).click(toggle);
  await expect(panel).toHaveValue('main1');
  await row('extension', 0).click(toggle);
  await row('extension', 3).click(toggle);
  await row('extension', 2).click({ modifiers: ['Shift'] });
  await expect(panel).toHaveValue('sub2');
  expect(await page.evaluate(() => ({
    main: [...MaweSelection.selectedIdxs].sort(), explicitMain: MaweSelection.activeMainIndices(),
    extension: [...MaweSelection.selectedExtensionIdxs].sort(),
  }))).toEqual({ main: [0, 1, 2], explicitMain: [1], extension: [0, 2, 3] });
  await row('extension', 0).click(toggle);
  expect(await page.evaluate(() => [...MaweSelection.selectedIdxs].sort())).toEqual([1, 2]);
  await row('overlay', 1).click(toggle);
  await row('extension', 3).click();
  await expect(page.locator('#sel-count')).toHaveText('1');
  await expect(page.locator('.overlay-track-cue.selected')).toHaveCount(0);
  await expect(panel).toHaveValue('sub3');
});

test('waveform deselection returns to an explicit cue on another track', async ({ page, editor }) => {
  const { row, panel } = editor;
  await row('overlay', 0).click();
  const block = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="1"]').first();
  await block.click(toggle);
  await expect(panel).toHaveValue('sub1');
  await block.click(toggle);
  await expect(page.locator('#sel-count')).toHaveText('1');
  await expect(panel).toHaveValue('overlay0');
  await row('overlay', 0).click(toggle);
  await expect(panel).toHaveValue('');
});

test('rapid modifier clicks toggle repeatedly without starting editing; plain double click still edits', async ({ page, editor }) => {
  const { row } = editor;
  await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false }));
  for (const kind of ['main', 'extension', 'overlay']) {
    const text = row(kind, 1);
    await text.click();
    await text.dblclick(toggle);
    await expect(page.locator('#sel-count')).toHaveText('1');
    await expect(text).not.toHaveAttribute('contenteditable');
    await expect(editor.panel).not.toBeFocused();
  }
  await row('main', 0).dblclick();
  await expect(row('main', 0)).toHaveAttribute('contenteditable', 'plaintext-only');
});

test('pending duration survives deselecting another subtitle and undoes once', async ({ page, editor }) => {
  await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false }));
  await editor.row('extension', 0).click();
  await editor.row('extension', 2).click(toggle);
  await page.locator('#cue-editor-settings-toggle').click();
  await page.locator('#cue-editor-show-time-actions').check();
  await page.locator('#cue-editor-settings-toggle').click();
  const before = await page.evaluate(() => MaweHistory.editorHistory.undoLength());
  await page.locator('#cue-panel-duration').fill('1.2');
  await editor.row('extension', 0).click(toggle);
  await editor.row('extension', 2).click();
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments[2].end)).toBe(6200);
  expect(await page.evaluate(() => MaweHistory.editorHistory.undoLength())).toBe(before + 1);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments[2].end)).toBe(6500);
});

test('waveform activation preserves an explicitly selected bound main', async ({ page, editor }) => {
  await editor.row('main', 0).click();
  await editor.row('extension', 0).click(toggle);
  await editor.row('extension', 0).click(toggle);
  const block = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]').first();
  await block.click();
  await editor.row('extension', 0).click(toggle);
  expect(await page.evaluate(() => ({ main: [...MaweSelection.selectedIdxs], active: MaweSelection.activeMainIndices() })))
    .toEqual({ main: [0], active: [0] });
});
test('waveform activation retains passive main provenance', async ({ page, editor }) => {
  await editor.row('extension', 0).click();
  const block = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]').first();
  await block.click();
  await editor.row('extension', 0).click(toggle);
  expect(await page.evaluate(() => [...MaweSelection.selectedIdxs])).toEqual([]);
});
test('main waveform activation preserves an explicitly selected bound extension', async ({ page, editor }) => {
  await editor.row('extension', 0).click();
  await editor.row('main', 0).click(toggle);
  await editor.row('main', 0).click(toggle);
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await block.click();
  await editor.row('main', 0).click(toggle);
  expect(await page.evaluate(() => ({ extension: [...MaweSelection.selectedExtensionIdxs], passive: MaweState.selection.isPassiveExtension(0) })))
    .toEqual({ extension: [0], passive: false });
});

for (const [source, target, attr] of [['extension', 'main', 'idx'], ['main', 'extension', 'ext-idx']]) {
  test('clicking a linked ' + target + ' waveform explicitly selects it', async ({ page, editor }) => {
    await editor.row(source, 0).click();
    await page.locator('.waveform-cue-block[data-track="' + target + '"][data-' + attr + '="0"]').first().click();
    await editor.row(source, 0).click(toggle);
    expect(await page.evaluate(kind => [...MaweState.selection.indices(kind)], target)).toEqual([0]);
    await expect(editor.panel).toHaveValue(target === 'main' ? 'main0' : 'sub0');
  });
}

test('range and box selection promote linked highlights to explicit targets', async ({ page, editor }) => {
  await editor.row('main', 0).click();
  await editor.row('extension', 1).click(toggle);
  await editor.row('main', 2).click({ modifiers: ['Shift'] });
  expect(await page.evaluate(() => MaweSelection.activeMainIndices().sort())).toEqual([0, 1, 2]);
  expect(await page.evaluate(() => {
    MaweSelection.addManyToExtensionSelection([0, 2]);
    return MaweSelection.activeExtensionIndices().sort();
  })).toEqual([0, 1, 2]);
  await editor.row('extension', 0).click();
  expect(await page.evaluate(() => {
    MaweSelection.addManyToSelection([0]);
    return MaweSelection.activeMainIndices();
  })).toEqual([0]);
});

test('the primary menu deletes both explicit targets without deleting the passive main', async ({ page, editor }) => {
  const before = await editor.snapshot();
  await editor.row('extension', 0).click();
  await editor.row('main', 3).click(toggle);
  await editor.row('main', 3).click({ button: 'right' });
  await page.locator('#ctxmenu .item').filter({ hasText: '删除 2 条字幕' }).click();
  expect(await editor.snapshot()).toEqual({
    ...before, main: before.main.slice(0, 3), extension: before.extension.slice(1), bindings: before.bindings.slice(1),
  });
  await page.keyboard.press('ControlOrMeta+z');
  expect(await editor.snapshot()).toEqual(before);
});

test('rapid clicks across linked columns keep the last primary click explicit', async ({ page, editor }) => {
  await editor.row('main', 0).click();
  await editor.row('extension', 0).click();
  await editor.row('main', 0).click();
  await editor.row('extension', 0).click(toggle);
  expect(await page.evaluate(() => MaweSelection.activeMainIndices())).toEqual([0]);
  await expect(editor.panel).toHaveValue('main0');
});
