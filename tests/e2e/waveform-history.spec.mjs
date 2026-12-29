import { expect, test } from '@playwright/test';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanupTempDir,
  disableOnboarding,
  addBwfTimeReference,
  DURATION_MS,
  findFreePort,
  generateProjectJson,
  generateWav,
  makeFirstCueWordSplittable,
  makeTempDir,
  startServer,
  testSegments, closeSettingsPanels, openSettingsPage, toggleGlobalSettings } from './helpers.mjs';

let tempDir;
let server;

test.beforeAll(async () => {
  // Match the server's resolved path, including Windows filesystem casing.
  tempDir = realpathSync.native(makeTempDir('history 中文 # %20'));
  const mediaPath = join(tempDir, 'synthetic.wav');
  const projectPath = join(tempDir, 'project.json');
  generateWav(mediaPath, DURATION_MS / 1000);
  addBwfTimeReference(mediaPath, 1234);
  generateProjectJson(projectPath);
  server = await startServer(projectPath, mediaPath, await findFreePort());
});

test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

test.beforeEach(async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false }));
  });
});

// 「预览字幕」开关位于全局设置的「视频预览」分区；打开窗口勾选后关闭。
async function enableSubtitleOverlayPreview(page) {
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'subtitle-preview');
  await page.locator('#overlay-toggle').check();
  await closeSettingsPanels(page);
}

test('removes adjacent corner radii from cue fragments split across waveform rows', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    MaweCoreState.waveformEditor.settings.mode = 'multi';
    MaweCoreState.waveformEditor.settings.secondsPerRow = 5;
    MaweCoreState.waveformEditor.multiRange = [-1, -1];
    MaweCoreState.waveformEditor.render();
  });

  const fragments = await page.evaluate(() => [0, 1].map((rowIndex) => {
    const block = document.querySelector(
      `.waveform-row[data-row-index="${rowIndex}"] .waveform-cue-block[data-idx="0"]`,
    );
    if (!block) return null;
    const style = getComputedStyle(block);
    return {
      classes: [...block.classList],
      borderTopLeftRadius: style.borderTopLeftRadius,
      borderTopRightRadius: style.borderTopRightRadius,
      borderBottomLeftRadius: style.borderBottomLeftRadius,
      borderBottomRightRadius: style.borderBottomRightRadius,
    };
  }));

  expect(fragments[0]).not.toBeNull();
  expect(fragments[1]).not.toBeNull();
  expect(fragments[0].classes).toContain('continues-to-next-row');
  expect(fragments[1].classes).toContain('continues-from-previous-row');
  expect(fragments[0].borderTopRightRadius).toBe('0px');
  expect(fragments[0].borderBottomRightRadius).toBe('0px');
  expect(fragments[1].borderTopLeftRadius).toBe('0px');
  expect(fragments[1].borderBottomLeftRadius).toBe('0px');
  expect(fragments[0].borderTopLeftRadius).not.toBe('0px');
  expect(fragments[1].borderTopRightRadius).not.toBe('0px');
});

test('undoing a waveform-created subtitle keeps redo available', async ({ page }) => {
  await page.goto(server.url);
  const row = page.locator('.waveform-row').filter({ has: page.locator('[data-idx="0"]') }).first();
  await expect(row).toBeVisible();

  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box.x + box.width * 0.9, box.y + 20, { button: 'right' });
  await page.locator('#ctxmenu .item', { hasText: '创建字幕' }).click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(7);

  await page.getByRole('button', { name: /撤销|Undo/ }).click();

  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(6);
  await expect(page.getByRole('button', { name: /重做/ })).toBeEnabled();
  await page.getByRole('button', { name: /重做/ }).click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(7);
});

test('blank waveform context menu disables subtitle creation over an existing cue', async ({ page }) => {
  await page.goto(server.url);
  const row = page.locator('.waveform-row').first();
  await expect(row).toBeVisible();
  const box = await row.boundingBox();
  expect(box).not.toBeNull();

  await page.mouse.click(box.x + box.width * 0.4, box.y + 20, { button: 'right' });
  const createItem = page.locator('#ctxmenu .item', { hasText: '创建字幕' });
  await expect(createItem).toHaveClass(/disabled/);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(6);
});

test('gap click does not show drag styling until the pointer moves', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    MaweBoot.DATA.gap_remove = {
      schema: 'moy.asr.gap_remove.v1',
      detector: 'audio_gate',
      minimum_ms: 500,
      threshold_db: -24,
      hysteresis_db: 2,
      lead_in_ms: 40,
      lead_out_ms: 80,
      skip_playback: true,
      operation_mode: 'boundary_drag',
      manual_corrections: false,
      gaps: [{ start: 12000, end: 12500, removed: true }],
    };
    MaweGapRemoveUi.updateGapRemoveUi();
    MaweCuePanel.renderAll({ waveform: 'full' });
  });

  const block = page.locator('.waveform-gap-block[data-gap-index="0"]').first();
  await expect(block).toBeVisible();
  const box = await block.boundingBox();
  expect(box).not.toBeNull();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;

  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(block).not.toHaveClass(/dragging/);
  await page.mouse.move(x + 1, y);
  await expect(block).not.toHaveClass(/dragging/);
  await page.mouse.up();
  await expect(block).not.toHaveClass(/dragging/);

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 100, y);
  await expect(block).toHaveClass(/dragging/);
  await page.mouse.up();
  await expect(block).not.toHaveClass(/dragging/);
});

test('whole-media gap can be filled from the context menu or panel and partially restored', async ({ page }, testInfo) => {
  await page.goto(server.url);
  const row = page.locator('.waveform-row[data-row-index="0"]').first();
  await expect(row).toBeVisible();
  const box = await row.boundingBox();
  const x = box.x + box.width * 0.4;
  const y = box.y + 20;
  const menu = page.locator('#ctxmenu');
  const add = menu.getByText('添加空隙', { exact: true });
  const fill = menu.getByText('铺满空隙', { exact: true });
  const removed = () => page.evaluate(() => MaweGapRemoveData.getRemovedGapRanges());
  const entire = [{ start: 0, end: DURATION_MS }];

  await page.mouse.click(x, y, { button: 'right' });
  await expect(add).toBeVisible();
  await page.keyboard.down('Shift');
  await expect(fill).toBeVisible();
  await expect(add).toHaveCount(0);
  await page.keyboard.up('Shift');
  await expect(add).toBeVisible();
  await page.keyboard.down('Shift');
  await fill.click();
  await page.keyboard.up('Shift');
  await expect.poll(removed).toEqual(entire);

  await page.keyboard.down('Alt');
  await page.mouse.move(box.x + box.width * 0.82, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.94, y);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  const remaining = await removed();
  expect(remaining).toHaveLength(2);
  expect(remaining[0].start).toBe(0);
  expect(remaining[0].end).toBeLessThan(remaining[1].start);
  expect(remaining[1].end).toBe(DURATION_MS);

  await page.locator('#undo-btn').click();
  await expect.poll(removed).toEqual(entire);
  await page.locator('#undo-btn').click();
  await expect.poll(removed).toEqual([]);

  await page.keyboard.down('Shift');
  await page.mouse.click(x, y, { button: 'right' });
  await expect(fill).toBeVisible();
  await page.keyboard.up('Shift');
  await expect(add).toBeVisible();
  await page.keyboard.press('Escape');

  const panel = page.locator('#gap-remove-panel');
  await page.locator('#gap-remove-manage').click();
  const fillButton = panel.getByRole('button', { name: '填满空隙' });
  await fillButton.click();
  await expect.poll(removed).toEqual(entire);
  const spacing = await fillButton.evaluate(button => {
    const bounds = button.getBoundingClientRect();
    const footer = button.closest('footer');
    const clear = footer.querySelector('.gap-remove-clear-actions').getBoundingClientRect();
    return {
      above: bounds.top - footer.previousElementSibling.getBoundingClientRect().bottom,
      next: clear.left - bounds.right,
      alignedLeft: bounds.left === footer.getBoundingClientRect().left,
    };
  });
  expect(spacing.above).toBeGreaterThanOrEqual(8);
  expect(spacing.next).toBeGreaterThanOrEqual(8);
  expect(spacing.alignedLeft).toBe(true);
  await testInfo.attach('gap-fill-spacing', { body: JSON.stringify(spacing), contentType: 'application/json' });
  await panel.screenshot({ path: testInfo.outputPath('gap-fill-panel.png') });
  await page.locator('#undo-btn').click();
  await expect.poll(removed).toEqual([]);
});

test('gap context menu and modifier drags update the gap timeline', async ({ page }) => {
  await page.goto(server.url);
  const setGaps = async (gaps, operationMode = 'boundary_drag') => {
    await page.evaluate(({ nextGaps, nextMode }) => {
      MaweBoot.DATA.gap_remove = {
        schema: 'moy.asr.gap_remove.v1',
        detector: 'audio_gate',
        minimum_ms: 500,
        threshold_db: -24,
        hysteresis_db: 2,
        lead_in_ms: 40,
        lead_out_ms: 80,
        skip_playback: true,
        operation_mode: nextMode,
        manual_corrections: false,
        gaps: nextGaps,
      };
      MaweGapRemoveUi.updateGapRemoveUi();
      MaweCuePanel.renderAll({ waveform: 'full' });
    }, { nextGaps: gaps, nextMode: operationMode });
  };

  const firstRow = page.locator('.waveform-row[data-row-index="0"]').first();
  await expect(firstRow).toBeVisible();
  const firstBox = await firstRow.boundingBox();
  expect(firstBox).not.toBeNull();
  await page.mouse.click(firstBox.x + firstBox.width * 0.4, firstBox.y + 20, { button: 'right' });
  await expect(page.locator('#ctxmenu .item', { hasText: '添加空隙' })).toBeVisible();
  await page.locator('#ctxmenu .item', { hasText: '添加空隙' }).click();
  const added = await page.evaluate(() => MaweBoot.DATA.gap_remove.gaps);
  expect(added).toHaveLength(1);
  expect(added[0].removed).toBe(true);
  expect(added[0].end - added[0].start).toBe(400);

  await setGaps([], 'boundary_drag');
  const altRangeRow = page.locator('.waveform-row[data-row-index="0"]').first();
  const altRangeBox = await altRangeRow.boundingBox();
  expect(altRangeBox).not.toBeNull();
  await page.keyboard.down('Alt');
  await page.mouse.move(altRangeBox.x + altRangeBox.width * 0.82, altRangeBox.y + 20);
  await page.mouse.down();
  await page.mouse.move(altRangeBox.x + altRangeBox.width * 0.94, altRangeBox.y + 20);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  const altAdded = await page.evaluate(() => MaweBoot.DATA.gap_remove.gaps);
  expect(altAdded.some((gap) => (
    gap.removed && gap.start >= 8000 && gap.end <= 10000 && gap.end - gap.start >= 1000
  ))).toBe(true);

  await setGaps([{ start: 10050, end: 10550, removed: true }], 'boundary_and_middle');
  await page.locator('#waveform-settings-toggle').click();
  await expect(page.locator('#gap-remove-operation-mode')).toHaveValue('boundary_and_middle');
  await page.locator('#waveform-settings-toggle').click();
  const middleRow = page.locator('.waveform-row[data-row-index="0"]').first();
  const middleContent = await middleRow.evaluate((element) => ({
    clientLeft: element.clientLeft,
    clientTop: element.clientTop,
    clientWidth: element.clientWidth,
    clientHeight: element.clientHeight,
  }));
  // Feedback from the preceding action can cover the top of the row.
  const middleY = middleContent.clientHeight * 0.8;
  await middleRow.hover({ position: { x: middleContent.clientWidth * 0.2, y: middleY } });
  const middleBox = await middleRow.boundingBox();
  expect(middleBox).not.toBeNull();
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(
    middleBox.x + middleContent.clientLeft + middleContent.clientWidth * 0.3,
    middleBox.y + middleContent.clientTop + middleY,
  );
  await page.mouse.up({ button: 'middle' });
  const middleResult = await page.evaluate(() => MaweBoot.DATA.gap_remove.gaps);
  expect(middleResult.some((gap) => gap.removed && gap.start <= 2000 && gap.end >= 3000)).toBe(true);

  await setGaps([], 'boundary_and_middle');
  const crossMiddleRow = page.locator('.waveform-row[data-row-index="0"]').first();
  const crossMiddleBox = await crossMiddleRow.boundingBox();
  const crossMiddleContent = await crossMiddleRow.evaluate((element) => ({
    clientLeft: element.clientLeft,
    clientWidth: element.clientWidth,
  }));
  expect(crossMiddleBox).not.toBeNull();
  const crossMiddleY = crossMiddleBox.y + crossMiddleBox.height * 0.8;
  const crossMiddleStartX = crossMiddleBox.x + crossMiddleContent.clientLeft
    + crossMiddleContent.clientWidth * 0.98;
  await page.mouse.move(crossMiddleStartX, crossMiddleY);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(crossMiddleStartX + crossMiddleContent.clientWidth * 0.04, crossMiddleY);
  await expect.poll(() => page.evaluate(() => {
    const rows = new Set([...document.querySelectorAll('.waveform-gap-range-preview')]
      .map((element) => element.closest('.waveform-row')?.dataset.rowIndex));
    return rows.has('0') && rows.has('1');
  })).toBe(true);
  await page.mouse.up({ button: 'middle' });
  const crossMiddleResult = await page.evaluate(() => MaweBoot.DATA.gap_remove.gaps);
  expect(crossMiddleResult.some((gap) => (
    gap.removed && gap.start <= 9800 && gap.end >= 10200
  ))).toBe(true);
  await expect.poll(() => page.evaluate(() => (
    document.querySelectorAll('.waveform-gap-range-preview').length === 0
  ))).toBe(true);

  await setGaps([{ start: 10050, end: 10550, removed: true }], 'boundary_and_middle');
  const boundaryHandle = page.locator(
    '.waveform-row[data-row-index="1"] .waveform-gap-block[data-gap-index="0"] .waveform-gap-handle.left',
  );
  await expect(boundaryHandle).toBeVisible();
  const handleBox = await boundaryHandle.boundingBox();
  const boundaryRow = page.locator('.waveform-row[data-row-index="1"]').first();
  const boundaryRowBox = await boundaryRow.boundingBox();
  expect(handleBox).not.toBeNull();
  expect(boundaryRowBox).not.toBeNull();
  await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(boundaryRowBox.x - 30, handleBox.y + handleBox.height / 2);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll(
    '.waveform-gap-boundary-preview',
  )].some((element) => (
    element.closest('.waveform-row')?.dataset.rowIndex === '0'
    && !element.hidden
    && element.getBoundingClientRect().width > 0
  )))).toBe(true);
  await page.mouse.move(boundaryRowBox.x + boundaryRowBox.width * 0.1, handleBox.y + handleBox.height / 2);
  await expect.poll(() => page.evaluate(() => (
    document.querySelectorAll('.waveform-gap-boundary-preview').length === 0
  ))).toBe(true);
  await page.mouse.move(boundaryRowBox.x - 30, handleBox.y + handleBox.height / 2);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll(
    '.waveform-gap-boundary-preview',
  )].some((element) => (
    element.closest('.waveform-row')?.dataset.rowIndex === '0'
    && !element.hidden
    && element.getBoundingClientRect().width > 0
  )))).toBe(true);
  await page.mouse.up();
  const crossRowResult = await page.evaluate(() => MaweBoot.DATA.gap_remove.gaps);
  expect(crossRowResult[0].start).toBeLessThan(10000);

  await setGaps([{ start: 9500, end: 10550, removed: true }], 'boundary_and_middle');
  const shorteningHandle = page.locator(
    '.waveform-row[data-row-index="1"] .waveform-gap-block[data-gap-index="0"] .waveform-gap-handle.right',
  );
  const shorteningHandleBox = await shorteningHandle.boundingBox();
  const previousRow = page.locator('.waveform-row[data-row-index="0"]').first();
  const previousRowBox = await previousRow.boundingBox();
  expect(shorteningHandleBox).not.toBeNull();
  expect(previousRowBox).not.toBeNull();
  await page.mouse.move(
    shorteningHandleBox.x + shorteningHandleBox.width / 2,
    shorteningHandleBox.y + shorteningHandleBox.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    previousRowBox.x - previousRowBox.width * 0.1,
    shorteningHandleBox.y + shorteningHandleBox.height / 2,
  );
  await expect.poll(() => page.evaluate(() => {
    const secondRowBlock = document.querySelector(
      '.waveform-row[data-row-index="1"] .waveform-gap-block[data-gap-index="0"]',
    );
    return Boolean(secondRowBlock?.hidden);
  })).toBe(true);
  await page.mouse.up();

  await setGaps([{ start: 12000, end: 12500, removed: true }]);
  const moveBlock = page.locator('.waveform-gap-block[data-gap-index="0"]').first();
  const moveBox = await moveBlock.boundingBox();
  expect(moveBox).not.toBeNull();
  await page.mouse.move(moveBox.x + moveBox.width / 2, moveBox.y + moveBox.height / 2);
  await page.mouse.down();
  await expect(page.locator('.waveform-gap-block[data-gap-index="0"].dragging')).toHaveCount(0);
  await page.mouse.move(moveBox.x + moveBox.width / 2 + 100, moveBox.y + moveBox.height / 2);
  await expect(page.locator('.waveform-gap-block[data-gap-index="0"].dragging')).toHaveCount(1);
  await page.mouse.up();
  const moved = await page.evaluate(() => MaweBoot.DATA.gap_remove.gaps);
  expect(moved).toHaveLength(1);
  expect(moved[0].start).toBeGreaterThan(12000);
  expect(moved[0].end - moved[0].start).toBe(500);

  await setGaps([{ start: 12000, end: 12500, removed: true }]);
  const copyBlock = page.locator('.waveform-gap-block[data-gap-index="0"]').first();
  const copyBox = await copyBlock.boundingBox();
  expect(copyBox).not.toBeNull();
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(copyBox.x + copyBox.width / 2, copyBox.y + copyBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(copyBox.x + copyBox.width / 2 + 250, copyBox.y + copyBox.height / 2);
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  const copied = await page.evaluate(() => MaweBoot.DATA.gap_remove.gaps);
  expect(copied).toHaveLength(2);
  expect(copied.some((gap) => gap.start === 12000 && gap.end === 12500)).toBe(true);
  expect(copied.some((gap) => gap.start > 12500)).toBe(true);
});

test('gap settings expose compact actions and screenshot defaults', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('#gap-remove-manage').click();

  await expect(page.locator('#gap-remove-threshold')).toHaveValue('400');
  await expect(page.locator('#gap-remove-volume-threshold')).toHaveValue('-28');
  await expect(page.locator('#gap-remove-lead-in')).toHaveValue('120');
  await expect(page.locator('#gap-remove-lead-out')).toHaveValue('80');
  await expect(page.locator('#gap-remove-hysteresis')).toHaveValue('2');
  await expect(page.locator('#gap-remove-summary')).toHaveCount(0);

  const shrinkAction = page.locator('#gap-remove-shrink').locator('xpath=..');
  await expect(shrinkAction).toHaveClass(/gap-remove-inline-action/);
  await expect(page.locator('#gap-remove-shrink')).toHaveClass(/gap-remove-inline-button/);
  await expect(page.locator('#gap-remove-shrink')).toHaveText('进一步收缩空隙');
  await expect(shrinkAction.locator('small')).toHaveText('在现有基础上，使当前所有空隙进一步收缩');

  const disableAction = page.locator('#gap-remove-disable-button').locator('xpath=..');
  await expect(disableAction).toHaveClass(/gap-remove-inline-action/);
  await expect(page.locator('#gap-remove-disable-button')).toHaveClass(/gap-remove-inline-button/);
  await expect(disableAction.locator('small')).toHaveText('禁用位于空隙范围内的字幕（当前有 0 条未禁用）');
  await expect(page.locator('#gap-remove-lead-in').locator('xpath=../../small')).toHaveCSS('font-size', '11px');
});

test('disables subtitles by removed-gap coverage and remaining duration thresholds', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length = 0;
    [
      { id: 'full-gap', start: 1000, end: 2000, text: '完全在空隙内' },
      { id: 'partial', start: 0, end: 2000, text: '覆盖一半' },
      { id: 'near-gap', start: 800, end: 2000, text: '覆盖率和剩余时长都满足' },
      { id: 'outside', start: 3000, end: 4000, text: '不在空隙内' },
    ].forEach((segment) => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.push(segment));
    MaweBoot.DATA.gap_remove = {
      schema: 'moy.asr.gap_remove.v1',
      detector: 'audio_gate',
      minimum_ms: 500,
      threshold_db: -24,
      hysteresis_db: 2,
      lead_in_ms: 40,
      lead_out_ms: 80,
      skip_playback: true,
      operation_mode: 'boundary_drag',
      manual_corrections: false,
      gaps: [
        { start: 1000, end: 1500, removed: true },
        { start: 1450, end: 2000, removed: true },
        { start: 3000, end: 3500, removed: false },
      ],
    };
    MaweGapRemoveUi.updateGapRemoveUi();
    MaweCuePanel.renderAll({ waveform: 'full' });
  });

  await page.locator('#gap-remove-manage').click();
  await page.locator('#gap-remove-disable-toggle').click();
  await expect(page.locator('#gap-remove-disable-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#gap-remove-disable-coverage')).toHaveValue('80');
  await expect(page.locator('#gap-remove-disable-remaining')).toHaveValue('300');
  await expect(page.locator('#gap-remove-disable-button')).toBeEnabled();
  await expect(page.locator('#gap-remove-disable-hint')).toHaveText('禁用位于空隙范围内的字幕（当前有 2 条未禁用）');

  await page.locator('#gap-remove-disable-button').click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => Boolean(segment.disabled))))
    .toEqual([true, false, true, false]);
  await expect(page.locator('#gap-remove-disable-hint')).toHaveText('禁用位于空隙范围内的字幕（当前有 0 条未禁用）');
  await expect(page.locator('#hint-stack')).toContainText('已禁用 2 条静音空隙内的字幕');

  await page.locator('#undo-btn').click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => Boolean(segment.disabled))))
    .toEqual([false, false, false, false]);
  await expect(page.locator('#gap-remove-disable-hint')).toHaveText('禁用位于空隙范围内的字幕（当前有 2 条未禁用）');

  await page.locator('#gap-remove-disable-coverage').fill('50');
  await page.locator('#gap-remove-disable-coverage').press('Tab');
  await page.locator('#gap-remove-disable-remaining').fill('1000');
  await page.locator('#gap-remove-disable-remaining').press('Tab');
  await expect(page.locator('#gap-remove-disable-hint')).toHaveText('禁用位于空隙范围内的字幕（当前有 3 条未禁用）');
  await page.locator('#gap-remove-disable-button').click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => Boolean(segment.disabled))))
    .toEqual([true, true, true, false]);
  await expect.poll(() => page.evaluate(() => ({
    coverage: MaweBoot.DATA.gap_remove.disable_coverage_percent,
    remaining: MaweBoot.DATA.gap_remove.disable_remaining_ms,
  }))).toEqual({ coverage: 50, remaining: 1000 });
});

test('shrinks existing gaps from the gap settings padding', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    MaweBoot.DATA.gap_remove = {
      schema: 'moy.asr.gap_remove.v1',
      detector: 'audio_gate',
      minimum_ms: 500,
      threshold_db: -24,
      hysteresis_db: 2,
      lead_in_ms: 40,
      lead_out_ms: 80,
      skip_playback: true,
      operation_mode: 'boundary_drag',
      manual_corrections: false,
      gaps: [
        { start: 1000, end: 2000, removed: true },
        { start: 3000, end: 3400, removed: false },
      ],
    };
    MaweGapRemoveUi.updateGapRemoveUi();
    MaweCuePanel.renderAll({ waveform: 'full' });
  });

  await page.locator('#gap-remove-manage').click();
  await expect(page.locator('#gap-remove-advanced-toggle')).toContainText('空隙检测与调整');
  const advancedToggle = page.locator('#gap-remove-advanced-toggle');
  if (await advancedToggle.getAttribute('aria-expanded') !== 'true') await advancedToggle.click();
  await expect(page.locator('#gap-remove-shrink')).toBeVisible();
  await expect(page.locator('#gap-remove-lead-in')).toHaveValue('40');
  await expect(page.locator('#gap-remove-lead-out')).toHaveValue('80');
  await page.locator('#gap-remove-lead-in').fill('100');
  await page.locator('#gap-remove-lead-out').fill('200');

  await page.locator('#gap-remove-shrink').click();
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.gap_remove.gaps)).toEqual([
    { start: 1100, end: 1800, removed: true, source: 'audio_gate', origins: ['audio_gate'] },
    { start: 3000, end: 3400, removed: false, source: 'manual', origins: ['manual'] },
  ]);
  await expect.poll(() => page.evaluate(() => ({
    leadIn: MaweBoot.DATA.gap_remove.lead_in_ms,
    leadOut: MaweBoot.DATA.gap_remove.lead_out_ms,
  }))).toEqual({ leadIn: 100, leadOut: 200 });
  await expect(page.locator('#hint-stack')).toContainText('已按前端 100ms、后端 200ms 收缩 1 段空隙');

  await page.locator('#undo-btn').click();
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.gap_remove.gaps)).toEqual([
    { start: 1000, end: 2000, removed: true },
    { start: 3000, end: 3400, removed: false },
  ]);
});

test('N creates a subtitle at the waveform pointer and focuses the new cue', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('.player-stage').hover();
  await page.keyboard.press('n');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(6);

  const row = page.locator('.waveform-row').first();
  await expect(row).toBeVisible();
  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  const pointer = { x: box.x + box.width * 0.85, y: box.y + 20 };
  await page.mouse.move(pointer.x, pointer.y);
  await page.keyboard.press('n');

  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(7);
  await expect(page.locator('.cue[data-idx="1"]')).toHaveClass(/selected/);
  await expect.poll(() => page.evaluate(() => window.MAWE_EDITOR_BRIDGE.currentCuePanelIdx)).toBe(1);
  await expect(page.locator('#cue-panel-text')).toHaveValue('');
  // 新字幕自动打开波形快速编辑气泡（2.0 内建交互），气泡文本框持有焦点；
  // 列表文本保持非内联编辑。
  await expect(page.locator('.waveform-cue-quick-edit-text')).toBeVisible();
  await expect(page.locator('.waveform-cue-quick-edit-text')).toBeFocused();
  await expect(page.locator('.cue[data-idx="1"] .text')).not.toHaveAttribute('contenteditable', 'plaintext-only');
  const created = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1]);
  expect(created.start).toBeGreaterThanOrEqual(8000);
  expect(created.end - created.start).toBe(1000);
});

test('Ctrl+dragging blank waveform creates the dragged duration and focuses the new cue', async ({ page }) => {
  await page.goto(server.url);
  const row = page.locator('.waveform-row').first();
  await expect(row).toBeVisible();
  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  const startX = box.x + box.width * 0.84;
  const endX = box.x + box.width * 0.94;
  const y = box.y + 20;

  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(endX, y, { steps: 6 });
  const preview = page.locator('.waveform-create-preview');
  await expect(preview).toBeVisible();
  await expect(preview).toHaveClass(/waveform-cue-block/);
  const previewStyle = await preview.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      opacity: Number(style.opacity),
      height: Number.parseFloat(style.height),
      borderStyle: style.borderTopStyle,
      bottom: style.bottom,
    };
  });
  expect(previewStyle.opacity).toBeLessThan(1);
  expect(previewStyle.height).toBeLessThan(box.height);
  expect(previewStyle.borderStyle).toBe('dashed');
  expect(previewStyle.bottom).toBe('7px');
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');

  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(7);
  await expect(page.locator('.cue[data-idx="1"]')).toHaveClass(/selected/);
  await expect.poll(() => page.evaluate(() => window.MAWE_EDITOR_BRIDGE.currentCuePanelIdx)).toBe(1);
  // 拖拽创建同样打开波形快速编辑气泡并聚焦其文本框。
  await expect(page.locator('.waveform-cue-quick-edit-text')).toBeVisible();
  await expect(page.locator('.waveform-cue-quick-edit-text')).toBeFocused();
  await expect(page.locator('.cue[data-idx="1"] .text')).not.toHaveAttribute('contenteditable', 'plaintext-only');
  const created = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1]);
  const expectedDuration = Math.round((((endX - startX) / box.width) * 10000) / 10) * 10;
  expect(Math.abs((created.end - created.start) - expectedDuration)).toBeLessThanOrEqual(10);
});

test('Ctrl+dragging a too-short range shows a warning toast', async ({ page }) => {
  await page.goto(server.url);
  const row = page.locator('.waveform-row').first();
  await expect(row).toBeVisible();
  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  const rowStart = Number(await row.getAttribute('data-start-ms'));
  const rowEnd = Number(await row.getAttribute('data-end-ms'));
  const startX = box.x + box.width * 0.84;
  const endX = startX + Math.max(2, box.width * (80 / (rowEnd - rowStart)));
  const y = box.y + 20;

  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(startX, y);
  await page.mouse.down();
  await page.mouse.move(endX, y, { steps: 2 });
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');

  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(6);
  const warning = page.locator('#hint-stack .hint-card.hint-warning', {
    hasText: '该空白区域不足 100ms，无法新增字幕',
  });
  await expect(warning).toBeVisible();
});

test('Ctrl+dragging an existing cue is rejected without a preview', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.waveform-cue-block[data-idx="0"]').first();
  await expect(cue).toBeVisible();
  const box = await cue.boundingBox();
  expect(box).not.toBeNull();

  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2, { steps: 2 });
  await expect(page.locator('.waveform-create-preview')).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');

  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(6);
  await expect(page.locator('#hint-stack .hint-card.hint-warning', {
    hasText: '该位置已有字幕，无法新增字幕',
  })).toBeVisible();
});

test('Ctrl+dragging from blank space stops at an existing cue boundary', async ({ page }) => {
  await page.goto(server.url);
  const row = page.locator('.waveform-row').first();
  await expect(row).toBeVisible();
  const box = await row.boundingBox();
  const content = await row.evaluate((element) => ({
    clientLeft: element.clientLeft,
    clientWidth: element.clientWidth,
  }));
  expect(box).not.toBeNull();
  const contentX = box.x + content.clientLeft;
  const anchorX = contentX + content.clientWidth * 0.9;
  const crossedX = contentX + content.clientWidth * 0.6;
  const y = box.y + 20;

  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(anchorX, y);
  await page.mouse.down();
  await page.mouse.move(contentX + content.clientWidth * 0.85, y, { steps: 2 });

  const preview = page.locator('.waveform-create-preview');
  await expect(preview).toBeVisible();
  await page.mouse.move(crossedX, y, { steps: 6 });
  await expect(preview).toBeVisible();
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(7);
  const created = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1]);
  expect(created.start).toBe(8000);
  expect(created.end).toBe(9000);
});

test('waveform background split supports undo and redo', async ({ page }) => {
  await page.goto(server.url);
  await makeFirstCueWordSplittable(page);
  const row = page.locator('.waveform-row').filter({ has: page.locator('[data-idx="0"]') }).first();
  await expect(row).toBeVisible();

  const box = await row.boundingBox();
  expect(box).not.toBeNull();
  await page.mouse.click(box.x + box.width * 0.4, box.y + 20, { button: 'right' });
  const splitItem = page.locator('#ctxmenu .item', { hasText: '按音频位置拆分' });
  await expect(splitItem).toBeEnabled();
  await splitItem.click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(7);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map((segment) => segment.text))).toEqual([
    'Alpha',
    'Bravo',
  ]);

  await page.getByRole('button', { name: /撤销/ }).click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(6);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('Alpha Bravo');
  await expect(page.getByRole('button', { name: /重做/ })).toBeEnabled();

  await page.getByRole('button', { name: /重做/ }).click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(7);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map((segment) => segment.text))).toEqual([
    'Alpha',
    'Bravo',
  ]);
});

test('manual text split keeps malformed item timing inside both cues and restores it with undo', async ({ page }) => {
  await page.goto(server.url);
  const original = {
    id: 'manual-item-split',
    start: 25160,
    end: 26526,
    text: '有这么多新的模型来',
    items: [
      { text: '有', start: 25200, end: 25400 },
      { text: '这么多', start: 25400, end: 25760 },
      { text: '新的', start: 25760, end: 26000 },
      { text: '模型', start: 26000, end: 26680 },
      { text: '来', start: 26680, end: 26960 },
    ],
  };
  await page.evaluate((segment) => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0] = segment;
    MaweCuePanel.renderAll({ waveform: 'full' });
  }, original);

  const text = page.locator('.cue[data-idx="0"] .text');
  await text.dblclick();
  await text.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    // 在“模型”内部切开，覆盖 item.end 早于原始 item.end 的情况。
    range.setStart(node, 7);
    range.setEnd(node, 7);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press('Enter');
  await expect(page.locator('.cue[data-idx="0"]')).toHaveCount(1);
  await expect(page.locator('.cue[data-idx="1"]')).toHaveCount(1);

  const splitState = await page.evaluate(() => ({
    segments: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map((segment) => ({
      start: segment.start,
      end: segment.end,
      text: segment.text,
      items: segment.items,
    })),
  }));
  expect(splitState.segments.map((segment) => segment.text)).toEqual([
    '有这么多新的模',
    '型来',
  ]);
  for (const segment of splitState.segments) {
    for (const item of segment.items || []) {
      expect(item.start).toBeGreaterThanOrEqual(segment.start);
      expect(item.end).toBeLessThanOrEqual(segment.end);
      expect(item.end).toBeGreaterThan(item.start);
    }
  }
  expect(splitState.segments.flatMap((segment) => segment.items || []).map((item) => item.text))
    .toEqual(['有', '这么多', '新的', '模', '型', '来']);

  const saveResponse = page.waitForResponse((response) => (
    response.url().endsWith('/api/project') && response.request().method() === 'POST'
  ));
  await page.keyboard.press('ControlOrMeta+s');
  expect((await saveResponse).ok()).toBe(true);

  await page.getByRole('button', { name: /撤销/ }).click();
  // 同上：撤销恢复会重新应用会话编辑高亮，剥离 _dirty 后比较内容。
  await expect.poll(() => page.evaluate(() => JSON.stringify(
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0],
    (key, value) => (key === 'start_frame' || key === 'end_frame' || key === '_dirty' ? undefined : value),
  ))).toBe(JSON.stringify(original));
  await expect(page.getByRole('button', { name: /重做/ })).toBeEnabled();

  await page.getByRole('button', { name: /重做/ }).click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(7);
  const redone = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map((segment) => ({
    start: segment.start,
    end: segment.end,
    items: segment.items,
  })));
  for (const segment of redone) {
    for (const item of segment.items || []) {
      expect(item.start).toBeGreaterThanOrEqual(segment.start);
      expect(item.end).toBeLessThanOrEqual(segment.end);
      expect(item.end).toBeGreaterThan(item.start);
    }
  }

  // 本测试通过 Ctrl+S 把拆分后的工程写回了服务器（磁盘 + 内存）。
  // 恢复原始工程并保存，避免同 spec 后续测试加载到被改写的数据。
  const restoreResponse = page.waitForResponse((response) => (
    response.url().endsWith('/api/project') && response.request().method() === 'POST'
  ));
  await page.evaluate((segments) => {
    // v2 保存校验要求段 id；直接注入的运行时段必须携带规范 id。
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments = segments.map((segment, index) => ({
      ...JSON.parse(JSON.stringify(segment)), id: `restore-cue-${index + 1}`,
    }));
    MaweCuePanel.renderAll();
  }, testSegments());
  await page.keyboard.press('ControlOrMeta+s');
  expect((await restoreResponse).ok()).toBe(true);
});

test('current-cue text keeps the list and waveform labels in sync through undo and redo', async ({ page }) => {
  await page.goto(server.url);

  const waveformCue = page.locator('.waveform-cue-block[data-idx="0"]').first();
  const waveformLabel = waveformCue.locator('.waveform-cue-label');
  const listText = page.locator('.cue[data-idx="0"] .text');
  const panelText = page.locator('#cue-panel-text');
  const overlayText = page.locator('#overlay-main-text');
  const undo = page.getByRole('button', { name: /撤销/ });
  const redo = page.getByRole('button', { name: /重做/ });

  await waveformCue.click();
  await enableSubtitleOverlayPreview(page);
  await page.evaluate(() => {
    const player = document.getElementById('player');
    player.currentTime = 1;
    player.dispatchEvent(new Event('timeupdate'));
  });
  await expect(panelText).toHaveValue('Alpha');
  await expect(listText).toHaveText('Alpha');
  await expect(waveformLabel).toHaveText('Alpha');
  await expect(overlayText).toHaveText('Alpha');

  await panelText.fill('Alpha revised');
  await expect(listText).toHaveText('Alpha revised');
  await expect(waveformLabel).toHaveText('Alpha revised');
  await expect(overlayText).toHaveText('Alpha revised');

  await panelText.blur();
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect(listText).toHaveText('Alpha');
  await expect(waveformLabel).toHaveText('Alpha');
  await expect(redo).toBeEnabled();

  await redo.click();
  await expect(listText).toHaveText('Alpha revised');
  await expect(waveformLabel).toHaveText('Alpha revised');
});

test('current-cue Escape behavior follows the operation setting', async ({ page }) => {
  await page.goto(server.url);
  const panelText = page.locator('#cue-panel-text');
  const listText = page.locator('.cue[data-idx="0"] .text');
  await page.locator('.waveform-cue-block[data-idx="0"]').first().click();
  await expect(panelText).toHaveValue('Alpha');

  await panelText.fill('Alpha kept');
  await panelText.press('Escape');
  await expect(panelText).toHaveValue('Alpha kept');
  await expect(listText).toHaveText('Alpha kept');

  await page.locator('#cue-editor-settings-toggle').click();
  const cancelOnEscape = page.locator('#cue-editor-cancel-on-escape');
  await expect(cancelOnEscape).not.toBeChecked();
  await cancelOnEscape.check();
  await page.locator('#cue-editor-settings-toggle').click();

  await panelText.fill('Alpha reverted');
  await panelText.press('Escape');
  await expect(panelText).toHaveValue('Alpha kept');
  await expect(listText).toHaveText('Alpha kept');
});

test('C merge refreshes the paused main subtitle preview', async ({ page }) => {
  await page.goto(server.url);
  await enableSubtitleOverlayPreview(page);
  await page.evaluate(() => {
    const player = document.getElementById('player');
    player.currentTime = 1;
    player.dispatchEvent(new Event('timeupdate'));
  });
  await expect(page.locator('#overlay-main-text')).toHaveText('Alpha');

  const cues = page.locator('.cue');
  await cues.nth(0).click();
  await cues.nth(1).click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('c');

  await expect(page.locator('.cue .text').first()).toHaveText('Alpha Bravo');
  await expect(page.locator('#overlay-main-text')).toHaveText('Alpha Bravo');
});

test('C merge keeps the subtitle list at its current position', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    // 2.0 的选择状态按段 id 锚定；直接注入运行时的假段必须携带规范 id，
    // 否则点击无法保持选中（与 v2 段身份契约一致）。
    const segments = Array.from({ length: 40 }, (_, index) => ({
      id: `merge-cue-${index + 1}`,
      start: index * 5000,
      end: index * 5000 + 3000,
      text: `Cue ${index + 1}`,
      items: [],
    }));
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(0, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length, ...segments);
    const clickBehavior = document.getElementById('click-behavior');
    clickBehavior.value = 'select-only';
    clickBehavior.dispatchEvent(new Event('change', { bubbles: true }));
    MaweSettings.EDITOR_SETTINGS.cueListAutoScrollOnClick = false;
    MaweCuePanel.renderAll({ waveform: 'none' });
    const list = document.getElementById('cues-container');
    const target = list.querySelector('.cue[data-idx="30"]');
    list.scrollTop = Math.max(
      0,
      target.offsetTop - list.clientHeight / 2 + target.offsetHeight / 2,
    );
  });

  const list = page.locator('#cues-container');
  const first = page.locator('.cue[data-idx="30"]');
  const second = page.locator('.cue[data-idx="31"]');
  await first.click();
  await second.click({ modifiers: ['ControlOrMeta'] });
  const before = await first.evaluate((element) => ({
    top: element.getBoundingClientRect().top,
  }));

  await page.keyboard.press('c');

  const merged = page.locator('.cue[data-idx="30"]');
  await expect(merged).toHaveText(/Cue 31 Cue 32/);
  await expect.poll(() => merged.evaluate((element) => element.getBoundingClientRect().top))
    .toBe(before.top);
  // The visible cue position is the user-facing contract. Virtualized rows may
  // correct the container's raw scrollTop after estimated heights settle.
});

test('B splits the selected subtitle under the cue-list pointer and supports undo and redo', async ({ page }) => {
  await page.goto(server.url);
  await makeFirstCueWordSplittable(page);
  const text = page.locator('.cue[data-idx="0"] .text');
  await enableSubtitleOverlayPreview(page);
  await page.evaluate(() => {
    const player = document.getElementById('player');
    player.currentTime = 1;
    player.dispatchEvent(new Event('timeupdate'));
  });
  await expect(page.locator('#overlay-main-text')).toHaveText('Alpha Bravo');
  await page.locator('.cue[data-idx="0"]').click();
  const splitPoint = await text.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 6);
    range.setEnd(node, 6);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(splitPoint.x, splitPoint.y);

  await page.keyboard.press('b');
  await expect.poll(() => page.locator('.cue').count()).toBe(7);
  await expect(page.locator('.cue .text').nth(0)).toHaveText('Alpha');
  await expect(page.locator('.cue .text').nth(1)).toHaveText('Bravo');
  await expect(page.locator('#overlay-main-text')).toHaveText('Alpha');

  await page.getByRole('button', { name: /撤销/ }).click();
  await expect.poll(() => page.locator('.cue').count()).toBe(6);
  await expect(page.locator('.cue .text').first()).toHaveText('Alpha Bravo');

  await page.getByRole('button', { name: /重做/ }).click();
  await expect.poll(() => page.locator('.cue').count()).toBe(7);
  await expect(page.locator('.cue .text').nth(0)).toHaveText('Alpha');
  await expect(page.locator('.cue .text').nth(1)).toHaveText('Bravo');
});

test('retries an inline split with B or Enter and clamps both halves to 100ms', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    segment.text = 'Alpha Bravo';
    segment.items = [
      { start: segment.start, end: segment.start + 50, text: 'Alpha' },
      { start: segment.start + 50, end: segment.end, text: 'Bravo' },
    ];
    MaweCuePanel.renderAll({ waveform: 'full' });
  });

  const cue = page.locator('.cue[data-idx="0"]');
  await cue.click();
  const text = cue.locator('.text');
  await text.dblclick();
  // A real follow-up key owns the caret before this test places its exact
  // split point; otherwise the deferred native double-click repair may race
  // with the programmatic Range below under full-suite load.
  await page.keyboard.press('ArrowRight');
  await text.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 5);
    range.setEnd(node, 5);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });

  await page.evaluate(() => MAWE_I18N.applyLanguage('en'));
  // The first attempt leaves the editor open and only arms the forced retry.
  await page.keyboard.press('Enter');
  await expect(page.locator('.cue')).toHaveCount(6);
  await expect(text).toHaveAttribute('contenteditable', 'plaintext-only');
  await expect(page.locator('.hint-card.hint-warning', {
    hasText: 'press Enter again to force the split',
  })).toBeVisible();

  // B/Enter is accepted only for this armed retry while the inline editor is open.
  await page.keyboard.press('Enter');
  await expect.poll(() => page.locator('.cue').count()).toBe(7);
  const splitTiming = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map((segment) => ({
    text: segment.text,
    duration: segment.end - segment.start,
  })));
  expect(splitTiming).toEqual([
    { text: 'Alpha', duration: 100 },
    { text: 'Bravo', duration: 7900 },
  ]);
  await expect(page.locator('.cue[data-idx="1"]')).toHaveClass(/selected/);

  // The split history restores the original text, timing, selection and panel target.
  await page.getByRole('button', { name: /撤销|Undo/ }).click();
  await expect.poll(() => page.locator('.cue').count()).toBe(6);
  await expect(page.locator('.cue[data-idx="0"]')).toHaveClass(/selected/);
  await expect.poll(() => page.evaluate(() => window.MAWE_EDITOR_BRIDGE.currentCuePanelIdx)).toBe(0);
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('Alpha Bravo');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end - AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start)).toBe(8000);
});

test('long-only filtering temporarily keeps split results visible until focus leaves', async ({ page }) => {
  await page.goto(server.url);
  await makeFirstCueWordSplittable(page);

  await page.locator('#cue-list-settings-toggle').click();
  await page.locator('#charcount-threshold').fill('1');
  await expect(page.locator('#cue-list-keep-split-visible')).toBeChecked();
  await page.locator('#filter-over').click();
  await expect(page.locator('.cue:not(.hidden)')).toHaveCount(1);

  const text = page.locator('.cue[data-idx="0"] .text');
  await page.locator('.cue[data-idx="0"]').click();
  const splitPoint = await text.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 6);
    range.setEnd(node, 6);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(splitPoint.x, splitPoint.y);
  await page.keyboard.press('b');

  await expect.poll(() => page.locator('.cue').count()).toBe(7);
  await expect(page.locator('.cue:not(.hidden)')).toHaveCount(2);
  await expect(page.locator('#visible-count')).toHaveText('2');
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('Alpha');
  await expect(page.locator('.cue[data-idx="1"] .text')).toHaveText('Bravo');

  await page.locator('#search').click();
  await expect(page.locator('.cue:not(.hidden)')).toHaveCount(0);
  await expect(page.locator('#visible-count')).toHaveText('0');
});

test('B split makes the selected latter half the Shift+click anchor', async ({ page }) => {
  await page.goto(server.url);
  await makeFirstCueWordSplittable(page);
  const cues = page.locator('.cue');

  await cues.nth(0).click();
  const splitPoint = await cues.nth(0).locator('.text').evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 6);
    range.setEnd(node, 6);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(splitPoint.x, splitPoint.y);
  await page.keyboard.press('b');

  await expect.poll(() => page.locator('.cue').count()).toBe(7);
  await expect(page.locator('.cue[data-idx="1"]')).toHaveClass(/selected/);

  await page.locator('.cue[data-idx="3"]').click({ modifiers: ['Shift'] });
  await expect.poll(() => page.locator('.cue.selected').evaluateAll(
    (elements) => elements.map((element) => Number(element.dataset.idx)),
  )).toEqual([1, 2, 3]);
});

test('waveform navigation keeps a cue row in the comfort zone', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('#waveform-settings-toggle').click();
  await page.locator('#waveform-seconds-per-row').selectOption('20');
  await page.locator('#waveform-row-height').selectOption('64');
  await page.locator('#waveform-settings-toggle').click();

  // 让下一条字幕所在行处于舒适区但不要正好居中，验证 A/D 不会强制重定位。
  await page.locator('.cue[data-idx="1"]').click();
  const before = await page.evaluate(() => {
    const scroll = document.getElementById('waveform-scroll');
    const rowIndex = Math.floor(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[2].start / (20 * 1000));
    const stride = 64 + 10;
    const comfortInset = Math.min(120, Math.max(48, scroll.clientHeight * 0.2));
    scroll.scrollTop = Math.max(0, rowIndex * stride - comfortInset - 8);
    const rowTop = rowIndex * stride - scroll.scrollTop;
    return {
      scrollTop: scroll.scrollTop,
      rowInComfortZone: rowTop >= comfortInset
        && rowTop + 64 <= scroll.clientHeight - comfortInset,
    };
  });
  expect(before.rowInComfortZone).toBe(true);
  await page.evaluate(() => {
    const scroll = document.getElementById('waveform-scroll');
    const nativeScrollTo = scroll.scrollTo.bind(scroll);
    window.__waveformScrollBehaviors = [];
    scroll.scrollTo = (options) => {
      window.__waveformScrollBehaviors.push(options?.behavior || 'auto');
      nativeScrollTo(options);
    };
  });

  await page.keyboard.press('d');
  await expect(page.locator('.cue[data-idx="2"]')).toHaveClass(/selected/);
  await expect.poll(() => page.evaluate(
    () => document.getElementById('waveform-scroll').scrollTop,
  )).toBe(before.scrollTop);

  // 离开舒适区后仍应自动定位，避免把“减少无意义滚动”变成“不再跟随”。
  await page.evaluate(() => { document.getElementById('waveform-scroll').scrollTop = 0; });
  await page.keyboard.press('d');
  await expect(page.locator('.cue[data-idx="3"]')).toHaveClass(/selected/);
  await expect.poll(() => page.evaluate(
    () => document.getElementById('waveform-scroll').scrollTop,
  )).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => window.__waveformScrollBehaviors)).toContain('smooth');
});

test('rapid subtitle navigation reuses cached waveform rows', async ({ page }) => {
  await page.goto(server.url);
  await expect(page.locator('.cue[data-idx="0"]')).toBeVisible();
  await page.locator('.cue[data-idx="0"]').click();

  await page.evaluate(() => {
    // Put all fixture cues inside the cached row band so this test isolates
    // keyboard navigation from the cross-row incremental-render path.
    MaweCoreState.waveformEditor.settings.secondsPerRow = 60;
    MaweCoreState.waveformEditor.multiRange = [-1, -1];
    MaweCoreState.waveformEditor.render();

    const original = MaweCoreState.waveformEditor.renderMultiVisible.bind(MaweCoreState.waveformEditor);
    window.__keyboardWaveformRenderStats = { calls: 0, forced: 0 };
    MaweCoreState.waveformEditor.renderMultiVisible = function wrappedRenderMultiVisible(force = false) {
      window.__keyboardWaveformRenderStats.calls += 1;
      if (force) window.__keyboardWaveformRenderStats.forced += 1;
      return original(force);
    };
  });

  await page.evaluate(() => {
    for (let index = 0; index < 20; index += 1) {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'd',
        bubbles: true,
        repeat: index > 0,
      }));
    }
  });
  await page.waitForTimeout(100);

  await expect(page.locator('.cue[data-idx="5"]')).toHaveClass(/selected/);
  const renderStats = await page.evaluate(() => window.__keyboardWaveformRenderStats);
  expect(renderStats.forced).toBe(0);
  expect(renderStats.calls).toBeLessThan(20);
});

test('B does not split when the playhead is in a gap or while editing text', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('.cue[data-idx="0"]').click();
  // 播放头位于空隙（20s）：列表外按 B 只提示、不拆分
  await page.evaluate(() => {
    const player = document.getElementById('player');
    player.currentTime = 20;
    player.dispatchEvent(new Event('timeupdate'));
  });
  await page.locator('#media-controls').hover();
  await page.keyboard.press('b');
  await expect(page.locator('.cue')).toHaveCount(6);
  await expect(page.locator('.hint-card', { hasText: '播放头位置没有可拆分字幕' })).toHaveCount(1);

  const panelText = page.locator('#cue-panel-text');
  await panelText.focus();
  await page.keyboard.press('b');
  await expect(panelText).toHaveValue('Alphab');
  await expect(page.locator('.cue')).toHaveCount(6);
});

test('B splits at the pointer audio position while hovering the waveform', async ({ page }) => {
  await page.goto(server.url);
  await makeFirstCueWordSplittable(page);
  const row = page.locator('.waveform-row').first();
  const box = await row.boundingBox();
  // 第一行覆盖 0–5s；40% 处约 2s，落在第一条字幕（0–8s）内部
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2);
  await page.keyboard.press('b');
  await expect(page.locator('.cue')).toHaveCount(7);
  await expect(page.locator('.cue .text').nth(0)).toHaveText('Alpha');
  await expect(page.locator('.cue .text').nth(1)).toHaveText('Bravo');
});

test('Home and End seek the player and reveal the media boundaries', async ({ page }) => {
  await page.goto(server.url);
  await expect.poll(() => page.evaluate(() => {
    const scroll = document.getElementById('waveform-scroll');
    return scroll.scrollHeight > scroll.clientHeight;
  })).toBe(true);
  await page.evaluate(() => {
    MaweCoreState.waveformEditor.settings.mode = 'multi';
    MaweCoreState.waveformEditor.settings.secondsPerRow = 10;
    MaweCoreState.waveformEditor.render();
    const scroll = document.getElementById('waveform-scroll');
    scroll.scrollTop = scroll.scrollHeight;
  });
  await expect.poll(() => page.evaluate(
    () => document.getElementById('waveform-scroll').scrollTop,
  )).toBeGreaterThan(0);
  await page.evaluate(() => {
    const media = document.getElementById('player');
    media.currentTime = 123;
    media.dispatchEvent(new Event('timeupdate'));
  });

  await page.keyboard.press('Home');
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBe(0);
  await expect.poll(() => page.evaluate(
    () => document.getElementById('waveform-scroll').scrollTop,
  )).toBeLessThan(1);

  await page.keyboard.press('End');
  await expect.poll(() => page.evaluate(() => {
    const media = document.getElementById('player');
    return Math.abs(media.currentTime - media.duration);
  })).toBeLessThan(0.01);
  await expect.poll(() => page.evaluate(() => {
    const scroll = document.getElementById('waveform-scroll');
    return scroll.scrollTop - (scroll.scrollHeight - scroll.clientHeight);
  })).toBeGreaterThan(-1);
});

test('Home and End preserve native search and help-tab behavior', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('.cue[data-idx="2"]').click();
  await page.evaluate(() => {
    const nativeTargets = document.createElement('div');
    nativeTargets.innerHTML = [
      '<select id="home-end-select"><option>One</option><option>Two</option></select>',
      '<textarea id="home-end-textarea">Alpha Bravo</textarea>',
      '<button id="home-end-button" type="button">Native button</button>',
      '<a id="home-end-link" href="#home-end-target">Native link</a>',
      '<div id="home-end-editable" contenteditable="true">Alpha Bravo</div>',
    ].join('');
    document.body.append(nativeTargets);
    const media = document.getElementById('player');
    media.currentTime = 123;
    media.dispatchEvent(new Event('timeupdate'));
  });
  const search = page.locator('#search');
  await search.fill('Alpha Bravo');
  await search.press('Home');
  expect(await search.evaluate((element) => element.selectionStart)).toBe(0);
  await expect(page.locator('.cue[data-idx="2"]')).toHaveClass(/selected/);

  for (const selector of [
    '#home-end-select',
    '#home-end-textarea',
    '#home-end-button',
    '#home-end-link',
    '#home-end-editable',
  ]) {
    const target = page.locator(selector);
    await target.focus();
    await target.press('Home');
    await expect(page.locator('.cue[data-idx="2"]')).toHaveClass(/selected/);
    await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBe(123);
  }

  await page.locator('#help-toggle').click();
  const basicTab = page.locator('#help-tab-basic');
  // 「进阶」分组平铺后，End 落到最后一个可见标签「批量操作」。
  const batchTab = page.locator('#help-tab-batch');
  await basicTab.focus();
  await basicTab.press('End');
  await expect(batchTab).toBeFocused();
  await expect(batchTab).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('.cue[data-idx="2"]')).toHaveClass(/selected/);
});

test('Home and End follow the main cue-list owner without seeking media', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('.cue[data-idx="2"]').click();
  await page.locator('#search').fill('a');
  await expect(page.locator('.cue[data-idx="4"]')).toHaveClass(/hidden/);
  await page.locator('#search').evaluate((element) => element.blur());
  await page.evaluate(() => {
    const media = document.getElementById('player');
    media.currentTime = 123;
    media.dispatchEvent(new Event('timeupdate'));
  });

  await page.keyboard.press('Home');
  await expect(page.locator('.cue[data-idx="0"]')).toHaveClass(/selected/);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBe(123);

  await page.keyboard.press('End');
  await expect(page.locator('.cue[data-idx="3"]')).toHaveClass(/selected/);
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBe(123);
});

test('Home and End keep extension cue-list navigation on the exact track', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    {
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      AsrEditorUtils.ensureStableSegmentIds(main.segments, main.id);
      const fixture = AsrEditorUtils.importProject({
        segments: main.segments.map(({ id, start, end, text }) => ({ id, start, end, text })),
        multi_subtitle: {
          schema: 'moy.asr.multi_subtitle.v1',
          enabled: true,
          display_mode: 'both',
          tracks: [{
            id: 'extension-home-end',
            role: 'extension',
            name: 'English',
            language: 'English',
            split_mode: 'word',
            segments: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 3).map((segment, index) => ({
              id: `extension-home-end-${index}`,
              start: segment.start,
              end: segment.end,
              text: `Extension ${index + 1}`,
            })),
          }],
          bindings: [],
        },
      }).project;
      MaweBoot.DATA.tracks = MaweBoot.DATA.tracks.filter(track => track.role !== 'secondary')
        .concat(AsrEditorUtils.getTracksByRole(fixture, 'secondary'));
      MaweBoot.DATA.bilingual = fixture.bilingual;
      MaweBoot.DATA.bindings = fixture.bindings.map(binding => ({ ...binding, source: { ...binding.source, track_id: main.id } }));
    }
    MaweCuePanel.renderAll({ waveform: 'full' });
  });
  const extensionCue = page.locator(
    '.multi-dual-cue[data-ext-idx="1"] .multi-cue-column.extension',
  );
  await extensionCue.click();
  await page.evaluate(() => {
    const media = document.getElementById('player');
    media.currentTime = 123;
    media.dispatchEvent(new Event('timeupdate'));
  });

  await page.keyboard.press('Home');
  await expect(page.locator('.multi-dual-cue[data-ext-idx="0"]')).toHaveClass(/selected/);
  expect(await page.evaluate(() => MaweCuePanel.getCurrentCuePanelTarget()?.trackId)).toBe('extension-home-end');
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBe(123);

  await page.keyboard.press('End');
  await expect(page.locator('.multi-dual-cue[data-ext-idx="2"]')).toHaveClass(/selected/);
  expect(await page.evaluate(() => MaweCuePanel.getCurrentCuePanelTarget()?.trackId)).toBe('extension-home-end');
  await expect.poll(() => page.evaluate(() => document.getElementById('player').currentTime)).toBe(123);
});

test('Home and End help explains cue-list and media routing in Chinese and English', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('#help-toggle').click();
  const helpPanel = page.locator('#help-panel');
  await expect(helpPanel).toContainText('选择并显示当前轨道首/末条可见字幕');
  await expect(helpPanel).toContainText('在波形区或播放器跳转到媒体开头/结尾');

  await page.locator('#language-toggle').evaluate((select) => { select.value = 'en'; select.dispatchEvent(new Event('change')); });
  await expect(helpPanel).toContainText('Select and reveal the first/last visible subtitle on the current track');
  await expect(helpPanel).toContainText('Seek to the start/end of the media from the waveform or player');
});

test('hovering a selected subtitle shows the B split hint', async ({ page }) => {
  await page.goto(server.url);
  const cue = page.locator('.cue[data-idx="0"]');
  await cue.click();
  const text = cue.locator('.text');
  const splitPoint = await text.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 2);
    range.setEnd(node, 2);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(splitPoint.x, splitPoint.y);

  const preview = cue.locator('.cue-split-preview');
  await expect(preview).toBeVisible();
  expect(await preview.evaluate((element) => getComputedStyle(element, '::after').content)).toBe('"B"');
});

test('the last multi-row waveform uses the media remainder width', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    MaweCoreState.waveformEditor.settings.mode = 'multi';
    MaweCoreState.waveformEditor.settings.secondsPerRow = 64;
    MaweCoreState.waveformEditor.settings.rowHeight = 72;
    MaweCoreState.waveformEditor.render();
    const scroll = document.getElementById('waveform-scroll');
    scroll.scrollTop = scroll.scrollHeight;
    MaweCoreState.waveformEditor.renderMultiVisible(true);
  });

  const lastRow = page.locator('.waveform-row[data-row-index="4"]');
  await expect(lastRow).toBeVisible();
  await expect(lastRow).toHaveAttribute('style', /width: 68\.75%/);
  await expect(lastRow).toHaveAttribute('data-end-ms', '300000');
});

test('requires a second B in the split dialog before forcing a short-side cut', async ({ page }) => {
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    const settings = JSON.parse(localStorage.getItem(key) || '{}');
    localStorage.setItem(key, JSON.stringify({
      ...settings,
      autoSaveProject: false,
      splitUseWordTimestamps: false,
    }));
    localStorage.setItem('moy.asr.editor.shortcuts.v1', JSON.stringify({ split: ['Alt+e'] }));
  });
  await page.goto(server.url);
  await page.evaluate(() => MAWE_I18N.applyLanguage('en'));
  await page.evaluate(() => {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    segment.text = 'Alpha Bravo';
    segment.items = [
      { start: segment.start, end: segment.start + 50, text: 'Alpha' },
      { start: segment.start + 50, end: segment.end, text: 'Bravo' },
    ];
    MaweCuePanel.renderAll({ waveform: 'full' });
  });

  const row = page.locator('.waveform-row').first();
  const box = await row.boundingBox();
  const rowStart = Number(await row.getAttribute('data-start-ms'));
  const rowEnd = Number(await row.getAttribute('data-end-ms'));
  if (!box || !Number.isFinite(rowStart) || !Number.isFinite(rowEnd)) {
    throw new Error('波形行没有有效时间范围');
  }
  const pointerTime = 50;
  const pointerX = box.x + ((pointerTime - rowStart) / (rowEnd - rowStart)) * box.width;
  await page.mouse.move(pointerX, box.y + box.height / 2);
  await page.keyboard.press('Alt+e');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);

  // The first confirmation only arms the retry and keeps the dialog open.
  await page.keyboard.press('b');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('.cue')).toHaveCount(6);
  await expect(page.locator('.hint-card.hint-warning', {
    hasText: 'press B or Enter again to force the split',
  })).toBeVisible();

  await page.keyboard.press('b');
  await expect.poll(() => page.locator('.cue').count()).toBe(7);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map((segment) => [
    segment.text,
    segment.end - segment.start,
  ]))).toEqual([
    ['Alpha', 100],
    ['Bravo', 7900],
  ]);
});

test('cleared split shortcut retry hint names no unavailable key', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.shortcuts.v1', JSON.stringify({ split: [] }));
  });
  await page.goto(server.url);
  await page.evaluate(() => {
    MaweSettings.updateEditorSettings({ splitUseWordTimestamps: true });
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    segment.text = 'Alpha Bravo';
    segment.items = [
      { start: segment.start, end: segment.start + 50, text: 'Alpha' },
      { start: segment.start + 50, end: segment.end, text: 'Bravo' },
    ];
    MaweCuePanel.renderAll({ waveform: 'full' });
    MAWE_I18N.applyLanguage('en');
    // The waveform context action uses the global split binding's hint.
    // A split modal instead keeps its own physical B and Enter controls.
    MaweSplitContext.splitFromContextMenu(0, 0, 0, 50);
  });
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  const hint = page.locator('.hint-card.hint-warning');
  await expect(hint).toContainText('repeat the split action');
  await expect(hint).not.toContainText('press B');
});

test('B and C refresh cue overlays without redrawing cached waveform canvases', async ({ page }) => {
  await page.goto(server.url);
  await makeFirstCueWordSplittable(page);
  await page.evaluate(() => {
    MaweCoreState.waveformEditor.settings.secondsPerRow = 60;
    MaweCoreState.waveformEditor.multiRange = [-1, -1];
    MaweCoreState.waveformEditor.render();
    window.__cueOverlayStats = { drawRows: 0, overlayRefreshes: 0 };
    window.__cachedWaveformCanvas = document.querySelector('.waveform-row canvas');
    const originalDrawRow = MaweCoreState.waveformEditor.drawRow.bind(MaweCoreState.waveformEditor);
    MaweCoreState.waveformEditor.drawRow = function wrappedDrawRow(...args) {
      window.__cueOverlayStats.drawRows += 1;
      return originalDrawRow(...args);
    };
    const originalRefreshCueOverlay = MaweCoreState.waveformEditor.refreshCueOverlay.bind(MaweCoreState.waveformEditor);
    MaweCoreState.waveformEditor.refreshCueOverlay = function wrappedRefreshCueOverlay(...args) {
      window.__cueOverlayStats.overlayRefreshes += 1;
      return originalRefreshCueOverlay(...args);
    };
  });

  const firstCueText = page.locator('.cue[data-idx="0"] .text');
  await page.locator('.cue[data-idx="0"]').click();
  const splitPoint = await firstCueText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 6);
    range.setEnd(node, 6);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(splitPoint.x, splitPoint.y);
  await page.keyboard.press('b');
  await expect(page.locator('.cue')).toHaveCount(7);

  await page.locator('.cue[data-idx="1"]').click();
  await page.locator('.cue[data-idx="2"]').click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('c');
  await expect(page.locator('.cue')).toHaveCount(6);

  await expect.poll(() => page.evaluate(() => ({
    canvasReused: document.querySelector('.waveform-row canvas') === window.__cachedWaveformCanvas,
    stats: window.__cueOverlayStats,
  }))).toEqual({
    canvasReused: true,
    stats: { drawRows: 0, overlayRefreshes: 2 },
  });
});

test('waveform appearance wheel adjustments wait for input to settle', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    MaweCoreState.waveformEditor.settings.mode = 'multi';
    MaweCoreState.waveformEditor.settings.secondsPerRow = 300;
    MaweCoreState.waveformEditor.settings.rowHeight = 96;
    MaweCoreState.waveformEditor.settings.waveformScale = 1;
    MaweCoreState.waveformEditor.multiRange = [-1, -1];
    MaweCoreState.waveformEditor.render();

    const row = document.querySelector('.waveform-row[data-row-index="0"]');
    const canvas = row?.querySelector('canvas');
    if (!row || !canvas) throw new Error('没有可测试的波形 Canvas');
    window.__waveformAppearanceStats = { drawRows: 0, canvas };
    const originalDrawRow = MaweCoreState.waveformEditor.drawRow.bind(MaweCoreState.waveformEditor);
    MaweCoreState.waveformEditor.drawRow = function wrappedDrawRow(...args) {
      window.__waveformAppearanceStats.drawRows += 1;
      return originalDrawRow(...args);
    };
  });

  const scaleBefore = await page.evaluate(() => {
    const scroll = document.getElementById('waveform-scroll');
    for (let index = 0; index < 3; index += 1) {
      scroll.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -120,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }));
    }
    return {
      scale: MaweCoreState.waveformEditor.settings.waveformScale,
      drawRows: window.__waveformAppearanceStats.drawRows,
    };
  });
  expect(scaleBefore).toEqual({ scale: 1, drawRows: 0 });
  await expect.poll(() => page.evaluate(() => MaweCoreState.waveformEditor.settings.waveformScale)).toBe(2.5);
  await expect.poll(() => page.evaluate(() => window.__waveformAppearanceStats.drawRows > 0)).toBe(true);

  await page.evaluate(() => {
    window.__waveformAppearanceStats.drawRows = 0;
    const scroll = document.getElementById('waveform-scroll');
    for (let index = 0; index < 2; index += 1) {
      scroll.dispatchEvent(new WheelEvent('wheel', {
        deltaY: -120,
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }));
    }
  });
  expect(await page.evaluate(() => ({
    rowHeight: MaweCoreState.waveformEditor.settings.rowHeight,
    drawRows: window.__waveformAppearanceStats.drawRows,
  }))).toEqual({ rowHeight: 96, drawRows: 0 });
  await expect.poll(() => page.evaluate(() => MaweCoreState.waveformEditor.settings.rowHeight)).toBe(144);
  await expect.poll(() => page.evaluate(() => window.__waveformAppearanceStats.drawRows > 0)).toBe(true);
});

test('spectral color toggle shows pending state and ignores repeated clicks', async ({ page }) => {
  await page.goto(server.url);
  await page.evaluate(() => {
    MaweCoreState.waveformEditor.settings.mode = 'multi';
    MaweCoreState.waveformEditor.settings.secondsPerRow = 10;
    MaweCoreState.waveformEditor.settings.spectralColor = false;
    MaweCoreState.waveformEditor.multiRange = [-1, -1];
    MaweCoreState.waveformEditor.render();

    const peakCount = 1000;
    const bytes = new Uint8Array(peakCount * 4);
    for (let index = 0; index < peakCount; index += 1) {
      bytes[index * 4] = 232;
      bytes[index * 4 + 1] = 3;
      bytes[index * 4 + 2] = 255;
      bytes[index * 4 + 3] = 63;
    }
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    MaweCoreState.waveformEditor.setSpectralPayload({
      schema: 'moy.asr.spectral.v1',
      encoding: 'u16-freq-density-base64',
      sample_rate: 8000,
      division: 80,
      peak_count: peakCount,
      data: btoa(binary),
    }, { render: false });
    MaweCoreState.waveformEditor.spectralColorToggle.checked = false;

    window.__spectralColorStats = { renders: 0 };
    const originalRender = MaweCoreState.waveformEditor.render.bind(MaweCoreState.waveformEditor);
    MaweCoreState.waveformEditor.render = function wrappedRender(...args) {
      window.__spectralColorStats.renders += 1;
      return originalRender(...args);
    };
  });

  const immediate = await page.evaluate(() => {
    const toggle = document.getElementById('waveform-spectral-color');
    toggle.click();
    toggle.click();
    const status = document.getElementById('waveform-spectral-status');
    return {
      checked: toggle.checked,
      disabled: toggle.disabled,
      ariaBusy: toggle.getAttribute('aria-busy'),
      statusHidden: status.hidden,
      statusText: status.textContent,
      renders: window.__spectralColorStats.renders,
    };
  });
  expect(immediate).toMatchObject({
    checked: true,
    disabled: true,
    ariaBusy: 'true',
    statusHidden: false,
    renders: 0,
  });
  expect(immediate.statusText).toMatch(/应用频谱颜色|Applying spectral colors/);

  await expect.poll(() => page.evaluate(() => {
    const toggle = document.getElementById('waveform-spectral-color');
    return {
      checked: toggle.checked,
      disabled: toggle.disabled,
      ariaBusy: toggle.getAttribute('aria-busy'),
      statusHidden: document.getElementById('waveform-spectral-status').hidden,
      renders: window.__spectralColorStats.renders,
      setting: MaweCoreState.waveformEditor.settings.spectralColor,
    };
  })).toEqual({
    checked: true,
    disabled: false,
    ariaBusy: 'false',
    statusHidden: true,
    renders: 1,
    setting: true,
  });
});

test('settings gears stay at the end of their headers and rise above dividers', async ({ page }) => {
  await page.goto(server.url);
  const settings = [
    ['#cue-editor-settings-toggle', '.cue-editor-toolbar', '#cue-editor-settings-panel'],
    ['#waveform-settings-toggle', '.waveform-toolbar', '#waveform-settings-panel'],
    ['#cue-list-settings-toggle', '.cue-list-toolbar', '#cue-list-settings-panel'],
  ];

  for (const [toggleSelector, toolbarSelector, panelSelector] of settings) {
    await expect(page.locator(toggleSelector)).toHaveText('⚙️');
    const layout = await page.evaluate(({ toggleSelector: buttonSelector, toolbarSelector: headerSelector }) => {
      const button = document.querySelector(buttonSelector);
      const toolbar = document.querySelector(headerSelector);
      if (!button || !toolbar) return null;
      const children = [...toolbar.children]
        .filter((element) => getComputedStyle(element).display !== 'none')
        .map((element, index) => ({
          element,
          index,
          order: Number.parseInt(getComputedStyle(element).order, 10) || 0,
        }))
        .sort((left, right) => left.order - right.order || left.index - right.index);
      return {
        gearIsLast: children.at(-1)?.element.contains(button) === true,
        gearOrder: getComputedStyle(button.parentElement).order,
      };
    }, { toggleSelector, toolbarSelector });
    expect(layout).not.toBeNull();
    expect(layout.gearIsLast).toBe(true);
    expect(layout.gearOrder).toBe('99');

    await page.locator(toggleSelector).click();
    await expect(page.locator(panelSelector)).toBeVisible();
    await page.locator(toggleSelector).click();
    await expect(page.locator(panelSelector)).toBeHidden();
  }

  await page.locator('#waveform-settings-toggle').click();
  const layering = await page.evaluate(() => {
    const panel = document.getElementById('waveform-settings-panel');
    const owner = document.getElementById('waveform-pane');
    const dividerZIndexes = [...document.querySelectorAll(
      '.workspace-divider, .layout-split-divider, .layout-resizer',
    )].map((element) => Number.parseInt(getComputedStyle(element).zIndex, 10) || 0);
    return {
      panelZIndex: Number.parseInt(getComputedStyle(panel).zIndex, 10),
      ownerZIndex: Number.parseInt(getComputedStyle(owner).zIndex, 10),
      dividerZIndex: Math.max(0, ...dividerZIndexes),
    };
  });
  expect(layering.panelZIndex).toBeGreaterThan(layering.dividerZIndex);
  expect(layering.ownerZIndex).toBeGreaterThan(layering.dividerZIndex);
});

test('help reflects the selected subtitle-edit split key', async ({ page }) => {
  await page.goto(server.url);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'split-merge');
  await page.locator('#help-toggle').click();
  const helpPanel = page.locator('#help-panel');
  await expect(helpPanel).toHaveClass(/show/);
  await expect(helpPanel).toHaveAttribute('aria-hidden', 'false');
  await helpPanel.getByRole('tab', { name: '波形区', exact: true }).click();

  const settingsPanel = page.locator('#editor-settings-panel');
  const displayRows = settingsPanel.locator('.editor-settings-display-row');
  const splitKey = page.locator('#split-key');
  const helpSplitKey = page.locator('#help-split-key');
  const editorSplitKey = page.locator('#cue-editor-split-key');
  const editorConfirmKey = page.locator('#cue-editor-confirm-key');
  await expect(page.locator('#cue-editor-key-hints')).toHaveClass(/waveform-status/);
  await expect(page.locator('.cue-editor-key-hint')).toHaveCount(4);
  await expect(page.locator('#cue-editor-key-hints')).toHaveCSS('gap', '14px');
  await expect(settingsPanel).not.toContainText('波形区拆分按键');
  await expect(displayRows).toHaveCount(0);
  const modKey = await page.evaluate(() => (
    /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgentData?.platform || '') ? 'Cmd' : 'Ctrl'
  ));
  await expect(helpSplitKey).toHaveText('Enter');
  await expect(page.locator('#help-waveform-split-key')).toHaveText('B');
  await expect(page.locator('#help-tab-panel-waveform')).toContainText('按当前时间基准拆分字幕');
  await expect(page.locator('#help-tab-panel-waveform')).not.toContainText('红色播放指针');
  // 双语操作说明在 2.0 帮助中是独立的「双语字幕」面板。
  await helpPanel.getByRole('tab', { name: '双语字幕', exact: true }).click();
  const multiPanel = page.locator('#help-tab-panel-multi');
  await expect(multiPanel).toContainText('自动匹配并绑定主副字幕');
  await expect(multiPanel).toContainText('解绑当前副字幕');
  await expect(multiPanel).toContainText('将选中的副字幕时长对齐到绑定的主字幕');
  await expect(multiPanel).not.toContainText('波形轨道徽标');
  await expect(multiPanel).not.toContainText('语言类型：单词型适合英语等空格语言，字符型适合中文/日文等');
  await expect(multiPanel).not.toContainText('主字幕自动使用时间码拆分：单轨可直接拆分');
  await expect(multiPanel).not.toContainText('主字幕调整时副字幕只跟随');
  await expect(multiPanel).not.toContainText('副字幕调整时受主字幕轨道边界限制');
  await expect(multiPanel).not.toContainText('普通点击以最后点击的轨道为准；未绑定副字幕不会保留旧主字幕选区');

  const multiSubtitleHelp = multiPanel.locator('.help-subgroup').filter({ hasText: '自动匹配并绑定主副字幕' });
  await expect(multiSubtitleHelp).toHaveCount(1);
  await expect(multiPanel.locator('.help-title').filter({ hasText: '双语字幕' })).toHaveCount(1);

  await splitKey.selectOption('enter');
  await expect(helpSplitKey).toHaveText('Enter');
  await expect(editorSplitKey).toHaveText('Enter');
  await expect(editorConfirmKey).toHaveText(/^(Ctrl|Cmd)\+Enter$/);

  await splitKey.selectOption('ctrl-enter');
  await expect(helpSplitKey).toHaveText(`${modKey}+Enter`);
  await expect(editorSplitKey).toHaveText(`${modKey}+Enter`);
  await expect(editorConfirmKey).toHaveText('Enter');

  await page.keyboard.press('Escape');
  await expect(helpPanel).not.toHaveClass(/show/);
  await expect(helpPanel).toHaveAttribute('aria-hidden', 'true');
});

test('contextual help links open their matching Help tabs', async ({ page }) => {
  await page.goto(server.url);
  const helpPanel = page.locator('#help-panel');

  await page.locator('#gap-remove-manage').click();
  await page.locator('#gap-remove-help').click();
  await expect(helpPanel).toHaveClass(/show/);
  await expect(page.locator('#help-tab-gap')).toHaveAttribute('aria-selected', 'true');
  // 帮助是非模态浮窗：从工具窗打开帮助时两者并存（2.0 有意行为）。
  await expect(page.locator('#gap-remove-panel')).toHaveClass(/show/);
  await page.locator('#help-close').click();
  await page.locator('#gap-remove-close').click();
  await expect(page.locator('#gap-remove-panel')).not.toHaveClass(/show/);

  for (const { button, tab } of [
    { button: '#waveform-settings-help', tab: '#help-tab-waveform' },
  ]) {
    await page.locator('#waveform-settings-toggle').click();
    await expect(page.locator('#waveform-settings-panel')).toBeVisible();
    await page.locator(button).click();
    await expect(helpPanel).toHaveClass(/show/);
    await expect(page.locator(tab)).toHaveAttribute('aria-selected', 'true');
    // 同上：帮助非模态，设置浮窗保持打开。
    await expect(page.locator('#waveform-settings-panel')).toBeVisible();
    await page.locator('#help-close').click();
  }
  // 波形操作/按键微调/空隙操作方式设置已移入全局设置「通用操作」，其帮助入口随之迁移
  for (const { button, tab } of [
    { button: '#keyboard-settings-help', tab: '#help-tab-fine-tuning' },
    { button: '#gap-settings-help', tab: '#help-tab-gap' },
  ]) {
    await toggleGlobalSettings(page);
    await openSettingsPage(page, 'special-edit');
    await page.locator(button).click();
    await expect(helpPanel).toHaveClass(/show/);
    await expect(page.locator(tab)).toHaveAttribute('aria-selected', 'true');
    // 同上：帮助非模态，全局设置浮窗保持打开。
    await expect(page.locator('#editor-settings-panel')).toBeVisible();
    await page.locator('#help-close').click();
  }
});

test('Help settings actions open the related waveform and media settings', async ({ page }) => {
  await page.goto(server.url);
  const helpPanel = page.locator('#help-panel');

  await page.locator('#help-toggle').click();
  await helpPanel.getByRole('tab', { name: '波形区', exact: true }).click();
  const waveformSettingsActionStyles = await helpPanel.locator('#help-open-waveform-settings').evaluate((element) => {
    const style = getComputedStyle(element);
    const parentStyle = getComputedStyle(element.parentElement);
    return {
      color: style.color,
      parentColor: parentStyle.color,
      textDecorationLine: style.textDecorationLine,
    };
  });
  expect(waveformSettingsActionStyles.color).toBe(waveformSettingsActionStyles.parentColor);
  expect(waveformSettingsActionStyles.textDecorationLine).toBe('underline');
  await helpPanel.locator('#help-open-waveform-settings').click();
  await expect(helpPanel).toHaveClass(/show/);
  await expect(page.locator('#waveform-settings-panel')).toBeVisible();
  const waveformSettingsMetrics = await page.locator('#waveform-settings-panel').evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    overflowY: getComputedStyle(element).overflowY,
  }));
  expect(waveformSettingsMetrics.clientHeight).toBeGreaterThan(0);
  expect(waveformSettingsMetrics.overflowY).toBe('auto');
  // The help window remains open by design, so close it before interacting
  // with the underlying toolbar toggle.
  await helpPanel.locator('#help-close').click();
  await page.locator('#waveform-settings-toggle').click();

  await page.locator('#help-toggle').click();
  await helpPanel.getByRole('tab', { name: '微调字幕', exact: true }).click();
  await helpPanel.locator('#help-open-keyboard-settings').click();
  await expect(helpPanel).toHaveClass(/show/);
  await expect(page.locator('#editor-settings-panel')).toBeVisible();
  await expect(page.locator('#editor-settings-tab-special-edit')).toHaveClass(/active/);
  await helpPanel.locator('#help-close').click();
  await closeSettingsPanels(page);

  await page.locator('#help-toggle').click();
  await helpPanel.getByRole('tab', { name: '空隙操作', exact: true }).click();
  await helpPanel.locator('#help-open-gap-settings').click();
  await expect(helpPanel).toHaveClass(/show/);
  await expect(page.locator('#editor-settings-panel')).toBeVisible();
  await expect(page.locator('#editor-settings-tab-special-edit')).toHaveClass(/active/);
  await helpPanel.locator('#help-close').click();
  await closeSettingsPanels(page);

  await page.locator('#help-toggle').click();
  await helpPanel.getByRole('tab', { name: '播放与导航', exact: true }).click();
  await helpPanel.locator('#help-open-media-settings').click();
  await expect(helpPanel).toHaveClass(/show/);
  await expect(page.locator('#editor-settings-panel')).toBeVisible();
  await expect(page.locator('#editor-settings-tab-subtitle-preview')).toHaveClass(/active/);
  await expect(page.locator('#waveform-settings-panel')).toBeHidden();
  await helpPanel.locator('#help-close').click();
  await closeSettingsPanels(page);
  await page.locator('#help-toggle').click();
  await helpPanel.getByRole('tab', { name: '空隙操作', exact: true }).click();
  await helpPanel.locator('#help-open-gap-remove-panel').click();
  await expect(helpPanel).toHaveClass(/show/);
  await expect(page.locator('#gap-remove-panel')).toHaveClass(/show/);
});

test('waveform toolbar exposes grouped icon controls and selected cues use a yellow border', async ({ page }) => {
  await page.goto(server.url);

  const utilityGroup = page.locator('.toolbar-utility-group');
  const selectTool = page.locator('[data-waveform-tool="select"]');
  const splitTool = page.locator('[data-waveform-tool="razor"]');
  await expect(utilityGroup).toHaveAttribute('role', 'group');
  await expect(utilityGroup.locator('#editor-settings-toggle')).toBeVisible();
  await expect(utilityGroup.locator('#help-toggle')).toBeVisible();
  await expect(selectTool.locator('svg')).toHaveCount(1);
  await expect(splitTool).toContainText('分割');
  await expect(splitTool.locator('svg')).toHaveCount(1);
  // 共享 tooltip 启动时把原生 title 转存为 data-title 并从 DOM 移除。
  await expect(selectTool).toHaveAttribute('data-title', /V/);
  await expect(splitTool).toHaveAttribute('data-title', /R/);
  await expect(page.locator('#help-toggle')).toContainText('帮助');

  await page.keyboard.press('r');
  await expect(splitTool).toHaveClass(/active/);
  await page.keyboard.press('v');
  await expect(selectTool).toHaveClass(/active/);

  const cue = page.locator('.waveform-cue-block[data-idx="0"]').first();
  await cue.click();
  // 选中字幕块用 outline 高亮（不再改 border-color）
  await expect(cue).toHaveCSS('outline-color', 'rgb(255, 213, 74)');
});

test('extends selected subtitles without remapping items and undoes the batch in one step', async ({ page }) => {
  await page.goto(server.url);
  const cues = page.locator('.cue');
  await cues.nth(0).click();
  await page.keyboard.down('ControlOrMeta');
  await cues.nth(1).click();
  await page.keyboard.up('ControlOrMeta');
  await expect(page.locator('.cue.selected')).toHaveCount(2);

  const before = await page.evaluate(() => JSON.parse(JSON.stringify({
    segments: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2),
  })));
  await page.locator('#subtitle-extend-manage').click();
  await expect(page.locator('#subtitle-extend-panel')).toHaveClass(/show/);
  await expect(page.locator('#subtitle-extend-forward-ms')).toHaveValue('120');
  await expect(page.locator('#subtitle-extend-backward-ms')).toHaveValue('60');

  await page.locator('#subtitle-extend-forward-ms').fill('-1');
  await page.locator('#subtitle-extend-run').click();
  await expect(page.locator('#hint-stack .hint-card.hint-invalid', {
    hasText: '向前延长时长必须是大于等于 0 的数字',
  })).toBeVisible();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2))).toEqual(before.segments);

  // 产品语义：「向前延长」作用于起点侧（不越过前一条/时间轴 0），「向后延长」作用于终点侧。
  // forward=250 时 seg0 起点已在 0 只能由向后 60ms 补终点；seg1 起点前移 250、终点后延 60。
  await page.locator('#subtitle-extend-forward-ms').fill('250');
  await page.locator('#subtitle-extend-run').click();
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map((segment) => ({
    start: segment.start,
    end: segment.end,
    items: segment.items,
  })))).toEqual([
    { start: 0, end: 8060, items: before.segments[0].items },
    { start: 49750, end: 58060, items: before.segments[1].items },
  ]);
  await expect(page.locator('#hint-stack .hint-card.hint-success', {
    hasText: '已处理 2 个选中字幕：完整延长 1 条，部分延长 1 条，未延长 0 条',
  })).toBeVisible();

  await page.getByRole('button', { name: /撤销/ }).click();
  // 会话高亮（本次会话编辑过的段）在撤销恢复时按段 ID 重新标记，属于
  // 有意的会话语义；这里验证内容恢复，剥离该运行时标志。
  await expect.poll(() => page.evaluate(() => JSON.parse(JSON.stringify(
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2),
    (key, value) => (key === '_dirty' ? undefined : value),
  )))).toEqual(before.segments);
});

test('C merges a common group and Shift+A/D extends the subtitle selection', async ({ page }) => {
  await page.goto(server.url);
  const cues = page.locator('.cue');
  await expect(cues).toHaveCount(6);

  await cues.nth(0).click();
  await expect(cues.nth(0)).toHaveClass(/selected/);
  await page.keyboard.press('c');
  await expect(cues).toHaveCount(6);
  await expect(page.locator('.hint-card', { hasText: '请选择至少两个同轨道字幕块！' })).toHaveCount(1);

  await cues.nth(2).click();
  await expect(cues.nth(2)).toHaveClass(/selected/);
  await page.keyboard.press('Shift+a');
  await expect(page.locator('.cue.selected')).toHaveCount(2);
  await expect.poll(() => page.locator('.cue.selected').evaluateAll(
    (elements) => elements.map((element) => Number(element.dataset.idx)),
  )).toEqual([1, 2]);
  await page.keyboard.press('Shift+d');
  await expect(page.locator('.cue.selected')).toHaveCount(3);

  await page.reload();
  await expect(cues).toHaveCount(6);
  await page.evaluate(() => {
    const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, segments, [0, 1, 2], 'color', { name: 'red', value: '#e74c3c' });
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, segments, [0, 1, 2], 'sticker', { name: 'reaction', path: 'reaction.png' });
    MaweCuePanel.renderAll();
  });

  await cues.nth(1).locator('.text').click();
  await expect(cues.nth(1)).toHaveClass(/selected/);
  await page.keyboard.down('ControlOrMeta');
  await cues.nth(2).locator('.text').click();
  await page.keyboard.up('ControlOrMeta');
  await page.keyboard.press('c');

  await expect(cues).toHaveCount(5);
  await expect(cues.nth(1).locator('.text')).toHaveText('Bravo Charlie');
  await expect.poll(() => page.evaluate(() => {
    const segments = AsrEditorUtils.materializeTrackSegments(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id);
    return { colorRef: segments[1].color_ref, stickerRef: segments[1].sticker_ref,
      colorEnd: segments[0].color.end, stickerEnd: segments[0].sticker.end };
  })).toEqual({
    colorRef: { name: 'red', headIdx: 0 },
    stickerRef: { name: 'reaction', headIdx: 0 },
    colorEnd: 108000,
    stickerEnd: 108000,
  });
});

test('context-menu subtitle deletion is immediate and undoable', async ({ page }) => {
  await page.goto(server.url);
  let confirmationShown = false;
  page.on('dialog', async (dialog) => {
    confirmationShown = true;
    await dialog.dismiss();
  });

  const cue = page.locator('.waveform-cue-block[data-idx="0"]').first();
  await cue.click({ button: 'right' });
  await page.locator('#ctxmenu .item', { hasText: '删除字幕' }).click();

  await expect(page.locator('.cue')).toHaveCount(5);
  expect(confirmationShown).toBe(false);
  await page.getByRole('button', { name: /撤销/ }).click();
  await expect(page.locator('.cue')).toHaveCount(6);
});

test('colored subtitles export per-color SRT files including the uncolored default group', async ({ page }) => {
  // 关闭「彩色字幕统一导出」，回到逐个下载的行为（默认勾选时会走目录选择器，自动化无法处理）
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    saved.exportColorUnified = false;
    localStorage.setItem(key, JSON.stringify(saved));
  });

  // 文件名颜色段按界面语言生成：中文 _红色/_蓝色/_默认，英文 _red/_blue/_default。
  // 用 ?lang= 显式指定界面语言，断言不依赖服务器默认语言。
  const expectedColorFilenames = {
    zh: ['project_红色.srt', 'project_蓝色.srt', 'project_默认.srt'],
    en: ['project_red.srt', 'project_blue.srt', 'project_default.srt'],
  };
  let downloads = [];
  for (const lang of ['zh', 'en']) {
    await page.goto(`${server.url}?lang=${lang}`);
    await page.evaluate(() => {
      AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments,
        [0, 1], 'color', { name: 'red', value: '#e74c3c' });
      AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, [2], 'color', { name: 'blue', value: '#168cff' });
      MaweCuePanel.renderAll();
      window.showSaveFilePicker = undefined;
    });

    await expect(page.locator('#subtitle-export-dropdown')).toBeVisible();
    await page.locator('#subtitle-export-btn').click();
    await expect(page.locator('#download-full-srt')).toBeVisible();
    await expect(page.locator('#download-color-srt')).toBeVisible();

    const langDownloads = [];
    page.on('download', (download) => langDownloads.push(download));
    await page.locator('#download-color-srt').click();
    await expect.poll(() => langDownloads.length).toBe(3);
    expect(langDownloads.map((download) => download.suggestedFilename()))
      .toEqual(expectedColorFilenames[lang]);
    downloads = langDownloads;
  }
  expect(await downloads[0].createReadStream().then(async (stream) => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  })).toContain('Alpha');

  await page.locator('#extra-export-btn').click();
  await page.locator('#extra-export-menu > .dropdown-submenu').nth(2)
    .locator('.dropdown-submenu-toggle').click();
  await expect(page.locator('#extra-data-menu')).toBeVisible();
  const textDownload = page.waitForEvent('download');
  await page.locator('#download-plain-text').click();
  expect((await textDownload).suggestedFilename()).toBe('project.txt');
});

test('subtitle export keeps a stable menu and hides colors without enabled colored subtitles', async ({ page }) => {
  await page.goto(server.url);
  await expect(page.locator('#download-srt')).toHaveCount(0);
  await expect(page.locator('#subtitle-export-dropdown')).toBeVisible();
  await page.locator('#subtitle-export-btn').click();
  await expect(page.locator('#download-full-srt')).toBeVisible();
  await expect(page.locator('#download-color-srt')).toBeHidden();
  await expect(page.locator('#subtitle-export-separator')).toBeHidden();

  await page.evaluate(() => {
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, [0], 'color', { name: 'red', value: '#e74c3c' });
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].disabled = true;
    MaweCuePanel.renderAll();
  });
  await expect(page.locator('#subtitle-export-dropdown')).toBeVisible();
  await expect(page.locator('#download-color-srt')).toBeHidden();

  await page.evaluate(() => {
    MaweBoot.DATA.gap_remove = {
      schema: 'moy.asr.gap_remove.v1',
      detector: 'audio_gate',
      minimum_ms: 500,
      threshold_db: -24,
      hysteresis_db: 2,
      lead_in_ms: 40,
      lead_out_ms: 80,
      skip_playback: true,
      operation_mode: 'boundary_drag',
      manual_corrections: false,
      gaps: [{ start: 1000, end: 1600, removed: true }],
    };
    MaweGapRemoveUi.updateGapRemoveUi();
    MaweCuePanel.renderAll();
  });
  await expect(page.locator('#gap-export-option')).toBeVisible();
  await expect(page.locator('#gap-removed-export-dropdown')).toBeHidden();
  await page.locator('#gap-export-checkbox').check();
  await expect(page.locator('#download-color-srt')).toBeHidden();
  await expect(page.locator('#gap-removed-export-dropdown')).toBeVisible();
  await page.locator('#gap-removed-export-btn').click();
  await page.locator('[aria-controls="gap-removed-data-menu"]').click();
  await expect(page.locator('#download-gap-removed-ffconcat')).toBeVisible();
  await expect(page.locator('#download-gap-removed-regions-json')).toBeVisible();
});

test('nested export menus remain reachable from the toolbar with the pointer', async ({ page }) => {
  await page.goto(server.url);
  const exportButton = page.locator('#extra-export-btn');
  const otioToggle = page.locator('[aria-controls="extra-otio-menu"]');

  await exportButton.click();
  await otioToggle.hover();
  await expect(page.locator('#extra-otio-menu')).toBeVisible();
  const submenuBox = await page.locator('#extra-otio-menu').boundingBox();
  expect(submenuBox).not.toBeNull();
  await page.mouse.move(
    submenuBox.x + submenuBox.width / 2,
    submenuBox.y + submenuBox.height / 2,
  );
  await expect(page.locator('#download-otio')).toBeVisible();
});

test('nested export menus keep the current submenu while the pointer crosses its aim corridor', async ({ page }) => {
  await page.clock.install();
  await page.goto(server.url);
  const otioToggle = page.locator('[aria-controls="extra-otio-menu"]');
  const dynamicToggle = page.locator('[aria-controls="extra-dynamic-menu"]');
  const otioMenu = page.locator('#extra-otio-menu');
  const dynamicMenu = page.locator('#extra-dynamic-menu');

  await page.locator('#extra-export-btn').click();
  await otioToggle.hover();
  await expect(otioMenu).toBeVisible();
  const { now, switchDelay } = await page.evaluate(() => ({
    now: Date.now(),
    switchDelay: MaweExportMenus.SUBMENU_CLOSE_DELAY_MS,
  }));
  await page.clock.pauseAt(now + 1000);

  const otioToggleBox = await otioToggle.boundingBox();
  const dynamicToggleBox = await dynamicToggle.boundingBox();
  const otioMenuBox = await otioMenu.boundingBox();
  expect(otioToggleBox).not.toBeNull();
  expect(dynamicToggleBox).not.toBeNull();
  expect(otioMenuBox).not.toBeNull();

  // Aim toward the open submenu even when the toolbar places it on the other side.
  const opensLeft = otioMenuBox.x < otioToggleBox.x;
  await page.mouse.move(
    otioToggleBox.x + otioToggleBox.width * (opensLeft ? 0.9 : 0.1),
    otioToggleBox.y + otioToggleBox.height - 2,
  );
  await page.mouse.move(
    dynamicToggleBox.x + dynamicToggleBox.width * (opensLeft ? 0.1 : 0.9),
    dynamicToggleBox.y + 2,
  );
  await page.clock.runFor(switchDelay - 1);
  await expect(otioMenu).toBeVisible();
  await expect(dynamicMenu).toBeHidden();
  await page.clock.runFor(1);
  await expect(dynamicMenu).toBeVisible();
  await expect(otioMenu).toBeHidden();
});

const legacyStickerSegments = [
  { start: 1000, end: 2000, text: 'one', sticker: { name: 'reaction', path: 'reaction.png' } },
  { start: 3000, end: 4000, text: 'two', sticker_ref: { name: 'reaction', headIdx: 0 } },
  { start: 5000, end: 6000, text: 'disabled', disabled: true, sticker_ref: { name: 'reaction', headIdx: 0 } },
  { start: 7000, end: 8000, text: 'dangling', sticker_ref: { name: 'missing', headIdx: 99 } },
];

test('legacy dangling sticker references are rejected before entering the runtime project', async ({ page }) => {
  await page.goto(server.url);
  const rejected = await page.evaluate(async segments => {
    const before = JSON.stringify(MaweBoot.DATA);
    const opened = await MaweMultiImport.openProjectFile(new File([
      JSON.stringify({ segments }),
    ], 'invalid-sticker.mosp', { type: 'application/json' }), { suppressMediaPrompt: true });
    return { opened, unchanged: before === JSON.stringify(MaweBoot.DATA) };
  }, legacyStickerSegments);
  expect(rejected).toEqual({ opened: false, unchanged: true });
});

test('sticker Resolve and OTIO exports expand grouped references per subtitle group', async ({ page }) => {
  await page.goto(server.url);
  const result = await page.evaluate(segments => {
    const fixture = AsrEditorUtils.importProject({ segments }).project;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments = AsrEditorUtils.getMainTrack(fixture).segments;
    MaweBoot.DATA.subtitle_groups = fixture.subtitle_groups;
    const before = JSON.stringify(MaweBoot.DATA);
    const resolve = JSON.parse(MaweExportTimeline.buildResolveJson());
    const otio = JSON.parse(MaweExportTimeline.buildStickerOtio());
    const children = otio.tracks.children[0].children;
    return {
      schema: resolve.schema,
      unchanged: before === JSON.stringify(MaweBoot.DATA),
      groupStickers: resolve.stickers?.map((sticker) => [
        sticker.start_ms, sticker.end_ms, sticker.name, sticker.path,
      ]),
      memberGroups: resolve.segments.filter((segment) => segment.sticker_group_id)
        .map((segment) => [segment.start_ms, segment.end_ms, segment.sticker_group_id]),
      danglingHasNoGroup: resolve.segments.filter((segment) => !segment.sticker_group_id)
        .map((segment) => [segment.start_ms, segment.end_ms]),
      otioClips: children.filter((child) => child.OTIO_SCHEMA === 'Clip.2').map((clip) => [
        clip.metadata.moy.start_ms, clip.metadata.moy.end_ms,
      ]),
    };
  }, [...legacyStickerSegments.slice(0, 3), { start: 7000, end: 8000, text: 'dangling' }]);

  // v1 sticker fields migrate into a subtitle group, so grouped exports use
  // the v2 Resolve schema: one group range spans its member cues (including
  // disabled members), and references resolve to the defining group.
  expect(result.schema).toBe('moy.asr_subtitle_editor.resolve.v2');
  expect(result.unchanged).toBe(true);
  expect(result.groupStickers).toEqual([[1000, 6000, 'reaction', 'reaction.png']]);
  expect(result.memberGroups.every(([, , groupId]) => groupId === 'sticker-main-1')).toBe(true);
  expect(result.memberGroups).toHaveLength(3);
  expect(result.danglingHasNoGroup).toEqual([[7000, 8000]]);
  expect(result.otioClips).toEqual([[1000, 6000]]);
});

test('gap-removed OTIO exports subtitle text as clip markers with Resolve colors', async ({ page }) => {
  await page.goto(server.url);
  const result = await page.evaluate(() => {
    const fixture = AsrEditorUtils.importProject({ segments: [
      { id: 'marker-yellow', start: 0, end: 1000, text: 'yellow', items: [], color: { name: 'yellow' } },
      { id: 'marker-green', start: 1000, end: 2000, text: 'green', items: [], color: { name: 'green' } },
      { id: 'marker-removed', start: 2200, end: 2800, text: 'removed', items: [], color: { name: 'red' } },
      { id: 'marker-red', start: 3000, end: 4000, text: 'red', items: [], color: { name: 'red' } },
      { id: 'marker-blue', start: 4000, end: 5000, text: 'blue', items: [], color: { name: 'blue' } },
      { id: 'marker-purple', start: 5000, end: 6000, text: 'purple', items: [], color: { name: 'purple' } },
      {
        id: 'marker-purple-ref',
        start: 6000,
        end: 7000,
        text: 'purple ref',
        items: [],
        color_ref: { name: 'purple', headIdx: 5 },
      },
      { id: 'marker-default', start: 7000, end: 8000, text: 'default', items: [] },
      { id: 'marker-disabled', start: 8000, end: 9000, text: 'disabled', items: [], disabled: true },
    ] }).project;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments = AsrEditorUtils.getMainTrack(fixture).segments;
    MaweBoot.DATA.subtitle_groups = fixture.subtitle_groups;
    MaweBoot.DATA.gap_remove = {
      schema: 'moy.asr.gap_remove.v1',
      detector: 'audio_gate',
      minimum_ms: 500,
      threshold_db: -24,
      hysteresis_db: 2,
      lead_in_ms: 40,
      lead_out_ms: 80,
      skip_playback: true,
      operation_mode: 'middle_drag',
      manual_corrections: false,
      gaps: [{ start: 2000, end: 3000, removed: true }],
    };
    const otio = JSON.parse(MaweExportTimeline.buildGapRemovedOtio());
    return otio.tracks.children[0].children.map((clip) => ({
      markers: clip.markers.map((marker) => ({
        name: marker.name,
        color: marker.color,
        start: Math.round(marker.marked_range.start_time.value * 10000) / 10000,
        duration: marker.marked_range.duration.value,
      })),
    }));
  });

  expect(result).toEqual([
    {
      markers: [
        { name: 'yellow', color: 'YELLOW', start: 9.255, duration: 60 },
        { name: 'green', color: 'GREEN', start: 69.255, duration: 60 },
      ],
    },
    {
      markers: [
        { name: 'red', color: 'RED', start: 189.255, duration: 60 },
        { name: 'blue', color: 'BLUE', start: 249.255, duration: 60 },
        { name: 'purple', color: 'PURPLE', start: 309.255, duration: 60 },
        { name: 'purple ref', color: 'PURPLE', start: 369.255, duration: 60 },
        { name: 'default', color: 'WHITE', start: 429.255, duration: 60 },
      ],
    },
  ]);
});

test('unified gap export includes color SRT and names OTIO as a timeline project', async ({ page }) => {
  // 关闭「彩色字幕统一导出」，回到逐个下载的行为（默认勾选时会走目录选择器，自动化无法处理）
  await page.addInitScript(() => {
    const key = 'moy.asr.editor.settings.v1';
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    saved.exportColorUnified = false;
    localStorage.setItem(key, JSON.stringify(saved));
  });

  // 文件名技术段按界面语言生成：中文「去空隙_红色」，英文「gap-removed_red」；
  // OTIO 菜单项文案同样按语言断言。用 ?lang= 显式指定界面语言，不依赖服务器默认语言。
  const expectedByLang = {
    zh: { otioLabel: '时间线 OTIO', colorSrtName: 'project_去空隙_红色.srt' },
    en: { otioLabel: 'Timeline OTIO', colorSrtName: 'project_gap-removed_red.srt' },
  };
  for (const lang of ['zh', 'en']) {
    await page.goto(`${server.url}?lang=${lang}`);
    await page.evaluate(() => {
      AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments,
        [0, 1], 'color', { name: 'red', value: '#e74c3c' });
      MaweBoot.DATA.gap_remove = {
        schema: 'moy.asr.gap_remove.v1',
        detector: 'audio_gate',
        minimum_ms: 500,
        threshold_db: -24,
        hysteresis_db: 2,
        lead_in_ms: 40,
        lead_out_ms: 80,
        skip_playback: true,
        operation_mode: 'middle_drag',
        manual_corrections: false,
        gaps: [{ start: 20000, end: 30000, removed: true }],
      };
      MaweGapRemoveUi.updateGapRemoveUi();
      MaweCuePanel.renderAll();
      window.showSaveFilePicker = undefined;
    });

    await page.locator('#gap-export-checkbox').check();
    // 统一开关不重新暴露旧的第二套字幕/OTIO 项；专有菜单只保留媒体与数据。
    await page.locator('#gap-removed-export-btn').click();
    await expect(page.locator('#gap-removed-export-menu')).toBeVisible();
    await expect(page.locator('#download-gap-removed-srt')).toBeHidden();
    await expect(page.locator('#download-gap-removed-ass')).toBeHidden();
    await expect(page.locator('#gap-removed-otio-menu').locator('xpath=..')).toBeHidden();
    await page.locator('#gap-removed-export-btn').click();
    await page.locator('#subtitle-export-btn').click();
    await expect(page.locator('#download-color-srt')).toBeVisible();
    await page.locator('#subtitle-export-btn').click();
    await page.locator('#extra-export-btn').click();
    await page.locator('[aria-controls="extra-otio-menu"]').hover();
    await expect(page.locator('#download-otio')).toHaveText(expectedByLang[lang].otioLabel);

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#subtitle-export-btn').click();
    await page.locator('#download-color-srt').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe(expectedByLang[lang].colorSrtName);
  }
});

test('server media loads from the resolved project path and OTIO keeps its absolute source URL', async ({ page }) => {
  await page.goto(server.url);
  const state = await page.evaluate(() => ({
    media: MaweBoot.DATA.media,
    boundMediaPath: MaweBoot.SERVER_CONFIG.autoLoadedMediaPath,
    currentSrc: document.getElementById('player').currentSrc,
  }));
  // 2.0 keeps the project's own media name untouched; the resolved absolute
  // path lives on the server binding and feeds export source URLs.
  expect(state.media).toBe('synthetic.wav');
  expect(state.boundMediaPath).toMatch(/synthetic\.wav$/);
  expect(state.boundMediaPath).toMatch(/^(?:[A-Za-z]:[\\/]|\/)/);
  expect(state.currentSrc).toBe(`${server.url}media`);

  await page.evaluate(() => {
    MaweBoot.DATA.media_metadata = {
      audio_tracks: [
        { audio_index: 0, stream_index: 1, channels: 2, sample_rate: 48000 },
        { audio_index: 1, stream_index: 2, channels: 2, sample_rate: 48000 },
        { audio_index: 2, stream_index: 3, channels: 2, sample_rate: 48000 },
      ],
    };
    MaweBoot.DATA.gap_remove = {
      schema: 'moy.asr.gap_remove.v1',
      detector: 'audio_gate',
      minimum_ms: 500,
      threshold_db: -24,
      hysteresis_db: 2,
      lead_in_ms: 40,
      lead_out_ms: 80,
      skip_playback: true,
      operation_mode: 'middle_drag',
      manual_corrections: false,
      gaps: [
        { start: 0, end: 13890, removed: true },
        { start: 15990, end: 18140, removed: true },
        { start: 18870, end: 20570, removed: true },
        { start: 21560, end: 21940, removed: true },
      ],
    };
    MaweGapRemoveUi.updateGapRemoveUi();
    MaweCuePanel.renderAll();
    window.showSaveFilePicker = undefined;
  });
  const downloadPromise = page.waitForEvent('download');
  await page.locator('#gap-export-checkbox').check();
  await page.locator('#extra-export-btn').click();
  await page.locator('[aria-controls="extra-otio-menu"]').click();
  await page.locator('#download-otio').click();
  const download = await downloadPromise;
  const payload = await download.createReadStream().then(async (stream) => {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  });
  const targetUrl = payload.tracks.children[0].children[0]
    .media_references.DEFAULT_MEDIA.target_url;
  expect(targetUrl).toBe(state.boundMediaPath.replaceAll('\\', '/'));

  const clips = payload.tracks.children[0].children.filter((child) => child.OTIO_SCHEMA === 'Clip.2');
  const mediaStart = 1234 / 8000 * 60;
  let sequenceStart = 0;
  const ranges = clips.map((clip) => {
    const sourceRange = clip.source_range;
    const availableRange = clip.media_references.DEFAULT_MEDIA.available_range;
    const result = {
      sequenceStart,
      sourceStart: sourceRange.start_time.value,
      sourceDuration: sourceRange.duration.value,
      availableStart: availableRange.start_time.value,
      availableDuration: availableRange.duration.value,
    };
    sequenceStart += sourceRange.duration.value;
    return result;
  });
  expect(ranges).toEqual([
    { sequenceStart: 0, sourceStart: mediaStart + 833, sourceDuration: 126, availableStart: mediaStart, availableDuration: 18000 },
    { sequenceStart: 126, sourceStart: mediaStart + 1088, sourceDuration: 44, availableStart: mediaStart, availableDuration: 18000 },
    { sequenceStart: 170, sourceStart: mediaStart + 1234, sourceDuration: 60, availableStart: mediaStart, availableDuration: 18000 },
    { sequenceStart: 230, sourceStart: mediaStart + 1316, sourceDuration: 16684, availableStart: mediaStart, availableDuration: 18000 },
  ]);

  const resolveMappings = payload.tracks.children.map((track) => ({
    kind: track.kind,
    linkGroupIds: track.children.map((clip) => clip.metadata.Resolve_OTIO['Link Group ID']),
    sourceTrackIds: track.kind === 'Audio'
      ? track.children.map((clip) => clip.metadata.Resolve_OTIO.Channels.map(
        (channel) => channel['Source Track ID'],
      ))
      : null,
  }));
  expect(resolveMappings).toEqual([
    { kind: 'Audio', linkGroupIds: [1, 2, 3, 4], sourceTrackIds: [[0, 0], [0, 0], [0, 0], [0, 0]] },
    { kind: 'Audio', linkGroupIds: [1, 2, 3, 4], sourceTrackIds: [[1, 1], [1, 1], [1, 1], [1, 1]] },
    { kind: 'Audio', linkGroupIds: [1, 2, 3, 4], sourceTrackIds: [[2, 2], [2, 2], [2, 2], [2, 2]] },
  ]);
});

test('OTIO exports every source audio stream as its own audio track', async ({ page }) => {
  await page.goto(server.url);
  const result = await page.evaluate(() => {
    MaweBoot.DATA.media_metadata = {
      audio_tracks: [
        {
          audio_index: 0,
          stream_index: 1,
          codec: 'aac',
          channels: 2,
          sample_rate: 48000,
          language: 'zh',
          title: '中文',
          default: true,
        },
        {
          audio_index: 1,
          stream_index: 4,
          codec: 'aac',
          channels: 1,
          sample_rate: 44100,
          language: 'en',
          title: 'English',
          default: false,
        },
      ],
    };
    const payload = JSON.parse(MaweExportTimeline.buildSourceOtio());
    const summarizeTracks = (timeline) => timeline.tracks.children.map((track) => ({
      name: track.name,
      kind: track.kind,
      streamIndex: track.metadata?.moy?.audio_stream_index ?? null,
      referenceStreamIndex: track.children[0]?.media_references?.DEFAULT_MEDIA?.metadata?.moy?.audio_stream_index ?? null,
      resolveTrack: track.metadata?.Resolve_OTIO ?? null,
      resolveClip: track.children[0]?.metadata?.Resolve_OTIO ?? null,
      clipName: track.children[0]?.name ?? null,
      referenceName: track.children[0]?.media_references?.DEFAULT_MEDIA?.name ?? null,
    }));
    const originalPlayer = MaweCoreState.player;
    const videoPlayer = document.createElement('video');
    MaweCoreState.player = videoPlayer;
    const videoPayload = JSON.parse(MaweExportTimeline.buildSourceOtio());
    MaweCoreState.player = originalPlayer;
    return {
      tracks: summarizeTracks(payload),
      videoTracks: summarizeTracks(videoPayload),
      timelineStreams: payload.metadata.moy.audio_tracks.map((track) => track.audio_stream_index),
      resolveTimeline: payload.metadata.Resolve_OTIO,
    };
  });

  expect(result.tracks).toEqual([
    {
      name: '音频 1 · 中文 · zh',
      kind: 'Audio',
      streamIndex: 1,
      referenceStreamIndex: 1,
      resolveTrack: { 'Audio Type': 'Stereo', Locked: false, SoloOn: false },
      resolveClip: {
        Channels: [
          { 'Source Channel ID': 0, 'Source Track ID': 0 },
          { 'Source Channel ID': 1, 'Source Track ID': 0 },
        ],
        'Link Group ID': 1,
      },
      clipName: 'synthetic.wav',
      referenceName: 'synthetic.wav',
    },
    {
      name: '音频 2 · English · en',
      kind: 'Audio',
      streamIndex: 4,
      referenceStreamIndex: 4,
      resolveTrack: { 'Audio Type': 'Mono', Locked: false, SoloOn: false },
      resolveClip: {
        Channels: [{ 'Source Channel ID': 0, 'Source Track ID': 1 }],
        'Link Group ID': 1,
      },
      clipName: 'synthetic.wav',
      referenceName: 'synthetic.wav',
    },
  ]);
  expect(result.videoTracks).toEqual([
    {
      name: '视频',
      kind: 'Video',
      streamIndex: null,
      referenceStreamIndex: null,
      resolveTrack: { Locked: false },
      resolveClip: { 'Link Group ID': 1 },
      clipName: 'synthetic.wav',
      referenceName: 'synthetic.wav',
    },
    {
      name: '音频 1 · 中文 · zh',
      kind: 'Audio',
      streamIndex: 1,
      referenceStreamIndex: 1,
      resolveTrack: { 'Audio Type': 'Stereo', Locked: false, SoloOn: false },
      resolveClip: {
        Channels: [
          { 'Source Channel ID': 0, 'Source Track ID': 0 },
          { 'Source Channel ID': 1, 'Source Track ID': 0 },
        ],
        'Link Group ID': 1,
      },
      clipName: 'synthetic.wav',
      referenceName: 'synthetic.wav',
    },
    {
      name: '音频 2 · English · en',
      kind: 'Audio',
      streamIndex: 4,
      referenceStreamIndex: 4,
      resolveTrack: { 'Audio Type': 'Mono', Locked: false, SoloOn: false },
      resolveClip: {
        Channels: [{ 'Source Channel ID': 0, 'Source Track ID': 1 }],
        'Link Group ID': 1,
      },
      clipName: 'synthetic.wav',
      referenceName: 'synthetic.wav',
    },
  ]);
  expect(result.timelineStreams).toEqual([1, 4]);
  expect(result.resolveTimeline).toEqual({ 'Resolve OTIO Meta Version': '1.0' });
});
