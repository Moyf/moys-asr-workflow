import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { importProject, cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload, makeTempDir, startServer } from './helpers.mjs';

let dir, server;
test.beforeAll(async () => {
  dir = makeTempDir('editor-context-hints');
  const media = join(dir, 'synthetic.mp4');
  execFileSync(process.env.FFMPEG_PATH || 'ffmpeg', ['-hide_banner', '-loglevel', 'error',
    '-f', 'lavfi', '-i', 'color=c=0x182036:s=640x360:r=25:d=6', '-c:v', 'libx264', '-y', media]);
  const project = join(dir, 'context-hints.mosp');
  writeFileSync(project, JSON.stringify(importProject({
    media: 'synthetic.mp4',
    segments: [
      { id: 'opening', start: 200, end: 1800, text: 'Opening without timings' },
      { id: 'with-words', start: 2200, end: 4200, text: 'Timed phrase', items: [
        { text: 'Timed', start: 2300, end: 2800 },
      ] },
    ],
    multi_subtitle: { enabled: true, display_mode: 'both',
      tracks: [{ id: 'translation', role: 'extension', segments: [
        { id: 'secondary', start: 200, end: 1800, text: '对应副字幕' },
      ] }],
      bindings: [{ id: 'pair', track_id: 'translation', main_segment_ids: ['opening'],
        extension_segment_ids: ['secondary'], start_offset_ms: 0, end_offset_ms: 0 }],
    },
    waveform: generateWaveformPayload(6000),
  }).project));
  server = await startServer(project, media, await findFreePort());
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(dir); });
test.beforeEach(async ({ page }) => {
  await disableOnboarding(page, { skipNewFeatures: true });
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({
    autoSaveProject: false, selectBoundSubtitlePair: true, clickBehavior: 'select-only',
    cueListAutoScrollOnClick: false, autoSnapAdjacentCues: true,
  })));
  await page.goto(server.url);
  await page.waitForFunction(() => window.MaweCoreState?.player?.videoWidth > 0);
  await expect(page.locator('.waveform-row').first()).toBeVisible();
  expect((await snapshot(page)).dirty).toBe(false);
});

const hints = {
  ass: '已选中这句。再拖一次可调整 ASS 位置。',
  words: '这句没有可显示的字词时间码，仍可调整整句。',
  main: '已同时选中绑定的副字幕。编辑区仍是你点的主字幕。',
  extension: '已同时选中绑定的主字幕。编辑区仍是你点的副字幕。',
};
const hint = (page, key) => page.locator('.hint-card').filter({ hasText: hints[key] });
const seen = (page, id) => page.evaluate(id => localStorage.getItem(`maw.editor.context-hint.${id}.v1`), id);
const fingerprint = page => page.evaluate(() => MaweState.projectFingerprint());
const snapshot = page => page.evaluate(() => ({
  kind: MaweCuePanel.getCurrentCuePanelTarget()?.kind ?? null,
  cue: MaweCuePanel.getCurrentCuePanelTarget()?.segment.id ?? null,
  main: [...MaweState.selection.indices('main')],
  extension: [...MaweState.selection.indices('extension')],
  pos: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].assOverride?.pos ?? null,
  undo: MaweHistory.editorHistory.undoLength(), dirty: MaweServerSave.hasUnsavedProjectChanges(),
}));
const snap = (page, info, name) => page.screenshot({ path: info.outputPath(name), animations: 'disabled' });
const rowMain = (page, index) => page.locator(`.multi-dual-cue[data-main-idx="${index}"] .multi-cue-column.main`);
const rowExtension = page => page.locator('.multi-dual-cue[data-ext-idx="0"] .multi-cue-column.extension');

test('ASS context: actual first drag explains selection; a click, Escape and an edit do not teach', async ({ page }, info) => {
  await page.evaluate(async () => {
    await MaweAssFontAliases?.ensureCoverage?.();
    await MaweAssFontAliases?.whenReady?.();
    await loadAssStyleLibrary({ force: true });
    ASS_STYLE_LIBRARY = AsrEditorUtils.defaultAssStyleLibrary();
    Object.assign(MaweSettings.EDITOR_SETTINGS, { assMode: true, assFrameAutoRender: false });
    MaweDom.overlayToggle.checked = true;
    MaweCoreState.player.currentTime = 1;
    MaweSelection.clearSelection();
    MawePlaybackLoop.refreshSubtitlePreview(1000, 0);
  });
  const box = page.locator('.ass-cue-drag-target[data-track-kind="main"][data-cue-id="opening"]');
  await expect(box).toBeVisible();
  const count = (await snapshot(page)).undo;
  // ASS mode is itself saved with the v2 project. Compare after enabling it.
  const beforeGesture = await fingerprint(page);
  await box.click();
  await expect(hint(page, 'ass')).toHaveCount(0);
  const deselect = () => page.evaluate(() => MaweSelection.clearSelection());
  const hold = async () => {
    const r = await box.boundingBox();
    expect(r).not.toBeNull();
    const x = r.x + r.width / 2, y = r.y + r.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 24, y - 12, { steps: 4 });
  };
  await deselect();
  await hold();
  await page.keyboard.press('Escape');
  await page.mouse.up();
  expect(await seen(page, 'ass-preview-select-drag')).toBeNull();
  await deselect();
  await snap(page, info, 'ass-before-action.png');
  await hold();
  expect(await seen(page, 'ass-preview-select-drag')).toBeNull();
  await page.mouse.up();
  await expect(hint(page, 'ass')).toBeVisible();
  await snap(page, info, 'ass-after.png');
  expect(await snapshot(page)).toMatchObject({ cue: 'opening', pos: null, undo: count });
  expect(await fingerprint(page)).toEqual(beforeGesture);
  await hint(page, 'ass').getByRole('button', { name: '关闭' }).click();
  await hold();
  await page.mouse.up();
  expect((await snapshot(page)).pos).not.toBeNull();
  await expect(hint(page, 'ass')).toHaveCount(0);
});

test('word timing context: Q on a visible cue with no words, but not when no cue, valid words, or restoration', async ({ page }, info) => {
  const quick = page.locator('#word-timing-quick-toggle');
  await quick.click();
  expect(await seen(page, 'word-timing-missing-on-cue')).toBeNull();
  await quick.click();
  await page.evaluate(() => {
    MaweSelection.selectOnly(1);
    MaweCoreState.waveformEditor.revealTime(2700, true);
  });
  await quick.click();
  await expect(page.locator('.waveform-word-block[data-segment-idx="1"]').first()).toBeVisible();
  expect(await seen(page, 'word-timing-missing-on-cue')).toBeNull();
  await quick.click();
  await page.evaluate(() => {
    MaweSelection.selectOnly(0);
    MaweCoreState.waveformEditor.revealTime(1000, true);
    MaweWordTiming.setEnabled(true);
  });
  await expect(quick).toHaveAttribute('aria-pressed', 'true');
  // The toggle can change project display settings. Compare with the same mode
  // enabled via restoration, which must never display a teaching hint.
  const restored = await fingerprint(page);
  expect(await seen(page, 'word-timing-missing-on-cue')).toBeNull();
  await quick.click();
  await snap(page, info, 'words-before-action.png');
  await page.keyboard.press('q');
  await expect(hint(page, 'words')).toBeVisible();
  await snap(page, info, 'words-after.png');
  expect(await snapshot(page)).toMatchObject({ cue: 'opening', kind: 'main', pos: null, undo: 0 });
  expect(await fingerprint(page)).toEqual(restored);
  await page.reload();
  await page.waitForFunction(() => window.MaweCoreState?.player?.videoWidth > 0);
  await page.evaluate(() => MaweSelection.selectOnly(0));
  await quick.click();
  await expect(hint(page, 'words')).toHaveCount(0);
});

for (const kind of ['main', 'extension']) {
  test(`bound selection context: a click adds its counterpart and keeps ${kind} focused`, async ({ page }, info) => {
    await page.evaluate(() => MaweSelection.selectOnly(0));
    expect(await seen(page, 'bound-cue-selection')).toBeNull();
    await page.evaluate(() => MaweSelection.clearSelection());
    const target = kind === 'main' ? rowMain(page, 0) : rowExtension(page);
    await snap(page, info, `pair-${kind}-before-action.png`);
    await target.click();
    await expect(hint(page, kind)).toBeVisible();
    await snap(page, info, `pair-${kind}-after.png`);
    expect(await snapshot(page)).toMatchObject({ kind, cue: kind === 'main' ? 'opening' : 'secondary',
      main: [0], extension: [0], undo: 0, dirty: false });
    await hint(page, kind).getByRole('button', { name: '关闭' }).click();
    await page.evaluate(() => MaweSelection.clearSelection());
    await target.click();
    await expect(hint(page, kind)).toHaveCount(0);
  });
}

test('bound selection context: skips unmatched, modifier and disabled pairing; ordinary waveform click still teaches', async ({ page }) => {
  await rowMain(page, 1).click();
  expect(await seen(page, 'bound-cue-selection')).toBeNull();
  await rowMain(page, 0).click({ modifiers: ['Control'] });
  expect(await seen(page, 'bound-cue-selection')).toBeNull();
  await page.evaluate(() => {
    MaweSelection.clearSelection();
    MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair = false;
  });
  await rowExtension(page).click();
  expect(await seen(page, 'bound-cue-selection')).toBeNull();
  await page.evaluate(() => {
    MaweSelection.clearSelection();
    MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair = true;
  });
  const wave = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  await wave.click();
  await expect(hint(page, 'main')).toBeVisible();
  expect(await snapshot(page)).toMatchObject({ kind: 'main', cue: 'opening', main: [0], extension: [0], undo: 0 });
});

test('bound selection on the waveform still teaches when the list only shows primary subtitles', async ({ page }) => {
  await page.locator('#multi-subtitle-display-mode').evaluate(select => {
    select.value = 'main';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(rowExtension(page)).toHaveCount(0);
  await expect(page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]').first()).toBeInViewport();
  await page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first().click();
  expect(await snapshot(page)).toMatchObject({ kind: 'main', cue: 'opening', main: [0], extension: [0] });
  await expect(hint(page, 'main')).toBeVisible();
});
