import { test, expect } from '@playwright/test';
import { join } from 'node:path';
import { saveReceipt } from '../helpers/editor-save-receipt.mjs';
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
    // Temporary split edits must not overwrite the saved single-cue draft.
    await page.locator('#ai-preview-open').click();
    await page.locator('#ai-preview-local').click();
    await page.locator('.arl-text').click();
    await page.locator('.arl-input').fill('保留\n换行');
    await page.locator('.arl-input').press('Enter');
    await page.locator('.arl-text').click();
    await expect(page.locator('.arl-input')).toHaveValue('保留\n换行');
    await page.locator('.arl-input').fill('OpenAI');
    await page.locator('.arl-input').press('Enter');
    await page.locator('.arl-wave').dblclick({ position: { x: 350, y: 25 } });
    await page.locator('.arl-handle').dblclick();
    await expect(page.locator('.arl-text')).toHaveText('OpenAI');
    await page.locator('.arl-text').click();
    await page.locator('.arl-input').fill('人工修改建议');
    await page.locator('.arl-input').press('Enter');
    await page.locator('.arl-wave').dblclick({ position: { x: 350, y: 25 } });
    await expect(page.locator('.arl-text')).toHaveCount(2);
    await page.locator('.arl-text').first().click();
    await page.locator('.arl-input').fill('临时拆分');
    await page.locator('.arl-input').press('Enter');
    await page.keyboard.press('g');
    await expect(page.locator('#ai-preview-save')).toBeHidden();
    await page.locator('#ai-preview-close').click();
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

async function startSuggestion(page) {
  await page.route('**/api/ai/task', route => route.fulfill({ json: { ok: true, task: { id: 'fixture', status: 'queued' } } }));
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true, tasks: [
    { id: 'fixture', status: 'done', result: { texts: { one: '第一行建议' } } },
  ] } }));
  await page.evaluate(() => {
    MaweSettings.updateEditorSettings({ autoSaveProject: false, aiEnabled: true });
    MaweAiTextTasks.runTextTask('ai-instruct', [0], { instruction: '测试建议' });
  });
  await page.locator('#ai-preview-open').click();
}

test('Save As in the same window isolates AI drafts and ignores the original project’s late read', async ({ page }) => {
  const directory = makeTempDir('ai-rebind');
  const file = join(directory, 'lesson.mosp');
  const media = join(directory, 'synthetic.wav');
  generateWav(media, 5);
  writeFileSync(file, JSON.stringify(importProject({ media: 'synthetic.wav', segments: [
    { id: 'one', start: 100, end: 1500, text: '第一行原文' },
  ] }).project));
  const server = await startServer(file, media, await findFreePort(), {
    readinessPath: '/api/startup-status', env: { MAW_ENV_FILE: join(directory, 'absent-test-config') },
  });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  try {
    await disableOnboarding(page);
    const requests = [];
    page.on('request', request => {
      if (request.url().endsWith('/api/project/recovery') && request.postDataJSON().action.startsWith('ai-')) {
        requests.push(request.postDataJSON());
      }
    });
    await page.goto(server.url);
    await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
    await startSuggestion(page);
    const save = page.locator('#ai-preview-save');
    await save.click();
    await expect(save).toHaveText('已存到本机');
    const original = requests.at(-1).binding;
    let held = false;
    await page.route('**/api/project/recovery', async route => {
      if (route.request().postDataJSON().action !== 'ai-read' || held) return route.continue();
      const response = await route.fetch();
      expect((await response.json()).draft.rows[0].id).toBe('one');
      held = true;
      await gate;
      await route.fulfill({ response });
    });
    await page.goto(new URL('?maw-webview=1', server.url).href);
    await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
    await expect.poll(() => held).toBe(true);
    expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile({
      promptForFilename: () => 'copy.mosp',
    }))).toBe(true);
    const copy = await page.evaluate(() => {
      const { bindingGeneration, sourceMediaId } = MaweBoot.SERVER_CONFIG;
      return { bindingGeneration, sourceMediaId };
    });
    expect(copy).not.toEqual(original);
    await expect.poll(() => requests.at(-1)).toMatchObject({ action: 'ai-read', binding: copy });
    release();
    await startSuggestion(page);
    await expect(save).toBeVisible();
    await save.click();
    await expect(save).toHaveText('已存到本机');
    expect(requests.at(-1)).toMatchObject({ action: 'ai-save', binding: copy, stamp: null });
    expect(requests.filter(row => row.action === 'ai-delete')).toHaveLength(0);
    await page.reload();
    await expect(page.locator('#ai-saved-entry')).toBeVisible();
  } finally {
    release();
    await server.stop();
    cleanupTempDir(directory);
  }
});

test('first desktop save of a blank-session import enables local AI drafts', async ({ page }) => {
  const directory = makeTempDir('ai-first-save');
  const server = await startBlankServer(await findFreePort(), join(directory, '.settings'), {
    isolateAiSettings: true, env: { MAW_ENV_FILE: join(directory, 'absent-test-config') },
  });
  try {
    await disableOnboarding(page);
    await page.addInitScript(() => {
      window.pywebview = { api: { editor_pick_draft_save: async () =>
        ({ ticket: 'fixture', name: 'new.mosp', path: 'new.mosp' }) } };
    });
    const requests = [];
    await page.route('**/api/project', route => route.fulfill({ json: saveReceipt(route.request().postDataJSON()) }));
    await page.route('**/api/project/recovery', route => {
      const body = route.request().postDataJSON();
      if (!body.action.startsWith('ai-')) return route.continue();
      requests.push(body);
      return route.fulfill({ json: { ok: true, draft: null, stamp: body.action === 'ai-save' ? 'saved' : null } });
    });
    await page.goto(new URL('?maw-webview=1', server.url).href);
    await page.waitForFunction(() => Boolean(window.MaweMultiImport));
    const project = importProject({ segments: [{ id: 'one', start: 100, end: 1500, text: '第一行原文' }] }).project;
    await page.evaluate(data => MaweMultiImport.openProjectFile(new File([JSON.stringify(data)], 'import.mosp')), project);
    await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('第一行原文');
    expect(requests).toHaveLength(0);
    expect(await page.evaluate(() => MaweProjectSave.saveProjectAsToFile())).toBe(true);
    await startSuggestion(page);
    await page.locator('#ai-preview-save').click({ timeout: 5000 });
    await expect(page.locator('#ai-preview-save')).toHaveText('已存到本机');
    expect(requests.map(row => row.action)).toEqual(['ai-read', 'ai-save']);
    expect(requests[1].binding).toEqual(requests[0].binding);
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
