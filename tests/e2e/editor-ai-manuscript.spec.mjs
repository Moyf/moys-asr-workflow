import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer } from './helpers.mjs';

test.use({ trace: 'off', video: 'off', screenshot: 'off' });

let directory, server;
test.beforeAll(async () => {
  directory = makeTempDir('editor-ai-manuscript');
  server = await startBlankServer(await findFreePort(), join(directory, 'settings'), {
    isolateAiSettings: true, env: { MAW_EDITOR_AGENT_APPROVAL: '' },
  });
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(directory); });

test('manuscript shares filters, drafts, validation and focus with the built-in list', async ({ page }) => {
  await disableOnboarding(page);
  await page.route('**/api/ai/**', route => route.abort());
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweAiPreview));
  await page.evaluate(() => MaweAiPreview.present({
    label: 'Review',
    rows: [
      { id: 'b', index: 4, start: 4100, before: 'Hello', after: 'Hello!', editable: true },
      { id: 'a', index: 0, start: 100, before: '甲乙', after: '甲丙', editable: true },
      { id: 'c', index: 6, start: 6100, before: '原句', after: '原句', editable: true },
    ],
    refresh: rows => rows.map(row => {
      const reason = !row.after ? '无效' : row.before === row.after ? '没有变化' : '';
      return { ...row, reason, draftInvalid: !!reason, conflict: !!reason };
    }),
    apply: rows => rows.map(row => row.id),
  }));
  const dialog = page.locator('#ai-preview-dialog');
  const editor = dialog.locator('.aim-editor');
  const lines = dialog.locator('.aim-line');
  await page.locator('#ai-preview-open').click();
  await expect(dialog.locator('.ai-preview-row')).toHaveCount(2);
  await dialog.locator('.aim-manuscript').click();
  await expect(editor).toBeFocused();
  await expect(lines).toHaveCount(2);
  await expect(lines.first().locator('.aim-meta strong')).toHaveText('#1');
  await expect(lines.nth(1).locator('ins')).toHaveText('!');
  await dialog.locator('#ai-preview-filter').click();
  await expect(lines).toHaveCount(3);
  await lines.first().press('Enter');
  await expect(editor).toBeFocused();
  await editor.fill('');
  await expect(dialog.locator('.aim-accept')).toBeDisabled();
  const draft = '<img src=x> & ' + 'long'.repeat(1100);
  await editor.fill(draft);
  await expect(dialog.locator('.aim-paper img')).toHaveCount(0);
  await expect(lines.first().locator('ins')).toHaveText(draft);
  await dialog.locator('.aim-accept').click();
  await expect(editor).toHaveValue('Hello!');
  await expect(editor).toBeFocused();
  await dialog.locator('.aim-skip').click();
  await expect(dialog.locator('.aim-accept')).toBeDisabled();
  await dialog.locator('.aim-prev').click();
  await expect(editor).toBeFocused();
  await dialog.locator('.aim-list').click();
  await expect(dialog.locator('.aim-list')).toBeFocused();
  await expect(dialog.locator('.ai-preview-row input').first()).not.toBeChecked();
  await expect(dialog.locator('.ai-preview-candidate').nth(1)).toHaveValue(draft);
  await dialog.locator('.aim-manuscript').click();
  await page.locator('#ai-preview-close').click();
  await page.locator('#ai-preview-open').click();
  await expect(editor).toHaveValue('Hello!');
  await page.setViewportSize({ width: 375, height: 700 });
  await lines.first().click();
  await expect(editor).toHaveValue(draft);
  expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await dialog.locator('.aim-actions').evaluate(el =>
    el.getBoundingClientRect().top - el.previousElementSibling.getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
  await page.locator('#ai-preview-apply').click();
  await expect(lines).toHaveCount(2);
  await expect(dialog.locator('.aim-row[data-checked="true"]')).toHaveCount(0);
  await page.locator('#ai-preview-discard').click();
  await expect(page.locator('#ai-preview-open')).toBeHidden();
});

test('English translation shows the source literally and structure stays in the list', async ({ page }) => {
  await disableOnboarding(page);
  await page.route('**/api/ai/**', route => route.abort());
  const url = new URL(server.url);
  url.searchParams.set('lang', 'en');
  await page.goto(url.href);
  await page.waitForFunction(() => Boolean(window.MaweAiPreview));
  await page.evaluate(() => MaweAiPreview.present({
    label: 'Translation', apply: () => [],
    rows: [{ id: 'a', translation: true, source: '清单', before: 'Table', after: 'List', checked: false }],
  }));
  const dialog = page.locator('#ai-preview-dialog');
  await page.locator('#ai-preview-open').click();
  await dialog.getByRole('button', { name: 'Manuscript' }).click();
  await expect(dialog.locator('.aim-source')).toHaveText('清单');
  await expect(dialog.locator('del')).toHaveText('Table');
  await expect(dialog.locator('ins')).toHaveText('List');
  await expect(dialog.locator('#ai-preview-apply')).toBeDisabled();
  await dialog.locator('.aim-accept').click();
  await expect(dialog.locator('#ai-preview-apply')).toBeEnabled();
  await dialog.locator('#ai-preview-discard').click();
  await page.evaluate(() => MaweAiPreview.present({
    label: 'Split', apply: () => [], rows: [{ id: 's', before: '甲乙', after: '甲⎪乙' }],
  }));
  await page.locator('#ai-preview-open').click();
  await expect(dialog.locator('.aim-manuscript')).toHaveCount(0);
  await expect(dialog.locator('.aim-note')).toContainText('non-text operations');
  await expect(dialog.locator('.ai-preview-candidate')).toHaveAttribute('readonly', '');
});

test('empty changes filter leaves the switch usable and restores the current draft', async ({ page }) => {
  await disableOnboarding(page);
  await page.route('**/api/ai/**', route => route.abort());
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweAiPreview));
  await page.evaluate(() => MaweAiPreview.present({
    apply: () => [],
    rows: ['甲', '乙'].map(id => ({ id, before: id, after: id, editable: true, conflict: true, reason: '没有变化' })),
  }));
  await page.locator('#ai-preview-open').click();
  const toggle = page.locator('.aim-manuscript');
  await toggle.click();
  await expect(toggle).toBeFocused();
  await expect(page.locator('.ai-preview-empty')).toBeVisible();
  await expect(page.locator('.aim-editor')).toHaveCount(0);
  await page.locator('#ai-preview-filter').click();
  await expect(page.locator('.aim-line')).toHaveCount(2);
  await expect(page.locator('.aim-editor')).toHaveValue('甲');
  await expect(page.locator('#ai-preview-apply')).toBeDisabled();
});

test('default bold keeps raw markup in drafts and restores literal diffs for rewritten text', async ({ page }) => {
  await disableOnboarding(page);
  await page.route('**/api/ai/**', route => route.abort());
  await page.goto(server.url);
  await page.waitForFunction(() => Boolean(window.MaweAiPreview));
  await page.evaluate(() => MaweAiPreview.present({
    label: 'AI 加粗关键词', apply: () => [],
    rows: [{ id: 'bird', source: '**风声**与鸟鸣', before: '**风声**与鸟鸣',
      after: '**风声**与**鸟鸣**', formatPreset: 'ai-bold', editable: true }],
    refresh: rows => rows.map(row => ({ ...row, conflict: row.after !== '**风声**与**鸟鸣**' })),
  }));
  await page.locator('#ai-preview-open').click();
  const dialog = page.locator('#ai-preview-dialog');
  await dialog.locator('.aim-manuscript').click();
  const line = dialog.locator('.aim-text');
  await expect(line).toHaveText('风声与鸟鸣');
  await expect(line.locator('strong')).toHaveText(['风声', '鸟鸣']);
  await expect(line.locator('.aim-bold-new')).toHaveText('鸟鸣');
  const editor = dialog.locator('.aim-editor');
  await expect(editor).toHaveValue('**风声**与**鸟鸣**');
  await editor.fill('**风声**与**鸟叫**');
  await expect(line.locator('strong')).toHaveCount(0);
  await expect(line.locator('ins')).toHaveText(['**', '叫**']);
  await expect(line.locator('del')).toHaveText('鸣');
  await expect(dialog.locator('.aim-accept')).toBeDisabled();
  await editor.fill('**风声**与**鸟鸣**');
  await expect(line).toHaveText('风声与鸟鸣');
  await dialog.locator('.aim-list').click();
  await expect(dialog.locator('.ai-preview-candidate')).toHaveValue('**风声**与**鸟鸣**');
});
