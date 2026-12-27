import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  disableOnboarding, findFreePort, generateWav, importProject, makeTempDir, cleanupTempDir, startServer, startBlankServer,
} from './helpers.mjs';

test('reopen saved AI drafts, guard stale text, retain edits and remove after final application', async ({ page }, info) => {
  const directory = makeTempDir('ai-draft');
  const file = join(directory, 'lesson.mosp');
  const media = join(directory, 'synthetic.wav');
  generateWav(media, 5);
  const project = importProject({ media, segments: [
    { id: 'one', start: 100, end: 1500, text: '第一行原文' },
    { id: 'two', start: 2000, end: 3000, text: '第二行原文' },
  ] }).project;
  writeFileSync(join(directory, 'fixture.env'), '');
  writeFileSync(file, JSON.stringify(project));
  const server = await startBlankServer(await findFreePort(), join(directory, '.settings'), {
    isolateAiSettings: true, env: { MAW_ENV_FILE: join(directory, 'fixture.env') },
  });
  try {
    await disableOnboarding(page);
    const writes = [];
    let count = 0;
    page.on('request', request => {
      if (request.url().endsWith('/api/project/recovery')) writes.push(request.postDataJSON());
    });
    await page.route('**/api/ai/task', route => {
      count++;
      return route.fulfill({ json: { ok: true, task: { id: 'fixture', status: 'queued' } } });
    });
    await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true, tasks: [
      { id: 'fixture', status: 'done', result: { texts: { one: '第一行建议', two: '第二行建议' } } },
    ] } }));
    await page.goto(server.url);
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#open-project').click();
    const attach = page.waitForResponse(response => response.url().endsWith('/api/project/attach'));
    await (await chooser).setFiles(file);
    expect((await attach).status()).toBe(200);
    await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('第一行原文');
    await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
    const submit = () => page.evaluate(() => {
      MaweSettings.updateEditorSettings({ autoSaveProject: false, aiEnabled: true });
      MaweAiTextTasks.runTextTask('ai-instruct', [0, 1], { instruction: 'THIS-MUST-NOT-BE-STORED' });
    });
    await submit();
    await page.locator('#ai-preview-open').click();
    await page.locator('#ai-preview-save').click();
    await expect(page.locator('#ai-preview-save')).toHaveText('已存到本机');
    const first = page.locator('.ai-preview-row').first();
    await first.locator('summary').click();
    await first.locator('textarea').fill('人工修改建议');
    await first.locator('input[type="checkbox"]').uncheck();
    await page.locator('#ai-preview-close').click();
    await expect.poll(() => writes.filter(row => row.action === 'ai-save').at(-1)?.draft.rows[0])
      .toMatchObject({ id: 'one', after: '人工修改建议', checked: false });
    await expect(page.locator('#ai-preview-save')).toHaveText('已存到本机');
    expect(JSON.stringify(writes)).not.toContain('THIS-MUST-NOT-BE-STORED');
    await page.reload();
    await expect(page.locator('#ai-saved-entry')).toBeVisible();
    await page.locator('#ai-saved-entry').screenshot({ path: info.outputPath('restore.png') });
    // A failed file open leaves the current bound project active.
    await page.evaluate(async () => {
      await MaweMultiImport.openProjectFile(new File(['{'], 'broken.mosp'));
    });
    await expect(page.locator('#ai-saved-entry')).toBeVisible();
    // Portable imports must never reuse or delete a native project's draft,
    // even if their cue IDs and timing happen to match.
    await page.evaluate(async () => {
      const other = JSON.stringify({ segments: [{ id: 'one', start: 100, end: 1500, text: '另一工程' }] });
      await MaweMultiImport.openProjectFile(new File([other], 'other.mosp'));
    });
    await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('另一工程');
    await expect(page.locator('#ai-saved-entry')).toBeHidden();
    expect(writes.filter(row => row.action === 'ai-delete')).toHaveLength(0);
    await page.reload();
    await expect(page.locator('#ai-saved-entry')).toBeVisible();
    await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '手改'; });
    await page.locator('#ai-saved-open').click();
    await expect(page.getByText(/原字幕、时间或副轨绑定已变化/).first()).toBeVisible();
    await expect(page.locator('#ai-preview-dialog')).not.toBeVisible();
    await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '第一行原文'; });
    await page.locator('#ai-saved-open').click();
    await expect(page.locator('#ai-preview-dialog')).toBeVisible();
    await expect(first.locator('textarea')).toHaveValue('人工修改建议');
    await expect(first.locator('input[type="checkbox"]')).not.toBeChecked();
    await page.locator('#ai-preview-apply').click();
    await expect(page.locator('.ai-preview-row')).toHaveCount(1);
    await expect.poll(() => writes.filter(row => row.action === 'ai-save').at(-1).draft.rows).toHaveLength(1);
    await page.locator('#ai-preview-select-all').check();
    await page.locator('#ai-preview-apply').click();
    await expect.poll(() => writes.at(-1)?.action).toBe('ai-delete');
    expect(count).toBe(1);
    expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(c => c.text)))
      .toEqual(['人工修改建议', '第二行建议']);
    await expect(page.locator('#ai-saved-entry')).toBeHidden();
  } finally {
    await server.stop();
    cleanupTempDir(directory);
  }
});

test('project settings save context without consent, keeping unrecognized metadata', async ({ page }) => {
  const directory = makeTempDir('ai-context');
  const file = join(directory, 'lesson.mosp');
  const media = join(directory, 'synthetic.wav');
  generateWav(media, 5);
  const project = importProject({ media: 'synthetic.wav', segments: [
    { id: 'one', start: 100, end: 1500, text: '保存' },
  ] }).project;
  project.ai_context = { future: 'keep', notes: '旧备注' };
  writeFileSync(join(directory, 'fixture.env'), '');
  writeFileSync(file, JSON.stringify(project));
  const server = await startServer(file, media, await findFreePort(), {
    readinessPath: '/api/startup-status', env: { MAW_ENV_FILE: join(directory, 'fixture.env') },
  });
  try {
    await disableOnboarding(page);
    await page.goto(server.url);
    const open = async () => {
      await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
      await page.evaluate(() => MaweSettings.updateEditorSettings({ autoSaveProject: false }));
      await page.locator('#project-settings-toggle').click();
      await page.locator('#editor-settings-tab-project-ai').click();
      await expect(page.locator('#project-ai-share')).not.toBeChecked();
    };
    await open();
    await expect(page.locator('#project-ai-notes')).toHaveValue('旧备注');
    await page.locator('#project-ai-topic').fill('保存');
    await page.locator('#project-ai-glossary').fill('达分奇 → 达芬奇');
    await page.locator('#project-ai-style').fill('保留口语');
    await page.locator('#project-ai-notes').fill('');
    await page.locator('#project-ai-share').check();
    await page.locator('#project-settings-close').click();
    const saving = page.waitForResponse(response =>
      response.url().endsWith('/api/project') && response.request().method() === 'POST');
    await page.keyboard.press('Control+s');
    expect((await saving).status()).toBe(200);
    expect(JSON.parse(readFileSync(file, 'utf8')).ai_context).toEqual({
      future: 'keep', topic: '保存', glossary: '达分奇 → 达芬奇', style: '保留口语',
    });
    await page.reload();
    await open();
    await expect(page.locator('#project-ai-topic')).toHaveValue('保存');
    await expect(page.locator('#project-ai-glossary')).toHaveValue('达分奇 → 达芬奇');
    await expect(page.locator('#project-ai-notes')).toHaveValue('');
  } finally {
    await server.stop();
    cleanupTempDir(directory);
  }
});
