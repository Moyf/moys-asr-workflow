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
