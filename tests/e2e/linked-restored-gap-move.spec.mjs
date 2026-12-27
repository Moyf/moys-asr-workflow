import { importProject } from './helpers.mjs';
import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload, generateWav, makeTempDir, startServer,
} from './helpers.mjs';

const range = (start, end, removed) => ({ start, end, removed });
const trio = [range(1000, 4000, true), range(4000, 5500, false), range(5500, 8500, true)];
const unrelated = range(9000, 9500, true);
const row = '.waveform-row[data-row-index="0"]';
const preview = `${row} .waveform-gap-drag-preview`;
let directory;
let projectPath;
let server;

async function openProject(page, gaps, provenance) {
  directory = makeTempDir('linked-restored-gap-move');
  projectPath = join(directory, 'project.mosp');
  const mediaPath = join(directory, 'synthetic.wav');
  generateWav(mediaPath, 10);
  writeFileSync(projectPath, JSON.stringify(importProject({
    segments: [{ id: 'cue', start: 100, end: 500, text: 'cue', items: [{ start: 100, end: 500, text: 'cue' }] }],
    waveform: generateWaveformPayload(10000),
    gap_remove: { gaps, provenance },
  }).project));
  server = await startServer(projectPath, mediaPath, await findFreePort());
  await disableOnboarding(page);
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false }));
  });
  await page.goto(server.url);
  await configureWaveform(page);
}

async function configureWaveform(page) {
  await page.locator('.waveform-gap-block').first().waitFor();
  await page.evaluate(() => {
    MaweSettings.EDITOR_SETTINGS.markerEditingEnabled = false;
    const wave = MaweCoreState.waveformEditor;
    wave.settings.mode = 'multi';
    wave.settings.secondsPerRow = 10;
    wave.scroll.style.width = '720px';
    wave.render();
  });
}

test.afterEach(async () => {
  await server?.stop();
  cleanupTempDir(directory);
});

function visibleGaps(page) {
  return page.evaluate(() => MaweGapRemoveData.getGapRemoveGaps().map(({ start, end, removed }) => ({ start, end, removed })));
}

async function dragRestoredGap(page, fromMs = 4750) {
  const geometry = await page.locator(row).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left + element.clientLeft, width: element.clientWidth,
      y: rect.top + rect.height * 0.75, start: Number(element.dataset.startMs), end: Number(element.dataset.endMs) };
  });
  const move = (ms) => page.mouse.move(
    geometry.left + geometry.width * (ms - geometry.start) / (geometry.end - geometry.start), geometry.y,
  );
  await move(fromMs);
  await page.mouse.down();
  return move;
}

async function readPreview(page, expectedCount) {
  const blocks = page.locator(preview);
  await expect(blocks).toHaveCount(expectedCount);
  return blocks.evaluateAll((elements) => elements.map((element) => {
    const row = element.closest('.waveform-row');
    const start = Number(row.dataset.startMs);
    const duration = Number(row.dataset.endMs) - start;
    const left = parseFloat(element.style.left);
    const width = parseFloat(element.style.width);
    return {
      start: start + Math.round(duration * left / 100),
      end: start + Math.round(duration * (left + width) / 100),
      removed: !element.classList.contains('restored'),
    };
  }));
}

test('linked restored gap previews both clamps and reversal, then saves one undoable move', async ({ page }) => {
  const initial = [...trio, unrelated];
  await openProject(page, initial);
  const before = await page.evaluate(() => MaweGapRemoveData.getGapRemoveData(false));
  const move = await dragRestoredGap(page);

  await move(1000);
  expect(await readPreview(page, 2)).toEqual([range(1000, 2500, false), range(2500, 8500, true)]);
  await expect(page.locator(`${row} .waveform-gap-block[data-gap-index]:visible`)).toHaveCount(1);

  await move(9000);
  await expect.poll(() => readPreview(page, 2)).toEqual([range(1000, 7000, true), range(7000, 8500, false)]);

  await move(5750);
  const shifted = await readPreview(page, 3);
  const [left, center, right] = shifted;
  expect(center.start).toBeGreaterThanOrEqual(4980);
  expect(center.start).toBeLessThanOrEqual(5020);
  expect(center.end - center.start).toBe(1500);
  expect(left).toEqual(range(1000, center.start, true));
  expect(right).toEqual(range(center.end, 8500, true));
  expect(await visibleGaps(page)).toEqual(initial);

  await page.mouse.up();
  await expect(page.locator(preview)).toHaveCount(0);
  expect(await visibleGaps(page)).toEqual([...shifted, unrelated]);
  const after = await page.evaluate(() => MaweGapRemoveData.getGapRemoveData(false));

  await page.locator('#undo-btn').click();
  expect(await page.evaluate(() => MaweGapRemoveData.getGapRemoveData(false))).toEqual(before);
  await page.locator('#redo-btn').click();
  expect(await page.evaluate(() => MaweGapRemoveData.getGapRemoveData(false))).toEqual(after);

  expect(await page.evaluate(() => MaweProjectSave.saveProjectToServer({ silent: true }))).toBe(true);
  const saved = JSON.parse(readFileSync(projectPath, 'utf8'));
  expect(saved.gap_remove).toEqual(after);
  await page.reload();
  await configureWaveform(page);
  expect(await visibleGaps(page)).toEqual([...shifted, unrelated]);

  const moveLeft = await dragRestoredGap(page, (center.start + center.end) / 2);
  await moveLeft(1000);
  const clamped = await readPreview(page, 2);
  expect(clamped).toEqual([range(1000, 2500, false), range(2500, 8500, true)]);
  await page.mouse.up();
  expect(await visibleGaps(page)).toEqual([...clamped, unrelated]);
});

test('a restored block with only one touching neighbor still moves independently', async ({ page }) => {
  const nonTouching = range(6500, 8500, true);
  await openProject(page, [trio[0], trio[1], nonTouching, unrelated]);
  const move = await dragRestoredGap(page);
  await move(5350);
  const [target] = await readPreview(page, 1);
  expect(target.start).toBeGreaterThanOrEqual(4580);
  expect(target.start).toBeLessThanOrEqual(4620);
  await page.mouse.up();
  expect(await visibleGaps(page)).toEqual([trio[0], target, nonTouching, unrelated]);
});

test('dragging a removed gap over another previews and commits the union', async ({ page }) => {
  const initial = [range(3000, 6000, true), range(6500, 10000, true)];
  await openProject(page, initial);
  const move = await dragRestoredGap(page, 8250);
  await move(3000);
  const [merged] = await readPreview(page, 1);
  expect(merged.start).toBeGreaterThanOrEqual(1230);
  expect(merged.start).toBeLessThanOrEqual(1270);
  expect(merged.end).toBe(6000);
  await expect(page.locator(`${row} .waveform-gap-block[data-gap-index]:visible`)).toHaveCount(0);
  await page.mouse.up();
  expect(await visibleGaps(page)).toEqual([merged]);
  await page.locator('#undo-btn').click();
  expect(await visibleGaps(page)).toEqual(initial);
  await page.locator('#redo-btn').click();
  expect(await visibleGaps(page)).toEqual([merged]);
});

test('a resized edge stays absorbed after a second drag, undo, redo and reopen', async ({ page }) => {
  const first = range(0, 1000, true);
  await openProject(page, [first, range(2000, 4000, true)], {
    sources: { audio_gate: [first, range(2000, 3000, true)] },
    manual_overrides: [{ ...range(3000, 4000, true), operation: 'boundary_resize',
      edge: 'end', base: 3000, boundary: 4000 }],
  });
  const merge = await dragRestoredGap(page, 500);
  await merge(2000);
  const [union] = await readPreview(page, 1);
  expect(union.end).toBe(4000);
  await page.mouse.up();
  expect(await visibleGaps(page)).toEqual([union]);
  const move = await dragRestoredGap(page, 2750);
  await move(6750);
  const [target] = await readPreview(page, 1);
  expect(target.start).toBeGreaterThan(5400);
  await page.mouse.up();
  expect(await visibleGaps(page)).toEqual([target]);
  await page.locator('#undo-btn').click();
  expect(await visibleGaps(page)).toEqual([union]);
  await page.locator('#redo-btn').click();
  expect(await visibleGaps(page)).toEqual([target]);
  expect(await page.evaluate(() => MaweProjectSave.saveProjectToServer({ silent: true }))).toBe(true);
  await page.reload();
  await configureWaveform(page);
  expect(await visibleGaps(page)).toEqual([target]);
});

test('dragging a loaded restoration away does not reveal a hidden removed tail', async ({ page }) => {
  const operation = {
    start: 1000, end: 6500, removed: false, operation: 'move',
    base_start: 1000, base_end: 5500, target_start: 3500, target_end: 6500,
  };
  const initial = [range(1000, 3500, true), range(3500, 6500, false)];
  await openProject(page, initial, { manual_overrides: [initial[0], range(5000, 5500, true), operation] });
  const move = await dragRestoredGap(page, 5000);
  await move(3300);
  const [target] = await readPreview(page, 1);
  expect(target.end).toBeLessThan(5000);
  await page.mouse.up();
  const expected = [range(1000, target.start, true), target];
  expect(await visibleGaps(page)).toEqual(expected);
  expect(await page.evaluate(() => MaweProjectSave.saveProjectToServer({ silent: true }))).toBe(true);
  await page.reload();
  await configureWaveform(page);
  expect(await visibleGaps(page)).toEqual(expected);
});

test('copy and edge handles stay independent on a fully sandwiched restored block', async ({ page }) => {
  await openProject(page, [...trio, unrelated]);
  await page.keyboard.down('Control');
  const move = await dragRestoredGap(page);
  await move(7250);
  const [target] = await readPreview(page, 1);
  await expect(page.locator(preview)).toHaveClass(/copy/);
  await page.mouse.up();
  await page.keyboard.up('Control');
  expect(await visibleGaps(page)).toEqual([
    trio[0], trio[1], range(5500, target.start, true), target, range(target.end, 8500, true), unrelated,
  ]);

  await page.locator('#undo-btn').click();
  const handle = page.locator(`${row} .waveform-gap-block.restored .waveform-gap-handle.left`);
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y);
  await page.mouse.up();
  const [left, restored, right, other] = await visibleGaps(page);
  expect(left).toEqual(trio[0]);
  expect(restored.start).toBeGreaterThan(4000);
  expect(restored).toEqual(range(restored.start, 5500, false));
  expect(right).toEqual(trio[2]);
  expect(other).toEqual(unrelated);
});

test('a linked move cancels if the gap projection changes during the drag', async ({ page }) => {
  await openProject(page, [...trio, unrelated]);
  const move = await dragRestoredGap(page);
  await move(5750);
  await readPreview(page, 3);
  await page.evaluate(() => MaweGapRemoveUi.applyManualGapRange(9000, 9500, false));
  await page.mouse.up();
  expect(await visibleGaps(page)).toEqual([...trio, range(9000, 9500, false)]);
  await expect(page.locator(`${row} .waveform-gap-block[data-gap-index]:visible`)).toHaveCount(4);
});
