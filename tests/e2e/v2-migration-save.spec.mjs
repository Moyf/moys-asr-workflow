import { expect, test } from '@playwright/test';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createUtilsModule } from '../../web/shared/utils/project-tracks.js';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWav, makeTempDir, startBlankServer, startServer } from './helpers.mjs';

test('browser prepares a canonical file once and keeps its attachment snapshot detached', async ({ page }) => {
  const directory = makeTempDir('v2-import-once');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(directory, 'settings'));
    await disableOnboarding(page);
    await page.goto(server.url);
    await page.waitForFunction(() => Boolean(window.MaweMultiImport));
    const attachments = [];
    await page.route('**/api/project/attach', async route => {
      attachments.push(route.request().postDataJSON().project);
      await route.fulfill({ json: { ok: false } });
    });
    const result = await page.evaluate(async () => {
      const raw = AsrEditorUtils.makeProject([{ start: 0, end: 100, text: 'original' }],
        { projectFields: { media: 'original.wav' } });
      const file = new File([JSON.stringify(raw)], 'current.mosp');
      const originalData = MaweBoot.DATA;
      const boundary = window.MaweProjectValidation;
      let prepared, preparations = 0, reimports = 0;
      window.MaweProjectValidation = { ...boundary, prepareProject(input) {
        preparations++;
        prepared = boundary.prepareProject(input);
        return prepared;
      } };
      // Validation already holds the original import function from startup.
      // Count only additional imports of its prepared result.
      for (const key of ['importProject', 'migrateProjectTracks']) {
        const original = AsrEditorUtils[key];
        AsrEditorUtils[key] = input => { if (prepared) reimports++; return original(input); };
      }
      const opened = await MaweMultiImport.openProjectFile(file, { suppressMediaPrompt: true });
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'edited';
      return { opened, preparations, reimports, identity: originalData === MaweBoot.DATA,
        snapshot: prepared.project,
        saveAs: MaweServerSave.requiresMigrationSaveAs };
    });
    expect(result).toMatchObject({ opened: true, preparations: 1, reimports: 0, identity: true, saveAs: false });
    expect(result.snapshot.tracks[0].segments[0].text).toBe('original');
    expect(attachments).toEqual([result.snapshot]);
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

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

test('unbound edits recover across real server ports as an isolated copy', async ({ page, context }, testInfo) => {
  const directory = makeTempDir('v2-webview-migration');
  const settings = join(directory, 'settings');
  const fixture = join(directory, 'canonical.mosp');
  const source = JSON.stringify(createUtilsModule().makeProject([{ start: 0, end: 100, text: 'original' }]));
  writeFileSync(fixture, source);
  let server, receiver;
  try {
    server = await startBlankServer(await findFreePort(), settings, { production: true });
    await disableOnboarding(page);
    await page.addInitScript(() => { window.showSaveFilePicker = () => { throw Error('Must not use a file handle'); }; });
    await page.goto(new URL('?lang=en&maw-webview=1', server.url).href);
    await expect(page.locator('#recovery-draft-policy')).toContainText('plain text');
    await page.locator('#open-project-file').setInputFiles(fixture);
    const cue = page.locator('.cue[data-idx="0"]');
    await cue.click();
    await page.locator('#cue-panel-text').fill('edited before recovery');
    await page.locator('#cue-panel-text').press('Tab');
    await expect(page.locator('#recovery-draft-status')).toHaveText('Draft saved');

    receiver = await startBlankServer(await findFreePort(), settings, { production: true });
    const other = await context.newPage();
    await disableOnboarding(other);
    await other.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async () => { throw new DOMException('Denied', 'NotAllowedError'); } },
      });
    });
    await other.addInitScript(() => { window.showSaveFilePicker = undefined; });
    await other.goto(new URL('?lang=en', receiver.url).href);
    await other.getByRole('button', { name: 'Recovery drafts' }).click();
    await expect(other.locator('#recovery-drafts-policy')).toContainText('editor-recovery');
    await expect(other.locator('#recovery-drafts-policy')).toContainText('until you delete them');
    const recover = other.getByRole('button', { name: 'Recover copy' });
    await expect(recover).toHaveCount(1);
    const gap = await other.locator('#recovery-drafts-list li').evaluate(row => {
      const [name, button] = row.children;
      return button.getBoundingClientRect().left - name.getBoundingClientRect().right;
    });
    expect(gap).toBeGreaterThanOrEqual(8);
    await other.screenshot({ path: testInfo.outputPath('recovery-drafts.png') });
    other.once('dialog', dialog => dialog.dismiss());
    await recover.click();
    await expect(other.locator('.cue[data-idx="0"]')).toHaveCount(0);
    other.once('dialog', dialog => dialog.accept());
    await recover.click();
    await expect(other.locator('.cue[data-idx="0"]')).toContainText('edited before recovery');
    await expect(other.locator('#recovery-draft-status')).toContainText('Draft restored');
    await expect(cue).toContainText('edited before recovery');
    await other.locator('#json-name').click();
    await expect(other.locator('#hint-stack')).toContainText('Could not copy. Check clipboard permission.');

    const download = other.waitForEvent('download');
    await other.locator('#download-json').click();
    const file = await download;
    expect(file.suggestedFilename()).toBe('canonical_copy.mosp');
    const exported = JSON.parse(readFileSync(await file.path(), 'utf8'));
    expect(exported.tracks[0].segments[0].text).toBe('edited before recovery');
    expect(readFileSync(fixture, 'utf8')).toBe(source);

    await other.getByRole('button', { name: 'Recovery drafts' }).click();
    other.once('dialog', dialog => dialog.accept());
    await other.getByRole('button', { name: 'Delete' }).click();
    await expect(other.locator('#recovery-drafts-feedback')).toContainText('No recovery drafts');
    await cue.click();
    await page.locator('#cue-panel-text').fill('late edit');
    await page.locator('#cue-panel-text').press('Tab');
    await expect(page.locator('#recovery-draft-status')).toContainText('The draft was deleted');
    // A missing draft must not block subsequent explicit snapshots or resurrect
    // the deleted identity. Deleting our own current snapshot also clears its status.
    const capture = async () => {
      const saved = page.waitForResponse(res => res.url().endsWith('/api/project/recovery')
        && res.request().postDataJSON().action === 'save');
      await page.keyboard.press('ControlOrMeta+s');
      const response = await saved;
      expect(response.request().postDataJSON().draft_id).toBeNull();
      expect(response.ok()).toBe(true);
      return (await response.json()).id;
    };
    const afterDeletion = await capture();
    await page.getByRole('button', { name: 'Recovery drafts' }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Delete' }).click();
    await expect(page.locator('#recovery-drafts-feedback')).toContainText('No recovery drafts');
    await expect(page.locator('#recovery-draft-status')).toBeEmpty();
    await page.locator('#recovery-drafts-close').click();
    expect(await capture()).not.toBe(afterDeletion);
    expect(readFileSync(fixture, 'utf8')).toBe(source);
  } finally {
    await receiver?.stop();
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('Save prompts for a draft destination, keeps cancelled edits and reuses the chosen file', async ({ page }) => {
  const directory = makeTempDir('draft-save');
  const fixture = join(directory, 'original.mosp');
  const source = JSON.stringify(createUtilsModule().makeProject([{ start: 0, end: 900, text: 'original' }]));
  writeFileSync(fixture, source);
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(directory, 'settings'), { production: true });
    await disableOnboarding(page);
    await page.addInitScript(() => {
      window.pickers = 0;
      window.writes = [];
      let stored = new Blob([]);
      window.showSaveFilePicker = async () => {
        if (++window.pickers === 1) throw new DOMException('cancelled', 'AbortError');
        return {
          name: 'selected.mosp', getFile: async () => stored,
          createWritable: async () => {
            let staged;
            return {
              write: async blob => { staged = blob; },
              close: async () => {
                stored = staged;
                window.writes.push(JSON.parse(await stored.text()).tracks[0].segments[0].text);
              },
            };
          },
        };
      };
    });
    await page.goto(new URL('?lang=en', server.url).href);
    await page.locator('#open-project-file').setInputFiles(fixture);
    const edit = async text => {
      await page.locator('.cue[data-idx="0"]').click();
      await page.locator('#cue-panel-text').fill(text);
      await page.locator('#cue-panel-text').press('Tab');
    };
    await edit('first');
    await expect(page.locator('#recovery-draft-status')).toHaveText('Draft saved');
    expect(await page.evaluate(() => window.pickers)).toBe(0);
    await page.locator('#save-project').click();
    await expect.poll(() => page.evaluate(() => window.pickers)).toBe(1);
    await expect(page.locator('#recovery-draft-banner')).toBeVisible();
    await page.keyboard.press('Control+s');
    await expect(page.locator('#json-name')).toContainText('selected.mosp');
    await expect(page.locator('#recovery-draft-banner')).toBeHidden();
    await edit('second');
    await page.keyboard.press('Control+s');
    await expect.poll(() => page.evaluate(() => window.writes)).toEqual(['first', 'second']);
    expect(await page.evaluate(() => window.pickers)).toBe(2);
    expect(readFileSync(fixture, 'utf8')).toBe(source);
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('recovery stops after a failed protection snapshot and keeps the latest edits on retry', async ({ page }) => {
  const directory = makeTempDir('recovery-protect-edits');
  const settings = join(directory, 'settings');
  const fixture = join(directory, 'captions.mosp');
  writeFileSync(fixture, JSON.stringify(createUtilsModule().makeProject([{ start: 0, end: 200, text: 'first version' }])));
  let server;
  try {
    server = await startBlankServer(await findFreePort(), settings, { production: true });
    await disableOnboarding(page);
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    await page.goto(new URL('?lang=en', server.url).href);
    await page.locator('#open-project-file').setInputFiles(fixture);
    const cue = page.locator('.cue[data-idx="0"]');
    await expect(cue).toContainText('first version');
    await page.locator('#save-project').click();
    await expect(page.locator('#recovery-draft-status')).toHaveText('Draft saved');
    let fail = true;
    let loads = 0;
    await page.route('**/api/project/recovery', async route => {
      const action = route.request().postDataJSON().action;
      if (action === 'load') loads++;
      if (action === 'save' && fail) await route.fulfill(fail === 'privacy'
        ? { status: 403, json: { ok: false, code: 'draft_privacy' } }
        : { status: 503, json: { ok: false, error: 'Unavailable' } });
      else await route.continue();
    });
    await cue.click();
    await page.locator('#cue-panel-text').fill('current unsaved changes');
    await page.locator('#cue-panel-text').press('Tab');
    await expect(page.locator('#recovery-draft-status')).toContainText('could not be saved');
    await page.getByRole('button', { name: 'Recovery drafts' }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Recover copy' }).click();
    await expect(page.locator('#recovery-drafts-feedback')).toContainText('Recovery stopped');
    await expect(cue).toContainText('current unsaved changes');
    expect(loads).toBe(0);

    fail = 'privacy';
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Recover copy' }).click();
    await expect(page.locator('#recovery-drafts-feedback')).toContainText('could not be verified as private');
    await expect(cue).toContainText('current unsaved changes');
    expect(loads).toBe(0);

    fail = false;
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Recover copy' }).click();
    await expect(cue).toContainText('first version');
    expect(loads).toBe(1);
    const drafts = join(settings, 'editor-recovery');
    const texts = readdirSync(drafts).filter(name => name.endsWith('.json')).map(name =>
      JSON.parse(readFileSync(join(drafts, name), 'utf8')).project.tracks[0].segments[0].text);
    expect(texts.sort()).toEqual(['current unsaved changes', 'first version']);
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('an unbound legacy project and its recovered copy publish separate v2 files without downloading', async ({ page }, testInfo) => {
  const directory = makeTempDir('unbound-legacy-no-download');
  const fixture = join(directory, 'legacy.mosp');
  const source = JSON.stringify({ segments: [{ start: 0, end: 200, text: 'legacy source' }] });
  writeFileSync(fixture, source);
  let server;
  try {
    const settings = join(directory, 'settings');
    server = await startBlankServer(await findFreePort(), settings, { production: true });
    await disableOnboarding(page);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async () => { throw new DOMException('Denied', 'NotAllowedError'); } },
      });
      window.projectDownloads = 0;
      const click = HTMLAnchorElement.prototype.click;
      HTMLAnchorElement.prototype.click = function () {
        if (this.download.endsWith('.mosp')) window.projectDownloads++;
        return click.call(this);
      };
    });
    await page.goto(new URL('?lang=en&maw-webview=1', server.url).href);
    await page.locator('#open-project-file').setInputFiles(fixture);
    const cue = page.locator('.cue[data-idx="0"]');
    await expect(cue).toContainText('legacy source');
    await cue.click();
    const panel = page.locator('#cue-panel-text');
    await panel.fill('first exported edit');
    await page.locator('#save-project').click();
    await expect(page.locator('#recovery-draft-status')).toHaveText('Draft saved');
    await page.locator('#download-json').click();
    const path = page.getByRole('textbox', { name: 'Last successfully created v2 project copy' });
    await expect(path).toHaveValue(/project-v2-[a-f0-9]{32}\.mosp$/);
    const first = await path.inputValue();
    expect(dirname(first)).toBe(join(settings, 'editor-recovery'));
    const firstBytes = readFileSync(first, 'utf8');
    expect(JSON.parse(firstBytes).tracks[0].segments[0].text).toBe('first exported edit');
    await page.getByRole('button', { name: 'Copy path' }).click();
    await expect(page.locator('#recovery-draft-status')).toContainText('selected for manual copying');
    expect(await path.evaluate(input => input.selectionEnd - input.selectionStart)).toBe(first.length);
    const gap = await page.locator('#recovery-project-copy-button').evaluate(button =>
      button.getBoundingClientRect().left - button.previousElementSibling.getBoundingClientRect().right);
    expect(gap).toBeGreaterThanOrEqual(8);
    await page.screenshot({ path: testInfo.outputPath('legacy-copy-path.png') });

    await page.getByRole('button', { name: 'Recovery drafts' }).click();
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Recover copy' }).click();
    await expect(page.locator('#recovery-draft-status')).toContainText('Export Project creates a new v2 file');
    await expect(cue).toContainText('first exported edit');
    await cue.click();
    await panel.fill('new edit after recovery');
    await page.keyboard.press('Control+Shift+s');
    await expect(path).toHaveValue(/project-v2-[a-f0-9]{32}\.mosp$/);
    const second = await path.inputValue();
    expect(second).not.toBe(first);
    expect(dirname(second)).toBe(join(settings, 'editor-recovery'));
    const copy = JSON.parse(readFileSync(second, 'utf8'));
    expect(copy.schema).toBe('moy.asr.project.v2');
    expect(copy.tracks[0].segments[0].text).toBe('new edit after recovery');
    expect(readFileSync(first, 'utf8')).toBe(firstBytes);
    expect(await page.evaluate(() => window.projectDownloads)).toBe(0);
    expect(readFileSync(fixture, 'utf8')).toBe(source);
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('browser exports a bound legacy copy and keeps migration for explicit save', async ({ page }, info) => {
  const directory = makeTempDir('v2-browser-export');
  const original = join(directory, 'original.mosp');
  const migrated = join(directory, 'original_v2.mosp');
  const legacy = JSON.stringify({ segments: [{ start: 0, end: 500, text: 'legacy' }] });
  writeFileSync(original, legacy);
  let server;
  try {
    server = await startServer(original, null, await findFreePort());
    await disableOnboarding(page);
    await page.addInitScript(() => {
      window.showSaveFilePicker = undefined;
      localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false }));
    });
    await page.goto(new URL('?lang=en', server.url).href);
    const name = page.locator('#json-name');
    const cue = page.locator('.cue[data-idx="0"]');
    const panel = page.locator('#cue-panel-text');
    await expect(name).toHaveText('original.mosp');
    await cue.click();
    await panel.fill('edit at export');
    await panel.press('Tab');
    const binding = () => page.evaluate(() => ({
      path: MaweBoot.SERVER_CONFIG.projectFilePath,
      generation: MaweBoot.SERVER_CONFIG.bindingGeneration,
      migration: MaweServerSave.requiresMigrationSaveAs,
      dirty: MaweServerSave.hasUnsavedProjectChanges(),
    }));
    const before = await binding();
    expect(before).toMatchObject({ path: original, migration: true, dirty: true });

    // Accept the old (incorrect) prompt too, so a regression reports a real
    // server write immediately instead of timing out waiting for the download.
    const acceptUnexpectedPrompt = dialog => dialog.accept('exported.mosp');
    page.once('dialog', acceptUnexpectedPrompt);
    const saveUrl = await page.evaluate(() => new URL(MaweBoot.SERVER_CONFIG.saveUrl, location.href).href);
    const outcome = Promise.race([
      page.waitForEvent('download').then(download => ({ kind: 'download', download })),
      page.waitForResponse(response => response.url() === saveUrl && response.request().method() === 'POST')
        .then(() => ({ kind: 'server save' })),
    ]);
    await page.locator('#download-json').click();
    const result = await outcome;
    page.off('dialog', acceptUnexpectedPrompt);
    expect(result.kind).toBe('download');
    const downloadPath = await result.download.path();
    const copy = readFileSync(downloadPath, 'utf8');
    expect(JSON.parse(copy)).toMatchObject({
      schema: 'moy.asr.project.v2',
      tracks: [expect.objectContaining({ role: 'main', segments: [expect.objectContaining({ text: 'edit at export' })] })],
    });
    await expect(name).toHaveText('original.mosp');
    expect(await binding()).toEqual(before);
    expect(readFileSync(original, 'utf8')).toBe(legacy);

    await cue.click();
    await panel.fill('edit for migration');
    await page.locator('#save-project').click();
    const dialog = page.locator('#editor-project-save-as');
    const input = dialog.locator('input');
    await expect(input).toHaveValue('original_v2.mosp');
    await expect(input).toBeFocused();
    expect(await input.evaluate(input => input.value.slice(input.selectionStart, input.selectionEnd))).toBe('original_v2');
    await dialog.screenshot({ path: info.outputPath('save-as.png') });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'light';
      MAWE_I18N.applyLanguage('zh');
    });
    await expect(dialog.locator('h3')).toHaveText('另存为新工程');
    await dialog.screenshot({ path: info.outputPath('save-as-zh.png') });
    await input.press('Enter');
    await expect(name).toHaveText('original_v2.mosp');
    expect(JSON.parse(readFileSync(migrated, 'utf8')).tracks[0].segments[0].text).toBe('edit for migration');

    await cue.click();
    await panel.fill('edit after migration');
    const written = page.waitForResponse(response => response.url() === saveUrl && response.request().method() === 'POST');
    await page.locator('#save-project').click();
    expect(await (await written).json()).toMatchObject({ ok: true, filename: 'original_v2.mosp' });
    expect(JSON.parse(readFileSync(migrated, 'utf8')).tracks[0].segments[0].text).toBe('edit after migration');
    expect(readFileSync(original, 'utf8')).toBe(legacy);
    expect(readFileSync(downloadPath, 'utf8')).toBe(copy);
    expect(readdirSync(directory).filter(file => file.endsWith('.mosp')).sort())
      .toEqual(['original.mosp', 'original_v2.mosp']);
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
    });
    const exportAs = async filename => {
      const pending = page.evaluate(() => MaweProjectSave.exportProjectToFile());
      const input = page.locator('#project-filename');
      if (filename) await input.fill(filename);
      await input.press(filename ? 'Enter' : 'Escape');
      return pending;
    };
    expect(await exportAs(null)).toBe(false);
    expect(await exportAs('original.mosp')).toBe(false);
    expect(readFileSync(projectPath, 'utf8')).toBe(legacy);
    expect(await exportAs('new.mosp')).toBe(false);
    expect(readFileSync(target, 'utf8')).toBe('existing');

    const recentNames = page.locator('#recent-projects-list .recent-project-name');
    await expect(recentNames).toHaveText(['original.mosp']);
    expect(await exportAs('saved.mosp')).toBe(true);
    const saved = join(directory, 'saved.mosp');
    await page.locator('#recent-projects-toggle').click();
    await expect(recentNames).toHaveText(['saved.mosp', 'original.mosp']);
    await expect(page.locator('#recent-projects-list .dropdown-item').first()).toHaveAttribute('data-project-path', saved);
    await page.locator('#recent-projects-toggle').click();
    expect(JSON.parse(readFileSync(saved, 'utf8')).tracks[0].segments[0].text).toBe('retained edit');
    expect(readFileSync(projectPath, 'utf8')).toBe(legacy);
    expect(await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'second edit';
      return MaweProjectSave.saveCurrentProject();
    })).toBe(true);
    expect(JSON.parse(readFileSync(saved, 'utf8')).tracks[0].segments[0].text).toBe('second edit');
    await expect(recentNames).toHaveText(['saved.mosp', 'original.mosp']);
    expect(readFileSync(projectPath, 'utf8')).toBe(legacy);
  } finally {
    await server?.stop();
    cleanupTempDir(directory);
  }
});

test('a browser sibling stays server-bound and its stale autosave preserves another window’s edit', async ({ page, context }) => {
  const directory = makeTempDir('v2-two-writers');
  const original = join(directory, 'original.mosp');
  const sibling = join(directory, 'sibling.mosp');
  const data = createUtilsModule().makeProject([{ id: 'cue', start: 0, end: 300, text: 'Original' }]);
  const source = JSON.stringify(data);
  writeFileSync(original, source);
  let first, second;
  try {
    first = await startServer(original, null, await findFreePort());
    await disableOnboarding(page);
    await page.goto(new URL('?maw-webview=1', first.url).href);
    await page.waitForFunction(() => Boolean(window.MaweProjectSave));
    expect(await page.evaluate(() => {
      window.showSaveFilePicker = () => { throw Error('A bound editor must never take a file handle'); };
      return MaweProjectSave.saveProjectAsToFile({ promptForFilename: () => 'original.mosp' });
    })).toBe(false);
    expect(readFileSync(original, 'utf8')).toBe(source);
    expect(await page.evaluate(() => {
      return MaweProjectSave.saveProjectAsToFile({ promptForFilename: () => 'sibling.mosp' });
    })).toBe(true);

    second = await startServer(sibling, null, await findFreePort());
    const other = await context.newPage();
    await disableOnboarding(other);
    await other.goto(new URL('?maw-webview=1', second.url).href);
    await other.waitForFunction(() => Boolean(window.MaweProjectSave));
    expect(await other.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'Second window';
      return MaweProjectSave.saveCurrentProject();
    })).toBe(true);
    const newest = readFileSync(sibling, 'utf8');
    expect(await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'Stale window';
      return MaweProjectSave.saveCurrentProject({ silent: true });
    })).toBe(false);
    expect(JSON.parse(newest).tracks[0].segments[0].text).toBe('Second window');
    expect(readFileSync(sibling, 'utf8')).toBe(newest);
    expect(readFileSync(original, 'utf8')).toBe(source);
  } finally {
    await second?.stop();
    await first?.stop();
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

      // Startup assigns the default track style after the local library loads.
      await expect.poll(() => page.evaluate(() => MaweAssManagerWiring.projectStyleOptions('main').status)).toBe('linked');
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
        let stored = new Blob([]);
        window.migrationHandle = { name: 'legacy_v2.mosp',
          getFile: async () => window.migrationPickerMode === 'existing' ? new Blob(['already here']) : stored,
          createWritable: async () => {
            let staged;
            return { write: async blob => { staged = blob; }, close: async () => {
              if (window.migrationPickerMode === 'interrupted') throw new Error('interrupted');
              stored = staged;
              window.migrationWrites.push(await stored.text());
            } };
          } };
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

      // Export is not a back door for overwriting the selected legacy file.
      expect(await page.evaluate(() => MaweProjectSave.exportProjectToFile())).toBe(false);
      expect(await page.evaluate(() => ({ picks: migrationPickerCalls.length, writes: migrationWrites.length,
        pending: MaweServerSave.requiresMigrationSaveAs, handle: MaweServerSave.projectFileHandle })))
        .toEqual({ picks: 3, writes: 0, pending: true, handle: null });
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      await page.evaluate(() => { migrationPickerMode = 'interrupted'; });
      expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(false);
      expect(await page.evaluate(() => ({ pending: MaweServerSave.requiresMigrationSaveAs,
        handle: MaweServerSave.projectFileHandle, writes: migrationWrites.length })))
        .toEqual({ pending: true, handle: null, writes: 0 });
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      await page.evaluate(() => { migrationPickerMode = 'new'; });
      await page.evaluate(() => MaweProjectSave.saveCurrentProject());
      const saved = await page.evaluate(() => ({ names: migrationPickerCalls, writes: migrationWrites.map(JSON.parse),
        pending: MaweServerSave.requiresMigrationSaveAs, handle: MaweServerSave.projectFileHandle === migrationHandle }));
      expect(saved.names).toEqual(Array(5).fill('legacy_v2.mosp'));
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
      expect(final.names).toHaveLength(5);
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

for (const schema of ['moy.asr.project.v1', 'moy.asr.project.v1.5', 'moy.asr.project.v2']) {
  test(`${schema} WebView migration requires a new v2 file and preserves the source`, async ({ page }) => {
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
      await page.goto(new URL('?maw-webview=1', server.url).href);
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
        window.migrationPickerCalls = 0;
        window.showSaveFilePicker = () => { window.migrationPickerCalls++; throw Error('Must not use the picker'); };
      });

      expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject({ silent: true }))).toBe(false);
      expect(await page.evaluate(() => MaweServerSave.requiresMigrationSaveAs)).toBe(true);
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject({ promptForFilename: () => null }))).toBe(false);
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      const existing = join(directory, 'existing.mosp');
      writeFileSync(existing, 'already saved');
      expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject({ promptForFilename: () => 'existing.mosp' }))).toBe(false);
      expect(readFileSync(existing, 'utf8')).toBe('already saved');
      expect(await page.evaluate(() => MaweServerSave.requiresMigrationSaveAs)).toBe(true);

      const destination = join(directory, 'legacy_v2.mosp');
      expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject({ promptForFilename: (_message, filename) => filename }))).toBe(true);
      const saved = JSON.parse(readFileSync(destination, 'utf8'));
      expect(saved.schema).toBe('moy.asr.project.v2');
      expect(saved.tracks.find(track => track.role === 'main').segments[0].text).toBe('原字幕');
      expect(readFileSync(projectPath)).toEqual(sourceBytes);

      expect(await page.evaluate(() => {
        AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '后续编辑';
        MaweState.markProjectDirty();
        return MaweProjectSave.saveCurrentProject({ silent: true });
      })).toBe(true);
      const final = JSON.parse(readFileSync(destination, 'utf8'));
      expect(final.tracks.find(track => track.role === 'main').segments[0].text).toBe('后续编辑');
      expect(await page.evaluate(() => ({ calls: migrationPickerCalls, pending: MaweServerSave.requiresMigrationSaveAs,
        handle: MaweServerSave.projectFileHandle }))).toEqual({ calls: 0, pending: false, handle: null });
      expect(readFileSync(projectPath)).toEqual(sourceBytes);
    } finally {
      await server?.stop();
      cleanupTempDir(directory);
    }
  });
}
