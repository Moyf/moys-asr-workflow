import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { buildBrowserEditorFixture, cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload,
  makeTempDir, startStaticServer } from './helpers.mjs';

let dir;
let server;
test.beforeAll(async () => {
  dir = makeTempDir('speaker-surfaces');
  server = await startStaticServer(buildBrowserEditorFixture(join(dir, 'editor.html')), await findFreePort());
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(dir); });
test.beforeEach(async ({ page }) => { await disableOnboarding(page); });

async function openProject(page, bindings = []) {
  await page.goto(server.url);
  const project = {
    schema: 'moy.asr.project.v2', annotation_mode: 'color', palette_size: 5,
    speakers: [
      { id: 'a', name: '同名', color: '#808080' },
      { id: 'b', name: '同名', color: '#808080' },
    ], speaker_shortcuts: {},
    tracks: [
      { id: 'main', role: 'main', name: '主字幕', enabled: true, segments: [
        { id: 'm1', start: 0, end: 1000, text: '主一', speaker: 'a', items: [] },
        { id: 'm2', start: 2000, end: 3000, text: '主二', speaker: 'b', items: [] },
        { id: 'm3', start: 4000, end: 5000, text: '主三', items: [] },
      ] },
      { id: 'secondary', role: 'secondary', name: '副字幕', enabled: true, segments: [
        { id: 's1', start: 0, end: 1000, text: '副一', speaker: 'b', items: [] },
      ] },
      { id: 'overlay', role: 'overlay', name: '叠加字幕', enabled: true, segments: [
        { id: 'o1', start: 1000, end: 1800, text: '叠一', speaker: 'a', items: [] },
      ] },
    ], bilingual: { display_mode: 'both', active_track_id: 'secondary' }, bindings,
    subtitle_groups: { next_id: 1, color: [], sticker: [] }, waveform: generateWaveformPayload(6000),
  };
  const transfer = await page.evaluateHandle(base64 => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], 'speakers.mosp', { type: 'application/json' }));
    return dt;
  }, Buffer.from(JSON.stringify(project)).toString('base64'));
  await page.dispatchEvent('body', 'drop', { dataTransfer: transfer });
  await transfer.dispose();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA)?.segments?.[0]?.id)).toBe('m1');
  await expect(page.locator('.cue-speaker-badge').first()).toBeVisible();
}

test('identity is visible in color mode and filters distinguish same-name same-color people across tracks', async ({ page }) => {
  await openProject(page);
  const titles = await page.locator('.cue-speaker-badge').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-title') || node.title));
  expect(titles, JSON.stringify(titles)).toEqual(expect.arrayContaining(['说话人：同名（a）', '说话人：同名（b）']));
  expect(titles.filter(title => title.includes('（a）'))).toHaveLength(2);
  expect(titles.filter(title => title.includes('（b）'))).toHaveLength(2);
  await expect(page.locator('.cue-speaker-badge.unassigned')).toHaveCount(1);
  await page.locator('#color-filter-btn').click();
  await page.locator('.speaker-filter-item').filter({ hasText: '同名（b）' }).locator('.color-name').click();
  const visible = await page.locator('.cue:not(.hidden)').allTextContents();
  expect(visible.join(' ')).toContain('副一');
  expect(visible.join(' ')).toContain('主二');
  expect(visible.join(' ')).not.toContain('叠一');
  await page.getByRole('button', { name: '清除说话人过滤' }).click();
  await expect(page.locator('.overlay-track-cue')).not.toHaveClass(/hidden/);
});

test('speaker filters stay within their project even when another project reuses an ID', async ({ page }) => {
  await openProject(page);
  await page.locator('#color-filter-btn').click();
  await page.locator('.speaker-filter-item').filter({ hasText: '同名（b）' }).locator('.color-name').click();
  await expect(page.locator('.cue:not(.hidden)').filter({ hasText: '主一' })).toHaveCount(0);
  await page.evaluate(() => MaweCuePanel.renderAll({ waveform: 'none' }));
  await expect(page.locator('.cue:not(.hidden)').filter({ hasText: '主一' })).toHaveCount(0);
  await page.evaluate(() => {
    const next = structuredClone(MaweBoot.DATA);
    next.speakers.find(s => s.id === 'b').name = '另一工程的人';
    MaweProjectLoad.applyCanonicalProject(next, 'another.mosp');
  });
  await expect(page.locator('.cue:not(.hidden)').filter({ hasText: '主一' })).toHaveCount(1);
  expect(await page.evaluate(() => MaweColorFilter.speakerFilterSelection)).toBeNull();
});

test('speaker edits patch bound columns and overlay colors in place, including active filters', async ({ page }) => {
  await openProject(page, [{ id: 'b1', start_offset_ms: 0, end_offset_ms: 0,
    source: { track_id: 'main', segment_id: 'm1' },
    target: { track_id: 'secondary', segment_id: 's1' } }]);
  const bound = page.locator('.cue[data-idx="0"]');
  const badges = bound.locator('.cue-speaker-badge');
  const overlay = page.locator('.overlay-track-cue');
  const original = await page.evaluateHandle(() => Array.from(document.querySelectorAll('.cue, .cue-speaker-badge')));
  await page.evaluate(() => {
    MaweCuePanel.setCuePanelTarget('main', 0);
    MaweColorFilter.setSpeakerFilterSelection(new Set(['b']));
  });
  await expect(bound).not.toHaveClass(/hidden/);
  await page.evaluate(() => MaweSpeakerLabels.assignIdentity([{ track_id: 'main', segment_id: 'm1' }], 'a'));
  await expect(bound).toHaveClass(/hidden/);
  await expect(badges).toHaveCount(2);
  await expect(badges.last()).toHaveAttribute('data-speaker-id', 'a');
  await page.evaluate(() => {
    MaweColorFilter.setSpeakerFilterSelection(null);
    MaweSpeakerLabels.setAnnotationMode('speaker');
    MaweSpeakerLabels.updateIdentity('a', { name: '主持', color: '#49c5c1' });
    MaweSpeakerLabels.bindShortcut(4, 'a');
    MaweSpeakerLabels.setPaletteSize(9);
  });
  await expect(badges).toHaveText(['主持', '主持']);
  await expect(overlay.locator('.cue-speaker-badge')).toHaveText('主持');
  await expect(overlay.locator('.color-bar')).toHaveCSS('--color-bar', '#49c5c1');
  await expect(page.locator('.cue-panel-speaker select option:checked')).toHaveText('主持（a）');
  await page.evaluate(() => MaweSpeakerLabels.clearIdentity([{ track_id: 'main', segment_id: 'm1' }]));
  await expect(badges.first()).toBeHidden();
  await expect(badges.last()).not.toHaveAttribute('data-speaker-id', /.+/);
  await expect(page.locator('.cue-panel-speaker select')).toHaveValue('');
  expect(await original.evaluate(nodes => nodes.every(node => node.isConnected))).toBe(true);
  await original.dispose();
  await page.evaluate(() => MaweHistory.performUndo());
  await expect(badges).toHaveText(['主持', '主持']);
  await page.evaluate(() => MaweHistory.performRedo());
  await expect(badges.first()).toBeHidden();
  await page.locator('#color-filter-btn').click();
  await expect(page.locator('.speaker-filter-item').filter({ hasText: '主持（a）' }).locator('.color-count')).toHaveText('1');
});

test('speaker history preserves word timings and selection and refuses mismatched cue IDs', async ({ page }) => {
  await openProject(page);
  const result = await page.evaluate(() => {
    const track = MaweBoot.DATA.tracks[0];
    const cue = track.segments[2];
    const refs = [{ track_id: track.id, segment_id: cue.id }];
    const history = MaweHistory.editorHistory;
    MaweSelection.selectOnly(2);
    const before = MaweHistory.snapshotEditorSelection();
    const original = Object.hasOwn(cue, 'speaker');
    cue.items = [{ text: cue.text, start: cue.start, end: cue.end }];
    const words = cue.items;
    MaweSpeakerLabels.assignIdentity(refs, 'a');
    const steps = history.undoLength();
    MaweSpeakerLabels.assignIdentity(refs, 'a');
    const noExtraStep = history.undoLength() === steps;
    MaweSelection.selectOnly(0);
    const after = MaweHistory.snapshotEditorSelection();
    // Model a timing correction independent of the speaker history.
    const corrected = words[0].end -= 100;
    MaweHistory.performUndo();
    const undo = { view: MaweHistory.snapshotEditorSelection(), id: cue.speaker ?? null,
      originalField: Object.hasOwn(cue, 'speaker') === original, sameWords: track.segments[2].items === words };
    MaweHistory.performRedo();
    const redo = { view: MaweHistory.snapshotEditorSelection(), id: cue.speaker, end: track.segments[2].items[0].end };
    cue.id = 'replacement';
    MaweHistory.performUndo();
    const rejected = history.undoLength() === steps && cue.speaker === 'a' && !history.canRedo();
    cue.id = refs[0].segment_id;
    return { before, after, corrected, noExtraStep, undo, redo, rejected };
  });
  expect(result.noExtraStep).toBe(true);
  expect(result.undo).toEqual({ view: result.before, id: null, originalField: true, sameWords: true });
  expect(result.redo).toEqual({ view: result.after, id: 'a', end: result.corrected });
  expect(result.rejected).toBe(true);
});

test('color history restores bound memberships, metadata and group counters without replacing words', async ({ page }) => {
  await openProject(page, [{ id: 'b1', start_offset_ms: 0, end_offset_ms: 0,
    source: { track_id: 'main', segment_id: 'm1' },
    target: { track_id: 'secondary', segment_id: 's1' } }]);
  const state = await page.evaluate(() => {
    const project = MaweBoot.DATA;
    const [main, secondary] = project.tracks;
    const cue = main.segments[0], words = cue.items;
    AsrEditorUtils.assignSubtitleGroup(project, main.segments, [0, 1], 'color', { name: 'red', value: '#f07f6f' });
    main.segments[1].color_group_metadata = { note: 'reference' };
    MaweCuePanel.renderAll({ waveform: 'none' });
    const before = MaweHistory.snapshotSegments();
    MaweStickerPicker.assignColor([0, 1], 'green');
    const marked = MaweHistory.snapshotSegments();
    const bound = AsrEditorUtils.getSubtitleGroupValue(project, secondary.segments[0], 'color')?.name;
    MaweStickerPicker.clearColorOnTargets([0]);
    const cleared = MaweHistory.snapshotSegments();
    MaweHistory.performUndo();
    const undoClear = MaweHistory.snapshotSegments();
    MaweHistory.performUndo();
    const undoMark = MaweHistory.snapshotSegments();
    MaweHistory.performRedo();
    const redoMark = MaweHistory.snapshotSegments();
    MaweHistory.performRedo();
    return { before, marked, cleared, bound, undoClear, undoMark, redoMark,
      redoClear: MaweHistory.snapshotSegments(), kept: main.segments[0] === cue && cue.items === words };
  });
  expect(state.bound).toBe('green');
  expect(state.undoClear).toEqual(state.marked);
  expect(state.undoMark).toEqual(state.before);
  expect(state.redoMark).toEqual(state.marked);
  expect(state.redoClear).toEqual(state.cleared);
  expect(state.kept).toBe(true);
});

test('secondary color edits keep rows, speaker badges and the previous group when toggling modes', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => {
    MaweBoot.DATA.bilingual.display_mode = 'extension';
    MaweCuePanel.renderAll({ waveform: 'none' });
    MaweCuePanel.setCuePanelTarget('extension', 0);
  });
  const row = page.locator('.multi-extension-cue[data-ext-idx="0"]');
  const original = await row.elementHandle();
  const bar = row.locator('.color-bar');
  const paint = color => page.evaluate(color => {
    MaweStickerPicker.assignTrackColor(MaweBoot.DATA.tracks.find(t => t.id === 'secondary'), [0], color);
  }, color);
  await paint('green');
  await expect(bar).toHaveClass(/has-color/);
  const green = await bar.evaluate(el => el.style.getPropertyValue('--color-bar'));
  expect(green).toContain('green');
  await page.evaluate(() => MaweSpeakerLabels.setAnnotationMode('speaker'));
  await expect(bar).toHaveCSS('--color-bar', '#808080');
  await page.evaluate(() => MaweSpeakerLabels.setAnnotationMode('color'));
  expect(await bar.evaluate(el => el.style.getPropertyValue('--color-bar'))).toBe(green);
  await paint(null);
  await expect(bar).not.toHaveClass(/has-color/);
  await expect(row.locator('.cue-speaker-badge')).toHaveAttribute('data-speaker-id', 'b');
  expect(await original.evaluate(el => el.isConnected)).toBe(true);
  await page.evaluate(() => MaweHistory.performUndo());
  await expect(bar).toHaveClass(/has-color/);
});

test('large speaker lists expand active pickers and retain both merge and shortcut selections', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => {
    for (let i = 0; i < 18; i++) MaweBoot.DATA.speakers.push({ id: 'guest' + i, name: '嘉宾' + i, color: '#aabbcc' });
    MaweSpeakerManager.open();
  });
  const pickers = page.locator('[data-speaker-field="merge-target"]');
  await expect(pickers).toHaveCount(20);
  await expect(pickers.locator('option')).toHaveCount(20);
  const slot = page.locator('[data-speaker-shortcut="1"]');
  await expect(slot.locator('option')).toHaveCount(1);
  await slot.focus();
  await expect(slot.locator('option')).toHaveCount(21);
  await slot.press('ArrowDown');
  await slot.press('Tab');
  await expect(slot).toHaveValue('a');
  await expect(slot.locator('option')).toHaveCount(2);
  const first = pickers.first();
  await first.focus();
  await expect(first.locator('option')).toHaveCount(20);
  await expect(first.locator('option[value="a"]')).toHaveCount(0);
  await first.selectOption('guest17');
  await first.press('Tab');
  await expect(first).toHaveValue('guest17');
  await expect(first.locator('option')).toHaveCount(2);
  await page.evaluate(() => MaweSpeakerLabels.updateIdentity('guest17', { name: '客人' }));
  await expect(first.locator('option:checked')).toHaveText('客人（guest17）');
  await pickers.last().dispatchEvent('pointerdown');
  await expect(pickers.last().locator('option')).toHaveCount(20);
  await page.locator('.speaker-manager-actions button').first().click();
  await expect(pickers).toHaveCount(19);
  await expect(slot).toHaveValue('guest17');
  await expect(slot.locator('option:checked')).toHaveText('客人（guest17）');
  await expect(slot.locator('option')).toHaveCount(2);
  expect(await page.evaluate(() => MaweBoot.DATA.tracks[0].segments[0].speaker)).toBe('guest17');
});

test('panel and context menus assign or clear only the targeted track', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => MaweCuePanel.setCuePanelTarget('overlay', 0));
  await page.locator('#cue-panel-text').fill('叠一已编辑');
  await page.locator('.cue-panel-speaker select').selectOption('b');
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.tracks.find(t => t.id === 'overlay').segments[0].speaker)).toBe('b');
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.tracks.find(t => t.id === 'overlay').segments[0].text)).toBe('叠一已编辑');
  await page.evaluate(() => MaweContextMenus.showExtensionContextMenu(100, 100, 0));
  await page.locator('.speaker-context-menu .ctxmenu-submenu-toggle').click();
  await page.locator('.speaker-context-menu .ctxmenu-submenu-list button').filter({ hasText: '清除说话人' }).click();
  const identities = await page.evaluate(() => Object.fromEntries(MaweBoot.DATA.tracks.map(t => [t.id, t.segments.map(s => s.speaker ?? null)])));
  expect(identities).toEqual({ main: ['a', 'b', null], secondary: [null], overlay: ['b'] });
  await page.evaluate(() => MaweCuePanel.setCuePanelTarget('main', 0));
  await expect(page.locator('.cue-panel-speaker select')).toHaveValue('a');
});

test('main context assignment acts on the selected cues without changing other tracks', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => {
    MaweSelection.clearSelection({ silent: true });
    MaweState.selection.add('main', 0);
    MaweState.selection.add('main', 2);
    MaweContextMenus.showContextMenu(100, 100, 0);
  });
  await page.locator('.speaker-context-menu .ctxmenu-submenu-toggle').click();
  await page.locator('.speaker-context-menu .ctxmenu-submenu-list button').filter({ hasText: '同名（a）' }).click();
  const identities = await page.evaluate(() => Object.fromEntries(MaweBoot.DATA.tracks.map(t => [t.id, t.segments.map(s => s.speaker ?? null)])));
  expect(identities).toEqual({ main: ['a', 'b', 'a'], secondary: ['b'], overlay: ['a'] });
});

test('English speaker controls preserve project names and translate unassigned on language changes', async ({ page }) => {
  await openProject(page);
  await page.evaluate(() => {
    MaweBoot.DATA.speakers[0].name = '删除';
    MaweBoot.DATA.speaker_shortcuts['1'] = 'a';
    MaweBoot.DATA.annotation_mode = 'speaker';
    MaweCuePanel.renderAll({ waveform: 'none' });
    MaweCuePanel.setCuePanelTarget('main', 0);
    window.MAWE_I18N.applyLanguage('en');
  });
  await expect(page.locator('.cue-speaker-badge').filter({ hasText: '删除' })).toHaveCount(2);
  await expect(page.locator('.cue-speaker-badge.unassigned')).toHaveText('Unassigned');
  await expect(page.locator('.cue-panel-speaker select option[value="a"]')).toHaveText('删除（a）');
  await expect(page.locator('.cue-panel-speaker select option[value=""]')).toHaveText('Unassigned');
  await page.locator('#color-filter-btn').click();
  await expect(page.locator('.speaker-filter-item .color-name').filter({ hasText: '删除（a）' })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await expect(page.locator('[data-speaker-context-slot="1"]')).toHaveAttribute('data-title', /删除（a）/);
  await expect(page.locator('.speaker-context-slot-name')).toHaveCount(0);
  await page.locator('.speaker-context-menu .ctxmenu-submenu-toggle').click();
  await expect(page.locator('.speaker-context-menu .ctxmenu-submenu-list button').filter({ hasText: '删除（a）' })).toHaveCount(1);
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('zh'));
  await expect(page.locator('.cue-speaker-badge.unassigned')).toHaveText('未分配');
  await page.evaluate(() => window.MAWE_I18N.applyLanguage('en'));
  await expect(page.locator('.cue-speaker-badge.unassigned')).toHaveText('Unassigned');
  await expect(page.locator('[data-speaker-context-slot="1"]')).toHaveAttribute('data-title', /删除（a）/);
  await expect(page.locator('.cue-panel-speaker select option[value="a"]')).toHaveText('删除（a）');
});

test('palette keeps bound split linked and distinguishes names when filtering or assigning', async ({ page }) => {
  await openProject(page, [{ id: 'b1', start_offset_ms: 0, end_offset_ms: 0,
    source: { track_id: 'main', segment_id: 'm1' },
    target: { track_id: 'secondary', segment_id: 's1' } }]);
  await page.evaluate(() => MaweSelection.selectOnly(0));
  const query = page.locator('#command-palette-query');
  await page.keyboard.press('Control+k');
  await query.fill('拆分字幕');
  await query.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toBeVisible();
  expect(await page.evaluate(() => MaweSplitCore.pendingLinkedSplit.kind)).toBe('linked');
  await page.locator('#multi-subtitle-split-cancel').click();
  await page.keyboard.press('Control+k');
  await query.fill('同名');
  const options = page.locator('#command-palette-results li');
  await expect(options.filter({ hasText: '同名（b）' })).toHaveCount(2);
  await options.filter({ hasText: '按说话人筛选' }).filter({ hasText: '同名（b）' }).click();
  await expect(page.locator('.overlay-track-cue')).toHaveClass(/hidden/);
  await page.keyboard.press('Control+k');
  await query.fill('清除说话人过滤');
  await query.press('Enter');
  await expect(page.locator('.overlay-track-cue')).not.toHaveClass(/hidden/);
  for (const [action, expected] of [['解绑副字幕', 0], ['绑定主副字幕', 1]]) {
    await page.evaluate(() => {
      MaweSelection.selectOnly(0);
      MaweState.selection.add('extension', 0);
    });
    await page.keyboard.press('Control+k');
    await query.fill(action);
    await expect(options.first()).toContainText(action);
    await query.press('Enter');
    expect(await page.evaluate(() => MaweBoot.DATA.bindings.length)).toBe(expected);
  }
});

test('speaker swatches support keyboard assignment and the menu opens management', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.shortcuts.v1',
    JSON.stringify({ 'color-1': ['Mod+Shift+u'] })));
  await openProject(page);
  await page.evaluate(() => {
    MaweSpeakerLabels.setAnnotationMode('speaker');
    MaweSpeakerLabels.bindShortcut(1, 'b');
    MaweContextMenus.showContextMenu(100, 100, 0);
  });
  const slot = page.locator('[data-speaker-context-slot="1"]');
  await expect(slot).toHaveAccessibleName(/同名（b）.*Ctrl\+Shift\+U/);
  await slot.press('Enter');
  expect(await page.evaluate(() => MaweBoot.DATA.tracks[0].segments[0].speaker)).toBe('b');
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await page.locator('.speaker-context-menu .ctxmenu-submenu-toggle').click();
  await expect(page.locator('[data-speaker-context-identity="b"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.speaker-context-menu').getByText('管理说话人').click();
  await expect(page.locator('#speaker-new-name')).toBeFocused();
  await expect(page.locator('#speaker-manager-slots kbd').first()).toContainText('Ctrl+Shift+U');
});
