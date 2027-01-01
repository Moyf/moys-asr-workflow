import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer, startServer } from './helpers.mjs';

const project = JSON.parse(readFileSync(new URL('../fixtures/project-tracks/legacy-three-tracks.expected.json', import.meta.url), 'utf8'));
let directory, server;
test.beforeAll(async () => {
  directory = makeTempDir('v2-bound-list');
  server = await startBlankServer(await findFreePort(), directory);
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(directory); });

test('dual-list binding markers follow re-render, unbind, rebind and track swap', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweMultiImport));
  await page.evaluate(input => {
    MaweSettings.updateEditorSettings({ autoSaveProject: false });
    MaweProjectLoad.applyCanonicalProject({ ...input, media: '' }, 'bound-list-v2.mosp');
  }, project);
  const column = () => page.locator('.multi-cue-column.extension').filter({ hasText: 'A' });
  await expect(column()).toHaveCount(1);
  await expect(column()).not.toHaveClass(/unbound/);

  await page.evaluate(() => {
    window.__savedBinding = structuredClone(MaweBoot.DATA.bindings[0]);
    MaweBoot.DATA.bindings = [];
    MaweCuePanel.renderAll({ waveform: 'none' });
  });
  await expect(column()).toHaveClass(/unbound/);

  await page.evaluate(() => {
    MaweBoot.DATA.bindings.push(window.__savedBinding);
    MaweCuePanel.renderAll({ waveform: 'none' });
  });
  await expect(column()).not.toHaveClass(/unbound/);

  await page.evaluate(() => MaweMultiImport.swapMainAndExtensionSubtitles());
  const swappedColumn = page.locator('.multi-cue-column.extension').filter({ hasText: '甲' });
  await expect(swappedColumn).toHaveCount(1);
  await expect(swappedColumn).not.toHaveClass(/unbound/);
  await page.evaluate(() => MaweHistory.performUndo());
  await expect(column()).not.toHaveClass(/unbound/);
});

function bilingualProject(count) {
  const sample = structuredClone(project);
  const main = sample.tracks.find(track => track.role === 'main');
  const translation = sample.tracks.find(track => track.role === 'secondary');
  sample.tracks = [main, translation];
  for (const track of sample.tracks) {
    track.segments = Array.from({ length: count }, (_, index) => ({
      id: track.id + index, start: index * 1000, end: index * 1000 + 800,
      text: track.id + ' line ' + index,
    }));
  }
  sample.bindings = main.segments.map((segment, index) => ({
    id: 'b' + index, source: { track_id: main.id, segment_id: segment.id },
    target: { track_id: translation.id, segment_id: translation.segments[index].id },
    start_offset_ms: 0, end_offset_ms: 0,
  }));
  sample.media = '';
  return sample;
}

for (const count of [64, 65]) {
  test(`panel edits highlight secondary columns across ${count} bilingual rows until reload`, async ({ page }) => {
    const file = join(directory, `bound-${count}.mosp`);
    const sample = bilingualProject(count);
    writeFileSync(file, JSON.stringify(sample));
    const bound = await startServer(file, null, await findFreePort());
    try {
      await disableOnboarding(page);
      await page.goto(bound.url);
      const list = page.locator('#cues-container');
      const columns = list.locator('.multi-dual-cue > .extension[data-ext-idx]');
      await expect(columns).toHaveCount(count);
      await expect(list.locator('.cue-list-batch')).toHaveCount(count === 64 ? 0 : 2);
      await page.evaluate(() => MaweSettings.updateEditorSettings({ autoSaveProject: false }));
      const edited = list.locator('.multi-dual-cue[data-main-idx="20"] .main .text');
      await edited.click();
      const panel = page.locator('#cue-panel-text');
      await panel.fill('Edited main');
      await panel.press('Tab');
      await expect(edited).toHaveText('Edited main');
      await expect(list.locator('.extension[data-ext-idx].dirty')).toHaveCount(count);
      await expect(columns.first()).toHaveClass(/\bdirty\b/);
      await expect(columns.last()).toHaveClass(/\bdirty\b/);
      const filename = page.locator('#json-name');
      await expect(filename).toHaveClass(/\bdirty\b/);
      await page.keyboard.press('Control+s');
      await expect(filename).not.toHaveClass(/\bdirty\b/);
      // Saving clears the unsaved indicator, not this session's edit highlights.
      await expect(list.locator('.extension[data-ext-idx].dirty')).toHaveCount(count);
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      expect(saved.tracks.find(t => t.role === 'main').segments[20].text).toBe('Edited main');
      expect(saved.tracks.find(t => t.role === 'secondary').segments.map(s => s.text))
        .toEqual(sample.tracks[1].segments.map(s => s.text));
      expect(JSON.stringify(saved)).not.toContain('"_dirty"');
      await page.reload();
      await expect(edited).toHaveText('Edited main');
      await expect(columns).toHaveCount(count);
      await expect(list.locator('.extension[data-ext-idx].dirty')).toHaveCount(0);
    } finally {
      await bound.stop();
    }
  });
}

test('long single-column lists keep selection, scroll and chronological overlay order across batches', async ({ page }, info) => {
  const sample = bilingualProject(200);
  sample.tracks = [sample.tracks[0], { id: 'overlay', role: 'overlay', enabled: true, name: '叠加字幕',
    segments: [{ id: 'o1', text: 'Overlay', start: 149900, end: 149980, items: [] }] }];
  sample.bindings = [];
  sample.bilingual = { display_mode: 'main' };
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(input => {
    MaweSettings.updateEditorSettings({ autoSaveProject: false });
    MaweProjectLoad.applyCanonicalProject(input, 'long-main.mosp');
  }, sample);
  const list = page.locator('#cues-container');
  const cues = list.locator('.cue');
  const batches = list.locator('.cue-list-batch');
  await expect(cues).toHaveCount(201);
  const sizes = () => batches.evaluateAll(groups => groups.map(group => group.childElementCount));
  expect(await sizes()).toEqual([64, 64, 64, 9]);
  const moveOverlay = start => page.evaluate(start => {
    const overlay = MaweBoot.DATA.tracks.find(t => t.role === 'overlay').segments[0];
    Object.assign(overlay, { start, end: start + 80 });
    MaweCuePanel.patchCueRows({ overlayIndices: [0] });
  }, start);
  await moveOverlay(900);
  await expect(cues.nth(1)).toHaveText(/Overlay/);
  expect(await sizes()).toEqual([64, 64, 64, 9]);
  await moveOverlay(149900);
  await expect(cues.nth(150)).toHaveText(/Overlay/);
  expect(await sizes()).toEqual([64, 64, 64, 9]);
  const search = page.locator('#search');
  await search.fill('main line 152');
  await expect(list.locator('.cue.hidden')).toHaveCount(200);
  await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThan(5);
  await search.fill('');
  await expect(list.locator('.cue.hidden')).toHaveCount(0);
  const text = i => list.locator(`.cue[data-idx="${i}"] .text`);
  await text(12).click();
  await text(152).click({ modifiers: ['Shift'] });
  await expect(list.locator('.cue[data-idx].selected')).toHaveCount(141);
  await text(152).click();
  await expect(page.locator('#cue-panel-text')).toHaveValue('main line 152');
  await text(152).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  const top = () => text(152).evaluate(el => el.getBoundingClientRect().top);
  const initial = await top();
  await page.keyboard.press('Control+k');
  await expect(page.locator('#command-palette-query')).toBeFocused();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    MaweSpeakerLabels.setAnnotationMode('speaker');
    MaweSpeakerLabels.assignShortcut([{ track_id: 'main', segment_id: 'main152' }], 1);
  });
  await expect(list.locator('.cue[data-idx="152"] .cue-speaker-badge')).toBeVisible();
  expect(Math.abs(await top() - initial)).toBeLessThan(4);
  await list.screenshot({ path: info.outputPath('long-single-column.png') });
});

test('large bilingual lists keep filtered rows, range selection and edits across batches', async ({ page }) => {
  const sample = bilingualProject(200);
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweMultiImport));
  await page.evaluate(input => {
    MaweSettings.updateEditorSettings({ autoSaveProject: false });
    MaweProjectLoad.applyCanonicalProject(input, 'long-bilingual.mosp');
  }, sample);

  const list = page.locator('#cues-container');
  const mainRows = list.locator('.cue[data-idx]');
  await expect(mainRows).toHaveCount(200);
  await expect(list.locator('.cue-list-batch').nth(1)).toBeAttached();
  const search = page.locator('#search');
  await search.fill('main line 150');
  await expect(list.locator('.cue.hidden')).toHaveCount(199);
  await expect(mainRows.filter({ visible: true })).toHaveCount(1);
  await expect.poll(() => list.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThan(5);
  await search.fill('');
  const mainText = index => mainRows.nth(index).locator('.main .text');
  await search.fill('main line 1');
  await expect(mainRows.nth(20)).toHaveClass(/hidden/);
  await mainText(13).click();
  await mainText(153).click({ modifiers: ['Shift'] });
  await expect(list.locator('.cue[data-idx].selected')).toHaveCount(61);
  await expect(mainRows.nth(20)).not.toHaveClass(/selected/);
  await search.fill('');
  await mainText(12).click();
  await mainText(152).click({ modifiers: ['Shift'] });
  await expect(list.locator('.cue[data-idx].selected')).toHaveCount(141);
  await mainText(152).click();
  const panel = page.locator('#cue-panel-text');
  await expect(panel).toHaveValue('main line 152');
  await panel.fill('Edited in a later batch');
  await panel.press('Tab');
  await expect(mainText(152)).toHaveText('Edited in a later batch');
  await expect(mainRows.nth(152).locator('.extension .text')).toHaveText('translation-en line 152');
  const extension = index => mainRows.nth(index).locator('.extension .text');
  await extension(185).click({ button: 'right' });
  await expect(page.locator('#ctxmenu')).toHaveClass(/show/);
  await page.keyboard.press('Escape');
  const edit = extension(90);
  await edit.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await edit.dblclick();
  await expect(edit).toHaveAttribute('contenteditable', 'plaintext-only');
  await edit.fill('Edited translation');
  await mainRows.nth(90).locator('.extension .multi-cue-column-header').click();
  await expect(extension(90)).toHaveText('Edited translation');
  await expect(mainText(90)).toHaveText('main line 90');
});

test('secondary panel input starts a new edit after saving without losing focus', async ({ page }) => {
  const file = join(directory, 'secondary-typing.mosp');
  const sample = { ...project, media: '' };
  const secondary = sample.tracks.find(t => t.role === 'secondary').segments[0];
  writeFileSync(file, JSON.stringify(sample));
  const bound = await startServer(file, null, await findFreePort());
  try {
    await disableOnboarding(page);
    await page.goto(bound.url);
    const text = page.locator('.multi-cue-column.extension .text').first();
    await expect(text).toBeVisible();
    await page.evaluate(() => MaweSettings.updateEditorSettings({ autoSaveProject: false, cueEditorCancelOnEscape: true }));
    await text.click();
    const panel = page.locator('#cue-panel-text');
    const filename = page.locator('#json-name');
    await expect(panel).toHaveValue(secondary.text);
    await panel.fill('translation');
    await panel.pressSequentially(' one');
    await expect(filename).toHaveClass(/\bdirty\b/);
    await panel.press('Control+s');
    await expect(filename).not.toHaveClass(/\bdirty\b/);
    await expect(panel).toBeFocused();
    await panel.pressSequentially(' more');
    await expect(filename).toHaveClass(/\bdirty\b/);
    await expect(text).toHaveText('translation one more');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    expect(saved.tracks.find(t => t.role === 'secondary').segments[0].text).toBe('translation one');
    expect(saved.tracks.find(t => t.role === 'main').segments.map(s => s.text))
      .toEqual(sample.tracks.find(t => t.role === 'main').segments.map(s => s.text));
    await panel.press('Escape');
    await expect(text).toHaveText('translation one');
    await expect(filename).not.toHaveClass(/\bdirty\b/);
  } finally {
    await bound.stop();
  }
});
