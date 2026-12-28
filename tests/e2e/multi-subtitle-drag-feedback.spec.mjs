import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDir, closeSettingsPanels, disableOnboarding, findFreePort, generateWav,
  generateWaveformPayload, makeTempDir, openSettingsPage, startServer,
} from './helpers.mjs';

const main = [
  { id: 'main-a', start: 1000, end: 2500, text: '主字幕 A', items: [] },
  { id: 'main-d', start: 6000, end: 7500, text: '主字幕 D', items: [] },
];
const extension = [
  { id: 'translation-b', start: 1000, end: 2500, text: 'Translation B', items: [] },
  { id: 'translation-c', start: 3200, end: 4000, text: 'Translation C',
    items: [{ start: 3200, end: 3800, text: 'Translation' }, { start: 3800, end: 4000, text: 'C' }] },
];
const bindings = [
  { id: 'a-b', track_id: 'en', main_segment_ids: ['main-a'], extension_segment_ids: ['translation-b'] },
  { id: 'd-c', track_id: 'en', main_segment_ids: ['main-d'], extension_segment_ids: ['translation-c'] },
];

let directory;
let server;
test.beforeAll(async () => {
  directory = makeTempDir('multi-subtitle-drag-feedback');
  const media = generateWav(join(directory, 'bilingual.wav'), 12);
  const project = join(directory, 'bilingual.json');
  writeFileSync(project, JSON.stringify({
    segments: main,
    waveform: generateWaveformPayload(12000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both', active_track_id: 'en',
      tracks: [{ id: 'en', role: 'extension', name: 'English', language: 'English', segments: extension }],
      bindings,
    },
  }));
  server = await startServer(project, media, await findFreePort());
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(directory); });

async function load(page, { crossTrackSnap = false, language = 'zh', url = server.url, selectBoundPair = false } = {}) {
  await disableOnboarding(page, { skipNewFeatures: true });
  // Most tests share one project fixture; only the dedicated autosave case writes it.
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
  await page.goto(url);
  await page.evaluate((lang) => window.MAWE_I18N.applyLanguage(lang), language);
  await page.locator('[data-waveform-mode="basic"]').click();
  await openSettingsPage(page, 'multi-subtitle');
  await page.locator('#multi-subtitle-select-bound-pair').setChecked(selectBoundPair);
  await page.locator('#multi-subtitle-cross-track-snap').setChecked(crossTrackSnap);
  await closeSettingsPanels(page);
}

async function readProject(page) {
  return page.evaluate(() => {
    const { segments, overlay_track, multi_subtitle } = MaweBoot.DATA;
    const cues = (track) => track.map(({ id, start, end, text, items }) => ({
      id, start, end, text,
      items: items?.map(({ start, end, text }) => ({ start, end, text })),
    }));
    return {
      main: cues(segments),
      extension: cues(multi_subtitle.tracks[0].segments),
      overlay: cues(overlay_track.segments),
      bindings: multi_subtitle.bindings.map(({ id, track_id, main_segment_ids, extension_segment_ids }) =>
        ({ id, track_id, main_segment_ids, extension_segment_ids })),
    };
  });
}

async function beginDrag(page, track, index = 0, modifier) {
  const indexAttr = track === 'extension' ? 'data-ext-idx' : 'data-idx';
  const block = page.locator(`.waveform-cue-block[data-track="${track}"][${indexAttr}="${index}"]`).first();
  await expect(block).toBeVisible();
  const box = await block.boundingBox();
  const pxPerMs = await block.evaluate((element) => {
    const row = element.closest('.waveform-row');
    return row.getBoundingClientRect().width / (Number(row.dataset.endMs) - Number(row.dataset.startMs));
  });
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  if (modifier) await page.keyboard.down(modifier);
  await page.mouse.move(x, y);
  await page.mouse.down();
  return {
    move: (ms, steps = 1) => page.mouse.move(x + ms * pxPerMs, y, { steps }),
    async release() {
      await page.mouse.up();
      if (modifier) await page.keyboard.up(modifier);
    },
    async cancel() {
      if (modifier) await page.keyboard.up(modifier);
      await page.keyboard.press('Escape');
      await page.mouse.up();
    },
  };
}

test('cross-track snapping changes the landing point independently of binding follow', async ({ page }) => {
  await load(page, { crossTrackSnap: true });
  const before = await readProject(page);
  const dragB = await beginDrag(page, 'extension');
  await dragB.move(50);
  await dragB.release();
  expect(await readProject(page)).toEqual(before);
  const dragA = await beginDrag(page, 'main');
  await dragA.move(50);
  await dragA.release();
  expect(await readProject(page)).toEqual(before);

  await openSettingsPage(page, 'multi-subtitle');
  await page.locator('#multi-subtitle-cross-track-snap').uncheck();
  await closeSettingsPanels(page);
  const freeB = await beginDrag(page, 'extension');
  await freeB.move(50);
  await freeB.release();
  const afterB = await readProject(page);
  expect(afterB.main).toEqual(before.main);
  expect(afterB.extension[0]).toMatchObject({ start: 1050, end: 2550 });
  expect(afterB.bindings).toEqual(before.bindings);

  const freeA = await beginDrag(page, 'main');
  await freeA.move(300);
  await freeA.release();
  const afterA = await readProject(page);
  expect(afterA.main[0]).toMatchObject({ start: 1300, end: 2800 });
  expect(afterA.extension[0]).toMatchObject({ start: 1350, end: 2850 });
  expect(afterA.bindings).toEqual(before.bindings);
  await expect(page.locator('.waveform-drag-feedback')).toBeHidden();
  await expect(page.locator('.hint-card', { hasText: /裁短|移除|解绑/ })).toHaveCount(0);
});

for (const [action, delta, label, message, modifier] of [
  ['shorten', 950, '将裁短', '已移动 2 条字幕，已裁短 1 条副字幕'],
  ['remove', 2000, 'Will remove and unbind', 'Moved 2 subtitles, Removed 1 secondary subtitle, Unbound 1 secondary subtitle', 'Alt'],
]) {
  test(`previews, commits and undoes a bound drag that would ${action} another translation`, async ({ page }) => {
    await load(page, { language: action === 'remove' ? 'en' : 'zh' });
    const before = await readProject(page);
    const drag = await beginDrag(page, 'main', 0, modifier);
    await drag.move(delta, 4);
    const panel = page.locator('.waveform-drag-feedback');
    const cue = panel.locator('[data-cue-id="translation-c"]');
    await expect(cue).toBeVisible();
    await expect(panel.locator('.waveform-drag-feedback-summary')).toHaveCount(0);
    await expect(cue.locator('strong')).toHaveText(label);
    await expect(cue).toContainText('Translation C');
    await expect(page.locator(`.waveform-drag-impact-range.${action}[data-cue-id="translation-c"]`)).toBeVisible();
    await expect(page.locator('.hint-card.hint-warning')).toHaveCount(0);
    if (action === 'remove') {
      await expect(page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="1"]')).toHaveCount(0);
    }

    // 只在本机显式打开时保留截图，避免把媒体/证据写入工作树源码。
    if (process.env.MAW_DRAG_FEEDBACK_SCREENSHOTS) {
      const spacing = await panel.evaluate((element) => {
        const panelRect = element.getBoundingClientRect();
        const toolbar = element.parentElement.querySelector('.waveform-toolbar').getBoundingClientRect();
        return { belowToolbar: panelRect.top - toolbar.bottom, fontSize: getComputedStyle(element).fontSize };
      });
      expect(spacing.belowToolbar).toBeGreaterThanOrEqual(8);
      console.log(`${action} preview geometry: ${JSON.stringify(spacing)}`);
      await page.locator('.waveform-pane').screenshot({ path: `.artifacts/drag-feedback-${action}.png` });
    }
    const preview = await readProject(page);
    await drag.release();
    await expect(panel).toBeHidden();
    await expect(page.locator('.waveform-drag-impact-range')).toHaveCount(0);
    const notice = page.locator('.hint-card.hint-warning');
    await expect(notice.locator('.hint-message')).toHaveText(message);
    await expect(notice.locator('.hint-undo')).toHaveText(action === 'remove' ? 'Undo' : '撤销');
    const after = await readProject(page);
    expect(after).toEqual(preview);
    const { start, end } = after.main[0];
    expect(Math.abs(start - (1000 + delta))).toBeLessThanOrEqual(20);
    expect(after.main[0]).toMatchObject({ id: 'main-a', text: '主字幕 A', end: start + 1500 });
    expect(after.main[1]).toEqual(before.main[1]);
    expect(after.extension[0]).toMatchObject({ id: 'translation-b', text: 'Translation B', start, end });
    expect(after.overlay).toEqual([]);
    if (action === 'shorten') {
      expect(after.extension[1]).toMatchObject({ id: 'translation-c', text: 'Translation C', start: end, end: 4000 });
      expect(after.bindings).toEqual(before.bindings);
    } else {
      expect(after.extension).toHaveLength(1);
      expect(after.bindings).toEqual(before.bindings.slice(0, 1));
    }
    await page.keyboard.press('ControlOrMeta+z');
    expect(await readProject(page)).toEqual(before);
  });
}

test('basic playback recenter remaps the impact overlay of a held drag', async ({ page }) => {
  await load(page);
  const before = await readProject(page);
  await page.evaluate(() => {
    const wave = MaweCoreState.waveformEditor;
    wave.settings.visibleSeconds = 6;
    wave.basicWindowStartMs = 0;
    wave.renderBasic();
  });
  const drag = await beginDrag(page, 'main', 0, 'Alt');
  await drag.move(2000, 4);
  const marker = page.locator('.waveform-drag-impact-range.remove[data-cue-id="translation-c"]');
  await expect(marker).toBeVisible();
  const result = await marker.evaluate(async (element) => {
    const wave = MaweCoreState.waveformEditor;
    const player = MaweCoreState.player;
    const row = element.closest('.waveform-row');
    const beforeLeft = parseFloat(element.style.left);
    await player.play();
    player.currentTime = 5;
    wave.manualFollowUntil = 0;
    wave.updatePlayback();
    const activeRow = wave.renderedRows[0];
    const impact = activeRow.querySelector('.waveform-drag-impact-range.remove[data-cue-id="translation-c"]');
    const result = { beforeLeft, afterLeft: parseFloat(impact.style.left),
      startMs: Number(activeRow.dataset.startMs), retained: activeRow === row };
    player.pause();
    return result;
  });
  expect(result.startMs).toBe(2000);
  expect(result.retained).toBe(true);
  expect(result.beforeLeft).toBeCloseTo(3200 / 6000 * 100, 2);
  expect(result.afterLeft).toBeCloseTo(20, 2);
  await drag.cancel();
  await expect(marker).toHaveCount(0);
  expect(await readProject(page)).toEqual(before);
});

test('removes conflict feedback and restores translations on drag-back and cancellation', async ({ page }) => {
  await load(page);
  const before = await readProject(page);
  const panel = page.locator('.waveform-drag-feedback');
  const drag = await beginDrag(page, 'main');
  await drag.move(2000, 4);
  await expect(panel).toContainText('将移除并解绑');
  await drag.move(0, 4);
  await expect(panel).toBeHidden();
  await expect(page.locator('.waveform-drag-impact-range')).toHaveCount(0);
  expect(await readProject(page)).toEqual(before);
  await drag.release();
  await expect(page.locator('.hint-card.hint-warning')).toHaveCount(0);

  const cancelled = await beginDrag(page, 'main');
  await cancelled.move(2000, 4);
  await expect(panel).toContainText('将移除并解绑');
  await cancelled.cancel();
  await expect(panel).toBeHidden();
  await expect(page.locator('.waveform-drag-impact-range')).toHaveCount(0);
  await expect(page.locator('.hint-card.hint-warning')).toHaveCount(0);
  expect(await readProject(page)).toEqual(before);
});

test('previews and reports shortening caused by moving a selected pair with Alt', async ({ page }) => {
  await load(page, { selectBoundPair: true });
  const before = await readProject(page);
  const panel = page.locator('.waveform-drag-feedback');
  const mark = page.locator('.waveform-drag-impact-range.shorten[data-cue-id="translation-c"]');
  const drag = await beginDrag(page, 'main', 0, 'Alt');
  await drag.move(950, 4);
  const preview = await readProject(page);
  expect(preview.extension[1]).toMatchObject({ start: preview.main[0].end, end: 4000 });
  expect(preview.extension[1].start).toBeGreaterThan(before.extension[1].start);
  await expect(panel.locator('[data-cue-id="translation-c"]')).toContainText('将裁短');
  await expect(mark).toBeVisible();
  await drag.move(0, 4);
  await expect(panel).toBeHidden();
  await expect(mark).toHaveCount(0);
  expect(await readProject(page)).toEqual(before);
  await drag.move(950, 4);
  await expect(mark).toBeVisible();
  await drag.release();
  await expect(panel).toBeHidden();
  await expect(mark).toHaveCount(0);
  const notice = page.locator('.hint-card.hint-warning');
  await expect(notice.locator('.hint-message')).toHaveText('已移动 2 条字幕，已裁短 1 条副字幕');
  expect(await readProject(page)).toEqual(preview);
  await notice.locator('.hint-undo').click();
  expect(await readProject(page)).toEqual(before);
});

test('does not report an intermediate shortening overwritten by another bound follower', async ({ page }) => {
  const mainCues = [
    { ...main[0], end: 2000 },
    { ...main[1], start: 2500, end: 3500 },
  ];
  const translations = [
    { ...extension[0], end: 2000 },
    { ...extension[1], start: 2500, end: 3500, items: [] },
    { id: 'distant', start: 9000, end: 10000, text: 'Distant translation', items: [] },
  ];
  const media = generateWav(join(directory, 'followers.wav'), 12);
  const project = join(directory, 'followers.json');
  writeFileSync(project, JSON.stringify({
    segments: mainCues,
    waveform: generateWaveformPayload(12000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both', active_track_id: 'en',
      tracks: [{ id: 'en', role: 'extension', name: 'English', segments: translations }],
      bindings,
    },
  }));
  const fixture = await startServer(project, media, await findFreePort());
  try {
    await load(page, { url: fixture.url });
    const before = await readProject(page);
    const blocks = (track) => page.locator(`.waveform-cue-block[data-track="${track}"]`);
    await blocks('main').filter({ hasText: '主字幕 A' }).first().click();
    await blocks('main').filter({ hasText: '主字幕 D' }).first().click({ modifiers: ['ControlOrMeta'] });
    await blocks('extension').filter({ hasText: 'Distant translation' }).first().click({ modifiers: ['ControlOrMeta'] });
    const drag = await beginDrag(page, 'main');
    await drag.move(1000, 4);
    const preview = await readProject(page);
    const delta = preview.main[0].start - before.main[0].start;
    expect(Math.abs(delta - 1000)).toBeLessThanOrEqual(20);
    const moved = (cue) => ({ ...cue, start: cue.start + delta, end: cue.end + delta });
    expect(preview).toMatchObject({
      main: before.main.map(moved), extension: before.extension.map(moved), bindings: before.bindings,
    });
    await expect(page.locator('.waveform-drag-feedback')).toBeHidden();
    await expect(page.locator('.waveform-drag-impact-range')).toHaveCount(0);
    await drag.release();
    // Include the two bound followers as well as the three selected cues.
    const message = page.locator('.hint-card.hint-success .hint-message');
    await expect(message).toBeVisible();
    await expect(message).toHaveText('已移动 5 条字幕');
    await expect(page.locator('.hint-card.hint-warning')).toHaveCount(0);
    expect(await readProject(page)).toEqual(preview);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await readProject(page)).toEqual(before);
  } finally {
    await fixture.stop();
  }
});

test('keeps Shift drags on the main track while overlap is disabled', async ({ page }) => {
  await load(page, { crossTrackSnap: true });
  const toggle = page.locator('#overlay-quick-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(() => {
    MaweBoot.DATA.segments[0].end = 2503;
    MaweBoot.DATA.segments[0].items = [{ start: 1000, end: 2503, text: '主字幕 A' }];
    MaweBoot.DATA.segments[1].start = 6007;
    MaweBoot.DATA.overlay_track.segments.push({ id: 'hidden-overlay', start: 9000, end: 10500, text: '隐藏的叠加字幕' });
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  const before = await readProject(page);
  const mainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]', { hasText: '主字幕 A' }).first();
  await mainBlock.click();
  const range = await beginDrag(page, 'main', 1, 'Shift');
  await range.release();
  expect(await page.evaluate(() => [...MaweSelection.selectedIdxs])).toEqual([0, 1]);

  const drag = await beginDrag(page, 'main', 0, 'Shift');
  await drag.move(50);
  expect((await readProject(page)).main[0].start).toBe(1050);
  await drag.move(5000, 12);
  await expect(mainBlock).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.waveform-cue-block[data-track="overlay"]')).toHaveCount(0);
  await expect(page.locator('.waveform-drag-impact-range.unbind')).toHaveCount(0);
  const preview = await readProject(page);
  expect(preview).toMatchObject({
    main: [{ ...before.main[0], start: 4504, end: 6007,
      items: [{ start: 4504, end: 6007, text: '主字幕 A' }] }, before.main[1]],
    overlay: before.overlay,
    bindings: before.bindings,
  });
  await drag.release();
  expect(await readProject(page)).toEqual({
    ...preview,
    extension: [...preview.extension].sort((a, b) => a.start - b.start),
  });
  await page.keyboard.press('ControlOrMeta+z');
  expect(await readProject(page)).toEqual(before);

  const backward = await beginDrag(page, 'main', 1, 'Shift');
  await backward.move(-5000, 12);
  await backward.release();
  const savedMain = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()).segments.map(({ start, end }) => [start, end]));
  expect(savedMain).toEqual([[1000, 2503], [2503, 3996]]);
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
});

test('previews and undoes only the final Shift transfer and unbinding', async ({ page }) => {
  await load(page);
  await page.locator('#overlay-quick-toggle').click();
  const before = await readProject(page);
  const panel = page.locator('.waveform-drag-feedback');
  const mark = page.locator('.waveform-drag-impact-range.unbind[data-cue-id="translation-b"]');
  const transferMessage = '已转为叠加字幕并解除副字幕绑定';
  const transferHint = page.locator('.hint-card', { hasText: transferMessage });
  const shiftClick = await beginDrag(page, 'main', 0, 'Shift');
  await shiftClick.release();
  const staysMain = await beginDrag(page, 'main', 0, 'Shift');
  await staysMain.move(300);
  await expect(panel).toBeHidden();
  await staysMain.release();
  await expect(transferHint).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await readProject(page)).toEqual(before);

  const roundTrip = await beginDrag(page, 'main', 0, 'Shift');
  await roundTrip.move(5000, 12);
  await expect(panel.locator('[data-cue-id="main-a"]')).toContainText('将转为叠加字幕');
  await expect(panel.locator('[data-cue-id="translation-b"]')).toContainText('将解绑');
  await expect(mark).toBeVisible();
  await roundTrip.move(0, 12);
  await expect(panel).toBeHidden();
  await expect(mark).toHaveCount(0);
  const returned = await readProject(page);
  expect(returned).toMatchObject({ overlay: [], bindings: before.bindings });
  expect(returned.main[1]).toEqual(before.main[1]);
  expect(returned.extension[1]).toEqual(before.extension[1]);
  expect(returned.extension[0]).toMatchObject({ start: returned.main[0].start, end: returned.main[0].end });
  await roundTrip.release();
  await expect(transferHint).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await readProject(page)).toEqual(before);

  const cancelled = await beginDrag(page, 'main', 0, 'Shift');
  await cancelled.move(5000, 12);
  await expect(panel).toContainText('将解绑');
  await expect(mark).toBeVisible();
  await cancelled.cancel();
  await expect(panel).toBeHidden();
  await expect(mark).toHaveCount(0);
  await expect(transferHint).toHaveCount(0);
  expect(await readProject(page)).toEqual(before);

  const drag = await beginDrag(page, 'main', 0, 'Shift');
  await drag.move(5000, 12);
  await expect(panel.locator('[data-cue-id="main-a"]')).toContainText('将转为叠加字幕');
  await expect(panel.locator('[data-cue-id="translation-b"]')).toContainText('Translation B');
  await expect(mark).toBeVisible();
  await expect(transferHint).toHaveCount(0);
  const preview = await readProject(page);
  if (process.env.MAW_DRAG_FEEDBACK_SCREENSHOTS) {
    await page.locator('.waveform-pane').screenshot({ path: '.artifacts/drag-feedback-shift.png' });
  }
  await drag.release();
  await expect(panel).toBeHidden();
  await expect(mark).toHaveCount(0);
  await expect(transferHint).toBeVisible();
  const after = await readProject(page);
  expect(after).toEqual(preview);
  expect(after).toEqual({
    main: before.main.slice(1),
    overlay: [{ ...before.main[0], start: after.overlay[0].start, end: after.overlay[0].start + 1500 }],
    extension: before.extension,
    bindings: before.bindings.slice(1),
  });
  expect(Math.abs(after.overlay[0].start - 6000)).toBeLessThanOrEqual(20);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await readProject(page)).toEqual(before);
});

test('autosave waits for a bound Shift drag to finish before writing the project', async ({ page }) => {
  const media = generateWav(join(directory, 'drag-autosave.wav'), 12);
  const project = join(directory, 'drag-autosave.mosp');
  writeFileSync(project, JSON.stringify({
    segments: main,
    waveform: generateWaveformPayload(12000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both', active_track_id: 'en',
      tracks: [{ id: 'en', role: 'extension', name: 'English', language: 'English', segments: extension }],
      bindings,
    },
  }));
  const fixture = await startServer(project, media, await findFreePort());
  try {
    await load(page, { url: fixture.url });
    await page.clock.install();
    await page.evaluate(() => {
      MaweSettings.updateEditorSettings({ autoSaveProject: true, autoSaveIntervalSeconds: 5 });
      MaweServerSave.scheduleAutoSave();
    });
    const saves = [];
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/project') saves.push(request);
    });
    const drag = await beginDrag(page, 'main', 0, 'Shift');
    await drag.move(2500, 12);
    expect((await readProject(page)).extension[0].start).toBeGreaterThan(extension[1].start);
    await page.evaluate(() => MaweServerSave.scheduleAutoSaveFlush());
    await page.clock.runFor(5100);
    expect(saves).toHaveLength(0);
    await expect(page.locator('.hint-project-error')).toHaveCount(0);

    const nextSave = page.waitForResponse(response => response.request().method() === 'POST' &&
      new URL(response.url()).pathname === '/api/project');
    await drag.release();
    await page.clock.runFor(400);
    expect((await nextSave).ok()).toBe(true);
    const saved = saves[0].postDataJSON().project;
    expect(saved.multi_subtitle.tracks[0].segments.map(segment => segment.id))
      .toEqual(['translation-c', 'translation-b']);
    await expect(page.locator('.hint-project-error')).toHaveCount(0);
  } finally {
    await fixture.stop();
  }
});

for (const dragWhilePicking of [false, true]) {
  test(`Save As writes committed binding order when a Shift drag starts ${dragWhilePicking ? 'while picking' : 'before the shortcut'}`, async ({ page }) => {
    await load(page);
    await page.evaluate(() => {
      window.dragSaveAsResult = null;
      window.showSaveFilePicker = () => new Promise(resolve => {
        window.finishDragSaveAsPicker = () => resolve({
          name: 'shift-saved.mosp',
          async createWritable() {
            return {
              async write(blob) {
                window.dragSaveAsResult = {
                  dragActive: Boolean(MaweCoreState.waveformEditor.drag),
                  project: JSON.parse(await blob.text()),
                };
              },
              async close() {},
            };
          },
        });
      });
    });
    const openPicker = () => page.keyboard.press(dragWhilePicking ? 'ControlOrMeta+Shift+s' : 'ControlOrMeta+s');
    if (dragWhilePicking) {
      await openPicker();
      await page.waitForFunction(() => typeof window.finishDragSaveAsPicker === 'function');
    }
    const drag = await beginDrag(page, 'main', 0, 'Shift');
    await drag.move(2500, 12);
    expect((await readProject(page)).extension[0].start).toBeGreaterThan(extension[1].start);
    if (!dragWhilePicking) {
      await openPicker();
      await page.waitForFunction(() => typeof window.finishDragSaveAsPicker === 'function');
    }
    await page.evaluate(() => window.finishDragSaveAsPicker());
    await expect(page.locator('#json-name')).toHaveText('shift-saved.mosp');
    const saved = await page.evaluate(() => window.dragSaveAsResult);
    expect(saved.dragActive).toBe(false);
    expect(saved.project.multi_subtitle.tracks[0].segments.map(segment => segment.id))
      .toEqual(['translation-c', 'translation-b']);
    await drag.release();
    expect((await readProject(page)).extension.map(segment => segment.id))
      .toEqual(['translation-c', 'translation-b']);
    await page.keyboard.press('ControlOrMeta+z');
    expect((await readProject(page)).extension.map(segment => segment.id))
      .toEqual(['translation-b', 'translation-c']);
  });
}

test('keeps the total of affected subtitles visible when a small waveform clips the details', async ({ page }) => {
  const media = generateWav(join(directory, 'many-affected.wav'), 16);
  const project = join(directory, 'many-affected.json');
  const affected = Array.from({ length: 26 }, (_, index) => ({
    id: `affected-${index + 1}`, start: 6000 + 170 * index, end: 6160 + 170 * index,
    text: `Translation ${index + 1}`, items: [],
  }));
  writeFileSync(project, JSON.stringify({
    segments: [{ ...main[0], end: 5500 }, { ...main[1], start: 12000, end: 13000 }],
    waveform: generateWaveformPayload(16000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      tracks: [{ id: 'en', role: 'extension', name: 'English', segments: [
        { ...extension[0], end: 5500 }, ...affected,
      ] }],
      bindings: [bindings[0], { ...bindings[1], extension_segment_ids: [affected[0].id] }],
    },
  }));
  const manyServer = await startServer(project, media, await findFreePort());
  try {
    await page.setViewportSize({ width: 1280, height: 520 });
    await load(page, { url: manyServer.url });
    const before = await readProject(page);
    const panel = page.locator('.waveform-drag-feedback');
    const summary = panel.locator('.waveform-drag-feedback-summary');
    const marks = page.locator('.waveform-drag-impact-range.remove');

    const first = await beginDrag(page, 'main');
    await first.move(5000, 8);
    await expect(summary).toHaveText('将影响 26 条字幕');
    await expect(marks).toHaveCount(26);
    await expect(panel.locator('.waveform-drag-feedback-line').first()).toContainText('将移除并解绑');
    const geometry = await panel.evaluate((element) => {
      const panelRect = element.getBoundingClientRect();
      const summaryRect = element.querySelector('.waveform-drag-feedback-summary').getBoundingClientRect();
      const toolbar = element.parentElement.querySelector('.waveform-toolbar').getBoundingClientRect();
      const details = [...element.querySelectorAll('.waveform-drag-feedback-line')];
      return {
        panelHeight: element.clientHeight, contentHeight: element.scrollHeight,
        detailsVisible: details.filter((line) => line.getBoundingClientRect().bottom <= panelRect.bottom).length,
        toolbarGap: panelRect.top - toolbar.bottom,
        detailsGap: details[0].getBoundingClientRect().top - summaryRect.bottom,
        summaryFits: summaryRect.top >= panelRect.top && summaryRect.bottom <= panelRect.bottom,
        pointerEvents: getComputedStyle(element).pointerEvents,
      };
    });
    expect(geometry.contentHeight).toBeGreaterThan(geometry.panelHeight);
    expect(geometry.detailsVisible).toBeLessThan(26);
    expect(geometry.detailsVisible).toBeGreaterThan(0);
    expect(geometry.toolbarGap).toBeGreaterThanOrEqual(8);
    expect(geometry.detailsGap).toBeGreaterThanOrEqual(8);
    expect(geometry.summaryFits).toBe(true);
    expect(geometry.pointerEvents).toBe('none');
    console.log(`small waveform feedback: ${JSON.stringify(geometry)}`);
    if (process.env.MAW_DRAG_FEEDBACK_SCREENSHOTS) {
      await page.locator('.waveform-pane').screenshot({ path: '.artifacts/drag-feedback-overflow-fixed.png' });
    }
    await first.move(0, 8);
    await expect(panel).toBeHidden();
    await expect(marks).toHaveCount(0);
    expect(await readProject(page)).toEqual(before);
    await first.move(5000, 8);
    await expect(summary).toHaveText('将影响 26 条字幕');
    await first.cancel();
    await expect(panel).toBeHidden();
    await expect(marks).toHaveCount(0);
    await expect(page.locator('.hint-card.hint-warning')).toHaveCount(0);
    expect(await readProject(page)).toEqual(before);

    await page.evaluate(() => window.MAWE_I18N.applyLanguage('en'));
    const commit = await beginDrag(page, 'main');
    await commit.move(5000, 8);
    await expect(summary).toHaveText('Will affect 26 subtitles');
    await commit.release();
    await expect(panel).toBeHidden();
    await expect(page.locator('.hint-card.hint-warning .hint-message')).toHaveText(
      'Moved 2 subtitles, Removed 26 secondary subtitles, Unbound 1 secondary subtitle',
    );
    const after = await readProject(page);
    expect(before.extension.length - after.extension.length).toBe(26);
    expect(after.extension.map(({ id }) => id)).toEqual([extension[0].id]);
    expect(after.bindings).toEqual([bindings[0]]);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await readProject(page)).toEqual(before);
  } finally {
    await manyServer.stop();
  }
});
