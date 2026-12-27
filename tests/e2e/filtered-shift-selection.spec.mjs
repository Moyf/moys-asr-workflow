import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, generateProjectJson, generateWav, makeTempDir, startServer } from './helpers.mjs';

let dir, server;
test.beforeEach(async ({ page }) => {
  dir = makeTempDir('filtered-shift');
  const media = join(dir, 'synthetic.wav');
  const project = join(dir, 'project.json');
  generateWav(media, 60);
  generateProjectJson(project);
  server = await startServer(project, media, await findFreePort());
  await disableOnboarding(page, { skipNewFeatures: true });
  await page.goto(server.url);
  await page.waitForFunction(() => document.querySelectorAll('.cue').length > 0);
  await page.evaluate(() => {
    const hits = new Set([5, 17, 18, 19, 28, 29, 31]);
    const segments = Array.from({ length: 40 }, (_, i) => ({
      id: `cue-${i + 1}`, start: i * 1000, end: i * 1000 + 900,
      text: hits.has(i + 1) ? `match ${i + 1}` : `other ${i + 1}`, items: [],
    }));
    MaweBoot.DATA.segments.splice(0, MaweBoot.DATA.segments.length, ...segments);
    document.getElementById('click-behavior').value = 'select-only';
    document.getElementById('click-behavior').dispatchEvent(new Event('change', { bubbles: true }));
    MaweSettings.EDITOR_SETTINGS.cueListAutoScrollOnClick = false;
    MaweCuePanel.renderAll({ waveform: 'none' });
  });
});
test.afterEach(async () => { await server?.stop(); cleanupTempDir(dir); });

const hits = ['cue-5', 'cue-17', 'cue-18', 'cue-19', 'cue-28', 'cue-29', 'cue-31'];
const selected = page => page.evaluate(() => [...MaweSelection.selectedIdxs].sort((a, b) => a - b)
  .map(i => MaweBoot.DATA.segments[i].id));
const cue = (page, number) => page.locator(`.cue[data-idx="${number - 1}"] .text`);
const filter = (page, text) => page.evaluate(value => {
  MaweDom.searchEl.value = value;
  MaweSearch.applySearch(value);
}, text);

test('Shift selects only search results and batch operations preserve hidden rows', async ({ page }) => {
  await filter(page, 'match');
  await expect(page.locator('#visible-count')).toHaveText('7');
  await page.locator('#cues-container').evaluate(el => { el.style.height = '100px'; });
  await cue(page, 5).click();
  expect(await cue(page, 29).evaluate(el => {
    const list = document.getElementById('cues-container').getBoundingClientRect();
    return el.getBoundingClientRect().top > list.bottom;
  })).toBe(true);
  await cue(page, 31).click({ modifiers: ['Shift'] });
  expect(await selected(page)).toEqual(hits);
  await expect(page.locator('#sel-count')).toHaveText('7');
  await cue(page, 31).click({ button: 'right' });
  await expect(page.locator('#ctxmenu').getByText('合并 7 条字幕', { exact: true })).toBeVisible();
  await expect(page.locator('#ctxmenu').getByText('删除 7 条字幕', { exact: true })).toBeVisible();
  await page.locator('#ctxmenu').getByText('合并 7 条字幕', { exact: true }).click();
  await expect(page.locator('.hint-card').filter({ hasText: '选中的字幕必须连续' })).toBeVisible();
  expect(await page.evaluate(() => MaweBoot.DATA.segments.map(s => s.id))).toEqual(
    Array.from({ length: 40 }, (_, i) => `cue-${i + 1}`),
  );
  await cue(page, 31).click({ button: 'right' });
  await page.locator('#ctxmenu').getByText('删除 7 条字幕', { exact: true }).click();
  expect(await page.evaluate(() => MaweBoot.DATA.segments.map(s => s.id))).toEqual(
    Array.from({ length: 40 }, (_, i) => `cue-${i + 1}`).filter(id => !hits.includes(id)),
  );
});

test('reverse range, changed filter, and unfiltered range', async ({ page }) => {
  await filter(page, 'match');
  await cue(page, 31).click();
  await cue(page, 5).click({ modifiers: ['Shift'] });
  expect(await selected(page)).toEqual(hits);
  await filter(page, 'other');
  await cue(page, 6).click();
  await cue(page, 20).click({ modifiers: ['Shift'] });
  expect(await selected(page)).toEqual(Array.from({ length: 15 }, (_, i) => i + 6)
    .filter(n => ![17, 18, 19].includes(n)).map(n => `cue-${n}`));
  await filter(page, '');
  // 避开同一字幕行的双击识别窗口，模拟两次独立操作。
  await page.waitForTimeout(550);
  await cue(page, 5).click();
  await cue(page, 31).click({ modifiers: ['Shift'] });
  expect(await selected(page)).toEqual(Array.from({ length: 27 }, (_, i) => `cue-${i + 5}`));
});
