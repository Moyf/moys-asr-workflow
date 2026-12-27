
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import { projectModel } from '../helpers/runtime-project.mjs';
import {
  cleanupTempDir, disableOnboarding, findFreePort,
  generateWaveformPayload, generateWav, makeTempDir, startServer,
} from './helpers.mjs';

const durationMs = 23000;
const row = (page, start) => page.locator(`.waveform-row[data-start-ms="${start}"]`);
const preview = (page, start) => row(page, start).locator('.waveform-create-preview');
const ranges = page => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments
  .map(({ start, end }) => [start, end]));
let dir, server;

test.beforeAll(async () => {
  dir = makeTempDir('cross-row-create');
  const media = join(dir, 'synthetic.wav');
  const project = join(dir, 'synthetic.mosp');
  generateWav(media, durationMs / 1000);
  const fixture = projectModel.importProject({
    media: 'synthetic.wav', timebase: { unit: 'frames', fps: 25 },
    segments: [
      { start: 1000, end: 2500, text: 'Opening' },
      { start: 17500, end: 18000, text: 'Collision boundary' },
    ],
    waveform: generateWaveformPayload(durationMs),
  }).project;
  writeFileSync(project, JSON.stringify(fixture));
  server = await startServer(project, media, await findFreePort());
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(dir); });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 950 });
  await disableOnboarding(page);
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    const settings = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({ ...settings, autoSaveProject: false }));
  });
  await page.goto(server.url);
  await expect(page.locator('.waveform-cue-block[data-track="main"]').first()).toBeVisible();
  await page.locator('#waveform-scroll').evaluate(scroll => {
    scroll.style.left = '100px';
    scroll.style.right = 'auto';
    scroll.style.width = '600px';
  });
  await expect(row(page, 10000)).toBeVisible();
});

async function moveTo(page, locator, requestedMs, laneY = null) {
  const { x, y } = await locator.evaluate((el, ms) => {
    const bounds = el.getBoundingClientRect();
    return {
      x: bounds.left + el.clientLeft + el.clientWidth
        * ((ms - Number(el.dataset.startMs)) / (Number(el.dataset.endMs) - Number(el.dataset.startMs))),
      y: bounds.top + bounds.height / 2,
    };
  }, requestedMs);
  await page.mouse.move(x, laneY ?? y);
}

async function drag(page, from, start, target, end, check) {
  await from.scrollIntoViewIfNeeded();
  await page.keyboard.down('ControlOrMeta');
  await moveTo(page, from, start);
  await page.mouse.down();
  try {
    await moveTo(page, target, end);
    if (check) await check();
  } finally {
    await page.mouse.up();
    await page.keyboard.up('ControlOrMeta');
  }
}

async function dragAtTimes(page, start, end, ctrlKey) {
  // Use fractional CSS coordinates to put the pointer between the 10 ms and
  // 40 ms rounding thresholds, independently of the desktop device scale.
  await row(page, 0).evaluate((el, { start, end, ctrlKey }) => {
    const rect = el.getBoundingClientRect();
    const send = (type, ms, buttons) => el.dispatchEvent(new PointerEvent(type, {
      pointerId: 22, pointerType: 'mouse', isPrimary: true, bubbles: true, cancelable: true,
      button: 0, buttons, ctrlKey, clientY: rect.top + rect.height / 2,
      clientX: rect.left + el.clientLeft + el.clientWidth * ms / 10000,
    }));
    send('pointerdown', start, 1);
    send('pointermove', end, 1);
    send('pointerup', end, 0);
  }, { start, end, ctrlKey });
}

for (const mode of ['Ctrl', 'text timing']) {
  test(`${mode} creation rounds only once to the nearest 25 fps frame`, async ({ page }) => {
    if (mode === 'text timing') {
      await page.locator('#text-timing-manage').click();
      await page.locator('#text-timing-input').fill('Frame preview');
      await page.locator('#text-timing-toggle').click();
    }
    await dragAtTimes(page, 5216, 5618, mode === 'Ctrl');
    expect((await ranges(page))[1]).toEqual([5200, 5600]);
  });
}

test('30 fps creation preserves integer milliseconds between 10 ms grid points', async ({ page }) => {
  await page.evaluate(() => { MaweBoot.DATA.timebase = { unit: 'frames', fps: 30 }; });
  await dragAtTimes(page, 5233, 5667, true);
  expect((await ranges(page))[1]).toEqual([5233, 5667]);
});

test('a horizontal drag creates one frame-aligned cue across a row boundary', async ({ page }, testInfo) => {
  const first = row(page, 0);
  await drag(page, first, 9200, first, 12500, async () => {
    await expect(preview(page, 0)).toHaveClass(/continues-to-next-row/);
    await expect(preview(page, 10000)).toHaveClass(/continues-from-previous-row/);
    await page.locator('#waveform-scroll').screenshot({ path: testInfo.outputPath('across-rows.png') });
  });
  await expect(page.locator('.waveform-create-preview')).toHaveCount(0);
  await expect(page.locator('.waveform-cue-quick-edit textarea')).toHaveValue('');
  const bounds = (await ranges(page))[1];
  expect(bounds[0]).toBeCloseTo(9200, -2);
  expect(bounds[1]).toBeCloseTo(12500, -2);
  expect(bounds.every(value => value % 40 === 0)).toBe(true);
});

test('a backward horizontal drag from the short final row renders on the previous row', async ({ page }) => {
  const tail = row(page, 20000);
  await drag(page, tail, 21500, tail, 19400, async () => {
    await expect(preview(page, 10000)).toHaveClass(/continues-to-next-row/);
    await expect(preview(page, 20000)).toHaveClass(/continues-from-previous-row/);
  });
  const bounds = (await ranges(page)).at(-1);
  expect(bounds[0]).toBeCloseTo(19400, -2);
  expect(bounds[1]).toBeCloseTo(21500, -2);
});

test('vertical motion still uses the start row rather than jumping to another time row', async ({ page }) => {
  await drag(page, row(page, 0), 8200, row(page, 10000), 19000, async () => {
    await expect(preview(page, 0)).toBeVisible();
    await expect(preview(page, 10000)).toHaveCount(0);
  });
  expect((await ranges(page))[1][1]).toBeCloseTo(9000, -2);
});

test('a cross-row range stops at the first occupied cue on the destination time range', async ({ page }) => {
  const first = row(page, 0);
  const occupied = (await ranges(page))[1];
  await drag(page, first, 9500, first, 19000);
  const [, created, existing] = await ranges(page);
  expect(created[0]).toBeCloseTo(9500, -2);
  expect(created[1]).toBe(occupied[0]);
  expect(existing).toEqual(occupied);
});

test('Escape discards the previews and leaves the project unchanged', async ({ page }) => {
  const first = row(page, 0);
  const before = await ranges(page);
  await page.keyboard.down('ControlOrMeta');
  await moveTo(page, first, 9200);
  await page.mouse.down();
  try {
    await moveTo(page, first, 12500);
    await expect(preview(page, 0)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.waveform-create-preview')).toHaveCount(0);
  } finally {
    await page.mouse.up();
    await page.keyboard.up('ControlOrMeta');
  }
  expect(await ranges(page)).toEqual(before);
});

test('a cross-row drag begun on the secondary lane creates no primary cue', async ({ page }) => {
  const before = await ranges(page);
  await page.evaluate(() => {
    MaweBoot.DATA.tracks.push({
      id: 'translation', role: 'secondary', name: 'Translation', enabled: true,
      segments: [{ id: 'secondary-opening', start: 1040, end: 2480, text: 'Translation' }],
    });
    MaweBoot.DATA.bilingual = { display_mode: 'both', active_track_id: 'translation' };
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  const first = row(page, 0);
  const secondary = first.locator('.waveform-cue-block[data-track="extension"]').first();
  await expect(secondary).toBeVisible();
  const box = await secondary.boundingBox();
  await page.keyboard.down('ControlOrMeta');
  await moveTo(page, first, 9200, box.y + box.height / 2);
  await page.mouse.down();
  try {
    await moveTo(page, first, 12500, box.y + box.height / 2);
    await expect(preview(page, 10000)).toHaveAttribute('data-track', 'extension');
  } finally {
    await page.mouse.up();
    await page.keyboard.up('ControlOrMeta');
  }
  expect(await ranges(page)).toEqual(before);
  const [start, end] = await page.evaluate(() => {
    const cue = AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.at(-1);
    return [cue.start, cue.end];
  });
  expect(start).toBeCloseTo(9200, -2);
  expect(end).toBeCloseTo(12500, -2);
});

test('a pointer move with the button already released commits the cross-row range once', async ({ page }) => {
  const first = row(page, 0);
  const before = await ranges(page);
  await page.keyboard.down('ControlOrMeta');
  await moveTo(page, first, 9200);
  await page.mouse.down();
  try {
    await moveTo(page, first, 12500);
    await expect(preview(page, 10000)).toBeVisible();
    await page.evaluate(() => {
      const drag = MaweCoreState.waveformEditor.createCueDrag;
      const { clientX, clientY } = drag.lastEvent;
      window.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY, pointerId: drag.pointerId, buttons: 0 }));
    });
    await expect(page.locator('.waveform-create-preview')).toHaveCount(0);
  } finally {
    await page.mouse.up();
    await page.keyboard.up('ControlOrMeta');
  }
  const after = await ranges(page);
  expect(after).toHaveLength(before.length + 1);
  expect(after[1][1]).toBeCloseTo(12500, -2);
});
