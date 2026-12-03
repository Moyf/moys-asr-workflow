import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createUtilsModule } from '../../web/shared/utils/project-tracks.js';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWav, makeTempDir, startBlankServer, startServer } from './helpers.mjs';

test('browser imports repairable legacy timing through both project entry points', async ({ page }) => {
  const directory = makeTempDir('v2-import-repair');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(directory, 'settings'));
    await disableOnboarding(page);
    await page.goto(server.url);
    await page.waitForFunction(() => Boolean(window.MaweMultiImport && window.MaweLoadingProgress));
    const result = await page.evaluate(async () => {
      const legacy = { segments: [{ start: 0, end: 0, text: 'repair me' }] };
      const file = data => new File([JSON.stringify(data)], 'legacy.mosp', { type: 'application/json' });
      let subtitleEnd = null;
      try { subtitleEnd = (await MaweLoadingProgress.parseSubtitleImportFile(file(legacy)))[0].end; }
      catch (_) { /* Still exercise the separate full-project entry point. */ }
      const opened = await MaweMultiImport.openProjectFile(file(legacy), { suppressMediaPrompt: true });
      const current = JSON.stringify(MaweBoot.DATA);
      const invalid = await MaweMultiImport.openProjectFile(file({ segments: [{ start: 0, end: 0, text: 42 }] }),
        { suppressMediaPrompt: true });
      return { subtitleEnd, opened, end: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]?.end ?? null,
        saveAs: MaweServerSave.requiresMigrationSaveAs, invalid, unchanged: JSON.stringify(MaweBoot.DATA) === current };
    });
    expect(result).toEqual({ subtitleEnd: 100, opened: true, end: 100, saveAs: true, invalid: false, unchanged: true });
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('WebView without a save picker warns in the launch language and keeps migration pending', async ({ page }) => {
  const directory = makeTempDir('v2-webview-migration');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(directory, 'settings'));
    await disableOnboarding(page);
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    await page.goto(new URL('?lang=en&maw-webview=1', server.url).href);
    await page.waitForFunction(() => Boolean(window.MaweProjectSave && window.MaweMultiImport));
    expect(new URL(page.url()).search).toBe('?maw-webview=1');

    expect(await page.evaluate(async () => {
      const legacy = new File([JSON.stringify({ segments: [{ start: 0, end: 100, text: 'legacy' }] })],
        'legacy.mosp', { type: 'application/json' });
      return MaweMultiImport.openProjectFile(legacy, { suppressMediaPrompt: true });
    })).toBe(true);
    await expect(page.locator('#hint-stack .hint-warning').filter({ hasText: 'This WebView cannot safely save' })).toBeVisible();
    expect(await page.evaluate(() => MaweProjectSave.exportProjectToFile())).toBe(false);
    expect(await page.evaluate(() => MaweServerSave.requiresMigrationSaveAs)).toBe(true);
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('WebView saves a bound legacy project to a new sibling without a file picker', async ({ page }) => {
  const directory = makeTempDir('v2-webview-save');
  const projectPath = join(directory, 'original.mosp');
  const target = join(directory, 'new.mosp');
  const mediaPath = join(directory, 'synthetic.wav');
  const legacy = JSON.stringify({ media: 'synthetic.wav', segments: [{start: 0, end: 500, text: 'legacy'}] });
  let server;
  try {
    writeFileSync(projectPath, legacy);
    writeFileSync(target, 'existing');
    generateWav(mediaPath, 1);
    server = await startServer(projectPath, mediaPath, await findFreePort());
    await disableOnboarding(page);
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    await page.goto(new URL('?lang=en&maw-webview=1', server.url).href);
    await expect(page.locator('#hint-stack .hint-warning').filter({ hasText: 'Save As will create it' })).toBeVisible();

    await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'retained edit';
      window.prompt = () => null;
    });
    expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(false);
    await page.evaluate(() => { window.prompt = () => 'new.mosp'; });
    expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('existing');

    await page.evaluate(() => { window.prompt = () => 'saved.mosp'; });
    expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(true);
    const saved = join(directory, 'saved.mosp');
    expect(JSON.parse(readFileSync(saved, 'utf8')).tracks[0].segments[0].text).toBe('retained edit');
    expect(readFileSync(projectPath, 'utf8')).toBe(legacy);
    expect(await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'second edit';
      return MaweProjectSave.saveCurrentProject();
    })).toBe(true);
    expect(JSON.parse(readFileSync(saved, 'utf8')).tracks[0].segments[0].text).toBe('second edit');
    expect(readFileSync(projectPath, 'utf8')).toBe(legacy);
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

for (const schema of ['moy.asr.project.v1', 'moy.asr.project.v1.5', 'moy.asr.project.v2']) {
  test(`${schema} migration requires a new v2 file and preserves the source`, async ({ page }) => {
    const directory = makeTempDir('v2-migration-save');
    const projectPath = join(directory, 'legacy.mosp');
    const mediaPath = join(directory, 'synthetic.wav');
    let server;
    try {
      generateWav(mediaPath, 2);
      const project = { schema, media: 'synthetic.wav', segments: [{ id: 'original', start: 100, end: 900, text: '原字幕' }],
        ...(schema === 'moy.asr.project.v1.5' ? { subtitle_groups: { next_id: 1, color: [], sticker: [] } } : {}) };
      if (schema === 'moy.asr.project.v2') {
        const canonical = createUtilsModule().makeProject(project.segments, { projectFields: { media: project.media } });
        delete project.segments;
        Object.assign(project, canonical);
        for (const field of ['speakers', 'annotation_mode', 'palette_size', 'speaker_shortcuts']) delete project[field];
      }
      const sourceBytes = Buffer.from(JSON.stringify(project, null, 2) + '\n', 'utf8');
      writeFileSync(projectPath, sourceBytes);
      server = await startServer(projectPath, mediaPath, await findFreePort());
      await disableOnboarding(page);
      await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false })));
      await page.goto(server.url);
      await page.waitForFunction(() => Boolean(window.MaweProjectSave && window.MaweMultiImport && window.MaweServerSave));
      expect(await page.evaluate(() => ({ schema: MaweBoot.DATA.schema, needsSaveAs: MaweServerSave.requiresMigrationSaveAs })))
        .toEqual({ schema: 'moy.asr.project.v2', needsSaveAs: true });

      const before = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
      const failed = await page.evaluate(async () => MaweMultiImport.openProjectFile(
        new File([JSON.stringify({ schema: 'moy.asr.project.v99', segments: [] })], 'invalid.mosp', { type: 'application/json' }),
        { suppressMediaPrompt: true },
      ));
      expect(failed).toBe(false);
      expect(await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()))).toEqual(before);
      expect(await page.evaluate(() => MaweServerSave.requiresMigrationSaveAs)).toBe(true);
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      await page.evaluate(() => {
        window.migrationPickerCalls = [];
        window.migrationWrites = [];
        window.migrationPickerMode = 'cancel';
        window.migrationHandle = { name: 'legacy_v2.mosp', getFile: async () => ({ size: window.migrationPickerMode === 'existing' ? 7 : 0 }),
          createWritable: async () => ({ write: async blob => { window.migrationWrites.push(await blob.text()); }, close: async () => {} }) };
        window.showSaveFilePicker = async options => {
          window.migrationPickerCalls.push(options.suggestedName);
          if (window.migrationPickerMode === 'cancel') throw new DOMException('cancelled', 'AbortError');
          return window.migrationHandle;
        };
      });

      expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject({ silent: true }))).toBe(false);
      expect(await page.evaluate(() => ({ calls: migrationPickerCalls.length, writes: migrationWrites.length, pending: MaweServerSave.requiresMigrationSaveAs })))
        .toEqual({ calls: 0, writes: 0, pending: true });
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      await page.evaluate(() => MaweProjectSave.saveCurrentProject());
      expect(await page.evaluate(() => ({ names: migrationPickerCalls, writes: migrationWrites.length, pending: MaweServerSave.requiresMigrationSaveAs })))
        .toEqual({ names: ['legacy_v2.mosp'], writes: 0, pending: true });
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      await page.evaluate(() => { migrationPickerMode = 'existing'; });
      expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(false);
      expect(await page.evaluate(() => ({ names: migrationPickerCalls, writes: migrationWrites.length, pending: MaweServerSave.requiresMigrationSaveAs, handle: MaweServerSave.projectFileHandle })))
        .toEqual({ names: ['legacy_v2.mosp', 'legacy_v2.mosp'], writes: 0, pending: true, handle: null });
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      await page.evaluate(() => { migrationPickerMode = 'new'; });
      await page.evaluate(() => MaweProjectSave.saveCurrentProject());
      const saved = await page.evaluate(() => ({ names: migrationPickerCalls, writes: migrationWrites.map(JSON.parse),
        pending: MaweServerSave.requiresMigrationSaveAs, handle: MaweServerSave.projectFileHandle === migrationHandle }));
      expect(saved.names).toEqual(['legacy_v2.mosp', 'legacy_v2.mosp', 'legacy_v2.mosp']);
      expect(saved.writes).toHaveLength(1);
      expect(saved.writes[0].schema).toBe('moy.asr.project.v2');
      expect(saved.writes[0].tracks.find(track => track.role === 'main').segments[0].text).toBe('原字幕');
      expect(saved.pending).toBe(false);
      expect(saved.handle).toBe(true);
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      await page.evaluate(() => {
        AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '后续编辑';
        MaweState.markProjectDirty();
        return MaweProjectSave.saveCurrentProject();
      });
      const final = await page.evaluate(() => ({ names: migrationPickerCalls, writes: migrationWrites.map(JSON.parse),
        pending: MaweServerSave.requiresMigrationSaveAs, handle: MaweServerSave.projectFileHandle === migrationHandle }));
      expect(final.names).toHaveLength(3);
      expect(final.writes).toHaveLength(2);
      expect(final.writes[1].tracks.find(track => track.role === 'main').segments[0].text).toBe('后续编辑');
      expect(final.pending).toBe(false);
      expect(final.handle).toBe(true);
      expect(readFileSync(projectPath)).toEqual(sourceBytes);
    } finally {
      await server?.stop();
      cleanupTempDir(directory);
    }
  });
}
