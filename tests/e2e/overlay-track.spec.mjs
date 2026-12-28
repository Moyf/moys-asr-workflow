import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { stubAssFontCoverage, waitForAssFonts } from './ass-font-readiness.mjs';
import {
  getMainTrack, getOverlayTrack, materializeTrackSegments,
  cleanupTempDir,
  importProject,
  disableOnboarding,
  buildBrowserEditorFixture,
  findFreePort,
  generateWaveformPayload,
  makeTempDir,
  startStaticServer,
  closeSettingsPanels,
  openSettingsPage,
} from './helpers.mjs';

test.beforeEach(async ({ page }) => disableOnboarding(page));

function assertCanonical(project) {
  expect(project.schema).toBe('moy.asr.project.v2');
  for (const field of ['segments', 'overlay_track', 'multi_subtitle']) expect(project).not.toHaveProperty(field);
  for (const track of project.tracks) for (const cue of track.segments) {
    for (const field of ['color', 'color_ref', 'sticker', 'sticker_ref']) expect(cue).not.toHaveProperty(field);
    for (const kind of ['color', 'sticker']) if (cue[`${kind}_group_id`]) {
      expect(project.subtitle_groups[kind].some(group => group.id === cue[`${kind}_group_id`])).toBe(true);
    }
  }
  return project;
}
// Detached, track-local render projections preserve the old range/head checks;
// persisted cues below remain group-ID members of the canonical table.
function renderedSegments(project, role) {
  assertCanonical(project);
  const track = role === 'main' ? getMainTrack(project) : getOverlayTrack(project);
  return track ? materializeTrackSegments(project, track.id, { trackIds: [track.id] })
    .map(segment => ({ ...segment, color: segment.color ?? null, color_ref: segment.color_ref ?? null })) : [];
}

let tempDir;
let server;

function savedColorGroup(project, segment) {
  return project.subtitle_groups.color.find(group => group.id === segment.color_group_id);
}

test('sticker modal drag, Escape and backdrop preserve the current sticker and restore focus', async ({ page }) => {
  await page.goto(server.url);
  const sticker = { name: 'keep', filename: 'keep.png', rel: 'keep.png' };
  await dropProject(page, { segments: [{ id: 'a', start: 0, end: 900, text: 'main cue', sticker }] });
  const entry = page.locator('#command-palette-open');
  await entry.focus();
  await page.evaluate(s => {
    MaweBoot.STICKERS.push(s);
    MaweStickerPicker.openStickerPicker([0], false);
  }, sticker);
  const modal = page.locator('#sticker-modal');
  await expect(page.locator('#sticker-filter')).toBeFocused();
  const box = await page.locator('#sticker-modal-title').boundingBox();
  await page.mouse.move(box.x + 4, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(4, 4, { steps: 5 });
  await page.mouse.up();
  await expect(modal).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  await expect(entry).toBeFocused();
  await page.evaluate(() => MaweStickerPicker.openStickerPreview(0));
  await expect(page.locator('#sticker-preview-close')).toBeFocused();
  await page.mouse.click(4, 4);
  await expect(page.locator('#sticker-preview-modal')).toBeHidden();
  await expect(entry).toBeFocused();
  expect(await page.evaluate(() => MaweBoot.DATA.tracks[0].segments[0].sticker_group_id)).toBeTruthy();
});

for (const target of ['main', 'overlay']) test(`clears ${target} stickers through the picker without affecting the other track`, async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(String(error)));
  const sticker = { name: 'bind', filename: 'bind.png', rel: 'bind.png' };
  await page.goto(server.url);
  await dropProject(page, {
    segments: [{ id: 'main-001', start: 0, end: 1000, text: 'main cue', sticker }],
    overlay_track: { enabled: true, segments: [
      { id: 'overlay-001', start: 0, end: 1000, text: 'overlay cue', sticker },
    ] },
    waveform: generateWaveformPayload(2000),
  });
  await page.evaluate(({ target, sticker }) => {
    MaweBoot.STICKERS.push(sticker);
    MaweStickerPicker.openStickerPicker([0], false, { overlay: target === 'overlay' });
  }, { target, sticker });
  await expect(page.locator('#sticker-modal')).toHaveClass(/show/);
  await page.locator('#sticker-clear').click();
  await expect(page.locator('#sticker-modal')).not.toHaveClass(/show/);
  const saved = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  const selected = target === 'overlay' ? getOverlayTrack(saved).segments[0] : getMainTrack(saved).segments[0];
  const other = target === 'overlay' ? getMainTrack(saved).segments[0] : getOverlayTrack(saved).segments[0];
  expect(selected).not.toHaveProperty('sticker_group_id');
  expect(typeof other.sticker_group_id).toBe('string');
  expect(saved.subtitle_groups.sticker).toHaveLength(1);
  expect(saved.subtitle_groups.sticker[0].id).toBe(other.sticker_group_id);
  await page.locator('.hint-card').filter({ hasText: '已移除表情包' }).locator('.hint-undo').click();
  const restored = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(getMainTrack(restored).segments[0].sticker_group_id).toBeTruthy();
  expect(getOverlayTrack(restored).segments[0].sticker_group_id).toBeTruthy();
  await page.evaluate(target => MaweStickerPicker.openStickerPreview(0, { overlay: target === 'overlay' }), target);
  await page.locator('#sticker-preview-delete').click();
  expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()).subtitle_groups.sticker)).toEqual(saved.subtitle_groups.sticker);
  await page.locator('.hint-card').filter({ hasText: '已移除表情包' }).locator('.hint-undo').last().click();
  expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()).subtitle_groups.sticker)).toEqual(restored.subtitle_groups.sticker);
  expect(pageErrors).toEqual([]);
});

for (const preview of [false, true]) test('switching projects clears the sticker ' + (preview ? 'preview' : 'picker'), async ({ page }) => {
  const sticker = { name: 'bind', filename: 'bind.png', rel: 'bind.png' };
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 1000, text: 'main A', sticker }],
    overlay_track: { enabled: true, segments: [{ id: 'overlay-001', start: 0, end: 1000, text: 'overlay', sticker }] },
    waveform: generateWaveformPayload(2000),
  };
  await page.goto(server.url);
  await dropProject(page, importProject(project).project);
  const cue = page.locator('.cue[data-idx="0"]').first();
  await expect(cue).toContainText('main A');
  await page.evaluate(({ preview, sticker }) => {
    MaweBoot.STICKERS.push(sticker);
    if (preview) MaweStickerPicker.openStickerPreview(0, { overlay: true });
    else MaweStickerPicker.openStickerPicker([0], false);
  }, { preview, sticker });
  const modal = page.locator(preview ? '#sticker-preview-modal' : '#sticker-modal');
  await expect(modal).toBeVisible();
  project.segments[0].text = 'main B';
  page.on('dialog', dialog => dialog.accept());
  await dropProject(page, importProject(project).project);
  await expect(page.locator('#multi-subtitle-import-replace')).toHaveText('打开工程');
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await expect(cue).toContainText('main B');
  await expect(modal).toBeHidden();
  expect(await page.evaluate(() => [MaweStickerPicker.previewIdx, MaweStickerPicker.stickerTargetIdxs])).toEqual([-1, []]);
  expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()).subtitle_groups.sticker)).toHaveLength(2);
  await page.evaluate(() => {
    MaweSettings.EDITOR_SETTINGS.cueEditorShowSticker = true;
    MaweDisplaySettings.applyCueEditorDisplaySettings();
    MaweCuePanel.setCuePanelTarget('main', 0);
    MaweCuePanel.renderAll({ waveform: 'none' });
  });
  await expect(page.locator('#cue-panel-target')).toHaveText('主字幕');
  await page.locator('#cue-panel-sticker').click({ button: 'right' });
  const hints = page.locator('.hint-card').filter({ hasText: /已移除表情包|已删除当前表情包/ });
  await expect(hints).toHaveCount(1);
  await hints.locator('.hint-undo').click();
  expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()).subtitle_groups.sticker)).toHaveLength(2);
});

test.beforeAll(async () => {
  tempDir = makeTempDir('overlay-track');
  const blankPath = buildBrowserEditorFixture(join(tempDir, 'blank-editor.html'));
  server = await startStaticServer(blankPath, await findFreePort());
});

test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

async function dropProject(page, project) {
  const dataTransfer = await page.evaluateHandle((spec) => {
    const bytes = Uint8Array.from(atob(spec.base64), (char) => char.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], spec.name, { type: 'application/json' }));
    return transfer;
  }, {
    name: 'overlay-track.mosp',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  });
  await page.dispatchEvent('body', 'drop', { dataTransfer });
  await dataTransfer.dispose();
}

async function stubSavePicker(page) {
  await page.addInitScript(() => {
    window.__overlayTrackExports = [];
    window.showSaveFilePicker = async (options) => ({
      name: options.suggestedName,
      async createWritable() {
        return {
          async write(blob) {
            window.__overlayTrackExports.push({
              name: options.suggestedName,
              content: await blob.text(),
            });
          },
          async close() {},
        };
      },
    });
  });
}

function assDialogueEvents(ass) {
  const timeMs = value => {
    const [hours, minutes, seconds] = value.split(':').map(Number);
    return Math.round((hours * 3600 + minutes * 60 + seconds) * 1000);
  };
  return ass.split('\n').filter(line => line.startsWith('Dialogue:')).map(line => {
    const fields = line.slice('Dialogue:'.length).trim().split(',');
    return { layer: Number(fields[0]), start: timeMs(fields[1]), end: timeMs(fields[2]),
      style: fields[3], margins: fields.slice(5, 8).map(Number), text: fields.slice(9).join(',') };
  });
}

function expectAssCoverage(events, start, end) {
  expect(events.length).toBeGreaterThan(0);
  const ordered = [...events].sort((a, b) => a.start - b.start);
  expect(ordered[0].start).toBe(start);
  expect(ordered.at(-1).end).toBe(end);
  for (const [index, event] of ordered.entries()) {
    expect(event.end).toBeGreaterThan(event.start);
    if (index) expect(event.start).toBe(ordered[index - 1].end);
  }
}

// Read the exported ASS tags independently of the production positioning helpers.
function assEventAnchorAt(event, timeMs) {
  const move = /\\move\(([^)]+)\)/.exec(event.text);
  if (move) {
    const [x1, y1, x2, y2, t1 = 0, t2 = event.end - event.start] = move[1].split(',').map(Number);
    const elapsed = timeMs - event.start;
    const amount = t2 <= t1 ? Number(elapsed > t2) : Math.min(1, Math.max(0, (elapsed - t1) / (t2 - t1)));
    return { x: x1 + (x2 - x1) * amount, y: y1 + (y2 - y1) * amount };
  }
  const position = /\\pos\(([^)]+)\)/.exec(event.text);
  expect(position, 'stacked ASS event has an explicit position').not.toBeNull();
  const [x, y] = position[1].split(',').map(Number);
  return { x, y };
}

function assEventOpacityAt(event, timeMs) {
  const elapsed = timeMs - event.start;
  const fade = /\\fade\(([^)]+)\)/.exec(event.text);
  if (fade) {
    const [a1, a2, a3, t1, t2, t3, t4] = fade[1].split(',').map(Number);
    const interpolate = (from, to, start, end) => from + (to - from) * (elapsed - start) / (end - start);
    const alpha = elapsed < t1 ? a1 : elapsed < t2 ? interpolate(a1, a2, t1, t2)
      : elapsed < t3 ? a2 : elapsed < t4 ? interpolate(a2, a3, t3, t4) : a3;
    return 1 - alpha / 255;
  }
  const fad = /\\fad\(([^)]+)\)/.exec(event.text);
  expect(fad, 'ASS event retains its fade animation').not.toBeNull();
  const [fadeIn, fadeOut] = fad[1].split(',').map(Number);
  return elapsed < fadeIn ? elapsed / fadeIn
    : elapsed > event.end - event.start - fadeOut ? (event.end - timeMs) / fadeOut : 1;
}

test('edits an independent overlay track, restores it through history, and exports both tracks', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 500, end: 1500, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await stubSavePicker(page);
  await page.goto(server.url);
  await dropProject(page, project);

  const toggle = page.locator('#overlay-track-toggle');
  await openSettingsPage(page, 'project-tracks');
  await expect(toggle).toBeVisible();
  await closeSettingsPanels(page);
  const overlayCue = page.locator('.overlay-track-cue[data-overlay-idx="0"]');
  await expect(overlayCue).toHaveCount(1);
  await overlayCue.click();
  await expect(page.locator('#cue-panel-target')).toHaveText('叠加字幕');

  const panelText = page.locator('#cue-panel-text');
  await panelText.fill('overlay edited');
  await page.locator('#cue-panel-target').click();
  await expect(overlayCue).toContainText('overlay edited');

  await page.keyboard.press('ControlOrMeta+z');
  await expect(overlayCue).toContainText('overlay cue');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(overlayCue).toContainText('overlay edited');

  await page.locator('#download-json').click();
  await expect.poll(() => page.evaluate(() => window.__overlayTrackExports.length)).toBe(1);
  const savedProject = await page.evaluate(() => window.__overlayTrackExports[0].content);
  const savedOverlay = getOverlayTrack(assertCanonical(JSON.parse(savedProject)));
  expect(await page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0]._dirty)).toBe(true);
  expect(savedOverlay.enabled).toBe(true);
  expect(savedOverlay.segments).toHaveLength(1);
  expect(savedOverlay.segments[0]).toMatchObject({
    id: 'overlay-001', start: 500, end: 1500, text: 'overlay edited',
  });
  expect(savedOverlay.segments[0]).not.toHaveProperty('_dirty');

  await page.locator('#subtitle-export-btn').click();
  await page.locator('#download-full-srt').click();
  await expect.poll(() => page.evaluate(() => window.__overlayTrackExports.length)).toBe(2);
  const srt = await page.evaluate(() => window.__overlayTrackExports[1].content);
  expect(srt).toContain('00:00:00,000 --> 00:00:02,000\nmain cue');
  expect(srt).toContain('00:00:00,500 --> 00:00:01,500\noverlay edited');
});

test('converts a selected main cue to overlay from the context menu with undo', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 1000, text: 'first cue' },
      { id: 'main-002', start: 1500, end: 2500, text: 'second cue' },
    ],
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.cue[data-idx="1"]')).toHaveCount(1);

  await page.locator('.cue[data-idx="0"]').click({ button: 'right', force: true });
  await expect(page.locator('#ctxmenu.show')).toBeVisible();
  // 「转为叠加字幕」收纳在「高级操作」二级菜单内，先展开再点击。
  await page.locator('.word-timing-advanced > .item').first().click();
  await page.getByText('转为叠加字幕', { exact: true }).click();

  // 主轨剩一条；叠加行出现且波形上出现叠加块（外观与主字幕一致，仅位于上层）。
  await expect(page.locator('.cue[data-idx="0"]')).toHaveCount(1);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toContainText('first cue');
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block[data-overlay-idx="0"]'))
    .toContainText('first cue');
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block[data-overlay-idx="0"]'))
    .toBeVisible();
  // 分层几何：叠加块位于行顶部，与主块无垂直交集。
  const lanes = await page.evaluate(() => {
    const overlay = document.querySelector('.waveform-cue-block.waveform-overlay-block').getBoundingClientRect();
    const main = document.querySelector('.waveform-cue-block[data-track="main"]').getBoundingClientRect();
    const cueColor = getComputedStyle(document.querySelector('.waveform-cue-block.waveform-overlay-block'))
      .getPropertyValue('--cue-color');
    const mainCueColor = getComputedStyle(document.querySelector('.waveform-cue-block[data-track="main"]'))
      .getPropertyValue('--cue-color');
    return { separated: overlay.bottom <= main.top, overlayHeight: Math.round(overlay.height), cueColor, mainCueColor };
  });
  expect(lanes.separated).toBe(true);
  expect(lanes.overlayHeight).toBeGreaterThan(0);
  // 不做绿色特殊化：叠加块与主块共用字幕自身的颜色快照。
  expect(lanes.cueColor).toBe(lanes.mainCueColor);

  const exported = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(exported, 'main').map((segment) => segment.id)).toEqual(['main-002']);
  expect(getOverlayTrack(exported).enabled).toBe(true);
  expect(renderedSegments(exported, 'overlay')[0]).toMatchObject({ id: 'main-001', text: 'first cue' });

  // 撤销恢复主轨两条、叠加轨清空；重做再次转换。
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.cue[data-idx="1"]')).toHaveCount(1);
  await expect(page.locator('.overlay-track-cue')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toContainText('first cue');
});

test('Shift+drag converts to overlay on overlap and returns to the main track when clear', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 2000, text: 'anchor cue' },
      { id: 'main-002', start: 2200, end: 4200, text: 'dragged cue' },
    ],
    waveform: generateWaveformPayload(6000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await page.locator('#overlay-quick-toggle').click();
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]')).toBeVisible();

  const rowGeometry = await page.evaluate(() => {
    const row = document.querySelector('.waveform-cue-block[data-track="main"]').closest('.waveform-row');
    const rect = row.getBoundingClientRect();
    const startMs = Number(row.dataset.startMs);
    const endMs = Number(row.dataset.endMs);
    const timeToX = (timeMs) => rect.left + ((timeMs - startMs) / (endMs - startMs)) * rect.width;
    return { overlapX: timeToX(1000), clearX: timeToX(3300) };
  });
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]');
  const box = await block.boundingBox();
  const centerY = box.y + box.height / 2;

  // Shift+拖入主轨邻居的时间范围：转换为叠加块，可继续压在主轨上方移动。
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + box.width / 2, centerY);
  await page.mouse.down();
  await page.mouse.move(rowGeometry.overlapX, centerY, { steps: 12 });
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(1);
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]')).toHaveCount(0);

  // 拖回不与主轨重叠的位置：自动转回主轨，松手后保留在主轨。
  await page.mouse.move(rowGeometry.clearX, centerY, { steps: 12 });
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(0);
  await expect(page.locator('.waveform-cue-block[data-track="main"]')).toHaveCount(2);
  await page.keyboard.up('Shift');
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(JSON.parse(MaweJsonRepair.buildJson())).segments.length)).toBe(2);
  const afterReturn = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterReturn, 'overlay') || []).toHaveLength(0);
  expect(renderedSegments(afterReturn, 'main')[1].start).toBeGreaterThan(2000);

  // 再次 Shift+拖入重叠位置直接松手：字幕保留在叠加轨。
  const box2 = await page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]').boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(box2.x + box2.width / 2, box2.y + box2.height / 2);
  await page.mouse.down();
  await page.mouse.move(rowGeometry.overlapX, box2.y + box2.height / 2, { steps: 12 });
  await page.keyboard.up('Shift');
  await page.mouse.up();
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(1);
  const afterStay = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterStay, 'main').map((segment) => segment.id)).toEqual(['main-001']);
  expect(renderedSegments(afterStay, 'overlay')[0]).toMatchObject({ id: 'main-002' });
});

test('Shift+drag toward a spot already blocked by an overlay cue stays on the main track', async ({ page }) => {
  // 目标位置上方已被另一条叠加字幕占住（转过去也与主轨无重叠）时，
  // 主→叠换轨会立刻满足回轨条件、两条轨来回翻转闪烁；修复后应保持
  // 原轨什么都不做，由邻居钳制把字幕停在边界。
  const project = {
    segments: [
      { id: 'main-001', start: 3000, end: 5000, text: 'anchor cue' },
      { id: 'main-002', start: 5200, end: 7200, text: 'dragged cue' },
    ],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 0, end: 2000, text: 'blocking overlay' }],
    },
    waveform: generateWaveformPayload(8000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]')).toBeVisible();
  await expect(page.locator('.waveform-cue-block[data-track="overlay"][data-overlay-idx="0"]')).toBeVisible();

  const rowGeometry = await page.evaluate(() => {
    const row = document.querySelector('.waveform-cue-block[data-track="main"]').closest('.waveform-row');
    const rect = row.getBoundingClientRect();
    const startMs = Number(row.dataset.startMs);
    const endMs = Number(row.dataset.endMs);
    const timeToX = (timeMs) => rect.left + ((timeMs - startMs) / (endMs - startMs)) * rect.width;
    // 落点 [0,2000] 与主轨两条字幕都无重叠，且该处上方正是 blocking overlay。
    return { blockedX: timeToX(1000), overlapX: timeToX(4000) };
  });
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]');
  const box = await block.boundingBox();
  const centerY = box.y + box.height / 2;

  // 单步越过 anchor（无中间帧落在重叠区）：落点与主轨无重叠 → 不换轨。
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + box.width / 2, centerY);
  await page.mouse.down();
  await page.mouse.move(rowGeometry.blockedX, centerY);
  await expect(page.locator('.waveform-cue-block[data-track="overlay"][data-overlay-idx="1"]')).toHaveCount(0);
  await page.keyboard.up('Shift');
  await page.mouse.up();
  const afterBlocked = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterBlocked, 'main').map((segment) => segment.id)).toEqual(['main-001', 'main-002']);
  // 被邻居钳制贴在 anchor 右侧边界，不产生任何换轨。
  expect(renderedSegments(afterBlocked, 'main')[1]).toMatchObject({ start: 5000, end: 7000 });
  expect(renderedSegments(afterBlocked, 'overlay')).toHaveLength(1);

  // 指针移回与主轨重叠的位置：换轨通道保持可用（原行为不回归）。
  const boxAfter = await page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]').boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(boxAfter.x + boxAfter.width / 2, boxAfter.y + boxAfter.height / 2);
  await page.mouse.down();
  await page.mouse.move(rowGeometry.overlapX, boxAfter.y + boxAfter.height / 2, { steps: 12 });
  await expect(page.locator('.waveform-cue-block[data-track="overlay"][data-overlay-idx="1"]')).toHaveCount(1);
  await page.keyboard.up('Shift');
  await page.mouse.up();
  const afterConverted = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterConverted, 'main').map((segment) => segment.id)).toEqual(['main-001']);
  expect(renderedSegments(afterConverted, 'overlay').map((segment) => segment.id)).toEqual(['overlay-001', 'main-002']);
});

test('keeps the selection on the converted cue after a Shift+drag track change', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 2000, text: 'first cue' },
      { id: 'main-002', start: 2200, end: 4200, text: 'dragged cue' },
      { id: 'main-003', start: 4400, end: 5800, text: 'third cue' },
    ],
    waveform: generateWaveformPayload(6000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await page.locator('#overlay-quick-toggle').click();
  const draggedBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]');
  await expect(draggedBlock).toBeVisible();

  // 先选中要拖动的主字幕，再 Shift+拖入前一条字幕的时间范围。
  await draggedBlock.click();
  await expect(draggedBlock).toHaveClass(/selected/);

  const rowGeometry = await page.evaluate(() => {
    const row = document.querySelector('.waveform-cue-block[data-track="main"]').closest('.waveform-row');
    const rect = row.getBoundingClientRect();
    const startMs = Number(row.dataset.startMs);
    const endMs = Number(row.dataset.endMs);
    const timeToX = (timeMs) => rect.left + ((timeMs - startMs) / (endMs - startMs)) * rect.width;
    return { overlapX: timeToX(1000) };
  });
  const box = await draggedBlock.boundingBox();
  const centerY = box.y + box.height / 2;

  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + box.width / 2, centerY);
  await page.mouse.down();
  await page.mouse.move(rowGeometry.overlapX, centerY, { steps: 12 });

  // 换轨后选中状态跟随被拖字幕：叠加块选中，后移一位的主字幕不被误选。
  const overlayBlock = page.locator('.waveform-cue-block.waveform-overlay-block[data-overlay-idx="0"]');
  await expect(overlayBlock).toHaveCount(1);
  await expect(overlayBlock).toHaveClass(/selected/);
  await expect(overlayBlock).toContainText('dragged cue');
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]')).not.toHaveClass(/selected/);
  await expect(page.locator('#cue-panel-target')).toHaveText('叠加字幕');

  await page.keyboard.up('Shift');
  await page.mouse.up();
  // 松手提交后列表同样保持：叠加行选中，后面的主字幕行不背锅。
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toHaveClass(/selected/);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toContainText('dragged cue');
  const nextMainRow = page.locator('.cue[data-idx="1"]');
  await expect(nextMainRow).toContainText('third cue');
  await expect(nextMainRow).not.toHaveClass(/selected/);
});

test('carries the color marking through main ↔ overlay conversions', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [
      { id: 'head-1', start: 0, end: 900, text: 'red head', color: { name: 'red', vendor: { keep: false, zero: 0 } } },
      { id: 'member-1', start: 1000, end: 1900, text: 'red member', color_ref: { headIdx: 0 } },
      { id: 'plain-1', start: 2000, end: 2900, text: 'plain cue' },
    ],
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.cue[data-idx="2"]')).toHaveCount(1);
  const beforeMove = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  const originalGroupIds = getMainTrack(beforeMove).segments.slice(0, 2).map(cue => cue.color_group_id);
  expect(originalGroupIds[0]).toBe(originalGroupIds[1]);

  // 普通换轨保留稳定组归属；轨内渲染投影分别派生各轨自己的范围。
  await page.locator('.cue[data-idx="0"]').click({ button: 'right', force: true });
  await expect(page.locator('#ctxmenu.show')).toBeVisible();
  // 「转为叠加字幕」收纳在「高级操作」二级菜单内，先展开再点击。
  await page.locator('.word-timing-advanced > .item').first().click();
  await page.getByText('转为叠加字幕', { exact: true }).click();
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toHaveCount(1);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toHaveClass(/has-color/);

  const afterOut = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(getOverlayTrack(afterOut).segments[0].color_group_id).toBe(originalGroupIds[0]);
  expect(getMainTrack(afterOut).segments[0].color_group_id).toBe(originalGroupIds[1]);
  expect(afterOut.subtitle_groups).toEqual(beforeMove.subtitle_groups);
  expect(renderedSegments(afterOut, 'overlay')[0]).toMatchObject({ id: 'head-1', text: 'red head' });
  expect(renderedSegments(afterOut, 'overlay')[0].color).toMatchObject({ name: 'red', start: 0, end: 900 });
  expect(await page.evaluate(() => {
    const cue = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0];
    const color = AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, cue, 'color');
    return color.value || MaweColors.COLOR_BY_NAME[color.name].value;
  })).toMatch(/^#[0-9a-f]{6}$/i);
  expect(renderedSegments(afterOut, 'main')[0]).toMatchObject({ id: 'member-1' });
  expect(renderedSegments(afterOut, 'main')[0].color).toMatchObject({ name: 'red', start: 1000, end: 1900 });
  expect(renderedSegments(afterOut, 'main')[0].color_ref).toBeNull();

  await page.locator('.overlay-track-cue[data-overlay-idx="0"]').click({ button: 'right' });
  await page.locator('#ctxmenu .item', { hasText: '转为主字幕' }).click();
  const afterBack = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterBack, 'overlay')).toHaveLength(0);
  expect(renderedSegments(afterBack, 'main').find((segment) => segment.id === 'head-1').color)
    .toMatchObject({ name: 'red', start: 0, end: 1900 });
  expect(getMainTrack(afterBack).segments.slice(0, 2).map(cue => cue.color_group_id)).toEqual(originalGroupIds);
  expect(afterBack.subtitle_groups).toEqual(beforeMove.subtitle_groups);
  const dangling = [
    ...renderedSegments(afterBack, 'main'),
    ...(renderedSegments(afterBack, 'overlay') || []),
  ].filter((segment) => {
    if (!segment.color_ref) return false;
    const head = renderedSegments(afterBack, 'main')[segment.color_ref.headIdx];
    return !head || !head.color;
  });
  expect(dangling).toEqual([]);
  await page.keyboard.press('ControlOrMeta+z');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()))).toEqual(beforeMove);
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('keeps the cue color on a Shift+drag conversion and colors the overlay preview', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 2000, text: 'plain cue', color: { name: 'red' } },
      { id: 'main-002', start: 2200, end: 4200, text: 'dragged cue', color: { name: 'green' } },
      { id: 'main-003', start: 4400, end: 5800, text: 'third cue' },
    ],
    waveform: generateWaveformPayload(6000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await page.locator('#overlay-quick-toggle').click();
  const draggedBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]');
  await expect(draggedBlock).toBeVisible();

  // 先选中再 Shift+拖入重叠：转换后叠加字幕保留自己的颜色标记。
  // 拖到 1500ms（抓取偏移为指针在段中心，段起点应落在 ~500ms）。
  await draggedBlock.click();
  const rowGeometry = await page.evaluate(() => {
    const row = document.querySelector('.waveform-cue-block[data-track="main"]').closest('.waveform-row');
    const rect = row.getBoundingClientRect();
    const startMs = Number(row.dataset.startMs);
    const endMs = Number(row.dataset.endMs);
    const timeToX = (timeMs) => rect.left + ((timeMs - startMs) / (endMs - startMs)) * rect.width;
    return { overlapX: timeToX(1500) };
  });
  const box = await draggedBlock.boundingBox();
  const centerY = box.y + box.height / 2;
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + box.width / 2, centerY);
  await page.mouse.down();
  await page.mouse.move(rowGeometry.overlapX, centerY, { steps: 12 });
  await page.keyboard.up('Shift');
  await page.mouse.up();
  // 松手提交后列表重绘：转换出的叠加行保留颜色标记。
  const convertedOverlay = page.locator('.overlay-track-cue[data-overlay-idx="0"]');
  await expect(convertedOverlay).toHaveCount(1);
  await expect(convertedOverlay).toHaveClass(/has-color/);

  const afterDrag = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterDrag, 'overlay').map((segment) => segment.id))
    .toEqual(['main-002']);
  expect(renderedSegments(afterDrag, 'overlay')[0].color).toMatchObject({ name: 'green' });
  const convertedColor = renderedSegments(afterDrag, 'overlay')[0].color;
  expect(convertedColor.end - convertedColor.start).toBe(2000);
  expect(convertedColor.start).toBeGreaterThanOrEqual(450);
  expect(convertedColor.start).toBeLessThanOrEqual(550);
  // 主轨字幕的颜色不受影响。
  expect(renderedSegments(afterDrag, 'main')[0].color).toMatchObject({ name: 'red' });

  // 预览：播放头落在主字幕与叠加字幕重叠区时，两条预览文本各自应用
  // 自己的颜色快照（默认下划线样式：叠加轨绿色、主字幕红色）。
  const colors = await page.evaluate(() => {
    document.getElementById('overlay-toggle').checked = true;
    MaweCoreState.waveformEditor.options.seek(0.8);
    MawePlaybackLoop.update();
    const palette = Object.fromEntries(window.ASR_EDITOR_PALETTE.map((c) => [c.name, c.value]));
    const rgbOf = (hex) => {
      const probe = document.createElement('span');
      probe.style.color = hex;
      document.body.appendChild(probe);
      const rgb = getComputedStyle(probe).color;
      probe.remove();
      return rgb;
    };
    const track = document.getElementById('overlay-track-text');
    const main = document.getElementById('overlay-main-text');
    return {
      greenRgb: rgbOf(palette.green),
      redRgb: rgbOf(palette.red),
      trackLine: getComputedStyle(track).textDecorationLine,
      trackDeco: getComputedStyle(track).textDecorationColor,
      mainLine: getComputedStyle(main).textDecorationLine,
      mainDeco: getComputedStyle(main).textDecorationColor,
    };
  });
  expect(colors.trackLine).toBe('underline');
  expect(colors.trackDeco).toBe(colors.greenRgb);
  expect(colors.mainLine).toBe('underline');
  expect(colors.mainDeco).toBe(colors.redRgb);
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('exports overlay cues through the ASS and per-color SRT paths', async ({ page }) => {
  await stubAssFontCoverage(page);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main red', color: { name: 'red' } }],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 500, end: 1500, text: 'overlay blue', color: { name: 'blue' } }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toHaveCount(1);

  // 活跃字幕变化会切分主轨事件；检查完整时间覆盖与分层，避免把布局分片
  // 误当作重复字幕，也不能漏掉颜色样式或真实的重叠时间。
  await waitForAssFonts(page);
  const ass = await page.evaluate(() => MaweExportSrt.buildAss());
  const events = assDialogueEvents(ass);
  expect([...new Set(events.map(event => event.layer))].sort()).toEqual([0, 2]);
  const mainEvents = events.filter(event => event.layer === 0);
  const overlayEvents = events.filter(event => event.layer === 2);
  expectAssCoverage(mainEvents, 0, 2000);
  expectAssCoverage(overlayEvents, 500, 1500);
  for (const event of mainEvents) {
    expect(event.style).toBe('RED');
    expect(event.text).toMatch(/main red$/);
  }
  for (const event of overlayEvents) {
    expect(event.style).toBe('Overlay BLUE');
    expect(event.text).toMatch(/overlay blue$/);
    expect(event.margins).toEqual([0, 0, 0]);
    expect(event.text).toMatch(/\\(?:pos|move)\(/);
    expect(event.text).not.toContain('\\an8');
  }
  for (const time of [250, 750, 1250, 1750]) {
    const active = events.filter(event => event.start <= time && time < event.end);
    expect(active.map(event => event.layer).sort()).toEqual(time >= 500 && time < 1500 ? [0, 2] : [0]);
  }
  expect(ass).toContain('Style: Overlay,');

  // 按颜色拆分导出：颜色池包含叠加轨颜色；合并 SRT 含两条轨的文本。
  const colors = await page.evaluate(() => MaweExportSrt.usedSubtitleColors().map((color) => color.name));
  expect(colors).toEqual(expect.arrayContaining(['red', 'blue']));
  const srt = await page.evaluate(() => MaweExportSrt.buildSrt());
  expect(srt).toContain('main red');
  expect(srt).toContain('overlay blue');
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('ASS mode previews and exports overlay cues with shared movement and original fade clocks', async ({ page }) => {
  await stubAssFontCoverage(page);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 0, end: 2000, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toHaveCount(1);

  await waitForAssFonts(page);
  const result = await page.evaluate(() => {
    MaweBoot.DATA.media_metadata = { video_width: 1920, video_height: 1080 };
    const library = window.AsrEditorUtils.defaultAssStyleLibrary();
    const profile = library.assProfiles[0];
    profile.animations.fad = { enabled: true, inMs: 1000, outMs: 1000 };
    profile.animations.move = { enabled: true, x1: 0, y1: 960, x2: 0, y2: 500, t1: 0, t2: 1000 };
    ASS_STYLE_LIBRARY = library;
    MaweSettings.EDITOR_SETTINGS.assMode = true;
    MaweDom.overlayToggle.checked = true;
    const frames = [300, 600, 900, 1100].map(time => {
      MawePlaybackLoop.refreshSubtitlePreview(time, 0);
      const tracks = window.MaweAssCanvas.lastRender.tracks;
      return { time, roles: tracks.map(track => track.role),
        main: tracks.find(track => track.role === 'main' && track.cueId === 'main-001'),
        overlay: tracks.find(track => track.role === 'overlay' && track.cueId === 'overlay-001') };
    });
    return {
      frames,
      ass: MaweExportSrt.buildAss(),
    };
  });
  const events = assDialogueEvents(result.ass);
  expectAssCoverage(events.filter(event => event.layer === 0), 0, 2000);
  expectAssCoverage(events.filter(event => event.layer === 2), 0, 2000);
  for (const frame of result.frames) {
    expect(frame.roles).toEqual(['main', 'overlay']);
    for (const [layer, role, cueText] of [[0, 'main', 'main cue'], [2, 'overlay', 'overlay cue']]) {
      const track = frame[role];
      expect(track, `${role} cue is present at ${frame.time}ms`).toBeTruthy();
      expect(track.skipped).toBe(false);
      expect(track.nativeFontSize).toBe(86);
      expect(track.lines.flatMap(line => line.items.map(item => item.text)).join('')).toBe(cueText);
      expect(track.opacity).toBeCloseTo(frame.time < 1000 ? frame.time / 1000 : (2000 - frame.time) / 1000, 5);
      const active = events.filter(event => event.layer === layer && event.start <= frame.time && frame.time < event.end);
      expect(active).toHaveLength(1);
      expect(active[0].style).toBe(layer === 0 ? 'Default' : 'Overlay');
      expect(active[0].text).toMatch(new RegExp(cueText + '$'));
      expect(active[0].margins).toEqual([0, 0, 0]);
      const exportedAnchor = assEventAnchorAt(active[0], frame.time);
      expect(exportedAnchor.x).toBeCloseTo(track.anchor.x, 3);
      expect(exportedAnchor.y).toBeCloseTo(track.anchor.y, 3);
      expect(assEventOpacityAt(active[0], frame.time)).toBeCloseTo(track.opacity, 5);
    }
    // 使用实际文字尺寸避碰，叠加字幕完整排在主字幕上方；x=0 的移动
    // 会把整组推出左边界，因此必须把整组移回画布内。
    expect(frame.overlay.anchor.y).toBeLessThanOrEqual(frame.main.anchor.y - frame.main.blockHeight);
    expect(frame.overlay.anchor.x).toBeCloseTo(frame.main.anchor.x, 3);
    expect(frame.main.anchor.x).toBeGreaterThan(0);
  }
  const first = result.frames[0];
  const moving = result.frames[2];
  const mainDelta = moving.main.anchor.y - first.main.anchor.y;
  expect(mainDelta).toBeCloseTo(-460 * (900 - 300) / 1000, 3);
  expect(moving.overlay.anchor.y - first.overlay.anchor.y).toBeCloseTo(mainDelta, 3);
  expect(result.frames[1].main.anchor.y).toBeCloseTo(684, 3);
  expect(result.ass).toContain('Style: Overlay,');
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('splits and merges overlay cues with group marks following', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 0, end: 2000, text: 'hello world', color: { name: 'red' } }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.shortcuts.v1', JSON.stringify({ split: ['Alt+e'] }));
  });
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toHaveCount(1);

  // 拆分：叠加轨复用副轨拆分弹窗（单 lane），提交后颜色组随拆分继承。
  await page.evaluate(() => {
    MaweCuePanel.setCuePanelTarget('overlay', 0);
    MaweState.selection.add('overlay', 0);
  });
  await page.keyboard.press('Alt+Shift+e');
  await expect(page.locator('#multi-subtitle-split-modal.show')).toBeVisible();
  await expect(page.locator('#multi-subtitle-split-title')).toHaveText('选择叠加字幕拆分点');
  await page.evaluate(() => MaweSplitCore.confirmLinkedSplit());

  const afterSplit = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterSplit, 'overlay')).toHaveLength(2);
  expect(renderedSegments(afterSplit, 'overlay')[0].text).toContain('hello');
  expect(renderedSegments(afterSplit, 'overlay')[1].text).toContain('world');
  expect(renderedSegments(afterSplit, 'overlay')[0].color).toMatchObject({ name: 'red' });
  expect(renderedSegments(afterSplit, 'overlay')[1].color_ref).toMatchObject({ name: 'red', headIdx: 0 });

  // 合并：同组的两条叠加字幕合并后继承该组。
  await page.evaluate(() => MaweCuePanel.setCuePanelTarget('overlay', 0));
  await page.locator('#cues-container').focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+d' : 'Control+Shift+d');
  const afterMerge = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterMerge, 'overlay')).toHaveLength(1);
  expect(renderedSegments(afterMerge, 'overlay')[0].text).toContain('hello');
  expect(renderedSegments(afterMerge, 'overlay')[0].text).toContain('world');
  expect(renderedSegments(afterMerge, 'overlay')[0].color).toMatchObject({ name: 'red' });
  expect(renderedSegments(afterMerge, 'overlay')[0].color_ref).toBeNull();
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('batch merge via C key inherits color groups and rejects skipped middle cues', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    schema: 'moy.asr.project.v2',
    tracks: [
      { id: 'main', role: 'main', name: '主字幕', enabled: true,
        segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }] },
      { id: 'overlay', role: 'overlay', name: '叠加字幕', enabled: true, segments: [
        { id: 'overlay-001', start: 0, end: 800, text: '甲', color_group_id: 'shared-red' },
        { id: 'overlay-002', start: 900, end: 1600, text: '乙', color_group_id: 'shared-red' },
        { id: 'overlay-003', start: 1700, end: 2400, text: '丙', color_group_id: 'shared-red' },
      ] },
    ],
    bilingual: { display_mode: 'both' }, bindings: [],
    subtitle_groups: { next_id: 1, color: [{ id: 'shared-red', value: { name: 'red' } }], sticker: [] },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="2"]')).toHaveCount(1);

  // 跳过中间段（选 0 和 2）按 C：必须按下标连续拒绝；三段原样保留且保持
  // 有序（否则保存后会违反相邻段 end <= next.start 的契约，工程无法再打开）。
  await page.evaluate(() => {
    MaweCuePanel.setCuePanelTarget('overlay', 0);
    MaweState.selection.clear('overlay');
    MaweState.selection.add('overlay', 0);
    MaweState.selection.add('overlay', 2);
  });
  await page.keyboard.press('c');
  await expect(page.locator('.hint-card').last()).toContainText('选中的叠加字幕必须连续');
  const unchanged = await page.evaluate(() => AsrEditorUtils.materializeTrackSegments(JSON.parse(MaweJsonRepair.buildJson()), AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).id));
  expect(unchanged.map((segment) => segment.text)).toEqual(['甲', '乙', '丙']);
  for (let i = 1; i < unchanged.length; i++) {
    expect(unchanged[i].start).toBeGreaterThanOrEqual(unchanged[i - 1].end);
  }

  // 全选三段（全员属于同一红组）按 C：与 Ctrl/Cmd+Shift+A / D 同语义，
  // 合并结果继承红色 head，不再像旧实现那样把组标记整个丢掉。
  await page.evaluate(() => {
    MaweCuePanel.setCuePanelTarget('overlay', 0);
    MaweState.selection.clear('overlay');
    MaweState.selection.add('overlay', 0);
    MaweState.selection.add('overlay', 1);
    MaweState.selection.add('overlay', 2);
  });
  await page.keyboard.press('c');
  const merged = await page.evaluate(() => AsrEditorUtils.materializeTrackSegments(JSON.parse(MaweJsonRepair.buildJson()), AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).id));
  expect(merged).toHaveLength(1);
  expect(merged[0].start).toBe(0);
  expect(merged[0].end).toBe(2400);
  expect(merged[0].text).toContain('甲');
  expect(merged[0].text).toContain('乙');
  expect(merged[0].text).toContain('丙');
  expect(merged[0].color).toMatchObject({ name: 'red' });
  expect(merged[0].color_ref ?? null).toBeNull();
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('raises the sticker overlay content while an overlay sticker is displayed', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [{
      id: 'main-001', start: 0, end: 1000, text: 'main cue',
      sticker: { name: 'main sticker', filename: 'main.png', rel: 'main.png' },
    }],
    overlay_track: {
      enabled: true,
      segments: [{
        id: 'overlay-001', start: 1500, end: 2500, text: 'overlay cue',
        sticker: { name: 'overlay sticker', filename: 'overlay.png', rel: 'overlay.png' },
      }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.overlay-track-cue[data-overlay-idx="0"]')).toHaveCount(1);

  const readState = () => page.evaluate(() => {
    const layer = document.getElementById('sticker-overlay-layer');
    const content = layer.querySelector('.sticker-overlay-content');
    return {
      hasClass: content.classList.contains('has-overlay-sticker'),
      ratio: content.getBoundingClientRect().height / Math.max(1, layer.getBoundingClientRect().height),
      images: content.querySelectorAll('img').length,
    };
  });

  // 主轨表情包区间：正常 100%，不加 class。
  await page.evaluate(() => {
    document.getElementById('sticker-overlay-toggle').checked = true;
    MaweCoreState.player.currentTime = 0.5;
    MawePlaybackLoop.update();
  });
  let state = await readState();
  expect(state.hasClass).toBe(false);
  expect(state.images).toBe(1);
  expect(state.ratio).toBeCloseTo(1, 1);

  // 叠加表情包区间：加 class 且内容区加高到 200%。
  await page.evaluate(() => {
    MaweCoreState.player.currentTime = 2;
    MawePlaybackLoop.update();
  });
  state = await readState();
  expect(state.hasClass).toBe(true);
  expect(state.images).toBe(1);
  expect(state.ratio).toBeCloseTo(2, 1);

  // 空档区间：没有表情包显示，class 撤回。
  await page.evaluate(() => {
    MaweCoreState.player.currentTime = 1.2;
    MawePlaybackLoop.update();
  });
  state = await readState();
  expect(state.hasClass).toBe(false);
  expect(state.images).toBe(0);
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('multi-sentence sticker binding covers every bound cue without a drag', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 1000, text: '第一句' },
      { id: 'main-002', start: 1000, end: 2600, text: '第二句' },
    ],
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.cue[data-idx="1"]')).toHaveCount(1);

  // 走真实分配入口：两条字幕多选 → 表情包选择器 → 点击素材。
  // MaweBoot 门面冻结，但 STICKERS 数组本身可变，用 push 注入素材。
  await page.evaluate(() => {
    document.getElementById('sticker-overlay-toggle').checked = true;
    MaweBoot.STICKERS.push({ name: 'bind', filename: 'bind.png', rel: 'bind.png' });
    MaweState.selection.clear('main');
    MaweState.selection.add('main', 0);
    MaweState.selection.add('main', 1);
    MaweStickerPicker.openStickerPicker([0, 1], true);
  });
  await page.locator('#sticker-grid .sticker-item').first().click();
  await expect(page.locator('#sticker-modal')).not.toHaveClass(/show/);

  // 数据契约：两句同属一个稳定组，其推导范围覆盖整个选区。
  expect(await page.evaluate(() => {
    const [head, member] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    const range = AsrEditorUtils.subtitleGroupRanges(MaweBoot.DATA, 'sticker')[0];
    return { start: range.start, end: range.end, name: range.source.name,
      sameGroup: Boolean(head.sticker_group_id && head.sticker_group_id === member.sticker_group_id) };
  })).toEqual({ start: 0, end: 2600, name: 'bind', sameGroup: true });

  // 关键回归：不拖动任何字幕条，第二句时间内就要显示表情包
  // （旧实现 head.sticker 只写到首句 end，必须拖动触发区间同步才恢复）。
  const countAt = (ms) => page.evaluate((time) => {
    MaweCoreState.player.currentTime = time / 1000;
    MawePlaybackLoop.update();
    return document.querySelectorAll('#sticker-overlay-layer .sticker-overlay-content img').length;
  }, ms);
  expect(await countAt(500)).toBe(1);
  expect(await countAt(1500)).toBe(1);
  expect(await countAt(2700)).toBe(0);
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('keeps color group references valid through an overlay round trip', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [
      { id: 'head-1', start: 4000, end: 4900, text: 'red one', color: { name: 'red' } },
      { id: 'member-1', start: 5000, end: 5900, text: 'red two', color_ref: { headIdx: 0 } },
      { id: 'member-2', start: 6000, end: 6900, text: 'red three', color_ref: { headIdx: 0 } },
      { id: 'member-3', start: 7000, end: 7900, text: 'red four', color_ref: { headIdx: 0 } },
      { id: 'tail-1', start: 8000, end: 8900, text: 'plain cue' },
    ],
    waveform: generateWaveformPayload(9000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.cue[data-idx="4"]')).toHaveCount(1);

  // 转出组内成员（index 2），组引用必须保持「指向带 color 的 head」。
  await page.locator('.cue[data-idx="2"]').click({ button: 'right' });
  await expect(page.locator('#ctxmenu.show')).toBeVisible();
  // 「转为叠加字幕」收纳在「高级操作」二级菜单内，先展开再点击。
  await page.locator('.word-timing-advanced > .item').first().click();
  await page.getByText('转为叠加字幕', { exact: true }).click();
  await expect(page.locator('.overlay-track-cue')).toHaveCount(1);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(JSON.parse(MaweJsonRepair.buildJson())).segments.map((s) => s.id)))
    .toEqual(['head-1', 'member-1', 'member-3', 'tail-1']);

  // 经叠加轨右键「转为主字幕」：headIdx 按插入位置整体平移，不能出现悬空引用。
  const overlayRow = page.locator('.overlay-track-cue[data-overlay-idx="0"]');
  await overlayRow.click({ button: 'right' });
  await page.locator('#ctxmenu .item', { hasText: '转为主字幕' }).click();
  const ids = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(s => s.id));
  expect(ids).toHaveLength(5);
  await expect(page.locator('.overlay-track-cue')).toHaveCount(0);

  const exported = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
  expect(renderedSegments(exported, 'main').map((segment) => segment.id)).toHaveLength(5);
  const brokenRefs = renderedSegments(exported, 'main').filter((segment) => {
    if (!segment.color_ref) return false;
    const head = renderedSegments(exported, 'main')[segment.color_ref.headIdx];
    return !head || !head.color;
  });
  expect(brokenRefs).toEqual([]);
});

test('places the overlay lane above the main lane in multi-subtitle rows', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'ext-1', role: 'extension', name: '副字幕', language: 'en', split_mode: 'word',
        source_name: 'aux.srt', segments: [{ id: 'ext-001', start: 0, end: 2000, text: 'aux cue' }],
      }],
      bindings: [],
    },
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 200, end: 1800, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.waveform-row.multi-subtitle-row').first()).toBeVisible();
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(1);

  // 三轨排布：叠加在上、主字幕居中、副字幕贴底，三层互不重叠。
  const lanes = await page.evaluate(() => {
    const toRect = (element) => {
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    };
    const overlay = toRect(document.querySelector('.waveform-cue-block.waveform-overlay-block'));
    const main = toRect(document.querySelector('.waveform-row.multi-subtitle-row .waveform-cue-block[data-track="main"]'));
    const extension = toRect(document.querySelector('.waveform-row.multi-subtitle-row .waveform-cue-block[data-track="extension"]'));
    return { overlay, main, extension };
  });
  expect(lanes.overlay.bottom).toBeLessThanOrEqual(lanes.main.top + 1);
  expect(lanes.main.bottom).toBeLessThanOrEqual(lanes.extension.top + 1);
});

test('overlay disabling stays independent of the main-secondary binding at the same index', async ({ page }) => {
  await page.goto(server.url);
  await dropProject(page, {
    segments: [{ id: 'main-1', start: 0, end: 2000, text: 'main cue' }],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      tracks: [{ id: 'translation', role: 'extension', name: '译文', split_mode: 'word',
        segments: [{ id: 'extension-1', start: 0, end: 2000, text: 'translation cue' }] }],
      bindings: [{ id: 'binding-1', track_id: 'translation',
        main_segment_ids: ['main-1'], extension_segment_ids: ['extension-1'] }],
    },
    overlay_track: { enabled: true,
      segments: [{ id: 'overlay-1', start: 200, end: 1800, text: 'overlay cue' }] },
    waveform: generateWaveformPayload(3000),
  });
  await expect(page.locator('.overlay-track-cue')).toHaveCount(1);
  const disabledState = () => page.evaluate(() => [
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].disabled === true,
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].disabled === true,
    AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].disabled === true,
  ]);
  await page.locator('.overlay-track-cue').click({ button: 'right', force: true });
  await page.getByText('禁用此条', { exact: true }).click();
  expect(await disabledState()).toEqual([false, false, true]);
  expect(await page.evaluate(() => MaweExportSrt.buildBilingualSrt())).toContain('translation cue');
  await page.locator('#undo-btn').click();
  expect(await disabledState()).toEqual([false, false, false]);
  await page.locator('#redo-btn').click();
  expect(await disabledState()).toEqual([false, false, true]);
  await page.locator('.overlay-track-cue').click({ button: 'right', force: true });
  await page.getByText('启用此条', { exact: true }).click();
  expect(await disabledState()).toEqual([false, false, false]);
  // Main remains the controlling side; a separately disabled translation must
  // stay disabled when the independent overlay changes state.
  await page.evaluate(() => MaweStickerPicker.toggleDisabled([0], 'main'));
  expect(await disabledState()).toEqual([true, true, false]);
  await page.evaluate(() => MaweStickerPicker.toggleDisabled([0], 'overlay'));
  await page.evaluate(() => MaweStickerPicker.toggleDisabled([0], 'overlay'));
  expect(await disabledState()).toEqual([true, true, false]);
});

test('assigns colors and disabled state to overlay cues with main-track parity', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 200, end: 1800, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.overlay-track-cue')).toHaveCount(1);

  // 数字键 3：给叠加字幕标记第 3 号颜色（调色板顺序取自页面自身）
  const paletteName = await page.evaluate(() => MaweColors.COLOR_PALETTE[2].name);
  await page.locator('.overlay-track-cue').click();
  await page.keyboard.press('3');
  const afterKey = await page.evaluate(() => {
    const overlay = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA);
    const segment = AsrEditorUtils.materializeTrackSegments(MaweBoot.DATA, overlay.id, { trackIds: [overlay.id] })[0];
    return {
      color: segment.color?.name || null,
      ref: segment.color_ref ?? null,
      group: segment.color_group_id,
      colorStart: segment.color?.start,
      colorEnd: segment.color?.end,
      segStart: segment.start,
      segEnd: segment.end,
    };
  });
  expect(afterKey.color).toBe(paletteName);
  expect(afterKey.ref).toBeNull();
  expect(typeof afterKey.group).toBe('string');
  // 颜色范围取叠加段自身（自持 head，不跨轨引用）
  expect(afterKey.colorStart).toBe(afterKey.segStart);
  expect(afterKey.colorEnd).toBe(afterKey.segEnd);

  // 右键菜单：色板点击换色，0 清除。叠加段（200-1800）与主轨字幕重叠，
  // 「转为主字幕」此时应置灰禁用。
  await page.locator('.overlay-track-cue').click({ button: 'right', force: true });
  await expect(page.locator('#ctxmenu.show')).toBeVisible();
  await expect(page.locator('#ctxmenu .item', { hasText: '分配表情包…' })).toBeVisible();
  await expect(page.locator('#ctxmenu .item', { hasText: '转为主字幕' })).toBeVisible();
  await expect(page.locator('#ctxmenu .item', { hasText: '转为主字幕' })).toHaveClass(/disabled/);
  // 色块在颜色行第二个子容器中；选择器不依赖 tooltip 转存/翻译的属性。
  await page.locator('#ctxmenu .item', { hasText: '标记颜色' })
    .locator(':scope > div').nth(1).locator(':scope > span').first().click();
  const firstPalette = await page.evaluate(() => MaweColors.COLOR_PALETTE[0].name);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0], 'color')?.name)).toBe(firstPalette);
  await page.locator('.overlay-track-cue').click();
  await page.keyboard.press('0');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0], 'color'))).toBeNull();

  // 右键禁用/启用
  await page.locator('.overlay-track-cue').click({ button: 'right', force: true });
  await expect(page.locator('#ctxmenu.show')).toBeVisible();
  await page.getByText('禁用此条', { exact: true }).click();
  const afterDisable = await page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].disabled);
  expect(afterDisable).toBe(true);
  await page.locator('.overlay-track-cue').click({ button: 'right', force: true });
  await expect(page.locator('#ctxmenu.show')).toBeVisible();
  await page.getByText('启用此条', { exact: true }).click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].disabled)).toBe(false);

  // 波形上 Alt+点击叠加块：切换禁用（track 参数直传叠加轨）
  await page.locator('.waveform-cue-block.waveform-overlay-block').click({ modifiers: ['Alt'] });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].disabled)).toBe(true);
  await page.locator('.waveform-cue-block.waveform-overlay-block').click({ modifiers: ['Alt'] });
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].disabled)).toBe(false);
});

test('falls back to covering the main block when the row is too short for the overlay lane', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 200, end: 1800, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(1);

  // 「每行高度」位于波形设置面板，且只在多行波形模式下可用（基础模式下隐藏）。
  // 先在工具栏切多行模式再打开面板：面板外点击（含模式按钮）会关闭面板。
  await page.locator('[data-waveform-mode="multi"]').click();
  await page.locator('#waveform-settings-toggle').click();
  await expect(page.locator('#waveform-settings-panel')).toBeVisible();
  await expect(page.locator('#waveform-row-height-setting')).toBeVisible();

  // 默认行高（120px）足够：叠加块在 50% 线，不进入覆盖模式。
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).not.toHaveClass(/overlay-cover-mode/);

  // 行高切到最小档 64px：50% 线放不下叠加块 → 盖在主字幕块上方。
  await page.locator('#waveform-row-height').selectOption('64');
  const coverBlock = page.locator('.waveform-cue-block.waveform-overlay-block.overlay-cover-mode');
  await expect(coverBlock).toHaveCount(1);
  const geometry = await page.evaluate(() => {
    const overlay = document.querySelector('.waveform-cue-block.waveform-overlay-block').getBoundingClientRect();
    const main = document.querySelector('.waveform-cue-block[data-track="main"]').getBoundingClientRect();
    return { sameBottom: Math.abs(overlay.bottom - main.bottom) < 2, overlayCoversMain: overlay.top <= main.top };
  });
  expect(geometry.sameBottom).toBe(true);
  expect(geometry.overlayCoversMain).toBe(true);

  // 行高恢复 120px：回到 50% 分层
  await page.locator('#waveform-row-height').selectOption('120');
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block.overlay-cover-mode')).toHaveCount(0);
});

test('renders overlay group badges above the overlay lane at the row midpoint', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    overlay_track: {
      enabled: true,
      segments: [
        { id: 'overlay-001', start: 0, end: 900, text: 'overlay one', color: { name: 'red' } },
        { id: 'overlay-002', start: 1000, end: 1900, text: 'overlay two', color_ref: { name: 'red', headIdx: 0 } },
      ],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(2);
  await expect(page.locator('.waveform-cue-badge.waveform-overlay-cue-badge')).toHaveCount(2);

  // 徽章挂在叠加块上方：徽章底边不低于叠加块顶边（bottom 50% 线之上）。
  const geometry = await page.evaluate(() => {
    const row = document.querySelector('.waveform-row');
    const rowRect = row.getBoundingClientRect();
    const badge = document.querySelector('.waveform-cue-badge.waveform-overlay-cue-badge').getBoundingClientRect();
    const overlay = document.querySelector('.waveform-cue-block.waveform-overlay-block').getBoundingClientRect();
    const main = document.querySelector('.waveform-cue-block[data-track="main"]').getBoundingClientRect();
    return {
      badgeAboveOverlay: badge.bottom <= overlay.top + 1,
      badgeAboveMain: badge.bottom <= main.top + 1,
      overlayAtMidline: Math.abs((overlay.bottom - rowRect.top) - rowRect.height / 2) < rowRect.height * 0.25,
      badgeText: document.querySelector('.waveform-cue-badge.waveform-overlay-cue-badge').textContent,
    };
  });
  expect(geometry.badgeAboveOverlay).toBe(true);
  expect(geometry.badgeAboveMain).toBe(true);
  expect(geometry.overlayAtMidline).toBe(true);
  expect(geometry.badgeText).toContain('1/2');

  // 添加表情包后徽章自动刷新（清色 → 🎨 徽章消失，🦊 徽章不受影响）
  await page.evaluate(() => {
    const segment = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0];
    AsrEditorUtils.clearSubtitleGroupMembers(MaweBoot.DATA, AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments, [0], 'color');
    MaweColorFilter.refreshStickerAssignmentUi();
  });
  await expect(page.locator('.waveform-cue-badge.waveform-overlay-cue-badge')).toHaveCount(0);
});

test('moves an overlay cue back to the main track from the list context menu with multi-subtitle on', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 2000, text: 'main cue' },
      { id: 'main-002', start: 2400, end: 4400, text: 'second cue' },
    ],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'ext-1', role: 'extension', name: '副字幕', language: 'en', split_mode: 'word',
        source_name: 'aux.srt', segments: [{ id: 'ext-001', start: 0, end: 2000, text: 'aux cue' }],
      }],
      bindings: [],
    },
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 2000, end: 2400, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(6000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.waveform-row.multi-subtitle-row').first()).toBeVisible();
  await expect(page.locator('.overlay-track-cue')).toHaveCount(1);

  // 真实点击路径：右键叠加行 → 转为主字幕（用户报告此路径不生效）。
  // 叠加段位于两条主字幕之间的空隙（2000-2400），转换入口可用。
  const overlayRow = page.locator('.overlay-track-cue[data-overlay-idx="0"]');
  await overlayRow.click({ button: 'right', force: true });
  await expect(page.locator('#ctxmenu.show')).toBeVisible();
  await expect(page.locator('#ctxmenu .item', { hasText: '转为主字幕' })).toBeVisible();
  await expect(page.locator('#ctxmenu .item', { hasText: '转为主字幕' })).not.toHaveClass(/disabled/);
  await page.getByText('转为主字幕', { exact: true }).click();
  await expect(page.locator('.overlay-track-cue')).toHaveCount(0);
  await expect(page.locator('.cue[data-idx="1"]')).toContainText('overlay cue');

  const exported = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(exported, 'main').map((segment) => segment.id)).toEqual(['main-001', 'overlay-001', 'main-002']);
  expect(renderedSegments(exported, 'overlay') || []).toHaveLength(0);
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('disables converting an overlay cue to main while the main track occupies the range', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 200, end: 1800, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.overlay-track-cue')).toHaveCount(1);

  // 主轨同一时间段已有字幕：菜单项置灰，点击不产生转换。
  const overlayRow = page.locator('.overlay-track-cue[data-overlay-idx="0"]');
  await overlayRow.click({ button: 'right', force: true });
  await expect(page.locator('#ctxmenu.show')).toBeVisible();
  const convertItem = page.locator('#ctxmenu .item', { hasText: '转为主字幕' });
  await expect(convertItem).toBeVisible();
  await expect(convertItem).toHaveClass(/disabled/);
  await convertItem.click({ force: true });
  await expect(page.locator('.overlay-track-cue')).toHaveCount(1);
  const exported = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(exported, 'main').map((segment) => segment.id)).toEqual(['main-001']);
  expect(renderedSegments(exported, 'overlay')).toHaveLength(1);
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('splits an overlapping SRT into main and overlay tracks on import', async ({ page }) => {
  const dualLayerSrt = [
    '1', '00:00:00,000 --> 00:00:02,000', '第一层一', '',
    '2', '00:00:00,500 --> 00:00:01,800', '第二层重叠', '',
    '3', '00:00:03,000 --> 00:00:04,000', '第一层二', '',
  ].join('\n');
  await page.goto(server.url);
  await page.evaluate((text) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], 'dual.srt', { type: 'text/plain' }));
    document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, dualLayerSrt);
  await expect(page.locator('.overlay-track-cue')).toHaveCount(1);
  await expect(page.locator('.cue[data-idx]')).toHaveCount(2);

  const exported = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(exported, 'main').map((segment) => segment.text)).toEqual(['第一层一', '第一层二']);
  expect(getOverlayTrack(exported).enabled).toBe(true);
  expect(renderedSegments(exported, 'overlay').map((segment) => segment.text)).toEqual(['第二层重叠']);
});

test('rejects a third overlapping layer with a clear error', async ({ page }) => {
  const tripleLayerSrt = [
    '1', '00:00:00,000 --> 00:00:02,000', '主轨字幕', '',
    '2', '00:00:00,500 --> 00:00:01,800', '叠加字幕', '',
    '3', '00:00:01,000 --> 00:00:01,500', '第三层字幕', '',
  ].join('\n');
  await page.goto(server.url);
  await page.evaluate((text) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], 'triple.srt', { type: 'text/plain' }));
    document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, tripleLayerSrt);
  await expect(page.locator('.hint-card', { hasText: '第三层重叠' })).toBeVisible();
  await expect(page.locator('.overlay-track-cue')).toHaveCount(0);
  await expect(page.locator('.cue[data-idx]')).toHaveCount(0);
});

test('clears a stale overlay track when a plain SRT replaces the main track', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 200, end: 1800, text: 'stale overlay' }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.overlay-track-cue')).toHaveCount(1);

  const plainSrt = ['1', '00:00:00,000 --> 00:00:02,000', 'fresh cue', ''].join('\n');
  await page.evaluate((text) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([text], 'plain.srt', { type: 'text/plain' }));
    document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
  }, plainSrt);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-import-replace').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await expect(page.locator('.overlay-track-cue')).toHaveCount(0);
  const exported = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(exported, 'main').map((segment) => segment.text)).toEqual(['fresh cue']);
  // JSON_SCHEMA §1.5：overlay_track 是可选字段。替换后的轨已禁用且为空，
  // buildJson 会整个省略该键（避免每个普通工程都带一堆空字段噪声）；
  // 加载端 normalizeOverlayTrack(undefined) 同样回到禁用空轨，语义一致。
  expect(getOverlayTrack(exported)?.enabled ?? false).toBe(false);
  expect(renderedSegments(exported, 'overlay') ?? []).toHaveLength(0);
});

test('Ctrl+drag over an occupied main cue creates an overlay subtitle', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 2000, text: 'first cue' },
      { id: 'main-002', start: 2200, end: 4200, text: 'second cue' },
    ],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 500, end: 1500, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(6000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]')).toBeVisible();
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(1);

  // 在主字幕占用的时间范围上方按住 Ctrl 拖动：创建的不是主字幕，
  // 而是落入叠加轨、与主字幕时间重叠的叠加字幕。
  const rowGeometry = await page.evaluate(() => {
    const row = document.querySelector('.waveform-cue-block[data-track="main"]').closest('.waveform-row');
    const rect = row.getBoundingClientRect();
    const startMs = Number(row.dataset.startMs);
    const endMs = Number(row.dataset.endMs);
    const timeToX = (timeMs) => rect.left + ((timeMs - startMs) / (endMs - startMs)) * rect.width;
    return {
      nearTopY: rect.top + 8,
      occupiedStartX: timeToX(2600),
      occupiedEndX: timeToX(3800),
      blankStartX: timeToX(4600),
      blankEndX: timeToX(4900),
    };
  });
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(rowGeometry.occupiedStartX, rowGeometry.nearTopY);
  await page.mouse.down();
  await page.mouse.move(rowGeometry.occupiedEndX, rowGeometry.nearTopY, { steps: 12 });
  await expect(page.locator('.waveform-cue-block.waveform-create-preview.waveform-overlay-block')).toBeVisible();
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');

  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(2);
  // 新建叠加字幕（空文本）在列表中按搜索规则隐藏，选中态看波形块与面板。
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block[data-overlay-idx="1"]')).toHaveClass(/selected/);
  await expect(page.locator('#cue-panel-target')).toHaveText('叠加字幕');
  const afterCreate = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterCreate, 'main').map((segment) => segment.id)).toEqual(['main-001', 'main-002']);
  expect(renderedSegments(afterCreate, 'overlay')[1]).toMatchObject({ start: 2600, end: 3800 });

  // 空白处的 Ctrl+拖动保持原语义：仍创建主字幕。
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(rowGeometry.blankStartX, rowGeometry.nearTopY);
  await page.mouse.down();
  await page.mouse.move(rowGeometry.blankEndX, rowGeometry.nearTopY, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(JSON.parse(MaweJsonRepair.buildJson())).segments.length)).toBe(3);
});

test('Ctrl+drag on a main cue block creates an overlay subtitle; Ctrl+click keeps multi-select', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 2000, text: 'first cue' },
      { id: 'main-002', start: 2200, end: 4200, text: 'second cue' },
    ],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 500, end: 1500, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(6000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]')).toBeVisible();

  // Ctrl+点击（无位移）仍是多选，不创建字幕。
  const firstBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  await page.keyboard.down('ControlOrMeta');
  await firstBlock.click();
  await page.keyboard.up('ControlOrMeta');
  await expect(firstBlock).toHaveClass(/selected|active/);
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(1);

  // 在主字幕块上按住 Ctrl 拖动：从按下位置在叠加轨创建字幕。
  const rowGeometry = await page.evaluate(() => {
    const row = document.querySelector('.waveform-cue-block[data-track="main"]').closest('.waveform-row');
    const rect = row.getBoundingClientRect();
    const startMs = Number(row.dataset.startMs);
    const endMs = Number(row.dataset.endMs);
    const timeToX = (timeMs) => rect.left + ((timeMs - startMs) / (endMs - startMs)) * rect.width;
    return { blockEndX: timeToX(4000) };
  });
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]');
  const box = await block.boundingBox();
  const centerY = box.y + box.height / 2;
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(box.x + box.width / 2, centerY);
  await page.mouse.down();
  await page.mouse.move(rowGeometry.blockEndX, centerY, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');

  await expect(page.locator('.waveform-cue-block.waveform-overlay-block')).toHaveCount(2);
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block[data-overlay-idx="1"]')).toHaveClass(/selected/);
  await expect(page.locator('#cue-panel-target')).toHaveText('叠加字幕');
  const afterCreate = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(renderedSegments(afterCreate, 'main').map((segment) => segment.id)).toEqual(['main-001', 'main-002']);
  expect(renderedSegments(afterCreate, 'overlay')[1]).toMatchObject({ start: 3200, end: 4000 });
});

test('keeps overlay cue and boundary drags realtime while badge-bearing cues exist', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [
      { id: 'main-001', start: 100, end: 1600, text: 'red head', color: { name: 'red' } },
      { id: 'main-002', start: 2000, end: 3600, text: 'red member', color_ref: { name: 'red', headIdx: 0 } },
    ],
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 5200, end: 6800, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(12000),
  };
  await page.goto(server.url);
  await dropProject(page, project);
  await expect(page.locator('.waveform-cue-block.waveform-overlay-block[data-overlay-idx="0"]')).toBeVisible();
  // 颜色组徽章存在时，refreshCueBlocks 曾因未定义变量中途抛错，
  // 导致排在徽章块之后的叠加块拖动中不跟随、松手才跳位。
  await expect(page.locator('.waveform-cue-badge').first()).toBeVisible();

  const overlayBlock = page.locator('.waveform-cue-block.waveform-overlay-block[data-overlay-idx="0"]');

  // 边界拖动：松手前块宽度必须已经跟随指针。
  const handle = overlayBlock.locator('.waveform-cue-handle.right');
  const handleBox = await handle.boundingBox();
  const beforeWidth = await overlayBlock.evaluate((el) => el.getBoundingClientRect().width);
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(handleBox.x + handleBox.width / 2 + 120, handleBox.y + handleBox.height / 2, { steps: 10 });
  await page.waitForFunction(
    (previousWidth) => {
      const block = document.querySelector('.waveform-cue-block.waveform-overlay-block');
      return block && block.getBoundingClientRect().width > previousWidth + 50;
    },
    beforeWidth,
  );
  await page.mouse.up();

  // 移动拖动：松手前块位置必须已经跟随指针。
  const box = await overlayBlock.boundingBox();
  const beforeLeft = await overlayBlock.evaluate((el) => el.getBoundingClientRect().left);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 180, box.y + box.height / 2, { steps: 10 });
  await page.waitForFunction(
    (previousLeft) => {
      const block = document.querySelector('.waveform-cue-block.waveform-overlay-block');
      return block && block.getBoundingClientRect().left > previousLeft + 100;
    },
    beforeLeft,
  );
  await page.mouse.up();

  // 徽章跟随块实时移动：拖动带颜色徽章的主字幕，徽章松手前同步移动。
  const memberBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]');
  const memberBadge = page.locator('.waveform-cue-badge[data-seg-id="main-002"]').first();
  await expect(memberBadge).toBeVisible();
  const beforeBadgeLeft = await memberBadge.evaluate((el) => el.getBoundingClientRect().left);
  const memberBox = await memberBlock.boundingBox();
  await page.mouse.move(memberBox.x + memberBox.width / 2, memberBox.y + memberBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(memberBox.x + memberBox.width / 2 + 120, memberBox.y + memberBox.height / 2, { steps: 10 });
  await page.waitForFunction(
    (previousLeft) => {
      const badge = document.querySelector('.waveform-cue-badge[data-seg-id="main-002"]');
      return badge && badge.getBoundingClientRect().left > previousLeft + 50;
    },
    beforeBadgeLeft,
  );
  await page.mouse.up();

  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});
test('unknown overlay variant warns instead of silently downloading SRT or ASS', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(String(error)));
  await stubSavePicker(page);
  await page.goto(server.url);
  await dropProject(page, {
    segments: [{ id: 'main-1', start: 0, end: 1000, text: 'main cue' }],
    overlay_track: { enabled: true, segments: [{ id: 'overlay-1', start: 0, end: 1000, text: 'overlay cue' }] },
    waveform: generateWaveformPayload(2000),
  });
  await expect.poll(() => page.evaluate(() => Boolean(window.AsrEditorUtils.getOverlayTrack(MaweBoot.DATA)))).toBe(true);
  await page.evaluate(() => { window.AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).variant = 'future'; });
  for (const id of ['download-full-srt', 'download-full-ass']) {
    await page.evaluate(id => document.getElementById(id).click(), id);
    await expect(page.locator('.hint-card').last()).toContainText('不支持导出叠加轨');
    expect(await page.evaluate(() => window.__overlayTrackExports.length)).toBe(0);
  }
  await page.evaluate(() => { window.AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).export = { enabled: false }; });
  await page.evaluate(() => document.getElementById('download-full-srt').click());
  await expect.poll(() => page.evaluate(() => window.__overlayTrackExports.length)).toBe(1);
  expect(await page.evaluate(() => window.__overlayTrackExports[0].content)).toContain('main cue');
  expect(errors).toEqual([]);
});
