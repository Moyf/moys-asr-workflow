import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { disableLauncherStartupCard, openLauncherStorageFixture } from './launcher-ready.mjs';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer } from './helpers.mjs';

let directory, server;
test.beforeAll(async () => {
  directory = makeTempDir('editor-assistant');
  server = await startBlankServer(await findFreePort(), join(directory, 'settings'), { isolateAiSettings: true });
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(directory); });

async function start(page, results) {
  const calls = [], saved = new Map(), terms = [];
  await disableOnboarding(page);
  await page.route('**/api/ai/settings', route => route.fulfill({ json: { ok: true, providerId: 'custom', providers: [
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
      result: kind === 'ai-chat' ? { answer: '这里的达芬奇指剪辑软件。' }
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
  await expect(page.locator('#moy-assistant')).toBeHidden();
  await page.locator('#editor-settings-toggle').click();
  await page.locator('#editor-settings-tab-ai').click();
  await page.locator('#ai-feature-toggle').check();
  await page.locator('#ai-assistant-toggle').check();
  await page.locator('#editor-settings-close').click();
  await expect(page.locator('#moy-assistant')).toBeVisible();
  await expect.poll(() => page.locator('#moy-assistant img').evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  return { calls, saved, terms };
}
const cues = page => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(c => c.text));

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
  await page.locator('#moy-input').fill('核对这一句');
  shared.model = 'latest';
  await page.locator('#moy-submit').click();
  await expect(page.locator('#moy-model')).toHaveText('Test · latest');
  await expect(page.locator('#moy-input')).toHaveValue('核对这一句');
  expect(calls).toHaveLength(0);
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('shared-editor.png') });
  await page.locator('#moy-submit').click();
  await expect.poll(() => calls[0]?.payload.expectedModel).toBe('latest');
});

test('project context, optional sticker, scoped chat and editable suggestions', async ({ page }, info) => {
  const { calls } = await start(page);
  await page.locator('#project-settings-toggle').click();
  await page.locator('#editor-settings-tab-project-ai').click();
  await page.locator('#project-ai-topic').fill('调色课程');
  await page.locator('#project-ai-glossary').fill('达分奇 → 达芬奇');
  await expect(page.locator('#project-ai-share')).not.toBeChecked();
  await page.locator('#project-settings-panel').screenshot({ path: info.outputPath('context.png') });
  await page.locator('#project-settings-close').click();
  await page.screenshot({ path: info.outputPath('mascot.png') });
  await page.locator('#moy-assistant').click();
  await expect(page.locator('#moy-count')).toContainText('2');
  await page.locator('#moy-input').fill('这里是什么软件？');
  await page.locator('#moy-submit').click();
  await expect(page.locator('#moy-messages')).toContainText('剪辑软件');
  expect(calls[0].payload.projectContext).toBeUndefined();
  await page.locator('#moy-input').fill('为什么？');
  await page.locator('#moy-submit').click();
  await expect(page.locator('#moy-messages p')).toHaveCount(4);
  expect(calls[1].payload.history).toHaveLength(2);
  await page.locator('#moy-dialog').screenshot({ path: info.outputPath('chat.png') });
  await page.locator('#moy-context').click();
  await page.locator('#project-ai-share').check();
  await page.locator('#project-settings-close').click();
  await page.locator('#moy-assistant').click();
  await expect(page.locator('#moy-messages p')).toHaveCount(0);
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
  await page.evaluate(() => MaweHistory.performUndo());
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
    ['en', 'Moy selection assistant'], ['zh-TW', 'Moy 選取範圍助手'], ['ja', 'Moy 選択アシスタント'],
  ]) {
    await page.locator('#language-toggle').evaluate((el, value) => {
      el.value = value;
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, lang);
    await page.locator('#moy-assistant').click();
    await expect(page.locator('#moy-title')).toHaveText(title);
    await expect(page.locator('#moy-excerpt')).toContainText('保存');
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
