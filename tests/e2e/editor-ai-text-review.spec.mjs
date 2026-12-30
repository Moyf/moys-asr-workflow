import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createUtilsModule as createProjectTracks } from '../../web/shared/utils/project-tracks.js';
import {
  cleanupTempDir, closeSettingsPanels, disableOnboarding, findFreePort, makeTempDir,
  openSettingsPage, startBlankServer,
} from './helpers.mjs';

// Use the production bundle, including the real task poller and history.
// Keep the local request token out of traces and intercept all provider traffic.
test.use({ trace: 'off' });
const original = ['保留**原有**关键词', '第二句重点', '第三句示例', '最后一句'];
const segments = original.map((text, i) => ({
  id: `cue-${i}`, text, start: i * 1000, end: i * 1000 + 900,
}));
const cue = (page, index) => page.locator(`.cue[data-idx="${index}"] .text`);
const texts = page => page.locator('#cues-container > .cue .text');
let directory, server;

test.beforeEach(async ({ page }) => {
  directory = makeTempDir('ai-text-review');
  server = await startBlankServer(await findFreePort(), join(directory, 'settings'), {
    production: true, isolateAiSettings: true, env: { MAW_EDITOR_AGENT_APPROVAL: '' },
  });
  await disableOnboarding(page);
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ autoSaveProject: false, aiEnabled: false }));
  });
  await mockSettings(page);
  await page.goto(server.url);
});

async function mockSettings(page) {
  await page.route('**/api/ai/**', route => route.abort());
  await page.route('**/api/ai/settings', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { ok: true, providerId: 'custom', providers: [
      { id: 'custom', label: 'Custom', baseUrl: 'http://127.0.0.1:1234/v1', model: 'test', reasoningMode: 'auto' },
    ] } }) : route.abort());
}

test.afterEach(async () => {
  try { await server?.stop(); } finally { cleanupTempDir(directory); server = null; }
});

async function configureReview(page, internal) {
  const builtIn = page.locator('#agent-bridge-review-internal');
  const external = page.locator('#agent-bridge-review-external');
  const enabled = page.locator('#ai-feature-toggle');
  await openSettingsPage(page, 'ai');
  await expect(builtIn).toBeChecked();
  await expect(external).toBeChecked();
  await expect(enabled).not.toBeChecked();
  await enabled.check();
  await (internal ? external : builtIn).uncheck();
  await closeSettingsPanels(page);
  await page.reload();
  await openSettingsPage(page, 'ai');
  await expect(enabled).toBeChecked();
  await expect(builtIn).toBeChecked({ checked: internal });
  await expect(external).toBeChecked({ checked: !internal });
  await closeSettingsPanels(page);

  const project = createProjectTracks().makeProject(segments);
  await page.locator('#open-project-file').setInputFiles({
    name: 'text-review.mosp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
  });
  await expect(texts(page)).toHaveText(original);
  if (await page.locator('#project-media-modal').isVisible()) await page.locator('#project-media-later').click();
}

async function submit(page, kind, suggestions, whileRunning = async () => {}) {
  const id = `synthetic-${kind}`;
  const result = { texts: Object.fromEntries(segments.map((segment, i) => [segment.id, suggestions[i]])) };
  let release;
  const held = new Promise(resolve => { release = resolve; });
  let submitted;
  await page.route('**/api/ai/task', route => {
    const { kind, payload } = route.request().postDataJSON();
    submitted = { kind, payload };
    return route.fulfill({ json: { ok: true, task: { id, status: 'queued' } } });
  });
  await page.route('**/api/ai/tasks', async route => {
    await held;
    await route.fulfill({ json: { ok: true, tasks: [{ id, status: 'done', result }] } });
  });
  try {
    await cue(page, 0).click();
    await cue(page, 3).click({ modifiers: ['Shift'] });
    await expect(page.locator('.cue.selected')).toHaveCount(4);
    await cue(page, 0).click({ button: 'right' });
    const menu = page.locator('#ctxmenu .ctxmenu-submenu.ai-actions');
    await menu.hover();
    await menu.getByRole('button', { name: kind === 'ai-bold' ? '加粗关键词…' : 'Emoji 点缀…' }).click();
    await expect.poll(() => submitted).toEqual({
      kind, payload: {
        providerId: 'custom', expectedBaseUrl: 'http://127.0.0.1:1234/v1', expectedModel: 'test', expectedReasoningMode: 'auto',
        cues: segments.map(({ id, text }) => ({ id, text })), lang: 'zh', customPrompt: null,
      },
    });
    await whileRunning();
  } finally {
    release();
  }
}

async function checkHistory(page, before, after) {
  await expect(texts(page)).toHaveText(after);
  await page.keyboard.press('Control+z');
  await expect(texts(page)).toHaveText(before);
  await page.keyboard.press('Control+y');
  await expect(texts(page)).toHaveText(after);
}

test('built-in bold review keeps old emphasis, edited drafts and manual selection with external review off', async ({ page }) => {
  await configureReview(page, true);
  // The first suggestion moves an existing emphasis span. It must be rejected
  // even though removing all the asterisks would yield exactly the same text.
  const proposals = ['**保留**原有关键词', '第二句**重点**', '**第三句**示例', '**最后**一句'];
  await submit(page, 'ai-bold', proposals);
  const open = page.locator('#ai-preview-open');
  await expect(open).toBeVisible();
  await expect(texts(page)).toHaveText(original);
  await open.click();
  await expect(page.locator('#ai-preview-title')).toContainText('AI 加粗关键词');
  const rows = page.locator('.ai-preview-row');
  const check = index => rows.nth(index).locator('input[type="checkbox"]');
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toContainText('结果修改了原文或格式不符');
  await expect(check(0)).toBeDisabled();
  await expect(check(0)).not.toBeChecked();
  await expect(check(1)).toBeChecked();
  await expect(check(2)).toBeChecked();
  await check(3).uncheck();
  await rows.nth(1).locator('summary').click();
  const editor = rows.nth(1).locator('textarea');
  await expect(editor).toHaveValue(proposals[1]);
  await editor.fill('长'.repeat(4001));
  await expect(rows.nth(1)).toContainText('建议超过 4000 字符，请缩短后再应用');
  await expect(check(1)).toBeDisabled();
  await expect(check(1)).not.toBeChecked();
  await expect(check(2)).toBeChecked();
  await editor.fill('**第二句**重点');
  await expect(check(1)).toBeEnabled();
  await expect(check(1)).toBeChecked();
  await page.locator('#ai-preview-close').click();
  await expect(texts(page)).toHaveText(original);
  await open.click();
  await expect(editor).toHaveValue('**第二句**重点');
  await expect(check(3)).not.toBeChecked();
  await expect(page.locator('#ai-preview-apply')).toHaveText('应用勾选 2 条');
  await page.locator('#ai-preview-apply').click();
  await expect(page.locator('#ai-preview-status')).toContainText('已应用 2 条');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('结果修改了原文或格式不符');
  await page.locator('#ai-preview-discard').click();
  await expect(open).toBeHidden();
  await checkHistory(page, original, [original[0], '**第二句**重点', proposals[2], original[3]]);
});

test('direct Emoji skips stale and malformed output, preserving the manual edit across undo and redo', async ({ page }) => {
  await configureReview(page, false);
  const proposals = ['🎯 保留**原有**关键词', '🎬 第二句重点', '🌟🌟 第三句示例', '👩‍💻 最后一句'];
  const manual = '人工改写第二句';
  await submit(page, 'ai-emoji', proposals, async () => {
    const second = cue(page, 1);
    await second.dblclick();
    await second.fill(manual);
    await page.keyboard.press('Enter');
    await expect(second).toHaveText(manual);
    await expect(cue(page, 0)).toHaveText(original[0]);
  });
  const before = [original[0], manual, original[2], original[3]];
  const after = [proposals[0], manual, original[2], proposals[3]];
  await expect(texts(page)).toHaveText(after);
  await expect(page.locator('#ai-preview-open')).toBeHidden();
  await expect(page.locator('#ai-preview-dialog')).toBeHidden();
  await expect(page.locator('.air-dialog')).toHaveCount(0);
  await checkHistory(page, before, after);
});

for (const atStart of [true, false]) {
  test(`built-in review stays mandatory when enabled at ${atStart ? 'submission' : 'completion'} across tabs`, async ({ page, context }) => {
    await configureReview(page, atStart);
    const other = await context.newPage();
    await disableOnboarding(other);
    await mockSettings(other);
    await other.goto(server.url);
    await openSettingsPage(other, 'ai');
    const remote = other.locator('#agent-bridge-review-internal');
    const local = page.locator('#agent-bridge-review-internal');
    await expect(remote).toBeChecked({ checked: atStart });
    await expect(local).toBeChecked({ checked: atStart });
    const proposals = original.map(text => `🎬 ${text}`);
    await submit(page, 'ai-emoji', proposals, async () => {
      if (atStart) await remote.uncheck();
      else await other.evaluate(() => localStorage.clear());
      await expect(local).toBeChecked({ checked: !atStart });
    });
    await expect(page.locator('#ai-preview-open')).toBeVisible();
    await expect(texts(page)).toHaveText(original);
    await page.locator('#ai-preview-open').click();
    await expect(page.locator('#ai-preview-title')).toContainText('AI Emoji 点缀');
    await expect(page.locator('.ai-preview-row input:checked')).toHaveCount(4);
    await page.locator('#ai-preview-apply').click();
    await expect(page.locator('#ai-preview-dialog')).toBeHidden();
    await checkHistory(page, original, proposals);
  });
}
