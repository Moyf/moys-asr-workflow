import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, generateProjectJson, generateWav,
  getMainTrack, makeTempDir, startServer } from './helpers.mjs';

let directory, projectPath, server, other;
const edit = (page, text) => page.evaluate(value => MaweCommands.run('edit', () => {
  const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
  segment.text = value;
  segment.items = [];
  segment._dirty = true;
}), text);
const save = (page, silent = false) => page.evaluate(silent => MaweProjectSave.saveCurrentProject({ silent }), silent);
const dirty = page => page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges());
const revision = page => page.evaluate(() => MaweBoot.SERVER_CONFIG.contentRevision);
const persisted = () => getMainTrack(JSON.parse(readFileSync(projectPath, 'utf8'))).segments[0].text;

async function open(page, url) {
  await disableOnboarding(page);
  await page.addInitScript(() => {
    localStorage.setItem('mawe.language', 'en');
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false, projectBackupEnabled: false }));
  });
  await page.goto(url);
  await page.waitForFunction(() => window.MaweProjectSave && window.MaweState);
}

test.beforeEach(async ({ page }) => {
  directory = makeTempDir('editor-save-integrity');
  projectPath = join(directory, 'demo.mosp');
  generateProjectJson(projectPath);
  const synthetic = JSON.parse(readFileSync(projectPath, 'utf8'));
  delete synthetic.media;
  delete synthetic.waveform;
  writeFileSync(projectPath, JSON.stringify(synthetic));
  server = await startServer(projectPath, null, await findFreePort());
  await open(page, server.url);
});

test.afterEach(async () => {
  await other?.stop();
  other = null;
  await server?.stop();
  cleanupTempDir(directory);
});

for (const independent of [false, true]) {
  test(independent ? 'two Editor processes sharing a file' : 'two tabs sharing a binding', async ({ page, context }) => {
    const stale = await context.newPage();
    if (independent) {
      other = await startServer(projectPath, null, await findFreePort(),
        { env: { MAW_APP_DATA_ROOT: join(directory, 'other-settings') } });
    }
    await open(stale, (other || server).url);
    const old = await revision(stale);
    await edit(stale, 'my unsaved changes');
    await edit(page, 'published by A');
    expect(await save(page)).toBe(true);
    expect(await dirty(page)).toBe(false);
    expect(await revision(page)).not.toBe(old);
    expect(persisted()).toBe('published by A');
    let writes = 0;
    stale.on('request', req => { if (new URL(req.url()).pathname === '/api/project') writes++; });
    expect(await save(stale, true)).toBe(false);
    const card = stale.locator('.hint-save-conflict');
    await expect(card).toContainText('Save a copy');
    expect(await revision(stale)).toBe(old);
    expect(await dirty(stale)).toBe(true);
    expect(await save(stale, true)).toBe(false);
    expect(await save(stale)).toBe(false);
    expect(writes).toBe(1);
    expect(persisted()).toBe('published by A');
    const action = card.locator('.hint-project-action');
    expect(await action.evaluate(button => button.getBoundingClientRect().top
      - button.previousElementSibling.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
    await card.screenshot({ path: test.info().outputPath('save-conflict.png') });
    await stale.evaluate(() => {
      window.showSaveFilePicker = async () => { throw new DOMException('cancelled', 'AbortError'); };
    });
    await action.click();
    expect(await dirty(stale)).toBe(true);
    await expect(card).toBeVisible();
    await stale.evaluate(() => {
      window.copy = new Blob([]);
      window.showSaveFilePicker = async options => ({
        name: options.suggestedName, getFile: async () => window.copy,
        async createWritable() {
          let bytes;
          return { write: async blob => { bytes = blob; }, close: async () => { window.copy = bytes; } };
        },
      });
    });
    await action.click();
    await expect(card).toHaveCount(0);
    expect(await dirty(stale)).toBe(false);
    expect(await stale.evaluate(async () => AsrEditorUtils.getMainTrack(JSON.parse(await window.copy.text())).segments[0].text))
      .toBe('my unsaved changes');
    await edit(stale, 'next edit');
    expect(await save(stale, true)).toBe(true);
    expect(writes).toBe(1);
    expect(persisted()).toBe('published by A');
    await stale.evaluate(() => { window.copy = new Blob(['externally edited']); });
    await edit(stale, 'draft');
    expect(await save(stale)).toBe(false);
    await expect(card).toBeVisible();
    expect(await stale.evaluate(() => window.copy.text())).toBe('externally edited');
    expect(await dirty(stale)).toBe(true);
    await edit(page, 'published by A again');
    expect(await save(page, true)).toBe(true);
    expect(persisted()).toBe('published by A again');
  });
}

for (const loseReceipt of [false, true]) {
  test('media replacement advances the saving tab only, lost receipt: ' + loseReceipt, async ({ page, context }) => {
    const path = join(directory, 'bound.mosp');
    const media = join(directory, 'clip.wav');
    const next = join(directory, 'replacement.wav');
    generateWav(media, 3);
    generateWav(next, 4);
    const project = JSON.parse(readFileSync(projectPath, 'utf8'));
    project.media = 'clip.wav';
    writeFileSync(path, JSON.stringify(project));
    other = await startServer(path, media, await findFreePort());
    const stale = await context.newPage();
    await open(stale, other.url);
    await open(page, other.url);
    const binding = tab => tab.evaluate(() => MaweBoot.SERVER_CONFIG.bindingGeneration);
    const previous = await binding(page);
    let writes = 0;
    await page.route('**/api/project', async route => {
      writes++;
      if (loseReceipt && writes === 1) {
        expect((await route.fetch()).status()).toBe(200);
        await route.abort('failed');
      } else await route.continue();
    });
    await page.locator('#load-media-file').setInputFiles(next);
    await expect.poll(() => page.evaluate(() => MaweBoot.DATA.media)).toBe('replacement.wav');
    // Replacing media saves the new reference immediately, before manual edits.
    await expect.poll(() => binding(page)).toBe(previous + 1);
    expect(writes).toBe(1);
    expect(JSON.parse(readFileSync(path, 'utf8')).media).toBe('replacement.wav');
    await edit(page, 'changed source');
    expect(await save(page)).toBe(true);
    expect(await binding(page)).toBe(previous + 1);
    expect(await binding(stale)).toBe(previous);
    expect(await page.evaluate(() => MaweBoot.SERVER_CONFIG.canBurnVideoExport)).toBe(false);
    await edit(page, 'saved again');
    expect(await save(page)).toBe(true);
    expect(writes).toBe(3);
    await edit(stale, 'stale tab');
    expect(await save(stale, true)).toBe(false);
    expect(getMainTrack(JSON.parse(readFileSync(path, 'utf8'))).segments[0].text).toBe('saved again');
    await stale.close();
  });
}

test('a stale WebView tab may export a copy but never overwrites a newer server binding', async ({ page, context }) => {
  const stale = await context.newPage();
  await open(stale, new URL('?maw-webview=1', server.url).href);
  await edit(stale, 'keep my changes');
  await edit(page, 'newer on disk');
  expect(await save(page)).toBe(true);
  expect(await save(stale)).toBe(false);
  const download = stale.waitForEvent('download');
  stale.once('dialog', dialog => dialog.accept());
  await stale.locator('.hint-save-conflict .hint-project-action').click();
  await stale.locator('#project-filename').fill('from-stale.mosp');
  await stale.locator('#project-filename').press('Enter');
  const path = await (await download).path();
  expect(getMainTrack(JSON.parse(readFileSync(path, 'utf8'))).segments[0].text).toBe('keep my changes');
  expect(await dirty(stale)).toBe(true);
  expect(await save(stale, true)).toBe(false);
  expect(persisted()).toBe('newer on disk');
  await stale.close();
});

test('lost acknowledgement for a desktop sibling write binds just that file and never replays', async ({ page }) => {
  await open(page, new URL('?maw-webview=1', server.url).href);
  let writes = 0, reads = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/api/project/save-status') reads++; });
  const original = readFileSync(projectPath);
  const sibling = join(directory, 'copy.mosp');
  await page.route('**/api/project', async route => {
    writes++;
    const result = await route.fetch();
    expect(result.status()).toBe(200);
    await route.abort('failed');
  });
  await edit(page, 'first copy');
  expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile({
    promptForFilename: () => 'copy.mosp',
  }))).toBe(true);
  expect([writes, reads]).toEqual([1, 1]);
  expect(await dirty(page)).toBe(false);
  expect(getMainTrack(JSON.parse(readFileSync(sibling, 'utf8'))).segments[0].text).toBe('first copy');
  await page.unroute('**/api/project');
  await edit(page, 'edited copy');
  expect(await save(page)).toBe(true);
  expect(getMainTrack(JSON.parse(readFileSync(sibling, 'utf8'))).segments[0].text).toBe('edited copy');
  expect(readFileSync(projectPath)).toEqual(original);
});

test('lost HTTP acknowledgement checks the matching receipt without replay', async ({ page }) => {
  let writes = 0, reads = 0;
  page.on('request', req => { if (new URL(req.url()).pathname === '/api/project/save-status') reads++; });
  await page.route('**/api/project', async route => {
    writes++;
    const result = await route.fetch();
    expect(result.status()).toBe(200);
    await route.abort('failed');
  });
  await edit(page, 'one commit');
  const before = await revision(page);
  expect(await save(page, true)).toBe(true);
  expect(writes).toBe(1);
  expect(reads).toBe(1);
  expect(await revision(page)).not.toBe(before);
  expect(await dirty(page)).toBe(false);
  expect(persisted()).toBe('one commit');
  await page.unroute('**/api/project');
  await edit(page, 'followup');
  expect(await save(page)).toBe(true);
  expect(persisted()).toBe('followup');
});

test('lost acknowledgement after an external edit stays uncertain and dirty', async ({ page }) => {
  let writes = 0;
  const before = await revision(page);
  await page.route('**/api/project', async route => {
    writes++;
    expect((await route.fetch()).status()).toBe(200);
    writeFileSync(projectPath, 'another writer');
    await route.abort('failed');
  });
  await edit(page, 'unconfirmed');
  expect(await save(page, true)).toBe(false);
  await expect(page.locator('.hint-save-conflict')).toContainText('Could not confirm');
  expect(await dirty(page)).toBe(true);
  expect(await save(page, true)).toBe(false);
  expect(writes).toBe(1);
  expect(await revision(page)).toBe(before);
  expect(readFileSync(projectPath, 'utf8')).toBe('another writer');
});

test('lost backup is a warning, not a failed main save or dirty checkpoint', async ({ page }) => {
  // Make the real directory creation fail, without touching machine permissions.
  writeFileSync(join(directory, '_maw'), 'file obstructs the backup directory');
  await page.evaluate(() => MaweSettings.updateEditorSettings({ projectBackupEnabled: true, projectBackupLimit: 2 }));
  await edit(page, 'committed, no version backup');
  const before = await revision(page);
  const response = page.waitForResponse(r => new URL(r.url()).pathname === '/api/project');
  expect(await save(page)).toBe(true);
  expect(await (await response).json()).toMatchObject({ committed: true, warnings: ['backup_failed'], backup: null });
  await expect(page.locator('.hint-warning')).toContainText('Project saved, but the version backup did not finish.');
  expect(await dirty(page)).toBe(false);
  expect(await revision(page)).not.toBe(before);
  expect(persisted()).toBe('committed, no version backup');
  await edit(page, 'next save');
  expect(await save(page, true)).toBe(true);
  expect(persisted()).toBe('next save');
});

test('Export project keeps the picker and refuses an existing file without falling back to download', async ({ page }) => {
  let downloads = 0;
  page.on('download', () => downloads++);
  await edit(page, 'copy only');
  const before = await revision(page);
  const result = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('copy.mosp', { create: true });
    let picks = 0;
    window.showSaveFilePicker = async () => { picks++; return handle; };
    const first = await MaweProjectSave.exportProjectToFile();
    const bytes = await (await handle.getFile()).text();
    const writer = await handle.createWritable();
    await writer.write('unrelated');
    await writer.close();
    const next = await MaweProjectSave.exportProjectToFile();
    return { first, next, picks, bytes, kept: await (await handle.getFile()).text() };
  });
  expect(result).toMatchObject({ first: true, next: false, picks: 2, kept: 'unrelated' });
  expect(getMainTrack(JSON.parse(result.bytes)).segments[0].text).toBe('copy only');
  await expect(page.locator('.hint-warning')).toContainText('Choose a new filename');
  expect(await dirty(page)).toBe(true);
  expect(await revision(page)).toBe(before);
  expect(downloads).toBe(0);
});

test('Chromium file handle autosaves guard a real OPFS file, not just the picker', async ({ page }) => {
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    window.target = await root.getFileHandle('isolated.mosp', { create: true });
    window.showSaveFilePicker = async () => window.target;
  });
  await edit(page, 'new browser project');
  expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile())).toBe(true);
  await edit(page, 'autosaved');
  expect(await save(page, true)).toBe(true);
  const text = await page.evaluate(async () => (await window.target.getFile()).text());
  expect(getMainTrack(JSON.parse(text)).segments[0].text).toBe('autosaved');
  await page.evaluate(async () => {
    const writer = await window.target.createWritable();
    await writer.write('external write');
    await writer.close();
  });
  await edit(page, 'unsaved');
  expect(await save(page)).toBe(false);
  expect(await dirty(page)).toBe(true);
  await expect(page.locator('.hint-save-conflict')).toBeVisible();
  expect(await page.evaluate(async () => (await window.target.getFile()).text())).toBe('external write');
});
