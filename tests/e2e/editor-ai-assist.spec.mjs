import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer } from './helpers.mjs';

let directory;
let server;
const mockProviderSettings = { ok: true, providerId: 'custom', providers: [
  { id: 'custom', label: 'Custom', baseUrl: 'http://127.0.0.1:1234/v1', model: 'test', reasoningMode: 'auto' },
] };

test.beforeAll(async () => {
  directory = makeTempDir('editor-ai-assist');
  server = await startBlankServer(await findFreePort(), join(directory, 'settings'), { isolateAiSettings: true });
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(directory); });
test.beforeEach(async ({ page }) => {
  await page.route('**/api/ai/settings', route => route.request().method() === 'GET'
    ? route.fulfill({ json: mockProviderSettings }) : route.abort());
});

test('adaptive reasoning shares model choices with Launcher and keeps a saved effort', async ({ page }, info) => {
  await disableOnboarding(page);
  let saved = { ...mockProviderSettings.providers[0], baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.3-astra', reasoningMode: 'xhigh' };
  await page.route('**/api/ai/settings', route => {
    if (route.request().method() === 'POST') saved = { ...saved, ...route.request().postDataJSON() };
    return route.fulfill({ json: { ok: true, providerId: 'custom', providers: [saved] } });
  });
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  await page.route('**/api/ai/models', async route => {
    await pending;
    await route.fulfill({ json: {
      ok: true, models: ['vendor/chat'], reasoningEfforts: { 'vendor/chat': ['minimal', 'high'] },
    } });
  });
  await page.goto(server.url);
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  const select = page.locator('#ai-reasoning-select');
  await expect(select).toHaveValue('xhigh');
  await select.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('editor-reasoning.png') });
  await page.locator('#ai-base-url-input').fill('https://openrouter.ai/api/v1');
  await page.locator('#ai-model-input').fill('vendor/chat');
  await expect(select).toHaveValue('auto');
  const note = page.locator('#ai-reasoning-note');
  await expect(note).toBeVisible();
  await note.scrollIntoViewIfNeeded();
  const gap = await note.evaluate(el => el.getBoundingClientRect().top -
    document.getElementById('ai-reasoning-select').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#editor-settings-panel').screenshot({ path: info.outputPath('manual-reasoning.png') });
  await page.locator('#ai-models-refresh').click();
  try {
    await expect(page.locator('#ai-settings-status')).toContainText('正在拉取');
    for (const id of ['ai-provider-select', 'ai-model-input', 'ai-api-key-input', 'ai-models-refresh']) {
      await expect(page.locator('#' + id)).toBeDisabled();
    }
  } finally { release(); }
  await expect(page.locator('#ai-provider-select')).toBeEnabled();
  await expect(select).toHaveAttribute('data-reasoning-source', 'api');
  await expect(note).toBeHidden();
  await expect(select).toHaveValue('auto');
  await select.selectOption('minimal');
  await page.locator('#ai-settings-save').click();
  await expect.poll(() => saved.reasoningMode).toBe('minimal');
  await expect(select).toHaveValue('minimal');
});

async function openSuggestions(page) {
  await expect(page.locator('#ai-preview-open')).toBeVisible();
  await page.locator('#ai-preview-open').click();
  await expect(page.locator('#ai-preview-dialog')).toBeVisible();
}

test('智能合并经过真实合并命令、AI 回写并可撤销', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 0, end: 1000, text: 'can' },
      { id: 'b', start: 1100, end: 2000, text: 'not' },
    ] }, 'test.mosp');
    MaweSettings.updateEditorSettings({ aiEnabled: true, autoSaveProject: false });
    MaweSelection.selectRange(0, 1);
  });
  let submitted;
  await page.route('**/api/ai/task', route => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, task: { id: 'task-1', status: 'queued' } } });
  });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: {
    ok: true, tasks: [{ id: 'task-1', status: 'done', result: { texts: { a: 'cannot' } } }],
  } }));
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: 'AI 智能合并…' }).click();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(2);
  await expect.poll(() => submitted?.kind).toBe('ai-smart-merge');
  await openSuggestions(page);
  await page.locator('#ai-preview-dialog').screenshot({ path: test.info().outputPath('ai-suggestion.png') });
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(c => c.text))).toEqual(['can', 'not']);
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('cannot');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(1);
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(segment => segment.text))).toEqual(['can', 'not']);
});

test('智能合并遵守不同说话人不可合并的规则', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 0, end: 1000, text: 'Hello' },
      { id: 'b', start: 1100, end: 2000, text: 'world' },
    ] }, 'test.mosp');
    MaweBoot.DATA.speakers = [
      { id: 'speaker-a', name: 'A', color: '#f9ca1f' }, { id: 'speaker-b', name: 'B', color: '#66bb6a' },
    ];
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.forEach((segment, index) => { segment.speaker = index ? 'speaker-b' : 'speaker-a'; });
    MaweSettings.updateEditorSettings({ aiEnabled: true, autoSaveProject: false });
    MaweSelection.selectRange(0, 1);
  });
  let requested = false;
  await page.route('**/api/ai/task', route => { requested = true; return route.abort(); });
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: 'AI 智能合并…' }).click();
  await expect(page.locator('#hint-stack')).toContainText('请先统一说话人归属再合并字幕');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(2);
  expect(requested).toBe(false);
});

test('后台拆句保留行内编辑焦点，显式应用后保留后方字幕的人工输入', async ({ page }, testInfo) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 0, end: 3000, text: 'hello world' },
      { id: 'b', start: 3500, end: 6000, text: 'second line' },
    ] }, 'test.mosp');
    MaweSettings.updateEditorSettings({ aiEnabled: true, autoSaveProject: false });
    MaweSelection.selectOnly(0);
  });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/ai/task', route => route.fulfill({ json: { ok: true, task: { id: 'task-2', status: 'queued' } } }));
  await page.route('**/api/ai/tasks', async route => {
    await held;
    await route.fulfill({ json: { ok: true, tasks: [{ id: 'task-2', status: 'done', result: { texts: { a: 'hello⎪ world' } } }] } });
  });
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: 'AI 拆分建议…' }).click();
  const target = page.locator('.cue[data-idx="1"] .text');
  await expect(page.locator('#ai-task-progress')).toBeVisible();
  await expect(page.locator('#recovery-draft-banner')).toBeVisible();
  const gaps = await page.evaluate(() => {
    const banner = document.querySelector('#recovery-draft-banner').getBoundingClientRect();
    const progress = document.querySelector('#ai-task-progress').getBoundingClientRect();
    const moy = document.querySelector('#moy-assistant').getBoundingClientRect();
    return [Math.max(progress.left - banner.right, progress.top - banner.bottom), moy.left - progress.right];
  });
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: testInfo.outputPath('unbound-ai-progress.png'), animations: 'disabled' });
  await target.dblclick();
  await target.fill('manually revised B');
  release();
  await expect(page.locator('#ai-preview-open')).toBeVisible();
  await expect(target).toHaveAttribute('contenteditable', 'plaintext-only');
  await expect(target).toBeFocused();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(2);
  await page.mouse.click(10, 10);
  await expect.poll(() => page.evaluate(() => MaweInlineEdit.editingState)).toBeNull();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(2);
  await openSuggestions(page);
  await page.locator('#ai-preview-apply').click();
  await expect(page.locator('#hint-stack')).toContainText('已按 AI 建议拆分');
  expect(errors).toEqual([]);
  const result = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(({ id, text }) => ({ id, text })));
  expect(result.find(segment => segment.id === 'b')?.text).toBe('manually revised B');
  expect(result[1].text).not.toBe('manually revised B');
});

test('关闭预览保留结果，丢弃全部不修改字幕', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 0, end: 3000, text: 'hello world' },
      { id: 'b', start: 3500, end: 6000, text: 'second line' },
    ] }, 'test.mosp');
    MaweSettings.updateEditorSettings({ aiEnabled: true, autoSaveProject: false });
    MaweSelection.selectOnly(0);
  });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/ai/task', route => route.fulfill({ json: { ok: true, task: { id: 'discard-test', status: 'queued' } } }));
  await page.route('**/api/ai/tasks', async route => {
    await held;
    await route.fulfill({ json: { ok: true, tasks: [{ id: 'discard-test', status: 'done', result: { texts: { a: 'hello⎪ world' } } }] } });
  });
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: 'AI 拆分建议…' }).click();
  const target = page.locator('.cue[data-idx="1"] .text');
  await target.dblclick();
  await target.fill('manually revised B');
  release();
  await expect(page.locator('#ai-preview-open')).toBeVisible();
  await expect(target).toHaveAttribute('contenteditable', 'plaintext-only');
  await expect(target).toBeFocused();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(2);
  await page.mouse.click(10, 10);
  await openSuggestions(page);
  await page.locator('#ai-preview-close').click();
  await expect(page.locator('#ai-preview-dialog')).not.toBeVisible();
  await expect.poll(() => page.evaluate(() => MaweAiPreview.hasPending())).toBe(true);
  await expect(page.locator('#ai-task-progress')).toBeHidden();
  await expect(page.locator('#ai-preview-open')).toBeVisible();
  await openSuggestions(page);
  await page.locator('#ai-preview-discard').click();
  await expect(page.locator('#ai-preview-open')).not.toBeVisible();
  expect(await page.evaluate(() => MaweAiPreview.hasPending())).toBe(false);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(2);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].text)).toBe('manually revised B');
});

test('AI 拆句对已绑定双语字幕打开联动窗口，取消保留绑定', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 0, end: 3000, text: 'hello world' },
    ] }, 'test.mosp');
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const track = AsrEditorUtils.ensureExtensionTrack(MaweBoot.DATA, { id: 'ext', enabled: true,
      segments: [{ id: 'translated', start: 0, end: 3000, text: '你好世界' }] });
    MaweBoot.DATA.bilingual.active_track_id = track.id;
    MaweBoot.DATA.bilingual.display_mode = 'both';
    MaweBoot.DATA.bindings.push(AsrEditorUtils.buildSubtitleBinding(main.segments[0], track.segments[0], track.id, 'binding-1', main.id));
    MaweSettings.updateEditorSettings({ aiEnabled: true, autoSaveProject: false });
    MaweCuePanel.renderAll({ waveform: 'full' });
    MaweSelection.selectOnly(0);
  });
  let submissions = 0;
  await page.route('**/api/ai/task', route => {
    submissions += 1;
    return route.fulfill({ json: { ok: true, task: { id: 'split', status: 'queued' } } });
  });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: [{ id: 'split', status: 'done', result: { texts: { a: 'hello⎪ world' } } }] } }));
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: 'AI 拆分建议…' }).click();
  await openSuggestions(page);
  await page.locator('#ai-preview-apply').click();
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  expect(await page.evaluate(() => MaweSplitCore.pendingLinkedSplit.mainOffset)).toBe(6);
  const beforeShortcut = await page.evaluate(() => JSON.stringify(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]));
  await page.locator('#multi-subtitle-split-main-text').focus();
  await page.keyboard.press('1');
  expect(await page.evaluate(() => JSON.stringify(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0]))).toBe(beforeShortcut);
  await page.locator('#multi-subtitle-split-cancel').click();
  expect(await page.evaluate(() => ({ main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
    secondary: MaweBoot.DATA.tracks.find(track => track.role === 'secondary').segments.length,
    bindings: MaweBoot.DATA.bindings.length }))).toEqual({ main: 1, secondary: 1, bindings: 1 });
  expect(await page.evaluate(() => MaweAiPreview.hasPending())).toBe(true);
  await openSuggestions(page);
  await page.locator('#ai-preview-apply').click();
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.bindings.length)).toBe(2);
  expect(await page.evaluate(() => ({ main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
    secondary: MaweBoot.DATA.tracks.find(track => track.role === 'secondary').segments.length })))
    .toEqual({ main: 2, secondary: 2 });
  expect(submissions).toBe(1);
  expect(await page.evaluate(() => MaweAiPreview.hasPending())).toBe(false);
  await expect(page.locator('#ai-preview-open')).not.toBeVisible();
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await page.evaluate(() => MaweBoot.DATA.bindings.length)).toBe(1);
});

test('AI 联动拆分打开后撤销原文编辑，确认关闭窗口并保留过期建议', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 0, end: 3000, text: 'hello before editing' },
    ] }, 'test.mosp');
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const track = AsrEditorUtils.ensureExtensionTrack(MaweBoot.DATA, { id: 'ext', enabled: true,
      segments: [{ id: 'translated', start: 0, end: 3000, text: '你好世界' }] });
    MaweBoot.DATA.bilingual.active_track_id = track.id;
    MaweBoot.DATA.bilingual.display_mode = 'both';
    MaweBoot.DATA.bindings.push(AsrEditorUtils.buildSubtitleBinding(main.segments[0], track.segments[0], track.id, 'binding-1', main.id));
    MaweSettings.updateEditorSettings({ aiEnabled: true, autoSaveProject: false });
    MaweCuePanel.renderAll({ waveform: 'full' });
    MaweSelection.selectOnly(0);
  });
  // Produce a real editing history record that can subsequently be undone.
  const sourceEditor = page.locator('#cue-panel-text');
  await expect(sourceEditor).toHaveValue('hello before editing');
  await sourceEditor.fill('hello world');
  await sourceEditor.press('Tab');
  await expect(page.locator('#undo-btn')).toBeEnabled();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('hello world');
  await page.route('**/api/ai/task', route => route.fulfill({ json: { ok: true, task: { id: 'stale-split', status: 'queued' } } }));
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: [{ id: 'stale-split', status: 'done', result: { texts: { a: 'hello⎪ world' } } }] } }));
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: 'AI 拆分建议…' }).click();
  await openSuggestions(page);
  await page.locator('#ai-preview-apply').click();
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  // Exercise the editor history command against that real input record while
  // the linked split still holds its older text/cut snapshot.
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('hello before editing');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  await expect(page.locator('#hint-stack')).toContainText('字幕已修改，请重新查看 AI 建议');
  expect(await page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(({ id, text }) => ({ id, text })),
    secondary: MaweBoot.DATA.tracks.find(track => track.role === 'secondary').segments.map(({ id, text }) => ({ id, text })),
    bindings: MaweBoot.DATA.bindings.length,
  }))).toEqual({
    main: [{ id: 'a', text: 'hello before editing' }],
    secondary: [{ id: 'translated', text: '你好世界' }],
    bindings: 1,
  });
  expect(await page.evaluate(() => MaweAiPreview.hasPending())).toBe(true);
  await openSuggestions(page);
  await expect(page.locator('.ai-preview-row')).toHaveCount(1);
  await expect(page.locator('.ai-preview-row')).toContainText('原字幕已修改或删除');
  await expect(page.locator('.ai-preview-row textarea')).toHaveValue('hello⎪ world');
  await expect(page.locator('.ai-preview-row input[type="checkbox"]')).toBeDisabled();
  await expect(page.locator('#ai-preview-apply')).toBeDisabled();
});

test('中文选区翻译到新建副轨并可撤销', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 0, end: 1000, text: '你好世界' },
    ] }, 'test.mosp');
    MaweBoot.DATA.speakers = [{ id: 'speaker-a', name: 'A', color: '#f9ca1f' }];
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].speaker = 'speaker-a';
    MaweSettings.updateEditorSettings({ aiEnabled: true, autoSaveProject: false });
    MaweSelection.selectOnly(0);
  });
  let submitted;
  await page.route('**/api/ai/task', route => {
    submitted = route.request().postDataJSON();
    return route.fulfill({ json: { ok: true, task: { id: 'task-3', status: 'queued' } } });
  });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: {
    ok: true, tasks: [{ id: 'task-3', status: 'done', result: { texts: { a: 'Hello world' } } }],
  } }));
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.screenshot({ path: '.artifacts/pr347-ai-translation-menu.png' });
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: '译为英文副字幕（建议）' }).click();
  await expect.poll(() => submitted?.payload?.lang).toBe('en');
  await openSuggestions(page);
  expect(await page.evaluate(() => MaweBoot.DATA.tracks.filter(track => track.role === 'secondary').length)).toBe(0);
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.tracks.find(track => track.role === 'secondary')?.segments[0]?.text)).toBe('Hello world');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('你好世界');
  expect(await page.evaluate(() => MaweBoot.DATA.bindings.length)).toBe(1);
  expect(await page.evaluate(() => {
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    const translated = MaweBoot.DATA.tracks.find(track => track.role === 'secondary').segments[0];
    return { speaker: translated.speaker, sameFrames: translated.start_frame === main.start_frame && translated.end_frame === main.end_frame };
  })).toEqual({ speaker: 'speaker-a', sameFrames: true });
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await page.evaluate(() => MaweBoot.DATA.tracks.filter(track => track.role === 'secondary').length)).toBe(0);
  submitted = null;
  await page.evaluate(() => { MaweSelection.selectOnly(0); MaweContextMenus.showContextMenu(100, 100, 0); });
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: '译为中文副字幕' }).click();
  await expect.poll(() => submitted?.payload?.lang).toBe('zh');
});

test('多句翻译仅应用勾选并保留草稿，已有译文和后台人工修改受到保护', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 0, end: 1000, text: '已有译文的原句' },
      { id: 'b', start: 1100, end: 2000, text: '需要翻译的第二句' },
      { id: 'c', start: 2100, end: 3000, text: '暂不应用的第三句' },
      { id: 'd', start: 3100, end: 4000, text: '稍后人工修改的第四句' },
    ] }, 'test.mosp');
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const track = AsrEditorUtils.ensureExtensionTrack(MaweBoot.DATA, { id: 'ext', enabled: true,
      segments: [{ id: 'translated-a', start: 0, end: 1000, text: 'Existing translation' }] });
    MaweBoot.DATA.bilingual.active_track_id = track.id;
    MaweBoot.DATA.bilingual.display_mode = 'both';
    MaweBoot.DATA.bindings.push(AsrEditorUtils.buildSubtitleBinding(main.segments[0], track.segments[0], track.id, 'binding-a', main.id));
    MaweSettings.updateEditorSettings({ aiEnabled: true, autoSaveProject: false });
    MaweCuePanel.renderAll({ waveform: 'full' });
    MaweSelection.selectRange(0, 3);
  });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/ai/task', route => route.fulfill({ json: { ok: true, task: { id: 'partial-translation', status: 'queued' } } }));
  await page.route('**/api/ai/tasks', async route => {
    await held;
    await route.fulfill({ json: { ok: true, tasks: [{ id: 'partial-translation', status: 'done', result: {
      texts: { a: 'Existing translation', b: 'Second suggestion', c: 'Third suggestion', d: 'Stale fourth suggestion' },
    } }] } });
  });
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: '译为英文副字幕（建议）' }).click();
  // selectRange leaves the final cue in the editing panel. Use that normal
  // entry point while the task float covers the bottom of the narrow cue list.
  const fourth = page.locator('#cue-panel-text');
  await expect(fourth).toHaveValue('稍后人工修改的第四句');
  await fourth.fill('人工修改后的第四句');
  await fourth.press('Tab');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[3].text))
    .toBe('人工修改后的第四句');
  release();
  await openSuggestions(page);
  const rows = page.locator('.ai-preview-row');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('Second suggestion');
  await expect(rows.nth(2)).toContainText('原字幕已修改或删除');
  await expect(rows.nth(0)).not.toHaveAttribute('open');
  await page.screenshot({ path: '.artifacts/pr347-ai-preview.png' });
  const verticalGaps = await page.locator('#ai-preview-dialog').evaluate(dialog => {
    const gap = (above, below) => below.getBoundingClientRect().top - above.getBoundingClientRect().bottom;
    const list = dialog.querySelector('#ai-preview-rows');
    return {
      'header to description': gap(dialog.querySelector('.ai-preview-header'), dialog.querySelector('#ai-preview-hint')),
      'first to second cue': gap(list.children[0], list.children[1]),
      'cue list to actions': gap(list, dialog.querySelector('.actions')),
    };
  });
  console.log('AI preview vertical gaps (px):', JSON.stringify(verticalGaps));
  for (const [adjacentElements, pixels] of Object.entries(verticalGaps)) {
    expect(pixels, `${adjacentElements} must have at least 8px of vertical spacing`).toBeGreaterThanOrEqual(8);
  }
  await page.getByRole('button', { name: '查看全部', exact: true }).click();
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(0)).toContainText('Existing translation');
  await expect(rows.nth(0).locator('input[type="checkbox"]')).not.toBeChecked();
  await expect(rows.nth(0).locator('input[type="checkbox"]')).toBeDisabled();
  await expect(rows.nth(0)).toContainText('没有变化');
  await expect(rows.nth(1).locator('input[type="checkbox"]')).toBeChecked();
  await expect(rows.nth(2).locator('input[type="checkbox"]')).toBeChecked();
  await expect(rows.nth(3).locator('input[type="checkbox"]')).toBeDisabled();
  await expect(rows.nth(3)).toContainText('原字幕已修改或删除');
  await rows.nth(0).locator('summary').click();
  const existingDraft = rows.nth(0).locator('textarea');
  const existingEditorNode = await existingDraft.elementHandle();
  await existingDraft.fill('Edited existing translation draft');
  await expect(rows.nth(0).locator('input[type="checkbox"]')).toBeEnabled();
  await expect(rows.nth(0)).not.toContainText('没有变化');
  expect(await existingEditorNode.evaluate(node => node === document.activeElement)).toBe(true);
  expect(await existingDraft.evaluate(node => node.selectionStart)).toBe('Edited existing translation draft'.length);
  await rows.nth(0).locator('input[type="checkbox"]').check();
  await existingDraft.fill('');
  await expect(rows.nth(0).locator('input[type="checkbox"]')).toBeDisabled();
  await expect(rows.nth(0).locator('input[type="checkbox"]')).not.toBeChecked();
  await expect(rows.nth(0)).toContainText('模型未返回有效结果');
  await existingDraft.fill('Edited existing translation draft');
  await expect(rows.nth(0).locator('input[type="checkbox"]')).toBeEnabled();
  await expect(rows.nth(0).locator('input[type="checkbox"]')).not.toBeChecked();
  await rows.nth(1).locator('summary').click();
  await rows.nth(1).locator('textarea').fill('User edited second translation');
  await rows.nth(1).locator('summary').click();
  await expect(rows.nth(1).locator('textarea')).not.toBeVisible();
  await rows.nth(1).locator('summary').click();
  await expect(rows.nth(1).locator('textarea')).toHaveValue('User edited second translation');
  await rows.nth(2).locator('input[type="checkbox"]').uncheck();
  await expect(page.locator('#ai-preview-apply')).toHaveText('应用勾选 1 条');
  await page.locator('#ai-preview-close').click();
  await openSuggestions(page);
  await expect(rows.nth(1).locator('textarea')).toBeVisible();
  await expect(rows.nth(1).locator('textarea')).toHaveValue('User edited second translation');
  await expect(rows.nth(2).locator('input[type="checkbox"]')).not.toBeChecked();
  await page.locator('#ai-preview-apply').click();
  await expect(rows).toHaveCount(3);
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments.map(({ text }) => text)))
    .toEqual(['Existing translation', 'User edited second translation']);
  expect(await page.evaluate(() => MaweBoot.DATA.bindings.length)).toBe(2);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[3].text)).toBe('人工修改后的第四句');
  await expect(page.locator('#ai-preview-apply')).toBeDisabled();
  await expect(rows.nth(2).locator('textarea')).toHaveValue('Stale fourth suggestion');
  expect(await page.evaluate(() => MaweAiPreview.hasPending())).toBe(true);
  await page.locator('#ai-preview-discard').click();
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments.map(({ text }) => text)))
    .toEqual(['Existing translation']);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[3].text)).toBe('人工修改后的第四句');
});

const productionTest = test.extend({
  productionUrl: async ({}, use) => {
    const production = await startBlankServer(await findFreePort(), join(directory, 'production-settings'), {
      production: true, isolateAiSettings: true,
    });
    try { await use(production.url); }
    finally { await production.stop(); }
  },
});

productionTest('生产入口启动时 AI 设置读取失败，进入设置页后可重试', async ({ page, productionUrl }) => {
  await disableOnboarding(page);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  let calls = 0;
  await page.route('**/api/ai/settings', route => {
    calls += 1;
    if (calls === 1) return route.fulfill({ status: 503, json: { ok: false, error: '暂时无法读取' } });
    return route.fulfill({ json: mockProviderSettings });
  });
  await page.goto(productionUrl);
  await expect.poll(() => calls).toBe(1);
  await expect(page.locator('#ai-settings-status')).toHaveText('暂时无法读取');
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  await expect.poll(() => calls).toBe(2);
  await expect(page.locator('#ai-provider-select')).toHaveValue('custom');
  await expect(page.locator('#ai-settings-status')).toHaveText('');
  await expect(page.locator('#ai-feature-toggle')).not.toBeChecked();
  await page.locator('#ai-feature-toggle').check();
  await expect(page.locator('#ai-feature-toggle')).toBeChecked();
  expect(await page.evaluate(() => Object.hasOwn(window, 'MaweAi'))).toBe(false);
  const gap = await page.locator('.ai-settings-actions:has(#ai-settings-save)').evaluate(actions =>
    actions.children[1].getBoundingClientRect().left - actions.children[0].getBoundingClientRect().right);
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.locator('#editor-settings-panel').screenshot({ path: test.info().outputPath('ai-settings.png') });
  expect(errors).toEqual([]);
});

test('自定义提示词在四种界面语言下都披露请求发送范围', async ({ page }) => {
  await disableOnboarding(page);
  for (const [lang, notice] of [
    ['zh', '执行对应文字任务时随请求发送给所选 AI 供应商'],
    ['zh-TW', '執行對應文字任務時隨請求傳給所選 AI 供應商'],
    ['ja', '該当するテキスト処理時に選択した AI プロバイダーへ送信'],
    ['en', 'sent to your chosen AI provider with the relevant text requests'],
  ]) {
    await page.goto(`${server.url}?lang=${lang}`);
    await page.waitForFunction(() => Boolean(window.MaweAiTextTasks));
    await page.evaluate(() => MaweAiTextTasks.openPromptsModal());
    await expect(page.locator('#ai-prompts-modal')).toBeVisible();
    await expect(page.locator('#ai-prompts-modal')).toContainText(notice);
  }
});

test('prompt dismissal protects unsaved edits and returns to the opener', async ({ page }, info) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweAiTextTasks));
  const entry = page.locator('#command-palette-open');
  const panel = page.locator('#ai-prompts-modal');
  await entry.focus();
  await page.evaluate(() => MaweAiTextTasks.openPromptsModal());
  const input = panel.locator('#ai-prompt-bold');
  await expect(input).toBeFocused();
  await input.fill('尚未保存');
  const prompts = [];
  page.on('dialog', async dialog => {
    prompts.push(dialog.message());
    if (prompts.length === 1) await dialog.dismiss();
    else await dialog.accept();
  });
  await page.mouse.click(4, 4);
  await expect(panel).toBeVisible();
  await expect(input).toHaveValue('尚未保存');
  await panel.screenshot({ path: info.outputPath('prompt-close.png') });
  await panel.locator('#ai-prompts-close').click();
  await expect(panel).toBeHidden();
  await expect(entry).toBeFocused();
  await page.evaluate(() => MaweAiTextTasks.openPromptsModal());
  await expect(input).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  expect(prompts).toEqual(['放弃未保存的提示词修改？', '放弃未保存的提示词修改？']);
});

test('submitting cancellation failure keeps the original task recoverable', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweAiTasks));
  let submitRoute;
  let cancelCount = 0;
  let submitCount = 0;
  await page.route('**/api/ai/task', route => {
    submitCount += 1;
    submitRoute = route;
  });
  await page.route('**/api/ai/task/cancel', route => {
    cancelCount += 1;
    return cancelCount === 1 ? route.abort('failed') : route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: {
    ok: true, tasks: [{ id: 'late-task', status: 'running', stage: 'waiting_provider' }],
  } }));
  await page.evaluate(() => {
    window.cancelOutcome = 'pending';
    MaweAiTasks.begin('ai-bold').then(
      () => { window.cancelOutcome = 'done'; },
      error => { window.cancelOutcome = error.message; },
    );
  });
  await expect.poll(() => submitCount).toBe(1);
  await page.locator('#ai-task-progress-cancel').click();
  expect(await page.evaluate(() => window.cancelOutcome)).toBe('pending');
  await submitRoute.fulfill({ json: { ok: true, task: { id: 'late-task', status: 'queued' } } });
  await expect(page.locator('#ai-task-progress-retry')).toBeVisible();
  expect(await page.evaluate(() => MaweAiTasks.active?.id)).toBe('late-task');
  expect(await page.evaluate(() => window.cancelOutcome)).toBe('pending');
  await page.locator('#ai-task-progress-retry').click();
  await expect.poll(() => page.evaluate(() => MaweAiTasks.active?.phase)).toBe('running');
  await page.locator('#ai-task-progress-cancel').click();
  await expect.poll(() => page.evaluate(() => MaweAiTasks.active)).toBeNull();
  expect(await page.evaluate(() => window.cancelOutcome)).toContain('已取消');
  expect(submitCount).toBe(1);
  expect(cancelCount).toBe(2);
});

test('波形核验拖动断点、手改并跳过过期字幕', async ({ page }, info) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => !!window.MaweCoreState?.waveformEditor);
  const current = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(s => [s.text, s.start, s.end]));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 0, end: 3000, text: '我在上海', items: [
        { text: '我', start: 0, end: 500 }, { text: '在', start: 500, end: 1200 },
        { text: '上海', start: 1200, end: 3000 },
      ] },
      { id: 'b', start: 3100, end: 5600, text: '明天出发' },
    ] }, 'review.mosp');
    MaweSettings.updateEditorSettings({ aiEnabled: true, autoSaveProject: false });
    MaweSelection.selectRange(0, 1);
  });
  await page.route('**/api/ai/task', route => route.fulfill({ json: { ok: true, task: { id: 'split-edit', status: 'queued' } } }));
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true, tasks: [
    { id: 'split-edit', status: 'done', result: { texts: { a: '我⎪在上海', b: '明天⎪出发' } } },
  ] } }));
  await page.evaluate(() => MaweAiStructureTasks.runSuggestSplit([0, 1]));
  await page.locator('#ai-preview-open').click();
  const modal = page.locator('#ai-preview-dialog');
  await expect(modal.locator('.arl-text')).toHaveText(['我', '在上海']);
  await modal.locator('.arl-text').last().click();
  await modal.locator('.arl-input').fill('在深圳');
  await modal.locator('.arl-input').press('Enter');
  const drag = async (fraction, free = false) => {
    const h = await modal.locator('.arl-handle').boundingBox(), wave = await modal.locator('.arl-wave').boundingBox();
    if (free) await page.keyboard.down('Alt');
    await page.mouse.move(h.x + h.width / 2, h.y + 8);
    await page.mouse.down();
    await page.mouse.move(wave.x + fraction * wave.width, h.y + 10, { steps: 7 });
    await page.mouse.up();
    if (free) await page.keyboard.up('Alt');
  };
  await drag(0, true);
  await expect(modal.locator('.arl-duration').first()).toHaveText('0.10 s');
  await modal.locator('.arl-footer button').nth(2).click();
  await drag(.44);
  await expect(modal.locator('.arl-text')).toHaveText(['我在', '深圳']);
  const handle = modal.locator('.arl-handle');
  await handle.click();
  await expect(handle).toBeFocused();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(handle).toHaveAttribute('aria-label', /01\.201$/);
  await expect(handle).toBeFocused();
  await page.keyboard.press('Alt+ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(handle).toHaveAttribute('aria-label', /01\.190$/);
  await page.keyboard.press('ArrowRight');
  await expect(handle).toHaveAttribute('aria-label', /01\.200$/);
  await drag(.49, true);
  await expect(modal.locator('.arl-duration').first()).toHaveText(/1\.4[67] s/);
  await modal.locator('.arl-footer button').nth(2).click();
  await expect(modal.locator('.arl-duration').first()).toHaveText('1.20 s');
  await page.keyboard.press('g');
  await expect(modal.locator('.arl-text')).toHaveText(['明天', '出发']);
  await page.keyboard.press('w');
  await expect(modal.locator('.arl-text')).toHaveText(['我在', '深圳']);
  await modal.screenshot({ path: info.outputPath('split-edit.png') });
  await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].text = '另有安排'; });
  await page.locator('#ai-preview-apply').click();
  await expect.poll(current).toEqual([['我在', 0, 1200], ['深圳', 1200, 3000], ['另有安排', 3100, 5600]]);
  expect(await page.evaluate(() => {
    const [left, right] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    return [left.items.at(-1).end, right.items[0].start, right.items[0].text];
  })).toEqual([1200, 1200, '深圳']);
});
