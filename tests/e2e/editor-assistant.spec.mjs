import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { disableLauncherStartupCard, openLauncherStorageFixture } from './launcher-ready.mjs';
import { cleanupTempDir, disableOnboarding, findFreePort, generateWav, makeTempDir, startBlankServer } from './helpers.mjs';

let directory, server;
test.beforeAll(async () => {
  directory = makeTempDir('editor-assistant');
  server = await startBlankServer(await findFreePort(), join(directory, 'settings'), { isolateAiSettings: true });
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(directory); });

async function start(page, results, jev = { provider: 'typesafe', model: 'jev-latest', hasApiKey: true }) {
  const calls = [], saved = new Map(), terms = [];
  await disableOnboarding(page);
  await page.route('**/api/ai/settings', route => route.fulfill({ json: { ok: true, jev, providerId: 'custom', providers: [
    { id: 'custom', label: 'Test', model: '本机示例模型', baseUrl: 'http://127.0.0.1:1234/v1', reasoningMode: 'auto' },
  ] } }));
  await page.route('**/api/ai/library', route => {
    const { action, payload } = route.request().postDataJSON();
    if (action === 'save_combo_preset') saved.set(payload.name, payload.parameters);
    if (action === 'save_review_term') terms.push(payload);
    return route.fulfill({ json: { ok: true, parameters: saved.get(payload.name), name: payload.name, terms,
      presets: [...saved.keys()].map(name => ({ name, valid: true })) } });
  });
  await page.route('**/api/ai/task', route => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, task: { id: String(calls.length), status: 'queued' } } });
  });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: {
    ok: true, tasks: calls.map(({ kind }, i) => ({ id: String(i + 1), status: 'done',
      result: kind === 'ai-chat' ? { answer: '在改字幕中点拆分字幕，检查断点后应用。', references: [{ section: '编辑器指南', text: '主轨字幕拆分方法' }] }
        : kind === 'jev-spacing' ? { separator: ' ' }
        : kind === 'ai-combo' ? { decisions: [{ action: 'resegment' }, { action: 'resegment' }], segments: [
          { id: 'a', start: 1000, end: 1400, text: '试试' },
          { id: 'a-combo-1', start: 1510, end: 2300, text: '达芬奇' },
          { id: 'b', start: 2300, end: 3000, text: '的剪辑工具' },
        ] } : { texts: results ?? { a: '试试达芬奇', b: '的剪辑工具' } },
    })),
  } }));
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.evaluate(() => {
    MaweSettings.updateEditorSettings({ autoSaveProject: false });
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 1000, end: 2000, text: '试试达分奇' },
      { id: 'b', start: 2000, end: 3000, text: '的剪辑工具' },
    ] }, '课堂.mosp');
    MaweSelection.selectRange(0, 1);
  });
  const prefs = await page.evaluate(() => MaweBoot.SERVER_CONFIG.aiPreferences);
  if (!prefs.aiEnabled) await expect(page.locator('#moy-assistant')).toBeHidden();
  else await expect(page.locator('#moy-assistant')).toBeVisible();
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  await page.locator('#ai-feature-toggle').check();
  await expect(page.locator('#ai-assistant-toggle')).toHaveCount(0);
  await page.locator('#editor-settings-close').click();
  await expect(page.locator('#moy-assistant')).toBeVisible();
  await expect.poll(() => page.locator('#moy-assistant img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  return { calls, saved, terms };
}
const cues = page => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(c => c.text));

test('Jev settings survive reload in the isolated server without saving the chat draft', async ({ page }) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  async function openSettings() {
    await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
    await page.locator('#editor-settings-toggle').click();
    await page.locator('#editor-settings-tab-ai').click();
    await page.locator('#ai-feature-toggle').check();
    await page.locator('#jev-settings summary').click();
  }
  await openSettings();
  await expect(page.locator('#jev-empty')).toBeVisible();
  await page.locator('#ai-model-input').fill('unsaved-demo');
  await expect(page.locator('#jev-provider')).toHaveValue('deepseek');
  await expect(page.locator('#jev-reasoning')).toHaveValue('low');
  await page.locator('#jev-provider').selectOption('bailian');
  await expect(page.locator('#jev-missing')).toBeVisible();
  await expect(page.locator('#jev-key')).toBeHidden();
  await page.locator('#jev-provider').selectOption('typesafe');
  await expect(page.locator('#jev-auto-spacing')).not.toBeChecked();
  await page.locator('#jev-key').fill('fake-verified');
  await page.locator('#jev-auto-spacing').check();
  const response = page.waitForResponse(r => r.url().endsWith('/api/ai/settings') && r.request().method() === 'POST');
  await page.locator('#jev-save').click();
  const saved = await (await response).json();
  expect(saved.jev).toMatchObject({ provider: 'typesafe', model: 'jev-latest', hasApiKey: true });
  expect(JSON.stringify(saved)).not.toContain('fake-verified');
  expect(saved.model).not.toBe('unsaved-demo');
  await expect(page.locator('#ai-model-input')).toHaveValue('unsaved-demo');
  await page.reload();
  await openSettings();
  await expect(page.locator('#jev-ready')).toBeVisible();
  await expect(page.locator('#jev-key')).toHaveValue('');
  await expect(page.locator('#jev-auto-spacing')).toBeChecked();
  await page.locator('#jev-provider').selectOption('bailian');
  await expect(page.locator('#jev-missing')).toBeVisible();
  await expect(page.locator('#jev-clear')).toBeHidden();
  await expect(page.locator('#jev-auto-spacing')).not.toBeChecked();
  await page.locator('#jev-save').click();
  await expect(page.locator('#jev-saved')).toBeVisible();
  await page.reload();
  await openSettings();
  await expect(page.locator('#jev-provider')).toHaveValue('bailian');
  await expect(page.locator('#jev-model')).toHaveValue('decision-model');
  await expect(page.locator('#jev-key')).toBeHidden();
  await page.locator('#jev-provider').selectOption('typesafe');
  await expect(page.locator('#jev-ready')).toBeVisible();
  page.once('dialog', d => d.accept());
  await page.locator('#jev-clear').click();
  await expect(page.locator('#jev-empty')).toBeVisible();
});

test('Jev automatic spacing applies C and adjacent shortcuts without preview, preserves quick edit and undo', async ({ page }) => {
  const host = 'trial.cn-beijing.maas.aliyuncs.com';
  const { calls } = await start(page, undefined, { provider: 'bailian', model: 'decision-model',
    hasApiKey: true, hasBailianKey: true, bailianHost: host, autoSpacing: true });
  await page.keyboard.press('c');
  await expect.poll(() => cues(page)).toEqual(['试试达分奇 的剪辑工具']);
  expect(calls).toHaveLength(1);
  expect(calls[0].payload).toEqual({ automatic: true, expectedProvider: 'bailian', expectedModel: 'decision-model',
    expectedHost: host, left: '试试达分奇', right: '的剪辑工具' });
  await expect(page.locator('#ai-preview-open')).toBeHidden();
  const toast = page.locator('#hint-stack .hint-card').filter({hasText: 'AI 智能合并（空格分隔）'});
  await expect(toast.locator('.hint-detail')).toHaveText('试试达分奇 的剪辑工具');
  await expect(page.locator('#ai-task-progress')).toBeHidden();
  const quick = page.locator('.waveform-cue-quick-edit textarea');
  await expect(quick).toBeVisible();
  expect(await quick.evaluate(el => el.selectionStart)).toBe('试试达分奇 '.length);
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    MaweHistory.performUndo();
    MaweSettings.updateEditorSettings({ quickEditAfterMerge: false });
    MaweSelection.selectOnly(1);
  });
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: [{ id: '2', status: 'done', result: { separator: '' } }] } }));
  await page.keyboard.press('Control+Shift+a');
  await expect.poll(() => cues(page)).toEqual(['试试达分奇的剪辑工具']);
  await expect(quick).toBeHidden();
  const joined = page.locator('#hint-stack .hint-card').filter({hasText:'AI 智能合并（直接合并）'});
  await expect(joined.locator('.hint-detail')).toHaveText('试试达分奇的剪辑工具');
  await expect(joined.locator('.hint-undo')).toHaveCount(0);
  expect(calls).toHaveLength(2);
});

test('Jev toast removes just the new space, retaining the merged cue and its timings', async ({ page }, info) => {
  const { calls } = await start(page, undefined, { provider: 'typesafe', model: 'jev-latest', hasApiKey: true, autoSpacing: true });
  await page.evaluate(() => {
    const segments = [
      { id:'a', text:'New York', start:1000, end:2000 }, { id:'b', text:'City Hall', start:2000, end:3000 },
    ].map(cue => ({ ...cue, items: [{ text:cue.text, start:cue.start, end:cue.end }] }));
    MaweProjectLoad.applyCanonicalProject({schema:'moy.asr.project.v1', media:'', segments}, 'demo.mosp');
    MaweSelection.selectRange(0, 1);
  });
  await page.keyboard.press('c');
  const toast = page.locator('#hint-stack .hint-card').filter({hasText:'AI 智能合并（空格分隔）'});
  await expect(toast.locator('.hint-detail')).toHaveText('New York City Hall');
  await toast.screenshot({path: info.outputPath('spacing-toast.png')});
  await toast.getByRole('button', {name:'撤销', exact:true}).click();
  await expect.poll(() => cues(page)).toEqual(['New YorkCity Hall']);
  await expect(page.locator('#cue-panel-text')).toHaveValue('New YorkCity Hall');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0])).toMatchObject({
    start: 1000, end: 3000, items:[{text:'New York', start:1000, end:2000}, {text:'City Hall', start:2000, end:3000}],
  });
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await cues(page)).toEqual(['New York City Hall']);
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await cues(page)).toEqual(['New York','City Hall']);
  expect(calls).toHaveLength(1);
});

test('Jev toast never removes a space after newer edits', async ({ page }) => {
  await start(page, undefined, { provider: 'typesafe', model: 'jev-latest', hasApiKey: true, autoSpacing: true });
  await page.evaluate(() => MaweSettings.updateEditorSettings({ quickEditAfterMerge: false }));
  await page.keyboard.press('c');
  const undo = page.locator('#hint-stack .hint-undo');
  await expect(undo).toBeEnabled();
  await page.locator('#cue-panel-text').fill('保留 手动输入');
  await page.locator('#cue-panel-text').press('Tab');
  await expect(undo).toBeDisabled();
  expect(await cues(page)).toEqual(['保留 手动输入']);
});

test('Jev automatic spacing ignores a late decision after an edit and honors local fallback', async ({ page }) => {
  const { calls } = await start(page, undefined, { provider: 'typesafe', model: 'jev-latest', hasApiKey: true, autoSpacing: true });
  await page.evaluate(() => MaweSettings.updateEditorSettings({ quickEditAfterMerge: false }));
  let done = false;
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: [{ id: String(calls.length), status: done ? 'done' : 'running',
      result: calls.length === 1 ? { separator: ' ' } : { useLocal: true } }] } }));
  await page.keyboard.press('c');
  expect(await cues(page)).toEqual(['试试达分奇的剪辑工具']);
  await expect.poll(() => calls.length).toBe(1);
  await page.locator('#cue-panel-text').fill('手动修改');
  await page.locator('#cue-panel-text').press('Tab');
  await expect(page.locator('#ai-task-progress')).toBeVisible();
  done = true;
  await expect(page.locator('#ai-task-progress')).toBeHidden();
  expect(await cues(page)).toEqual(['手动修改']);
  expect(calls).toHaveLength(1);
  await page.evaluate(() => {
    MaweHistory.performUndo();
    MaweHistory.performUndo();
    MaweSelection.selectRange(0, 1);
  });
  await page.keyboard.press('c');
  await expect.poll(() => calls.length).toBe(2);
  await expect(page.locator('#hint-stack')).toContainText('AI 未给出判断');
  expect(await cues(page)).toEqual(['试试达分奇的剪辑工具']);
});

test('delayed spacing updates the local junction but never an edited quick popup or undone merge', async ({ page }) => {
  const { calls } = await start(page, undefined, { provider: 'typesafe', model: 'jev-latest', hasApiKey: true, autoSpacing: true });
  let done = false;
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: [{ id: String(calls.length), status: done ? 'done' : 'running', result: { separator: ' ' } }] } }));
  const quick = page.locator('.waveform-cue-quick-edit textarea');
  for (const action of ['apply', 'undo', 'edit']) {
    done = false;
    await page.evaluate(() => MaweSelection.selectRange(0, 1));
    await page.keyboard.press('c');
    expect(await cues(page)).toEqual(['试试达分奇的剪辑工具']);
    await expect(quick).toHaveValue('试试达分奇的剪辑工具');
    if (action === 'edit') await quick.fill('保留此次修改');
    if (action === 'undo') await quick.press('Control+z');
    await expect(page.locator('#ai-task-progress')).toBeVisible();
    done = true;
    await expect(page.locator('#ai-task-progress')).toBeHidden();
    if (action === 'edit') {
      await expect(quick).toHaveValue('保留此次修改');
      await quick.press('Escape');
      expect(await cues(page)).toEqual(['保留此次修改']);
      break;
    }
    if (action === 'apply') {
      await expect(quick).toHaveValue('试试达分奇 的剪辑工具');
      await quick.press('Escape');
      await page.evaluate(() => MaweHistory.performUndo());
    }
    expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  }
});

test('queued spacing keeps both merges immediate and leaves the newer quick edit alone', async ({ page }) => {
  const { calls } = await start(page, undefined, { provider: 'typesafe', model: 'jev-latest', hasApiKey: true, autoSpacing: true });
  let done = false;
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: [{ id: String(calls.length), status: done ? 'done' : 'running', result: { separator: ' ' } }] } }));
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '',
      segments: ['一', '二', '三', '四'].map((text, index) => ({
        id: 'cue-' + index, start: index * 1000, end: (index + 1) * 1000, text,
      })),
    }, '连续合并.mosp');
    MaweSelection.selectRange(0, 1);
  });
  const quick = page.locator('.waveform-cue-quick-edit textarea');
  await page.keyboard.press('c');
  await expect(quick).toHaveValue('一二');
  await quick.press('Escape');
  await expect.poll(() => calls.length).toBe(1);
  await page.evaluate(() => {
    MaweSelection.selectOnly(1);
    MaweSelection.selectRange(1, 2);
  });
  await page.keyboard.press('c');
  await expect(quick).toHaveValue('三四');
  expect(await cues(page)).toEqual(['一二', '三四']);
  await quick.fill('第二处手动输入');
  done = true;
  await expect.poll(() => calls.length).toBe(2);
  await page.waitForFunction(() => !MaweAiTasks.active);
  expect(await cues(page)).toEqual(['一 二', '三四']);
  await expect(quick).toHaveValue('第二处手动输入');
  await quick.press('Escape');
  expect(await cues(page)).toEqual(['一 二', '第二处手动输入']);
});

test('delayed direct join removes the configured local space and ignores a replacement project', async ({ page }) => {
  const { calls } = await start(page, undefined, { provider: 'typesafe', model: 'jev-latest', hasApiKey: true, autoSpacing: true });
  await page.evaluate(() => MaweSettings.updateEditorSettings({
    quickEditAfterMerge: false, mergeJoinTextContinuous: ' ', mergeJoinTextWord: ' ',
  }));
  let done = false;
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: [{ id: String(calls.length), status: done ? 'done' : 'running', result: { separator: '' } }] } }));
  for (const switchProject of [false, true]) {
    done = false;
    await page.evaluate(() => MaweSelection.selectRange(0, 1));
    await page.keyboard.press('c');
    expect(await cues(page)).toEqual(['试试达分奇 的剪辑工具']);
    await expect(page.locator('#ai-task-progress')).toBeVisible();
    if (switchProject) {
      await page.evaluate(() => MaweProjectLoad.applyCanonicalProject({
        schema: 'moy.asr.project.v1', media: '', segments: [{ id: 'a', text: '保留新工程', start: 1000, end: 3000 }],
      }, 'other.mosp'));
    }
    done = true;
    await expect(page.locator('#ai-task-progress')).toBeHidden();
    expect(await cues(page)).toEqual([switchProject ? '保留新工程' : '试试达分奇的剪辑工具']);
    if (!switchProject) {
      await page.evaluate(() => MaweHistory.performUndo());
      expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
    }
  }
});

test('Jev automatic spacing limits disclosure and cancellation retains the local merge', async ({ page }) => {
  const { calls } = await start(page, undefined, { provider: 'typesafe', model: 'jev-latest', hasApiKey: true, autoSpacing: true });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true, tasks: [{ id: '1', status: 'running' }] } }));
  await page.route('**/api/ai/task/cancel', route => route.fulfill({ json: { ok: true } }));
  const left = 'private' + '🎬'.repeat(48), right = 'x'.repeat(48) + 'private';
  await page.evaluate(([left, right]) => {
    MaweProjectLoad.applyCanonicalProject({schema:'moy.asr.project.v1', media:'', segments:[
      { id:'a', text:left, start:1000, end:2000 }, { id:'b', text:right, start:2000, end:3000 },
    ]}, 'demo.mosp');
    MaweSelection.selectRange(0, 1);
  }, [left, right]);
  await page.keyboard.press('c');
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0].payload).toMatchObject({ left: '🎬'.repeat(48), right: 'x'.repeat(48) });
  expect(JSON.stringify(calls)).not.toContain('private');
  await page.locator('#ai-task-progress-cancel').click();
  await expect(page.locator('#ai-task-progress-label')).toContainText('已取消');
  expect(await cues(page)).toHaveLength(1);
  expect((await cues(page))[0].replace(' ', '')).toBe(left + right);
});

test('Jev automatic spacing skips existing whitespace, disabled AI and speaker conflicts', async ({ page }) => {
  const { calls } = await start(page, undefined, { provider: 'typesafe', model: 'jev-latest', hasApiKey: true, autoSpacing: true });
  await page.evaluate(() => {
    MaweSettings.updateEditorSettings({ quickEditAfterMerge: false });
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '试试达分奇 ';
  });
  await page.keyboard.press('c');
  expect(await cues(page)).toEqual(['试试达分奇 的剪辑工具']);
  await page.evaluate(() => {
    MaweHistory.performUndo();
    const [a,b] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    a.text = '试试达分奇';
    a.speaker = 'A';
    b.speaker = 'B';
    MaweSelection.selectRange(0, 1);
  });
  await page.keyboard.press('c');
  expect(await cues(page)).toHaveLength(2);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].speaker = 'A';
    MaweSettings.updateEditorSettings({ aiEnabled: false });
  });
  await page.keyboard.press('c');
  expect(await cues(page)).toHaveLength(1);
  expect(calls).toHaveLength(0);
});

test('Bailian shows the selected workspace before manual preview without a confirmation popup', async ({ page }, info) => {
  const host = 'llm-example.cn-beijing.maas.aliyuncs.com';
  const { calls } = await start(page, undefined, { provider: 'bailian', model: 'decision-model',
    hasApiKey: true, hasBailianKey: true, bailianHost: host, hasTypeSafeKey: false });
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  await page.locator('#jev-settings summary').click();
  await expect(page.locator('#jev-reuse')).toBeVisible();
  expect(await page.locator('#jev-settings').innerText()).not.toMatch(/工作空间|aliyuncs|地域/);
  await expect(page.locator('#jev-key')).toBeHidden();
  await expect(page.locator('#jev-model')).toHaveJSProperty('readOnly', true);
  await page.locator('#jev-settings').screenshot({path:info.outputPath('bailian-editor.png')});
  await page.locator('#editor-settings-close').click();
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  const actions = page.locator('.ctxmenu-submenu.ai-actions');
  await actions.hover();
  const entry = actions.getByRole('button', { name: /智能判断合并/ });
  const hint = await entry.evaluate(el => el.title || el.dataset.title);
  expect(hint).toContain(host);
  expect(hint).toContain('decision-model');
  expect(hint).toContain('48');
  await entry.click();
  await page.locator('#ai-preview-open').click();
  expect(calls[0].payload).toMatchObject({expectedProvider:'bailian',expectedModel:'decision-model',expectedHost:host});
  expect(calls[0].payload).not.toHaveProperty('apiKey');
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['试试达分奇 的剪辑工具']);
});

test('Jev manual preview shows the separator before applying and undoes both cues', async ({ page }, info) => {
  const { calls } = await start(page);
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  await page.locator('#jev-settings summary').click();
  await expect(page.locator('#jev-ready')).toBeVisible();
  const gap = await page.locator('#jev-key').evaluate(el => el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.mouse.move(1, 1);
  await page.locator('#jev-settings').screenshot({ path: info.outputPath('editor-jev.png') });
  await page.locator('#editor-settings-panel').screenshot({ path: info.outputPath('editor-models.png') });
  await page.locator('#editor-settings-close').click();
  await page.evaluate(() => MaweContextMenus.showContextMenu(100, 100, 0));
  const actions = page.locator('.ctxmenu-submenu.ai-actions');
  await actions.hover();
  await actions.getByRole('button', { name: /智能判断合并/ }).click();
  await page.locator('#ai-preview-open').click();
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ kind: 'jev-spacing', payload: { left: '试试达分奇', right: '的剪辑工具' } });
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['试试达分奇 的剪辑工具']);
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
});

test('Editor AI controls stay aligned and accessible in both settings widths', async ({ page }, info) => {
  await start(page);
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  const summary = page.locator('#jev-settings summary');
  await expect(summary).toBeInViewport({ ratio: 1 });
  await page.locator('#editor-settings-panel').screenshot({ path: info.outputPath('ai-panel.png') });
  for (const width of [720, 510]) {
    await page.locator('#editor-settings-panel').evaluate((panel, width) => { panel.style.width = width + 'px'; }, width);
    await summary.scrollIntoViewIfNeeded();
    const bounds = await summary.boundingBox();
    for (const open of [true, false]) {
      await page.mouse.click(bounds.x + 26, bounds.y + 22);
      await expect(page.locator('#jev-settings')).toHaveJSProperty('open', open);
      expect((await summary.boundingBox()).y).toBeCloseTo(bounds.y, 0);
    }
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(summary).toBeFocused();
    for (const field of ['#jev-key', '#jev-model', '#ai-api-key-input', '#ai-model-input']) {
      const gap = await page.locator(field).evaluate(el => el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom);
      expect(gap).toBeGreaterThanOrEqual(8);
    }
    await expect(page.locator('#jev-obtain')).toHaveAttribute('href', 'https://console.typesafe.ai/');
    await page.locator('#jev-settings').scrollIntoViewIfNeeded();
    expect(await page.locator('#editor-settings-page-ai').evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    for (const theme of ['light','dark']) {
      await page.evaluate(t => { document.documentElement.dataset.theme = t; }, theme);
      await page.locator('#jev-settings').screenshot({ path: info.outputPath('editor-' + width + '-' + theme + '.png'), animations: 'disabled' });
    }
    await summary.evaluate(el => el.scrollIntoView({ block: 'start' }));
    const scrolled = await summary.boundingBox();
    await page.keyboard.press('Space');
    await expect(page.locator('#jev-settings')).toHaveJSProperty('open', false);
    await expect(summary).toBeFocused();
    expect((await summary.boundingBox()).y).toBeCloseTo(scrolled.y, 0);
    for (const open of [true, false]) {
      await page.mouse.click(scrolled.x + 26, scrolled.y + 22);
      await expect(page.locator('#jev-settings')).toHaveJSProperty('open', open);
      expect((await summary.boundingBox()).y).toBeCloseTo(scrolled.y, 0);
    }
  }
});

test('Launcher and Editor refresh saved models on focus without sending drafts or stale requests', async ({ page, context }, info) => {
  const { calls } = await start(page);
  const shared = { id: 'custom', label: 'Test', model: 'first', baseUrl: 'http://127.0.0.1:1234/v1', reasoningMode: 'auto' };
  await page.route('**/api/ai/settings', route => {
    if (route.request().method() === 'POST') shared.model = route.request().postDataJSON().model;
    return route.fulfill({ json: { ok: true, providerId: shared.id, providers: [shared] } });
  });
  const launcher = await context.newPage();
  await disableLauncherStartupCard(launcher);
  await openLauncherStorageFixture(launcher, launcherFixtureUrl());
  await launcher.exposeFunction('sharedProvider', model => {
    if (model) shared.model = model;
    return shared;
  });
  await launcher.evaluate(() => {
    const app = window.MAWLauncher, original = app.callBackend;
    window.submitted = [];
    app.callBackend = async (method, payload) => {
      if (method === 'run_llm_postprocess') {
        window.submitted.push(payload);
        return { ok: false, code: 'toolbox_failed', detail: 'end of fixture' };
      }
      const result = await original(method, payload);
      if (method === 'get_config') Object.assign(result.postprocessProviders.find(p => p.id === 'custom'), await window.sharedProvider());
      if (method === 'save_postprocess_settings' && result.ok) await window.sharedProvider(payload.model);
      return result;
    };
    app.openToolboxAiProcessing();
  });
  const focus = async target => {
    await target.bringToFront();
    await target.evaluate(() => window.dispatchEvent(new Event('focus')));
  };
  await launcher.locator('#toolboxProofreadTab').click();
  await launcher.locator('#openLlmSettings').click();
  await launcher.locator('#llmProvider').selectOption('custom');
  await focus(launcher);
  await expect(launcher.locator('#llmModel')).toHaveValue('first');
  await launcher.locator('#llmModel').fill('from-launcher');
  await launcher.locator('#saveLlmSettings').click();
  await expect.poll(() => shared.model).toBe('from-launcher');
  await focus(page);
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  await expect(page.locator('#ai-model-input')).toHaveValue('from-launcher');
  await page.locator('#ai-model-input').fill('from-editor');
  shared.model = 'external';
  await page.evaluate(() => new Promise(resolve => {
    document.addEventListener('mawe:ai-settings-updated', () => resolve(), { once: true });
    window.dispatchEvent(new Event('focus'));
  }));
  await expect(page.locator('#ai-model-input')).toHaveValue('from-editor');
  await page.locator('#ai-settings-save').click();
  await expect.poll(() => shared.model).toBe('from-editor');
  await page.locator('#editor-settings-close').click();
  await focus(launcher);
  await expect(launcher.locator('#llmModel')).toHaveValue('from-editor');
  await launcher.locator('#llmModel').fill('unsaved');
  shared.model = 'updated';
  await focus(launcher);
  await expect(launcher.locator('#postprocessProvider option:checked')).toContainText('updated');
  await expect(launcher.locator('#llmModel')).toHaveValue('unsaved');
  await launcher.locator('#asrApiSheet footer button').click();
  await launcher.locator('#toolboxInputPath').fill('source.mosp');
  shared.model = 'late';
  await launcher.locator('#runLlmPostprocess').click();
  await expect(launcher.locator('#toolboxResultText')).toContainText('late');
  expect(await launcher.evaluate(() => window.submitted)).toEqual([]);
  await launcher.locator('#runLlmPostprocess').click();
  await expect.poll(() => launcher.evaluate(() => window.submitted[0]?.expectedModel)).toBe('late');
  await launcher.screenshot({ path: info.outputPath('shared-launcher.png') });
  await focus(page);
  await page.locator('#moy-assistant').click();
  await expect(page.locator('#moy-model')).toHaveText('Test · late');
  await page.locator('[data-moy-mode="chat"]').click();
  await page.locator('#moy-input').fill('如何核对字幕？');
  shared.model = 'latest';
  await page.locator('#moy-submit').click();
  await expect(page.locator('#moy-model')).toHaveText('Test · latest');
  await expect(page.locator('#moy-input')).toHaveValue('如何核对字幕？');
  expect(calls).toHaveLength(0);
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('shared-editor.png') });
  await page.locator('#moy-submit').click();
  await expect.poll(() => calls[0]?.payload.expectedModel).toBe('latest');
});

test('AI correction maps 欧 and 卡 to one Orca block just like a manual edit, including undo', async ({ page }) => {
  const before = '那最近用欧卡这款软件用了很久', after = before.replace('欧卡', 'Orca');
  const items = ['那', '最近', '用', '欧', '卡', '这款软件', '用了', '很久'].map((text, i) => ({
    text, start: 1000 + i * 300, end: 1280 + i * 300,
  }));
  await start(page, { a: after });
  await page.evaluate(({ before, items }) => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 1000, end: 3400, text: before, items },
    ] }, 'example.mosp');
    MaweSelection.selectOnly(0);
  }, { before, items });
  const timing = page.locator('#word-timing-quick-toggle');
  if (await timing.getAttribute('aria-pressed') !== 'true') await timing.click();
  const labels = page.locator('.waveform-word-block[data-segment-idx="0"] .waveform-word-label');
  const words = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items);
  const original = await words();
  const expected = [...original.slice(0, 3), {
    text: 'Orca', start: items[3].start, end: items[4].end,
    start_frame: original[3].start_frame, end_frame: original[4].end_frame,
  }, ...original.slice(5)];
  await expect(labels.filter({ hasText: /^欧$/ }).first()).toBeVisible();
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="edit"]').click();
  await page.locator('#moy-input').fill('把欧卡改成 Orca');
  await page.locator('#moy-submit').click();
  await page.locator('#ai-preview-open').click();
  await page.locator('#ai-preview-select-all').check();
  expect(await words()).toEqual(original);
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual([after]);
  expect(await words()).toEqual(expected);
  await expect(labels.filter({ hasText: /^Orca$/ }).first()).toBeVisible();
  await expect(labels.filter({ hasText: /^[欧卡]$/ })).toHaveCount(0);
  await expect(page.locator('#hint-stack')).not.toContainText('未随文本更新');
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await cues(page)).toEqual([before]);
  expect(await words()).toEqual(original);
  await page.locator('.cue[data-idx="0"]').click();
  const panel = page.locator('#cue-panel-text');
  await panel.fill(after);
  await panel.blur();
  expect(await words()).toEqual(expected);
});

async function captureDock(page, info, name) {
  const { width, height } = page.viewportSize();
  const dock = await page.locator('#moy-dock').boundingBox();
  const w = Math.min(width, Math.ceil(dock.width + 40)), h = Math.min(height, Math.ceil(dock.height + 36));
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled',
    clip: { x: width - w, y: height - h, width: w, height: h } });
}

test('Moy dock shows live task controls, stacks pending work and respects reduced motion', async ({ page }, info) => {
  await start(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  let running = true;
  await page.route('**/api/ai/tasks', route => running ? route.fulfill({ json: {
    ok: true, tasks: [{ id: '1', status: 'running', stage: 'waiting_provider', percent: 30 }],
  } }) : route.fallback());
  const dock = page.locator('#moy-dock'), panel = page.locator('#moy-dialog');
  const moy = dock.locator('#moy-assistant'), task = dock.locator('#ai-task-progress');
  await moy.click();
  const spacing = await panel.evaluate(el => {
    const boxes = ['.moy-tabs', '.moy-scope', '.moy-quick', '#moy-input', '.actions', '#moy-disclosure']
      .map(selector => el.querySelector(selector).getBoundingClientRect());
    return boxes.slice(1).map((box, i) => box.top - boxes[i].bottom);
  });
  expect(Math.min(...spacing)).toBeGreaterThanOrEqual(8);
  await page.mouse.move(20, 20);
  await page.screenshot({ path: info.outputPath('dock-panel.png'), animations: 'disabled',
    clip: { x: 930, y: 100, width: 510, height: 800 } });
  await page.locator('[data-moy-run=ai-proofread]').click();
  await expect(task.locator('.moy-thinking i')).toHaveCount(3);
  await expect(task.locator('.moy-thinking')).toBeVisible();
  await expect(task.locator('progress')).toBeHidden();
  await expect(task.locator('#ai-task-progress-cancel')).toBeVisible();
  await expect(task.locator('#ai-task-progress-label')).toHaveText('正在校对字幕');
  await captureDock(page, info, 'dock-waiting');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await task.locator('i').first().evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  await page.setViewportSize({ width: 390, height: 720 });
  await page.evaluate(() => {
    MaweHint.applyHintPosition('bottom-right');
    MaweHint.flashHint('已保存工程', 'success', { durationMs: 0 });
  });
  const checkGap = async () => {
    const a = await task.boundingBox(), b = await moy.boundingBox(), toast = await page.locator('#hint-stack').boundingBox();
    expect(a.x).toBeGreaterThanOrEqual(8);
    expect(b.x - a.x - a.width).toBeGreaterThanOrEqual(8);
    expect(a.y - toast.y - toast.height).toBeGreaterThanOrEqual(8);
  };
  await checkGap();
  running = false;
  await expect(dock.locator('#ai-preview-open')).toBeVisible();
  await expect(task).toBeHidden();
  await captureDock(page, info, 'dock-ready');
  running = true;
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: {
    ok: true, tasks: [{ id: '2', status: 'running', stage: 'waiting_provider' }],
  } }));
  await moy.click();
  await page.locator('[data-moy-mode=chat]').click();
  await page.locator('#moy-input').fill('怎么导出？');
  await page.locator('#moy-submit').click();
  await expect(task).toBeVisible();
  await moy.click();
  await checkGap();
  const a = await task.boundingBox(), b = await dock.locator('#ai-preview-open').boundingBox();
  expect(b.y - a.y - a.height).toBeGreaterThanOrEqual(8);
  await captureDock(page, info, 'dock-stacked');
});

test('Moy floats above the review bubble and both bottom-right toast stacks without blocking editing', async ({ page }, info) => {
  await start(page);
  const moy = page.locator('#moy-assistant'), panel = page.locator('#moy-dialog');
  const bubble = page.locator('#ai-preview-open');
  await moy.click();
  await expect(panel).toHaveAttribute('aria-modal', 'false');
  await page.locator('#moy-input').fill('请检查这段话');
  await page.locator('.cue[data-idx="1"]').click();
  await expect(panel).toBeVisible();
  await expect(page.locator('#moy-count')).toContainText('1');
  await expect(page.locator('#moy-excerpt')).toHaveText('的剪辑工具');
  await page.locator('.cue[data-idx="0"]').click();
  await expect(page.locator('#moy-excerpt')).toHaveText('试试达分奇');
  await expect(page.locator('#moy-input')).toHaveValue('请检查这段话');
  await page.locator('#moy-input').press('Escape');
  await expect(panel).toBeHidden();
  await expect(moy).toBeFocused();
  await page.evaluate(() => MaweAiPreview.present({ label: '校对',
    rows: [{ id: 'a', index: 0, before: '试试达分奇', after: '试试达芬奇' }], apply: () => ['a'],
  }));
  await expect(bubble).toHaveText('1 条 AI 处理待查看');
  const shot = async name => {
    const { width, height } = page.viewportSize();
    const w = Math.min(width, name === 'moy-toast' ? 880 : 510), h = Math.min(height, 720);
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled',
      clip: { x: width - w, y: height - h, width: w, height: h } });
  };
  const gap = async (top, lower) => {
    const a = await top.boundingBox(), b = await lower.boundingBox();
    expect(Math.max(b.y - a.y - a.height, b.x - a.x - a.width, a.x - b.x - b.width)).toBeGreaterThanOrEqual(8);
  };
  await page.setViewportSize({ width: 1440, height: 900 });
  await moy.click();
  await shot('moy-dark');
  await gap(panel, moy);
  await gap(panel, bubble);
  await gap(bubble, moy);
  await moy.click();
  await page.evaluate(() => {
    MaweHint.applyHintPosition('bottom-right');
    MaweHint.flashHint('已保存工程', 'success', { durationMs: 0 });
  });
  const toast = page.locator('#hint-stack');
  await gap(toast, bubble);
  await gap(toast, moy);
  await moy.click();
  await page.mouse.move(20, 20);
  await shot('moy-toast');
  await gap(toast, panel);
  await page.evaluate(() => MaweHint.flashHint('可以撤销此操作', 'info', { durationMs: 0, position: 'bottom-right' }));
  const action = page.locator('#hint-stack-bottom-right');
  for (const width of [2200, 1024, 800, 390]) {
    await page.setViewportSize({ width, height: 720 });
    const widthPx = await moy.locator('img').evaluate(img => parseFloat(getComputedStyle(img).width));
    expect(widthPx).toBeCloseTo(Math.max(44, Math.min(128, width * .06)), 1);
    for (const target of [toast, action]) {
      await gap(target, panel);
      await gap(target, bubble);
      await gap(target, moy);
    }
    await gap(toast, action);
    await gap(panel, moy);
    await gap(bubble, moy);
    expect(await panel.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(8);
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await shot('moy-compact');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await bubble.evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  await moy.click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  await page.locator('#ai-feature-toggle').uncheck();
  await page.locator('#editor-settings-close').click();
  await expect(moy).toBeHidden();
  await gap(action, bubble);
  await gap(toast, bubble);
  const box = await bubble.boundingBox();
  expect(box.x + box.width).toBeCloseTo(1280 - 18);
  await bubble.click();
  await expect(page.locator('#ai-preview-dialog')).toBeVisible();
});

test('AI activity retains separate changes, follows undo and redo, and jumps by stable ID', async ({ page }, info) => {
  const before = '呃，给他吧，来查看PR。', after = '呃，给它吧，来查看 PR。';
  await start(page, { a: '试试达芬奇', b: after });
  await page.evaluate(before => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', text: '试试达分奇', start: 1000, end: 2000 },
      { id: 'b', text: before, start: 289000, end: 292000 },
    ] }, 'example.mosp');
    MaweSelection.selectRange(0, 1);
  }, before);
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="edit"]').click();
  await page.locator('[data-moy-run="ai-proofread"]').click();
  await page.locator('#ai-preview-open').click();
  const preview = page.locator('#ai-preview-dialog');
  await expect(preview.locator('.ai-preview-row').nth(1).locator('.remove')).toHaveText('他');
  await preview.locator('.aim-manuscript').click();
  const line = preview.locator('.aim-line').nth(1);
  await expect(line.locator('del')).toHaveText('他');
  expect(await line.locator('ins').allTextContents()).toEqual(['它', ' ']);
  await preview.screenshot({ path: info.outputPath('review.png') });
  await page.locator('#ai-preview-select-all').check();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['试试达芬奇', after]);
  const open = page.locator('#ai-activity-toggle'), activity = page.locator('#ai-activity');
  const rows = activity.locator('.activity-row');
  await open.click();
  await expect(rows).toHaveCount(2);
  await expect(rows.last().locator('del')).toHaveText('他');
  await activity.screenshot({ path: info.outputPath('activity.png') });
  expect(await activity.evaluate(dialog => dialog.querySelector('#ai-activity-list').getBoundingClientRect().top
    - dialog.querySelector('.activity-note').getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await activity.screenshot({ path: info.outputPath('activity-light.png') });
  await page.keyboard.press('Escape');
  await page.evaluate(() => MaweHistory.performUndo());
  await open.click();
  await expect(rows.last().locator('.activity-state')).toHaveText('已撤销');
  await page.locator('#ai-activity-close').click();
  await page.evaluate(() => {
    MaweHistory.performRedo();
    const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    segments.unshift({ id: 'earlier', text: '开头', start: 0, end: 500 });
    MaweSelection.selectOnly(0);
  });
  await open.click();
  await expect(rows.last().locator('.activity-state')).toHaveText('已重做');
  await expect(rows.last().locator('strong')).toHaveText('#3');
  await rows.last().click();
  await expect(activity).toBeHidden();
  expect(await page.evaluate(() => [...MaweState.selection.indices('main')])).toEqual([2]);
  await expect(page.locator('#cue-panel-text')).toHaveValue(after);
  await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.pop());
  await open.click();
  await expect(rows.last()).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.evaluate(() => MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '',
    segments: [{ id: 'b', text: '新工程', start: 0, end: 1500 }] }, 'next.mosp'));
  await page.locator('#moy-assistant').click();
  await page.locator('#moy-activity').click();
  await expect(activity.locator('.activity-empty')).toBeVisible();
});

test('assistant uses the same split preview as the context menu and supports undo', async ({ page }) => {
  const { calls } = await start(page, { a: '试试⎪达分奇' });
  await page.evaluate(() => MaweSelection.selectOnly(0));
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-run="ai-suggest-split"]').click();
  await page.locator('#ai-preview-open').click();
  expect(calls[0].kind).toBe('ai-suggest-split');
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['试试', '达分奇', '的剪辑工具']);
  await page.evaluate(() => MaweHistory.performUndo());
  await expect.poll(() => cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
});

test('project context, Xiaomo, software help and editable suggestions', async ({ page }, info) => {
  const { calls } = await start(page);
  await page.locator('#project-settings-toggle').click();
  await page.locator('#editor-settings-tab-project-ai').click();
  await page.locator('#project-ai-topic').fill('调色课程');
  await page.locator('#project-ai-glossary').fill('达分奇 → 达芬奇');
  await expect(page.locator('#project-ai-share')).not.toBeChecked();
  const fieldGap = await page.locator('#project-ai-topic').evaluate(el => el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom);
  expect(fieldGap).toBeGreaterThanOrEqual(8);
  await page.locator('#project-settings-panel').screenshot({ path: info.outputPath('context.png') });
  await page.locator('#project-settings-close').click();
  await page.screenshot({ path: info.outputPath('mascot.png') });
  await page.locator('#moy-assistant').click();
  await expect(page.locator('#moy-count')).toContainText('2');
  await expect(page.locator('#moy-title')).toHaveText('AI 助手 小墨同学');
  await expect(page.locator('.moy-tabs button')).toHaveText(['改字幕', '问一问', '组合处理', '全盘检查']);
  await expect(page.locator('[data-moy-mode="edit"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-moy-run="ai-suggest-split"]')).toBeEnabled();
  expect(await page.locator('.moy-quick').evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  await page.locator('#moy-context').click();
  await page.locator('#project-ai-share').check();
  await page.locator('#project-settings-close').click();
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="chat"]').click();
  await expect(page.locator('#moy-count')).toBeHidden();
  await expect(page.locator('#moy-excerpt')).toBeHidden();
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('ask.png') });
  await page.locator('#moy-examples button').first().click();
  await expect(page.locator('#moy-input')).toHaveValue('如何拆分字幕？');
  await page.locator('#moy-submit').click();
  await expect(page.locator('#moy-messages')).toContainText('检查断点');
  await page.locator('#moy-messages summary').click();
  await expect(page.getByText('主轨字幕拆分方法')).toBeVisible();
  expect(calls[0].payload.cues).toBeUndefined();
  expect(calls[0].payload.projectContext).toBeUndefined();
  await page.locator('.cue[data-idx="1"]').click();
  await page.locator('#moy-input').fill('怎么撤销？');
  await page.locator('#moy-submit').click();
  await expect(page.locator('#moy-messages p')).toHaveCount(4);
  expect(calls[1].payload.history).toHaveLength(2);
  expect(calls[1].payload.history[1].references).toBeUndefined();
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('chat.png') });
  await page.locator('#moy-close').click();
  await page.evaluate(() => MaweSelection.selectRange(0, 1));
  await page.locator('#moy-assistant').click();
  await expect(page.locator('[data-moy-mode="chat"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#moy-messages p')).toHaveCount(4);
  await page.locator('[data-moy-mode="edit"]').click();
  await page.evaluate(() => localStorage.setItem('mawe.ai.review.internal', 'false'));
  await page.locator('#moy-input').fill('把软件名改对');
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('edit.png') });
  await page.locator('#moy-submit').click();
  await page.locator('#ai-preview-open').click();
  expect(calls[2]).toMatchObject({ kind: 'ai-instruct', payload: { instruction: '把软件名改对',
    projectContext: { topic: '调色课程', glossary: '达分奇 → 达芬奇' } } });
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  await page.locator('#ai-preview-select-all').check();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['试试达芬奇', '的剪辑工具']);
  await expect(page.locator('#ai-preview-dialog')).not.toBeVisible();
  await expect(page.locator('#ai-preview-open')).not.toBeVisible();
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  expect(await page.evaluate(() => MaweBoot.DATA.ai_context.topic)).toBe('调色课程');
});

test('shared workflow saves and loads, resegments only after review and undo restores inputs', async ({ page }, info) => {
  const { saved, calls } = await start(page);
  await page.evaluate(() => MaweContextMenus.showContextMenu(92, 65, 0));
  await page.locator('.ctxmenu-submenu.ai-actions').hover();
  await page.locator('.ctxmenu-submenu.ai-actions').getByRole('button', { name: '组合处理…' }).click();
  await page.locator('#moy-resegment').check();
  await page.locator('#moy-max').fill('12');
  await page.locator('#moy-input').fill('保留原话');
  await page.locator('#moy-preset-save').click();
  await page.locator('#moy-preset-name').fill('教程');
  await page.locator('#moy-preset-confirm').click();
  await expect(page.locator('#moy-preset')).toHaveValue('教程');
  expect(saved.get('教程')).toMatchObject({ maxChars: 12, resegment: true, proofread: true, customPrompt: '保留原话' });
  await page.locator('#moy-preset').selectOption('');
  await page.locator('#moy-input').fill('other');
  await page.locator('#moy-preset').selectOption('教程');
  await expect(page.locator('#moy-input')).toHaveValue('保留原话');
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('combo.png') });
  expect(await page.locator('.moy-tabs').evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  await page.locator('#moy-submit').click();
  await expect(page.locator('#ai-preview-dialog')).toBeVisible();
  expect(calls[0].kind).toBe('ai-combo');
  expect(await cues(page)).toHaveLength(2);
  await page.locator('#ai-preview-select-all').check();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['试试', '达芬奇', '的剪辑工具']);
  await page.locator('#ai-activity-toggle').click();
  await expect(page.locator('#ai-activity .activity-batch summary').first()).toContainText('AI 组合处理');
  await page.keyboard.press('Escape');
  await page.evaluate(() => MaweHistory.performUndo());
  await page.locator('#ai-activity-toggle').click();
  await expect(page.locator('#ai-activity .activity-state').first()).toHaveText('已撤销');
  await page.keyboard.press('Escape');
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
});

test('local terminology previews all replacements before writing and uses no model', async ({ page }, info) => {
  const { calls, terms } = await start(page);
  await page.locator('#project-settings-toggle').click();
  await page.locator('#editor-settings-tab-project-ai').click();
  await page.locator('#project-ai-glossary').fill('达分奇 → 达芬奇');
  await page.locator('#project-settings-close').click();
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="edit"]').click();
  await page.locator('[data-moy-run="ai-terms"]').click();
  const popup = page.locator('#ai-unify-dialog');
  await expect(popup.locator('input').first()).toHaveValue('达分奇');
  await expect(popup.locator('.ai-terms-matches p')).toHaveText('试试达分奇 → 试试达芬奇');
  expect(terms).toHaveLength(0);
  await popup.getByRole('button', { name: '存入本机核验词库' }).click();
  await expect(popup).toContainText('已保存到本机');
  expect(terms).toEqual([{ source: '达分奇', target: '达芬奇' }]);
  await popup.screenshot({ path: info.outputPath('term.png') });
  expect(await popup.evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
  await popup.getByRole('button', { name: '更新草稿' }).click();
  await expect(page.locator('#ai-preview-dialog')).toBeVisible();
  await expect(page.locator('#ai-preview-rows .ai-risk-badge')).toHaveText('专名');
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['试试达芬奇', '的剪辑工具']);
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  expect(calls).toHaveLength(0);
});

test('risk filter applies only visible cues and retains other checked suggestions', async ({ page }, info) => {
  const { calls } = await start(page, { a: '别再试试达分奇 12 次', b: '的编辑工具' });
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="edit"]').click();
  await page.locator('[data-moy-run="ai-proofread"]').click();
  await page.locator('#ai-preview-open').click();
  expect(calls[0].kind).toBe('ai-proofread');
  const risk = page.locator('#ai-preview-dialog .ai-risk-toggle');
  await expect(risk).toContainText('1');
  const last = page.locator('.ai-preview-row').last();
  await last.locator('summary').click();
  await last.locator('textarea').fill('的编辑工具 8');
  await expect(risk).toContainText('2');
  await last.locator('textarea').fill('的编辑工具');
  await expect(risk).toContainText('1');
  await expect(page.locator('.ai-preview-row input[type="checkbox"]').first()).not.toBeChecked();
  await expect(page.locator('.ai-preview-row input[type="checkbox"]').last()).toBeChecked();
  await risk.click();
  await expect(page.locator('.ai-preview-row')).toHaveCount(1);
  await expect(page.locator('#ai-preview-apply')).toBeDisabled();
  await expect(page.locator('.ai-preview-row .ai-risk-badge')).toContainText('数字或单位 · 否定词');
  await page.locator('#ai-preview-dialog').screenshot({ path: info.outputPath('risk.png') });
  await page.locator('#ai-preview-dialog .ai-term-open').click();
  await page.locator('#ai-unify-dialog input').first().fill('达分奇');
  await page.locator('#ai-unify-dialog input').last().fill('达芬奇');
  await page.locator('#ai-unify-dialog .primary').click();
  expect(await cues(page)).toEqual(['试试达分奇', '的剪辑工具']);
  await page.locator('#ai-preview-select-all').check();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['别再试试达芬奇 12 次', '的剪辑工具']);
  await expect(page.locator('.ai-preview-row')).toHaveCount(1);
  await expect(page.locator('.ai-preview-row')).toContainText('的编辑工具');
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['别再试试达芬奇 12 次', '的编辑工具']);
});

test('assistant keeps subtitles, chat and preset names intact in compact localized views', async ({ page }, info) => {
  const { saved } = await start(page);
  saved.set('保存', { proofread: true });
  await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '保存'; });
  await page.setViewportSize({ width: 640, height: 640 });
  for (const [lang, title] of [
    ['en', 'AI Assistant Xiaomo'], ['zh-TW', 'AI 助手 小墨同學'], ['ja', 'AI アシスタント 小墨'],
  ]) {
    if (lang === 'ja') await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('#language-toggle').evaluate((el, value) => {
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, lang);
    await page.locator('#moy-assistant').click();
    await expect(page.locator('#moy-title')).toHaveText(title);
    await expect(page.locator('#moy-excerpt')).toContainText('保存');
    await page.locator('[data-moy-mode="chat"]').click();
    if (lang === 'en') {
      await page.locator('#moy-input').fill('保存');
      await page.locator('#moy-submit').click();
      await expect(page.locator('#moy-messages p')).toHaveCount(2);
    }
    await expect(page.locator('#moy-messages p').first()).toHaveText('保存');
    await page.locator('[data-moy-mode="combo"]').click();
    await expect(page.locator('#moy-preset option').last()).toHaveText('保存');
    await expect(page.locator('#moy-preset option').first()).not.toHaveText('选择工作流预设');
    const dialog = page.locator('#moy-dialog');
    expect(await dialog.evaluate(el => [el, el.querySelector('.moy-body')].every(n => n.scrollWidth <= n.clientWidth + 1))).toBe(true);
    expect(await dialog.locator('.moy-presets').first().evaluate(el => parseFloat(getComputedStyle(el).gap))).toBeGreaterThanOrEqual(8);
    await dialog.screenshot({ path: info.outputPath(lang + '.png') });
    await page.locator('#moy-close').click();
  }
});

test('WebView preferences and low reasoning survive a new editor process, origin and profile', async ({ browser }, info) => {
  const root = join(directory, 'restart');
  const ports = [await findFreePort(), await findFreePort()];
  expect(ports[0]).not.toEqual(ports[1]);
  for (const [index, port] of ports.entries()) {
    const instance = await startBlankServer(port, root, { isolateAiSettings: true,
      env: { MAW_POSTPROCESS_DEEPSEEK_API_KEY: 'fake-local-test' } });
    const profile = await browser.newContext();
    try {
      const page = await profile.newPage();
      await disableOnboarding(page);
      await page.goto(instance.url + '?maw-webview=1');
      await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
      const master = page.locator('#ai-feature-toggle'), assistant = page.locator('#ai-assistant-toggle');
      if (!index) {
        await expect(page.locator('#moy-assistant')).toBeHidden();
        await page.keyboard.press('Control+,');
        await page.locator('#editor-settings-tab-ai').click();
        await master.check();
        await expect(assistant).toHaveCount(0);
        await page.locator('#jev-settings summary').click();
        await expect(page.locator('#jev-provider')).toHaveValue('deepseek');
        await expect(page.locator('#jev-reasoning')).toHaveValue('low');
        await page.locator('#jev-auto-spacing').check();
        await page.locator('#jev-save').click();
        await expect(page.locator('#jev-saved')).toBeVisible();
        await page.locator('#jev-settings').screenshot({path: info.outputPath('smart-merge.png')});
        const gap = await page.locator('#jev-settings').evaluate(panel => {
          const fields = panel.querySelector('.jev-fields');
          return fields.getBoundingClientRect().top - fields.previousElementSibling.getBoundingClientRect().bottom;
        });
        expect(gap).toBeGreaterThanOrEqual(8);
        await page.locator('#editor-settings-tab-shortcuts').click();
        await page.locator('[data-shortcut-id="settings-shortcuts"][data-shortcut-control="key"]').click();
        await page.keyboard.press('F4');
        await page.evaluate(() => {
          MaweSettings.updateEditorSettings({ theme: 'light', autoSaveProject: false });
          localStorage.setItem('unrelated-storage', 'unrelated');
        });
        await page.locator('#editor-settings-close').click();
        await page.locator('#moy-assistant').click();
        await page.locator('[data-moy-mode="chat"]').click();
        await page.locator('#moy-memory').click();
        await page.locator('#personal-text').fill('保留双语间距');
        await page.locator('#personal-share').check();
        await page.locator('#personal-save').click();
        await expect(page.locator('#moy-sharing')).toHaveText('发送时附带记忆');
        await page.locator('#moy-close').click();
        await expect.poll(() => page.evaluate(async () => {
          const html = await (await fetch('/?maw-webview=1')).text();
          return JSON.parse(new DOMParser().parseFromString(html, 'text/html').getElementById('webview-preferences').textContent);
        })).toMatchObject({ 'mawe.ai.assistant.mode': 'chat', 'mawe.ai.personal': expect.stringContaining('revision'),
          'moy.asr.editor.shortcuts.v1': expect.stringContaining('F4') });
      } else {
        await expect(page.locator('#moy-assistant')).toBeVisible();
        await expect(master).toBeChecked();
        await expect(assistant).toHaveCount(0);
        await page.locator('#moy-assistant').click();
        await expect(page.locator('[data-moy-mode="chat"]')).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('#moy-submit')).toBeEnabled();
        await expect(page.locator('#moy-sharing')).toHaveText('发送时附带记忆');
        expect(await page.evaluate(() => localStorage.getItem('mawe.ai.personal'))).not.toContain('保留双语间距');
        await page.locator('#moy-memory').click();
        await expect(page.locator('#personal-text')).toHaveValue('保留双语间距');
        await expect(page.locator('#personal-share')).toBeChecked();
        await page.locator('#personal-cancel').click();
        await page.locator('#moy-close').click();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        expect(await page.evaluate(() => localStorage.getItem('unrelated-storage'))).toBeNull();
        await page.keyboard.press('F4');
        await expect(page.locator('#editor-settings-page-shortcuts')).toBeVisible();
        await page.locator('#editor-settings-tab-ai').click();
        await page.locator('#jev-settings summary').click();
        await expect(page.locator('#jev-auto-spacing')).toBeChecked();
        await expect(page.locator('#jev-reasoning')).toHaveValue('low');
        await page.locator('#jev-provider').selectOption('qwen');
        await expect(page.locator('#jev-auto-spacing')).not.toBeChecked();
        await expect(page.locator('#jev-model')).toHaveValue('qwen-plus');
        await page.locator('#jev-provider').selectOption('bailian');
        await expect(page.locator('#jev-effort')).toBeHidden();
        const off = page.waitForResponse(r => r.url().endsWith('/api/settings') && r.request().postDataJSON()?.aiPreferences);
        await master.uncheck();
        expect((await off).ok()).toBeTruthy();
        await page.reload();
        await expect(master).not.toBeChecked();
        await expect(page.locator('#moy-assistant')).toBeHidden();
      }
    } finally {
      await profile.close();
      await instance.stop();
    }
  }
});

test('smart spacing uses selected LLM target and mode on normal merge', async ({page}) => {
  const { calls } = await start(page, undefined, { provider:'custom', model:'local', baseUrl:'http://127.0.0.1:1234/v1',
    ready:true, hasApiKey:false, reasoningMode:'low', autoSpacing:true });
  await page.keyboard.press('c');
  await expect.poll(() => cues(page)).toEqual(['试试达分奇 的剪辑工具']);
  expect(calls[0].payload).toEqual({ automatic:true, left:'试试达分奇', right:'的剪辑工具',
    expectedProvider:'custom', expectedModel:'local', expectedBaseUrl:'http://127.0.0.1:1234/v1', expectedReasoningMode:'low' });
});

test('full check filters local problems, jumps to a cue and previews reversible spacing fixes', async ({ page }, info) => {
  const { calls } = await start(page);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 100, end: 520, text: '大家好。' },
      { id: 'b', start: 560, end: 3120, text: '今天  聊聊字幕怎么校对。' },
      { id: 'c', start: 3500, end: 11800, text: '先听一遍原声，再对照字幕。' },
      { id: 'd', start: 12000, end: 14500, text: '先听一遍原声，再对照字幕。' },
    ] }, '体检.mosp');
    MaweSelection.selectOnly(0);
  });
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="check"]').click();
  const panel = page.locator('#moy-dialog');
  await expect(page.locator('#mc-summary')).toHaveText('4 条字幕 · 5 处待查看');
  expect(await page.locator('#mc-filters').evaluate(el => el.getBoundingClientRect().top
    - el.previousElementSibling.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await expect(page.locator('#moy-input')).toBeHidden();
  await panel.screenshot({ path: info.outputPath('check.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  expect(await panel.evaluate(el => [el, el.querySelector('.moy-body')].every(n => n.scrollWidth <= n.clientWidth + 1))).toBe(true);
  await page.evaluate(() => {
    for (const card of document.querySelectorAll('#hint-stack .hint-card')) MaweHint.dismissHintCard(card, { animate: false });
  });
  await panel.screenshot({ path: info.outputPath('check-narrow.png') });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.locator('#mc-filters button').filter({ hasText: '多余空格' }).click();
  await expect(page.locator('#mc-results button')).toHaveCount(1);
  await page.locator('#mc-results button').click();
  expect(await page.evaluate(() => Array.from(MaweState.selection.indices('main')))).toEqual([1]);
  await page.locator('#mc-clean').click();
  await expect(page.locator('#ai-preview-dialog')).toBeVisible();
  expect((await cues(page))[1]).toBe('今天  聊聊字幕怎么校对。');
  await page.locator('#ai-preview-select-all').check();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(async () => (await cues(page))[1]).toBe('今天 聊聊字幕怎么校对。');
  await page.evaluate(() => MaweHistory.performUndo());
  expect((await cues(page))[1]).toBe('今天  聊聊字幕怎么校对。');
  expect(calls).toEqual([]);
});

test('full check batches all enabled main cues, retries only missing results and guards later edits', async ({ page }, info) => {
  const { calls } = await start(page);
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: calls.map(({ payload }, i) => ({ id: String(i + 1), status: 'done',
      result: { texts: Object.fromEntries(payload.cues.filter(c => i || c.id !== 'q1')
        .map(c => [c.id, c.text.replace('达分奇', '达芬奇')])) },
    })),
  } }));
  await page.evaluate(() => {
    const segments = Array.from({ length: 85 }, (_, i) => ({
      id: 'private-' + i, start: i * 2000, end: i * 2000 + 1600,
      text: i === 0 ? '今天来聊聊达分奇。' : i === 84 ? '打开达分奇的剪辑页。' : '示例字幕 ' + i, disabled: i === 12,
    }));
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments }, '体检.mosp');
    MaweSelection.selectOnly(0);
  });
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="check"]').click();
  await page.locator('#mc-run').click();
  await expect(page.locator('#mc-run')).toHaveText('继续校对');
  await expect(page.locator('#mc-progress')).toHaveText('AI 已校对 83 / 84 条');
  expect(calls.map(c => c.payload.cues.length)).toEqual([80, 4]);
  expect(calls.flatMap(c => c.payload.cues.map(cue => cue.text))).not.toContain('示例字幕 12');
  expect(JSON.stringify(calls)).not.toMatch(/private-|projectContext|体检/);
  await page.locator('#mc-run').click();
  await expect(page.locator('#mc-run')).toHaveText('重新校对');
  expect(calls[2].payload.cues).toEqual([{ id: 'q0', text: '示例字幕 1' }]);
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('check-ai.png') });
  await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = '刚刚手工修改'; });
  await page.locator('#mc-review').click();
  await expect(page.locator('#mc-error')).toContainText('字幕已变化');
  await expect(page.locator('#mc-progress')).toHaveText('AI 已校对 83 / 84 条');
  await page.locator('#mc-review').click();
  await page.locator('#ai-preview-select-all').check();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(async () => (await cues(page))[84]).toBe('打开达芬奇的剪辑页。');
  expect((await cues(page))[0]).toBe('刚刚手工修改');
  expect(calls).toHaveLength(3);
});

test('full check understands the local chat command, distinguishes filler text, exact gaps and markers', async ({ page }, info) => {
  const { calls } = await start(page);
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'a', start: 1000, end: 3000, text: '呃开始吧', items: [
        { text: '呃', start: 1000, end: 1400 }, { text: '开始吧', start: 1400, end: 3000 },
      ] },
      { id: 'b', start: 3600, end: 5000, text: '呃这句没时间码' },
    ] }, '复听.mosp');
  });
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="chat"]').click();
  await page.locator('#moy-input').fill('帮我检查字幕');
  await page.locator('#moy-submit').click();
  await page.locator('#mc-filters button').filter({ hasText: '疑似口癖' }).click({ timeout: 5000 });
  expect(await page.locator('#mc-gap').evaluate(el =>
    el.getBoundingClientRect().left - el.previousElementSibling.getBoundingClientRect().right)).toBeGreaterThanOrEqual(8);
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('filler.png') });
  await page.locator('#mc-mark').click();
  const review = page.locator('dialog.air-dialog:not(.air-confirm)');
  await expect(review).toBeVisible();
  await review.locator('.air-footer .air-primary').click({ timeout: 4000 });
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.markers.map(m => m.start))).toEqual([1000, 3600]);
  await page.evaluate(() => MaweHistory.performUndo());
  await page.locator('#moy-assistant').click();
  await page.locator('#mc-gap').click();
  await expect(review).toContainText('缺少字词时间');
  await review.locator('.air-footer .air-primary').click();
  await page.locator('dialog.air-confirm .air-primary').click({ timeout: 4000 });
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.gap_remove?.provenance?.sources.ai_cleanup))
    .toEqual([expect.objectContaining({ start: 1000, end: 1400, cleanup_scope: expect.objectContaining({ text: '呃' }) })]);
  expect((await cues(page))[0]).toBe('呃开始吧');
  await review.getByRole('button', { name: '丢弃剩余建议' }).click();
  await page.evaluate(() => MaweHistory.performUndo());
  await page.locator('#moy-assistant').click();
  await page.locator('#mc-filler').click();
  await page.locator('#ai-preview-select-all').check();
  await page.locator('#ai-preview-apply').click();
  await expect.poll(() => cues(page)).toEqual(['开始吧', '这句没时间码']);
  expect(calls).toHaveLength(0);
});

test('AI activity separates local token receipts from project edits and missing usage', async ({ page }, info) => {
  await start(page);
  await page.route('**/api/ai/usage', route => route.fulfill({ json: { ok: true, calls: [
    { time: Date.now(), kind: 'ai-proofread', model: 'deepseek-flash', provider: 'deepseek',
      input: 2800, output: 900, cached: 500, total: 3700, low: 0.00591, high: 0.01182 },
    { time: Date.now(), kind: 'ai-chat', model: 'custom', provider: 'custom', total: null, low: null, high: null },
  ] } }));
  await page.locator('#ai-activity-toggle').click();
  await page.locator('#ai-usage-toggle').click();
  await expect(page.locator('.usage-summary')).toContainText('共 2 次调用，1 次已估价，1 次未返回用量');
  await expect(page.locator('.usage-call').last()).toContainText('未估价');
  await expect(page.locator('.usage-call').first()).toContainText('¥0.00591');
  expect(await page.locator('#ai-usage-toggle').evaluate(el =>
    el.nextElementSibling.getBoundingClientRect().left - el.getBoundingClientRect().right)).toBeGreaterThanOrEqual(8);
  await page.locator('#ai-activity').screenshot({ path: info.outputPath('usage.png') });
  await page.locator('#ai-usage-toggle').click();
  await expect(page.locator('#ai-activity-list')).toContainText('暂无 AI 处理记录');
});

test('full check stops pending work, keeps completed batches and clears the report on project switch', async ({ page }) => {
  const { calls } = await start(page);
  const cancelled = [];
  await page.route('**/api/ai/task/cancel', route => {
    cancelled.push(route.request().postDataJSON().id);
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: calls.map(({ payload }, i) => ({ id: String(i + 1), status: i === 1 ? 'running' : 'done',
      result: { texts: Object.fromEntries(payload.cues.map(c => [c.id, c.text])) },
    })),
  } }));
  await page.evaluate(() => {
    const segments = Array.from({ length: 162 }, (_, i) => ({
      id: 'cue-' + i, start: i * 2000, end: i * 2000 + 1600, text: '示例 ' + i,
    }));
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments }, '示例.mosp');
  });
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="check"]').click();
  await page.locator('#mc-run').click();
  await expect.poll(() => calls.length).toBe(2);
  await page.locator('#mc-run').click();
  await expect.poll(() => cancelled).toEqual(['2']);
  await expect(page.locator('#mc-progress')).toHaveText('AI 已校对 80 / 162 条');
  await expect(page.locator('#mc-run')).toHaveText('继续校对');
  await page.evaluate(() => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: [
      { id: 'cue-0', start: 0, end: 1600, text: '示例 0' },
    ] }, '另一个工程.mosp');
  });
  await page.locator('#moy-assistant').click();
  await expect(page.locator('#mc-progress')).toHaveText('错字与专名');
  expect(calls).toHaveLength(2);
});

async function spokenFixture(page, options = {}) {
  const { calls } = await start(page);
  await page.setViewportSize({ width: 1366, height: 960 });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: calls.map((call, i) => ({ id: String(i + 1), status: 'done',
      result: { suggestions: options.results ?? [
        { id: 'q0', kind: 'restart', quote: '我们', prefix: '', reason: '连续两次起头，保留后一次。' },
        { id: 'q1', kind: 'chapter', quote: '布光', title: '室内布光', reason: '从相机参数转到灯光布置。' },
        { id: 'q2', kind: 'review', quote: '一米', reason: '说话人把一米改成两米，请复听。' },
        { id: 'q3', kind: 'highlight', quote: '光线', title: '先看光线，再选器材', reason: '适合作为开场的独立观点。' },
        { id: 'q4', kind: 'filler', quote: '呃', prefix: '', reason: '转场前的犹豫声。' },
      ] },
    })),
  } }));
  await page.evaluate(segments => {
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments: segments ?? [
      { id: 'private-a', start: 1000, end: 3000, text: '我们我们开始吧', items: [
        { text: '我们', start: 1000, end: 1440 }, { text: '我们', start: 1500, end: 1900 },
        { text: '开始吧', start: 1900, end: 3000 },
      ] },
      { id: 'private-b', start: 3300, end: 4900, text: '接下来聊聊室内布光。' },
      { id: 'private-c', start: 5000, end: 7000, text: '把灯移到一米，不对，两米。' },
      { id: 'private-d', start: 7100, end: 9000, text: '决定画面质感的，是光线。' },
      { id: 'private-e', start: 9200, end: 10200, text: '呃接下来' },
      { id: 'private-f', start: 10300, end: 11400, text: '隐藏文本', disabled: true },
    ] }, '虚构例子.mosp');
    MaweSelection.selectRange(0, 1);
  }, options.segments);
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="check"]').click();
  await page.locator('#mc-spoken').click();
  return calls;
}

test('spoken analysis confirms timed restart removal, marks highlights, and flags unreliable cuts for review', async ({ page }, info) => {
  const calls = await spokenFixture(page);
  await expect(page.locator('#spoken-count')).toHaveText('主字幕 5 条');
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('spoken-options.png') });
  await page.locator('#spoken-run').click();
  await expect(page.locator('#spoken-summary')).toHaveText('清理 2 · 标记 2 · 复核 1');
  expect(calls[0].kind).toBe('ai-spoken');
  expect(JSON.stringify(calls[0].payload)).not.toMatch(/private-|projectContext|虚构例子|隐藏文本|items|start/);
  await page.locator('#spoken-method').selectOption('gap');
  await expect(page.locator('#spoken-summary')).toHaveText('清理 1 · 标记 2 · 复核 2');
  await expect(page.locator('#spoken-list')).toContainText('无法安全定位声音区段');
  await expect(page.locator('#spoken-run')).toBeHidden();
  await expect(page.locator('#spoken-list del')).toHaveText('我们');
  await expect(page.locator('#spoken-list .activity-change').first()).toContainText('我们我们开始吧');
  await expect(page.locator('#spoken-config')).toBeVisible();
  const panel = page.locator('#moy-dialog');
  expect(await page.locator('#spoken-list').evaluate(el => el.getBoundingClientRect().top
    - el.previousElementSibling.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await panel.screenshot({ path: info.outputPath('spoken.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  expect(await panel.evaluate(el => [el, el.querySelector('.moy-body')].every(n => n.scrollWidth <= n.clientWidth + 1))).toBe(true);
  await page.evaluate(() => {
    for (const card of document.querySelectorAll('#hint-stack .hint-card')) MaweHint.dismissHintCard(card, { animate: false });
  });
  await panel.screenshot({ path: info.outputPath('spoken-mobile.png') });
  await page.setViewportSize({ width: 1366, height: 960 });
  await page.locator('#spoken-review').click();
  const review = page.locator('dialog.air-dialog:not(.air-confirm)');
  await expect(review.locator('.air-card')).toHaveCount(5);
  await review.locator('.air-footer .air-primary').click();
  await page.locator('dialog.air-confirm .air-primary').click({ timeout: 4000 });
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.gap_remove?.provenance?.sources.ai_cleanup))
    .toEqual([expect.objectContaining({ start: 1000, end: 1440, cleanup_scope: expect.objectContaining({ text: '我们' }) })]);
  const markers = await page.evaluate(() => MaweBoot.DATA.markers);
  expect(markers.map(m => m.name)).toContain('章节 · 室内布光');
  expect(markers.map(m => m.name)).toContain('精彩片段 · 先看光线，再选器材');
  expect(markers.filter(m => m.review).map(m => m.start)).toEqual([5000, 9200]);
  expect((await cues(page))[0]).toBe('我们我们开始吧');
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await page.evaluate(() => MaweBoot.DATA.markers?.length || 0)).toBe(0);
});

for (const when of ['already cut', 'cut during review', 'restored', 'silence only', 'waveform', 'waveform stale', 'waveform flag']) {
  test(`spoken retake protects the only complete recording (${when})`, async ({ page }, info) => {
    const text = '请支付两百元';
    const segments = [1000, 3000].map((start, i) => ({
      id: 'take-' + i, start, end: start + 1500, text, items: [
        { text: '请支付', start, end: start + 400 },
        { text: '两百', start: start + 500, end: start + 1100 },
        { text: '元', start: start + 1100, end: start + 1500 },
      ],
    }));
    await spokenFixture(page, { segments, results: [
      { id: 'q0', nextId: 'q1', kind: 'retake', quote: text, prefix: '', reason: '保留第二遍。' },
    ] });
    const cutSecondTake = () => page.evaluate(mode => {
      const gap = mode === 'silence only' ? { start: 3400, end: 3500, removed: true }
        : { start: 3500, end: 4100, removed: mode !== 'restored' };
      MaweBoot.DATA.gap_remove = { gaps: [gap] };
    }, when);
    if (when === 'waveform') {
      const file = join(directory, 'takes.wav');
      generateWav(file, 5);
      await page.evaluate(audio => {
        const player = MaweCoreState.player;
        player.src = 'data:audio/wav;base64,' + audio;
        player.load();
        window.retakesHeard = [];
        player.addEventListener('seeking', () => window.retakesHeard.push(player.currentTime));
      }, readFileSync(file).toString('base64'));
      await page.waitForFunction(() => MaweCoreState.player.duration === 5);
    }
    if (when !== 'cut during review' && !when.startsWith('waveform')) await cutSecondTake();
    await page.locator('#spoken-run').click();
    await page.locator('#spoken-method').selectOption('gap');
    const summary = page.locator('#spoken-summary');
    if (when === 'already cut') {
      await expect(summary).toHaveText('清理 0 · 标记 0 · 复核 1');
      await expect(page.locator('#spoken-list')).toContainText('下一遍录音有删减，请复听。');
    } else {
      await expect(summary).toHaveText('清理 1 · 标记 0 · 复核 0');
    }
    if (when.startsWith('waveform')) {
      await page.locator('#spoken-local').click();
      const dialog = page.locator('#ai-preview-dialog');
      await expect(dialog.locator('.arl-band')).toBeVisible();
      await expect(dialog.locator('.arl-tools input')).toBeChecked();
      await expect(dialog.locator('.arl-listen')).toHaveText('听下一遍 F');
      await expect(dialog.locator('.arl-time')).toHaveText('00:00:01.000 – 00:00:02.500');
      if (when === 'waveform flag') {
        await dialog.locator('.arl-tools input').uncheck();
        await expect(dialog.locator('.arl-tag')).toHaveText('仅标记复核');
      }
      if (when === 'waveform') {
        await dialog.screenshot({ path: info.outputPath('waveform-retake.png') });
        await dialog.locator('.arl-listen').click();
        await expect.poll(() => page.evaluate(() => window.retakesHeard.some(t => Math.abs(t - 3) < 0.1))).toBe(true);
        await dialog.getByText('只听空隙').click();
        await expect.poll(() => page.evaluate(() => window.retakesHeard.some(t => Math.abs(t - 1) < 0.1))).toBe(true);
      }
      await page.keyboard.press('g');
      await expect(dialog.locator('.arl-yes')).toHaveCount(1);
      const apply = page.locator('#ai-preview-apply');
      await apply.click();
      if (when !== 'waveform flag') {
        await expect(page.locator('#ai-preview-status')).toContainText('空隙');
        if (when === 'waveform stale') await cutSecondTake();
        await apply.click();
      }
      const state = await page.evaluate(() => ({
        ranges: (MaweBoot.DATA.gap_remove?.gaps || []).filter(g => g.removed).map(g => [g.start, g.end]),
        flagged: (MaweBoot.DATA.markers || []).filter(m => m.review).length,
        texts: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(s => s.text),
      }));
      expect(state.ranges).toEqual(when === 'waveform' ? [[1000, 2500]] : when === 'waveform stale' ? [[3500, 4100]] : []);
      expect(state.flagged).toBe(when === 'waveform flag' ? 1 : 0);
      expect(state.texts).toEqual([text, text]);
      if (when === 'waveform') {
        await page.keyboard.press('Control+z');
        expect(await page.evaluate(() => MaweBoot.DATA.gap_remove?.gaps || [])).toEqual([]);
      }
      return;
    }
    await page.locator('#spoken-review').click();
    const review = page.locator('dialog.air-dialog:not(.air-confirm)');
    await review.locator('.air-footer .air-primary').click();
    if (when !== 'already cut') {
      if (when === 'cut during review') await cutSecondTake();
      await page.locator('dialog.air-confirm .air-primary').click();
    }
    const state = await page.evaluate(() => ({
      gaps: (MaweBoot.DATA.gap_remove?.gaps || []).filter(g => g.removed).map(g => [g.start, g.end]),
      reviews: (MaweBoot.DATA.markers || []).filter(m => m.review).map(m => m.start),
    }));
    const expected = {
      'already cut': [[3500, 4100]], 'cut during review': [[3500, 4100]],
      restored: [[1000, 2500]], 'silence only': [[1000, 2500], [3400, 3500]],
    };
    expect(state.gaps).toEqual(expected[when]);
    expect(state.reviews).toEqual(when === 'already cut' ? [1000] : []);
  });
}

test('spoken analysis sends only selected text and never applies an outdated suggestion', async ({ page }) => {
  const calls = await spokenFixture(page, { results: [
    { id: 'q0', kind: 'restart', quote: '我们', prefix: '', reason: '重复起头' },
    { id: 'q1', kind: 'key', title: '布光', quote: '布光', reason: '关键步骤' },
  ] });
  await page.locator('#spoken-scope').selectOption('selection');
  await page.locator('#spoken-modes input[value="highlight"]').uncheck();
  await page.locator('#spoken-modes input[value="chapter"]').uncheck();
  await page.locator('#spoken-run').click();
  await expect(page.locator('#spoken-list article')).toHaveCount(2);
  expect(calls[0].payload.modes).toEqual(['cleanup', 'key']);
  expect(calls[0].payload.cues.map(c => c.text)).toEqual(['我们我们开始吧', '接下来聊聊室内布光。']);
  await page.evaluate(() => { AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].text = '新稿'; });
  await page.locator('#spoken-review').click();
  await expect(page.locator('#spoken-error')).toContainText('字幕或模型已变化');
  await expect(page.locator('#spoken-list input').last()).toBeDisabled();
  await page.locator('#spoken-review').click();
  await page.locator('dialog.air-dialog .air-card input[type=checkbox]').check({ timeout: 4000 });
  await page.locator('dialog.air-dialog .air-footer .air-primary').click({ timeout: 4000 });
  await expect.poll(async () => (await cues(page)).slice(0, 2)).toEqual(['我们开始吧', '新稿']);
  expect(await page.evaluate(() => MaweBoot.DATA.gap_remove?.provenance?.sources.ai_cleanup?.length || 0)).toBe(0);
});

test('spoken analysis batches with read-only neighbors and resumes the stopped batch without resending earlier targets', async ({ page }, info) => {
  const { calls } = await start(page);
  const cancelled = [];
  await page.route('**/api/ai/task/cancel', route => {
    cancelled.push(route.request().postDataJSON().id);
    return route.fulfill({ json: { ok: true } });
  });
  await page.route('**/api/ai/tasks', route => route.fulfill({ json: { ok: true,
    tasks: calls.map((call, i) => ({ id: String(i + 1), status: i === 1 ? 'running' : 'done',
      result: { suggestions: i === 0 ? [] : [
        { id: 'q2', kind: 'key', title: '只读', quote: '示例 79', reason: '不应展示' },
        { id: 'q3', kind: 'key', title: '回顾', quote: '示例 80', reason: '总结' },
      ] },
    })),
  } }));
  await page.evaluate(() => {
    const segments = Array.from({ length: 85 }, (_, i) => ({
      id: 'private-' + i, start: i * 2000, end: i * 2000 + 1600, text: '示例 ' + i,
    }));
    MaweProjectLoad.applyCanonicalProject({ schema: 'moy.asr.project.v1', media: '', segments }, '讲解.mosp');
  });
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="check"]').click();
  await page.locator('#mc-spoken').click();
  await page.locator('#spoken-run').click();
  await expect.poll(() => calls.length).toBe(2);
  await expect(page.locator('#ai-task-progress-percent')).toHaveText('80 / 85');
  await expect(page.locator('#ai-task-progress-bar')).toBeVisible();
  await expect(page.locator('#ai-task-progress-model')).toContainText('本机示例模型');
  const panel = await page.locator('#moy-dialog').boundingBox();
  const progress = await page.locator('#ai-task-progress').boundingBox();
  expect(progress.y - panel.y - panel.height).toBeGreaterThanOrEqual(8);
  await captureDock(page, info, 'dock-batch');
  await page.locator('#spoken-run').click();
  await expect.poll(() => cancelled).toEqual(['2']);
  await expect(page.locator('#spoken-run')).toHaveText('继续分析');
  expect(calls[0].payload.cues).toHaveLength(83);
  expect(calls[0].payload.cues.filter(c => !c.contextOnly)).toHaveLength(80);
  await page.locator('#spoken-run').click();
  await expect(page.locator('#ai-task-progress-percent')).toHaveText('80 / 85');
  await expect(page.locator('#spoken-progress')).toHaveText('已分析 85 / 85 条');
  expect(calls[2].payload.cues.filter(c => c.contextOnly).map(c => c.text)).toEqual(['示例 77', '示例 78', '示例 79']);
  expect(calls[2].payload.cues.filter(c => !c.contextOnly)).toHaveLength(5);
  await expect(page.locator('#spoken-list article')).toHaveCount(1);
  await expect(page.locator('#spoken-list')).toContainText('回顾');
  await page.locator('#spoken-list button').click();
  expect(await page.evaluate(() => Array.from(MaweState.selection.indices('main')))).toEqual([80]);
});

test('波形核验将口播和标记分开筛选，选用后一起撤销', async ({ page }, info) => {
  await spokenFixture(page);
  await page.locator('#spoken-run').click();
  await expect(page.locator('#spoken-summary')).toContainText('清理 2');
  await page.locator('#spoken-method').selectOption('gap');
  await page.locator('#spoken-local').click();
  const review = page.locator('#ai-preview-dialog');
  await expect(review.locator('.arl-row')).toHaveCount(5);
  await expect(review.locator('.arl-band')).toHaveCount(1);
  await expect(review.locator('.arl-tools input')).toBeChecked();
  expect(await review.locator('.arl-line del').evaluate(el => el.previousSibling?.textContent || '')).toBe('');
  await review.screenshot({ path: info.outputPath('spoken-local.png') });
  await review.locator('.arl-bar').getByText(/口播清理/).click();
  await expect(review.locator('.arl-row')).toHaveCount(1);
  await page.keyboard.press('g');
  await review.locator('.arl-bar').getByText(/标记/).click();
  await expect(review.locator('.arl-row')).toHaveCount(4);
  await page.keyboard.press('g');
  await review.locator('.arl-bar').getByText(/全部/).click();
  await expect(review.locator('.arl-yes')).toHaveCount(2);
  await page.locator('#ai-preview-apply').click();
  await page.locator('#ai-preview-apply').click();
  const first = () => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text);
  await expect.poll(first).toBe('我们开始吧');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items.map(w => w.start))).toEqual([1500, 1900]);
  expect(await page.evaluate(() => MaweBoot.DATA.markers.some(m => m.name.includes('室内布光')))).toBe(true);
  await page.locator('#ai-preview-discard').click();
  await page.keyboard.press('Control+z');
  expect(await first()).toBe('我们我们开始吧');
  expect(await page.evaluate(() => MaweBoot.DATA.markers?.length || 0)).toBe(0);
});


test('shared batch settings persist in the editor and full check groups independent requests', async ({page}, info) => {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweCoreState?.waveformEditor));
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  await page.locator('#ai-feature-toggle').check();
  await expect(page.locator('#aiBatchDefault option')).toHaveCount(10);
  await page.locator('#aiBatchDefault').selectOption('3');
  await page.locator('#aiBatchProvider').selectOption('2');
  await page.locator('#aiBatchReduce').uncheck();
  const saved = page.waitForResponse(r => r.url().endsWith('/api/ai/settings') && r.request().method() === 'POST');
  await page.locator('#ai-settings-save').click();
  const response = await (await saved).json();
  expect(response.providers.find(p => p.id === response.providerId)).toMatchObject({
    defaultParallelism:3, providerParallelism:2, reduceOnLimit:false,
  });
  await page.locator('#aiBatchReduce').scrollIntoViewIfNeeded();
  await page.locator('#editor-settings-panel').screenshot({path:info.outputPath('editor-batches.png')});
  const gap = await page.evaluate(() => document.querySelector('#aiBatchReduce').getBoundingClientRect().top
    - document.querySelector('#aiBatchProvider').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  const { calls } = await start(page);
  await page.route('**/api/ai/settings',route => route.fulfill({json:{ok:true,providerId:'custom',providers:[
    {id:'custom',label:'Test',model:'本机示例模型',baseUrl:'http://127.0.0.1:1234/v1',reasoningMode:'auto',
      defaultParallelism:5,providerParallelism:2} ]}}));
  await page.evaluate(async () => {
    await MaweAiSettings.fetchSettings({force:true});
    const segments = Array.from({length:160},(_,i) => ({id:'private-'+i,start:i*2000,end:i*2000+1500,text:'示例 '+i}));
    MaweProjectLoad.applyCanonicalProject({schema:'moy.asr.project.v1',media:'',segments},'测试.mosp');
  });
  await page.route('**/api/ai/tasks', route => route.fulfill({json:{ok:true,tasks:calls.map(({payload},i) => ({
    id:String(i+1),status:'done',result:{parts:Object.fromEntries((payload.cueBatches || [payload]).map(({cues},j) =>
      [j,{texts:Object.fromEntries(cues.map(c=>[c.id,c.text]))}]).reverse())},
  }))}}));
  await page.locator('#moy-assistant').click();
  await page.locator('[data-moy-mode="check"]').click();
  await page.locator('#mc-run').click();
  await expect(page.locator('#mc-progress')).toContainText('160 / 160');
  expect(calls.map(c=>c.payload.cueBatches.map(b=>b.cues.length))).toEqual([[80,80]]);
  expect(JSON.stringify(calls)).not.toMatch(/private-|projectContext/);
});
