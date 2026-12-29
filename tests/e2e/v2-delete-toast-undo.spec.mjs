import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWav, importProject, makeTempDir, startServer } from './helpers.mjs';

let dir, server, path;
const cue = (id, start, end, text, annotations = {}) => ({ id, start, end, text, ...annotations });
const color = { name: 'red', value: '#df5d67', start: 600, end: 2900 };
const first = '风掠过堤岸';

test.beforeEach(async ({ page }) => {
  dir = makeTempDir('v2-delete-undo');
  path = join(dir, 'undo.mosp');
  const media = join(dir, 'fixture.wav');
  generateWav(media, 8);
  const { project } = importProject({
    schema: 'moy.asr.project.v1', media,
    segments: [
      cue('main-a', 600, 1300, first, { color, items: [{ start: 600, end: 1300, text: first }] }),
      cue('main-b', 2100, 2900, '风穿过旧街', { color_ref: { name: 'red', headIdx: 0 } }),
      cue('main-c', 4800, 5500, '镜头停在这里'),
    ],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both', active_track_id: 'secondary',
      tracks: [{ id: 'secondary', name: 'English', segments: [
        cue('secondary-a', 600, 1300, 'First'), cue('secondary-b', 2100, 2900, 'Second'),
      ] }],
      bindings: [{
        id: 'binding', track_id: 'secondary', main_segment_ids: ['main-a'], extension_segment_ids: ['secondary-a'],
      }],
    },
    overlay_track: { enabled: true, segments: [
      cue('overlay-a', 2400, 2700, '叠加甲'), cue('overlay-b', 3500, 4400, '叠加乙'),
    ] },
  });
  writeFileSync(path, JSON.stringify(project), 'utf8');
  server = await startServer(path, media, await findFreePort());
  await disableOnboarding(page);
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({
    autoSaveProject: false, projectBackupEnabled: false, theme: 'dark',
  })));
  await page.goto(server.url);
  await expect(page.locator('.cue[data-idx="0"] .text').first()).toHaveText(first);
});
test.afterEach(async () => { await server?.stop(); cleanupTempDir(dir); });

const recorded = page => page.evaluate(() => MaweState.segmentsFingerprint());
const counts = page => page.evaluate(() => ({
  sizes: ['main', 'secondary', 'overlay'].map(role => MaweBoot.DATA.tracks.find(track => track.role === role).segments.length),
  bindings: MaweBoot.DATA.bindings.length,
}));
const notice = (page, label) => page.locator('.hint-card').filter({ hasText: label });
const button = card => card.locator('.hint-undo');
async function bulkDelete(page) {
  // Select the exact fixture IDs, then use the ordinary list context menu.
  await page.evaluate(() => {
    MaweSelection.selectOnly(0);
    MaweSelection.addManyToSelection([1]);
  });
  const selection = () => page.evaluate(() => MaweState.selection.getSelectedCueRefs()
    .map(({ segment_id }) => segment_id).sort());
  const expected = ['main-a', 'main-b', 'secondary-a'];
  expect(await selection()).toEqual(expected);
  await page.locator('.cue[data-idx="0"] .text').first().click({ button: 'right' });
  expect(await selection()).toEqual(expected);
  const action = page.locator('#ctxmenu').getByText('删除 3 条字幕', { exact: true }).locator('..');
  await expect(action).toHaveCount(1);
  await expect(action).toBeVisible();
  await expect(action).toHaveClass(/\bdanger\b/);
  await expect(action).not.toHaveClass(/\bdisabled\b/);
  await action.click();
}

test('batch delete restores the v2 project, groups, linked subtitle and word items in one Undo', async ({ page }, testInfo) => {
  const saved = await recorded(page);
  await bulkDelete(page);
  const card = notice(page, '已删除 3 条字幕');
  await expect(button(card)).toHaveText('撤销');
  await expect.poll(() => counts(page)).toEqual({ sizes: [1, 1, 2], bindings: 0 });
  await card.hover();
  const gaps = await card.evaluate(node => {
    const boxes = [...node.children].map(child => child.getBoundingClientRect());
    return [boxes[1].left - boxes[0].right, boxes[2].left - boxes[1].right];
  });
  expect(gaps.every(gap => gap >= 8)).toBe(true);
  await card.screenshot({ path: testInfo.outputPath('batch-delete-undo.png'), animations: 'disabled' });
  const old = await button(card).elementHandle();
  await button(card).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => recorded(page)).toBe(saved);
  await expect.poll(() => counts(page)).toEqual({ sizes: [3, 2, 2], bindings: 1 });
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(() => counts(page)).toEqual({ sizes: [1, 1, 2], bindings: 0 });
  await old.evaluate(node => node.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await expect.poll(() => counts(page)).toEqual({ sizes: [1, 1, 2], bindings: 0 });
  await page.keyboard.press('Control+z');
  await expect.poll(() => recorded(page)).toBe(saved);
  expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(true);
  expect(JSON.parse(readFileSync(path, 'utf8')).bindings).toHaveLength(1);
});

test('newer history expires the original deletion notice permanently', async ({ page }) => {
  await bulkDelete(page);
  const card = notice(page, '已删除 3 条字幕');
  await expect(button(card)).toBeEnabled();
  await card.hover();
  const old = await button(card).elementHandle();
  await page.evaluate(() => MaweCommands.run('next operation', () => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '新的正文';
  }));
  await expect(button(card)).toBeDisabled();
  await page.keyboard.press('Control+z');
  await old.evaluate(node => node.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await expect.poll(() => counts(page)).toEqual({ sizes: [1, 1, 2], bindings: 0 });
});

test('a concurrent save safely prevents the old Toast from undoing and does not change saved data', async ({ page }) => {
  let allowSave, saveStarted;
  const hold = new Promise(resolve => { allowSave = resolve; });
  const started = new Promise(resolve => { saveStarted = resolve; });
  await page.route('**/api/project', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    saveStarted();
    await hold;
    await route.continue();
  });
  try {
    await bulkDelete(page);
    const card = notice(page, '已删除 3 条字幕');
    await expect(button(card)).toBeEnabled();
    await page.evaluate(() => { window.pendingUndoFixtureSave = MaweProjectSave.saveCurrentProject(); });
    await started;
    await button(card).click();
    await expect(button(card)).toBeDisabled();
    await expect.poll(() => counts(page)).toEqual({ sizes: [1, 1, 2], bindings: 0 });
    allowSave();
    expect(await page.evaluate(() => window.pendingUndoFixtureSave)).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8')).bindings).toHaveLength(0);
  } finally { allowSave(); }
});

for (const [kind, suffix, sizes, bindings] of [
  ['extension', '副字幕', [3, 0, 2], 0],
  ['overlay', '叠加字幕', [3, 2, 0], 1],
]) {
  test(`direct ${kind} deletion is independently reversible`, async ({ page }) => {
    const original = await recorded(page);
    await page.evaluate(track => MaweState.selection.replace(track, [0, 1]), kind);
    await page.keyboard.press('Delete');
    const action = button(notice(page, `已删除 2 条${suffix}`));
    await expect(action).toBeEnabled();
    await expect.poll(() => counts(page)).toEqual({ sizes, bindings });
    await action.click();
    await expect.poll(() => recorded(page)).toBe(original);
    await expect.poll(() => counts(page)).toEqual({ sizes: [3, 2, 2], bindings: 1 });
  });
}

test('single deletion does not add a batch Undo control', async ({ page }) => {
  await page.evaluate(() => MaweState.selection.replace('main', [2]));
  await page.keyboard.press('Delete');
  const card = notice(page, '已删除 1 条字幕');
  await expect(card).toBeVisible();
  await expect(button(card)).toHaveCount(0);
  await expect.poll(() => counts(page)).toEqual({ sizes: [2, 2, 2], bindings: 1 });
});
