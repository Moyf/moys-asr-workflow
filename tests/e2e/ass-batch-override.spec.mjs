import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importProject, cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload, makeTempDir, startServer } from './helpers.mjs';

let dir, server, media, project;
// The system font inventory is independent of the project. Reuse only the
// response body in this worker, with a fresh page and server for every test.
let fontInventory;
const style = page => page.locator('#cue-ass-style');
const field = (page, name) => page.locator('#ass-cue-' + name);
const undo = (page, text) => page.locator('.hint-card').filter({ hasText: text }).locator('.hint-undo');
const cueStyles = (page, role) => page.evaluate(role => {
  const data = MaweBoot.DATA;
  const track = role === 'main' ? AsrEditorUtils.getMainTrack(data)
    : role === 'secondary' ? MaweMultiSubtitleCore.getActiveExtensionTrack() : AsrEditorUtils.getOverlayTrack(data);
  return track.segments.map(cue => {
    const entry = data.cue_styles?.find(item => item.id === cue.cue_style_id);
    return { styleId: entry?.style.id ?? null, assOverride: cue.assOverride ?? null };
  });
}, role);
const main = async page => (await cueStyles(page, 'main')).map(s => [s.styleId, s.assOverride]);
async function enter(page, name, value) {
  await field(page, name).fill(String(value));
  await field(page, name).press('Tab');
}

test.beforeAll(() => {
  dir = makeTempDir('batch-cue-ass');
  media = join(dir, 'coast.mp4');
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'color=black:s=640x360:r=25:d=6', '-c:v', 'libx264', '-y', media]);
});
test.afterAll(() => { if (dir) cleanupTempDir(dir); });
test.afterEach(async () => { await server?.stop(); server = null; });

test.beforeEach(async ({ page }, info) => {
  project = join(dir, 'demo-' + info.testId + '.mosp');
  const cues = id => ['沿着海岸线', '风吹向远方', '回到港口'].map((text, i) => ({
    id: id + i, start: 2000 * i, end: 2000 * i + 1800, text: id + text,
  }));
  writeFileSync(project, JSON.stringify(importProject({
    media: 'coast.mp4', waveform: generateWaveformPayload(6000), segments: cues('main'),
    multi_subtitle: { enabled: true, display_mode: 'both', active_track_id: 'second',
      tracks: [{ id: 'second', name: '副字幕', segments: cues('sub') }],
      bindings: [{ id: 'pair', track_id: 'second', main_segment_ids: ['main0'], extension_segment_ids: ['sub0'] }] },
    overlay_track: { enabled: true, segments: cues('note') },
  }).project));
  server = await startServer(project, media, await findFreePort());
  await disableOnboarding(page, { skipNewFeatures: true });
  let captured;
  const coverageUrl = new URL('/api/ass-font-coverage', server.url).href;
  if (fontInventory) {
    await page.route(coverageUrl, route => route.fulfill({ json: fontInventory }), { times: 1 });
  } else {
    page.on('response', response => {
      if (!captured && response.ok() && response.url() === coverageUrl) captured = response;
    });
  }
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1',
    JSON.stringify({ autoSaveProject: false, projectBackupEnabled: false, assMode: true, assFrameAutoRender: false })));
  await page.goto(server.url);
  await page.waitForFunction(() => window.MaweCoreState?.player?.videoWidth > 0 && window.MaweAssCuePosition);
  await page.evaluate(async () => {
    await window.MaweAssFontAliases?.ensureCoverage?.();
    await window.MaweAssFontAliases?.whenReady?.();
    await loadAssStyleLibrary({ force: true });
    ASS_STYLE_LIBRARY = AsrEditorUtils.defaultAssStyleLibrary();
    Object.assign(MaweSettings.EDITOR_SETTINGS, { assMode: true, selectBoundSubtitlePair: true });
    MaweDom.overlayToggle.checked = true;
    MaweCoreState.player.currentTime = 1;
    MaweSelection.selectOnly(0);
    MaweSelection.addManyToSelection([1]);
    MawePlaybackLoop.refreshSubtitlePreview(1000, 0);
  });
  if (captured && await page.evaluate(() => window.MaweAssFontAliases?.coverageAvailable?.())) {
    const data = await captured.json().catch(() => null);
    if (data?.faces?.length) fontInventory = data;
  }
});

test('mixed styles change as one reversible command, without geometry or linked-track changes', async ({ page }) => {
  await page.evaluate(() => {
    const [first, second] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    first.cue_style_id = 'pinned-first';
    MaweBoot.DATA.cue_styles = [{ id: first.cue_style_id, style: {
      ...MaweAssStorageWiring.styles().find(s => s.id === 'ass'), fontSize: 73,
    } }];
    first.assOverride = { pos: { x: 100, y: 200 }, scale: 1.1 };
    second.assOverride = { pos: { x: 150, y: 200 }, scale: 1.2 };
    MaweCuePanel.renderCurrentCuePanel();
  });
  const original = await main(page);
  await expect(style(page)).toHaveValue('__mixed');
  await expect(field(page, 'x')).toHaveValue('');
  await expect(field(page, 'y')).toHaveValue('200');
  await expect(field(page, 'scale')).toHaveValue('');
  await style(page).selectOption('ass');
  const applied = original.map((item, i) => i < 2 ? ['ass', item[1]] : item);
  expect(await main(page)).toEqual(applied);
  expect(await page.evaluate(() => {
    const [first, second] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    const entry = MaweBoot.DATA.cue_styles.find(item => item.id === first.cue_style_id);
    return first.cue_style_id === second.cue_style_id && entry?.library_id === 'ass' &&
      !first.assStyle && !second.assStyle && !MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].cue_style_id &&
      !AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].cue_style_id;
  })).toBe(true);
  await undo(page, '已修改 2 条字幕的 ASS 样式').click();
  expect(await main(page)).toEqual(original);
  expect(await page.evaluate(() => {
    const id = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].cue_style_id;
    return MaweBoot.DATA.cue_styles.find(item => item.id === id).style.fontSize;
  })).toBe(73);
  await page.keyboard.press('Control+Shift+z');
  expect(await main(page)).toEqual(applied);
  await style(page).selectOption('');
  expect((await main(page)).map(item => item[0])).toEqual([null, null, null]);
  await style(page).blur();
  await page.keyboard.press('Control+z');
  expect(await main(page)).toEqual(applied);
});

test('pinning one cue after a batch selection leaves the other following the library', async ({ page }) => {
  await style(page).selectOption('ass');
  await expect(style(page).locator('option[value=":pin"]')).toHaveCount(0);
  await page.evaluate(() => MaweSelection.selectOnly(0));
  await style(page).selectOption(':pin');
  const [pinned, following] = await page.evaluate(() => {
    const data = MaweBoot.DATA;
    return AsrEditorUtils.getMainTrack(data).segments.slice(0, 2)
      .map(cue => data.cue_styles.find(item => item.id === cue.cue_style_id));
  });
  expect(pinned.library_id).toBeFalsy();
  expect(following.library_id).toBe('ass');
  expect(pinned.style).toEqual(following.style);
  expect(pinned.id).not.toBe(following.id);
});

test('numeric edits keep other axes and distinct styles; preview, export and re-open agree', async ({ page }) => {
  await page.evaluate(() => {
    const [first, second] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    first.assOverride = { pos: { x: 111, y: 155 } };
    second.assOverride = { pos: { x: 222, y: 165 } };
    second.cue_style_id = 'pinned-second';
    MaweBoot.DATA.cue_styles = [{ id: second.cue_style_id,
      style: structuredClone(MaweAssStorageWiring.styles().find(s => s.id === 'ass-extension')) }];
    MaweCuePanel.renderCurrentCuePanel();
  });
  await enter(page, 'x', 320);
  const previous = await main(page);
  expect(previous).toEqual([[null, { pos: { x: 320, y: 155 } }], ['ass-extension', { pos: { x: 320, y: 165 } }], [null, null]]);
  await enter(page, 'scale', 1.25);
  const changed = await main(page);
  expect(changed).toEqual([[null, { pos: { x: 320, y: 155 }, scale: 1.25 }],
    ['ass-extension', { pos: { x: 320, y: 165 }, scale: 1.25 }], [null, null]]);
  const rendered = await page.evaluate(() => {
    MawePlaybackLoop.refreshSubtitlePreview(1000, 0);
    return {
      anchor: MaweAssCanvas.lastRender.tracks.find(t => t.role === 'main').anchor,
      lines: MaweExportSrt.buildAss().split('\n').filter(line => line.startsWith('Dialogue:') && line.includes('main')),
    };
  });
  expect(rendered.anchor).toEqual({ x: 320, y: 155 });
  expect(rendered.lines[0]).toContain('\\pos(320,155)');
  expect(rendered.lines[1]).toContain('\\pos(320,165)');
  await field(page, 'scale-reset').click();
  expect(await main(page)).toEqual(previous);
  await undo(page, '已修改 2 条字幕的 ASS 大小').last().click();
  expect(await main(page)).toEqual(changed);
  await field(page, 'reset').click();
  expect((await main(page))[0][1]).toEqual({ scale: 1.25 });
  await page.locator('#undo-btn').click();
  expect(await main(page)).toEqual(changed);
  expect(await page.evaluate(() => MaweProjectSave.saveProjectToServer({ silent: true }))).toBe(true);
  await server.stop();
  server = await startServer(project, media, await findFreePort());
  await page.goto(server.url);
  await page.waitForFunction(() => window.MaweBoot?.DATA && AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length === 3);
  expect(await main(page)).toEqual(changed);
});

test('automatic anchors, skipped disabled cues, stale toast and no-op reset', async ({ page }) => {
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2].disabled = true;
    MaweState.selection.add('main', 2);
    MaweCuePanel.renderCurrentCuePanel();
  });
  await expect(page.locator('#cue-ass-style-label')).toContainText('跳过 1 条');
  await expect(field(page, 'reset')).toBeDisabled();
  await expect(field(page, 'scale-reset')).toBeDisabled();
  await style(page).selectOption('ass');
  const stale = undo(page, '已修改 2 条字幕的 ASS 样式');
  await expect(stale).toBeVisible();
  await stale.evaluate(button => { window.previousAssUndo = button; });
  await enter(page, 'x', 280);
  const result = await main(page);
  expect(result.slice(0, 2).map(item => item[1].pos.x)).toEqual([280, 280]);
  expect(result[2]).toEqual([null, null]);
  expect(await page.evaluate(() => previousAssUndo.disabled || !previousAssUndo.isConnected)).toBe(true);
  await page.locator('#undo-btn').click();
  expect(await main(page)).toEqual([['ass', null], ['ass', null], [null, null]]);
  await style(page).selectOption('ass');
  await page.locator('#undo-btn').click();
  expect(await main(page)).toEqual([[null, null], [null, null], [null, null]]);
});

test('secondary and overlay both support independent position and scale in v2', async ({ page }) => {
  await page.evaluate(() => {
    MaweSelection.selectOnlyExtension(0);
    MaweSelection.selectExtensionRange(0, 1);
    MAWE_I18N.applyLanguage('en');
  });
  await expect(field(page, 'scale')).toBeEnabled();
  await expect(style(page)).toHaveAccessibleName('ASS style · 2 cues');
  await style(page).selectOption('ass');
  await enter(page, 'y', 125);
  await enter(page, 'scale', 1.35);
  const secondary = await cueStyles(page, 'secondary');
  expect(secondary.map(s => s.assOverride?.scale ?? null)).toEqual([1.35, 1.35, null]);
  expect(secondary.map(s => s.styleId)).toEqual(['ass', 'ass', null]);
  expect(secondary.map(s => s.assOverride?.pos.y ?? null)).toEqual([125, 125, null]);
  await page.locator('.overlay-track-cue[data-overlay-idx="0"] .text').click();
  await page.locator('.overlay-track-cue[data-overlay-idx="1"] .text').click({ modifiers: ['Shift'] });
  await style(page).selectOption('ass-extension');
  await enter(page, 'scale', 1.5);
  await enter(page, 'x', 200);
  const overlays = await cueStyles(page, 'overlay');
  expect(overlays.map(s => s.styleId)).toEqual(['ass-extension', 'ass-extension', null]);
  expect(overlays.map(s => s.assOverride ?? null)).toMatchObject([{ scale: 1.5, pos: { x: 200 } }, { scale: 1.5, pos: { x: 200 } }, null]);
  expect(await main(page)).toEqual([[null, null], [null, null], [null, null]]);
  expect(await page.evaluate(() => MaweProjectSave.saveProjectToServer({ silent: true }))).toBe(true);
  await server.stop();
  server = await startServer(project, media, await findFreePort());
  await page.goto(server.url);
  await page.waitForFunction(() => window.MaweBoot?.DATA && AsrEditorUtils.getOverlayTrack(MaweBoot.DATA)?.segments.length === 3);
  expect(await cueStyles(page, 'secondary')).toEqual(secondary);
  expect(await cueStyles(page, 'overlay')).toEqual(overlays);
});

test('nudging one axis preserves distinct fractional coordinates on the other', async ({ page }) => {
  await page.evaluate(() => {
    const [first, second] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    first.assOverride = { pos: { x: 212.25, y: 140 } };
    second.assOverride = { pos: { x: 212.35, y: 155 } };
    MaweCuePanel.renderCurrentCuePanel();
  });
  await expect(field(page, 'x')).toHaveValue('');
  await field(page, 'x').press('ArrowUp');
  expect(await main(page)).toEqual([
    [null, { pos: { x: 212.25, y: 139 } }],
    [null, { pos: { x: 212.35, y: 154 } }],
    [null, null],
  ]);
});

test('batch ASS labels and placeholders follow the editor language toggle', async ({ page }) => {
  const toggle = page.locator('#language-toggle');
  const panel = field(page, 'position');
  const placeholder = (name, value) => expect(field(page, name)).toHaveAttribute('placeholder', value);
  await expect(panel).toHaveAttribute('aria-label', '主字幕 ASS 定位');
  await expect(style(page)).toHaveAccessibleName('ASS 样式 · 2 条');
  await placeholder('x', '自动');
  await page.locator('#editor-settings-toggle').click();
  await toggle.selectOption('en');
  await expect(panel).toHaveAttribute('aria-label', 'Main ASS cue positioning');
  await expect(style(page)).toHaveAccessibleName('ASS style · 2 cues');
  await placeholder('x', 'Auto');
  await page.evaluate(() => {
    MaweSelection.selectOnlyExtension(0);
    MaweSelection.selectExtensionRange(0, 1);
  });
  await expect(panel).toHaveAttribute('aria-label', 'Secondary ASS cue positioning');
  await expect(field(page, 'scale')).toBeEnabled();
  await expect(field(page, 'scale')).toHaveValue('1.00');
  await toggle.selectOption('zh');
  await expect(panel).toHaveAttribute('aria-label', '副字幕 ASS 定位');
  await expect(field(page, 'scale')).toHaveValue('1.00');
  await placeholder('x', '自动');
  await toggle.selectOption('en');
  await page.locator('#editor-settings-close').click();
  await page.locator('.overlay-track-cue[data-overlay-idx="0"] .text').click();
  await page.locator('.overlay-track-cue[data-overlay-idx="1"] .text').click({ modifiers: ['Shift'] });
  await expect(panel).toHaveAttribute('aria-label', 'Overlay ASS cue positioning');
  await expect(field(page, 'scale')).toBeEnabled();
  await expect(field(page, 'scale')).toHaveValue('1.00');
});

test('a blank automatic cue does not block independent ASS edits', async ({ page }) => {
  await page.evaluate(() => {
    MaweSelection.addManyToSelection([2]);
    const [, blank, explicitlyPositionedBlank] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    blank.text = '   ';
    explicitlyPositionedBlank.text = '';
    explicitlyPositionedBlank.assOverride = { pos: { x: 110, y: 165 } };
    MaweCuePanel.renderCurrentCuePanel();
    MawePlaybackLoop.refreshSubtitlePreview(1000, 0);
  });
  const original = await main(page);
  await style(page).selectOption('ass');
  const styled = original.map(([, override]) => ['ass', override]);
  expect(await main(page)).toEqual(styled);
  await expect(undo(page, '已修改 3 条字幕的 ASS 样式')).toBeVisible();

  await enter(page, 'scale', 1.25);
  const scaled = styled.map(([id, override]) => [id, { ...override, scale: 1.25 }]);
  expect(await main(page)).toEqual(scaled);
  await expect(undo(page, '已修改 3 条字幕的 ASS 大小')).toBeVisible();

  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(1).map(s => s.text))).toEqual(['   ', '']);
  await enter(page, 'x', 320);
  const positioned = await main(page);
  expect(positioned[0][1]).toMatchObject({ scale: 1.25, pos: { x: 320, y: expect.any(Number) } });
  expect(positioned[1]).toEqual(scaled[1]);
  expect(positioned[2]).toEqual(['ass', { scale: 1.25, pos: { x: 320, y: 165 } }]);
  const exported = await page.evaluate(() => MaweExportSrt.buildAss().split('\n')
    .find(line => line.startsWith('Dialogue:') && line.includes('main沿着海岸线')));
  expect(exported).toContain('\\pos(320,');

  await undo(page, '已修改 2 条字幕的 ASS 位置，跳过 1 条').click();
  expect(await main(page)).toEqual(scaled);
  await page.keyboard.press('Control+Shift+z');
  expect(await main(page)).toEqual(positioned);
});

test('explicit secondary edits skip a highlighted partner and keep primary cues intact', async ({ page }) => {
  await page.locator('.multi-cue-column.main').first().click();
  for (const index of [1, 2]) {
    await page.locator('.multi-dual-cue[data-ext-idx="' + index + '"] .multi-cue-column.extension .text')
      .click({ modifiers: ['ControlOrMeta'] });
  }
  await expect(style(page)).toHaveAccessibleName('ASS 样式 · 2 条，跳过 1 条');
  await enter(page, 'scale', 1.2);
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments
    .map(s => s.assOverride?.scale ?? null))).toEqual([null, 1.2, 1.2]);
  expect(await main(page)).toEqual([[null, null], [null, null], [null, null]]);
});

test('hiding a disabled non-current cue refreshes batch fields without replacing the current text', async ({ page }) => {
  await page.evaluate(() => {
    const cues = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    cues[2].disabled = true;
    MaweSelection.selectOnly(2);
    MaweSelection.addManyToSelection([1]);
  });
  await expect(style(page)).toHaveAccessibleName('ASS 样式 · 1 条，跳过 1 条');
  await expect(field(page, 'position')).toBeVisible();
  await page.locator('#hide-disabled-toggle').evaluate(el => el.click());
  await expect(style(page)).toHaveAccessibleName('单句 ASS 样式');
  await expect(field(page, 'position')).toBeHidden();
  await expect(page.locator('#cue-panel-text')).toHaveValue('main风吹向远方');
});

test('Undo of a single style restores the active primary and linked secondary selection', async ({ page }) => {
  await page.locator('.multi-cue-column.main').first().click();
  const selection = () => page.evaluate(() => MaweState.selection.snapshot());
  const before = await selection();
  await style(page).selectOption('ass');
  await page.locator('#undo-btn').click();
  expect(await selection()).toEqual(before);
  await expect(page.locator('#cue-panel-text')).toHaveValue('main沿着海岸线');
});
