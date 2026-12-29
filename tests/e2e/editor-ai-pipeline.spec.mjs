import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { createUtilsModule } from '../../web/shared/utils/project-tracks.js';
import { cleanupTempDir, disableOnboarding, findFreePort, makeTempDir, startBlankServer } from './helpers.mjs';

test('pipeline review keeps a concurrent manual edit and undoes the other two cues together', async ({ page }) => {
  const dir = makeTempDir('ai-pipeline');
  let server;
  try {
    server = await startBlankServer(await findFreePort(), join(dir, 'settings'), {
      isolateAiSettings: true, env: { MAW_EDITOR_AGENT_APPROVAL: '' },
    });
    await disableOnboarding(page);
    await page.route('**/api/ai/**', route => route.abort());
    await page.addInitScript(() => {
      localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false, aiEnabled: false }));
      localStorage.setItem('mawe.ai.review.internal', 'true');
    });
    await page.goto(server.url);
    const original = ['第一句', '第二句', '第三句'];
    const project = createUtilsModule().makeProject(original.map((text, i) => ({
      id: 'cue-' + i, start: i * 1000, end: i * 1000 + 900, text,
    })));
    await page.locator('#open-project-file').setInputFiles({
      name: 'pipeline.mosp', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)),
    });
    const texts = page.locator('#cues-container > .cue .text');
    await expect(texts).toHaveText(original);
    if (await page.locator('#project-media-modal').isVisible()) await page.locator('#project-media-later').click();

    // The existing Editor fixture publishes module bindings only in tests.
    const run = await page.evaluateHandle(() => {
      const main = MaweBoot.DATA.tracks.find(track => track.role === 'main');
      return MaweAiTextTasks.beginPipeline({
        targets: main.segments.map(cue => ({ track_id: main.id, segment_id: cue.id })),
      });
    });
    await texts.nth(1).dblclick();
    await texts.nth(1).fill('手改第二句');
    await page.keyboard.press('Enter');
    const before = ['第一句', '手改第二句', '第三句'];
    await expect(texts).toHaveText(before);
    const pending = await run.evaluate(work => work.submit(work.input.targets.map(({ target, text }, i) =>
      ({ id: 'op' + i, action: 'replace_text', target, text: text + '。' }))));
    expect(pending.status).toBe('pending');
    const dialog = page.locator('dialog.air-dialog:not(.air-confirm)');
    await dialog.locator('.air-primary').click();
    await expect(dialog).toBeHidden();
    const after = ['第一句。', '手改第二句', '第三句。'];
    await expect(texts).toHaveText(after);
    const receipt = await run.evaluate(work => work.result());
    expect(receipt).toEqual({ batchId: pending.batchId, status: 'applied', results: [
      { id: 'op0', status: 'applied' }, { id: 'op1', status: 'skipped', reason: 'target_changed' },
      { id: 'op2', status: 'applied' },
    ] });
    await page.locator('#undo-btn').click();
    await expect(texts).toHaveText(before);
    expect(await run.evaluate(work => work.result())).toEqual(receipt);
    await page.locator('#redo-btn').click();
    await expect(texts).toHaveText(after);
    await run.dispose();
  } finally {
    try { await server?.stop(); } finally { cleanupTempDir(dir); }
  }
});
