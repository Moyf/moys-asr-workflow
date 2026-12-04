// 空隙范围手势回归：Alt(Option)+左键在空白波形处拖动创建静音空隙。
// macOS 上 Alt 对应 Option，事件层同为 altKey——本用例守住这条跨平台手势，
// 同时验证撤销与普通左键不误触（空白左键仍是清除选中 + seek）。
// 另覆盖已移除空隙内的 Alt+左键拖动「恢复声音」范围手势：只恢复拖过范围与
// 移除空隙的交集，一次操作记一次撤销；未移动的 Alt 单击仍切换整段，
// 空隙块普通左键拖动移动、Ctrl+拖动复制不回归。
import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import {
  buildPortableBlankEditor, cleanupTempDir, closeSettingsPanels, disableOnboarding, findFreePort,
  generateWaveformPayload, makeTempDir, openSettingsPage, startStaticServer,
} from './helpers.mjs';

let tempDir;
let server;
test.beforeAll(async () => {
  tempDir = makeTempDir('gap-range-drag');
  server = await startStaticServer(buildPortableBlankEditor(join(tempDir, 'blank.html')), await findFreePort());
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(tempDir); });

async function seed(page) {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate((waveform) => {
    const cue = (id, start, end) => ({ id, start, end, text: id, items: [{ start, end, text: id }] });
    MaweProjectLoad.applyCanonicalProject({ segments: [cue('main', 1000, 2000)], waveform }, 'gap.mosp');
    MaweSettings.EDITOR_SETTINGS.markerEditingEnabled = false;
    const wave = MaweCoreState.waveformEditor;
    wave.settings.mode = 'multi';
    wave.settings.secondsPerRow = 10;
    wave.scroll.style.width = '720px';
    wave.render();
  }, generateWaveformPayload(60000));
  await page.locator('.waveform-row[data-row-index="0"]').waitFor();
}

function gaps(page) {
  return page.evaluate(() => MaweGapRemoveData.getGapRemoveData(true).gaps);
}

// 行内空白区域（避开字幕块/空隙块）按下 Alt+左键并拖出 [startMs, endMs]。
async function altDragEmptyArea(page, startMs, endMs) {
  const geometry = await page.locator('.waveform-row[data-row-index="0"]').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left + element.clientLeft, width: element.clientWidth,
      top: rect.top, height: rect.height,
      start: Number(element.dataset.startMs), end: Number(element.dataset.endMs) };
  });
  const msPerPx = (geometry.end - geometry.start) / geometry.width;
  const x1 = geometry.left + (startMs - geometry.start) / msPerPx;
  const x2 = geometry.left + (endMs - geometry.start) / msPerPx;
  // 75% 高度处按下，避开行顶部的标记轨道条（开启标记编辑时会截获左键）。
  const y = geometry.top + geometry.height * 0.75;
  await page.keyboard.down('Alt');
  await page.mouse.move(x1, y);
  await page.mouse.down();
  await page.mouse.move(x2, y, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
}

test('Alt+drag on empty waveform creates a manual removed gap and undo restores it', async ({ page }) => {
  await seed(page);
  expect(await gaps(page)).toEqual([]);

  await altDragEmptyArea(page, 5000, 9000);

  // 帮助面板静态 <kbd data-alt-key> 在启动时按平台替换为 Option/Alt。
  const altLabel = await page.evaluate(() => window.AsrEditorUtils.isMacPlatform() ? 'Option' : 'Alt');
  const altKbdTexts = await page.evaluate(() =>
    [...document.querySelectorAll('[data-alt-key]')].map((el) => el.textContent));
  expect(altKbdTexts.length).toBeGreaterThanOrEqual(5);
  for (const text of altKbdTexts) expect(text.startsWith(altLabel)).toBe(true);

  const created = await gaps(page);
  expect(created.length).toBe(1);
  expect(created[0].removed).toBe(true);
  // roundMs(±5ms) + 整数化 clientX 的半像素(≈7ms)余量，避免 Windows 巡检 flake。
  expect(Math.abs(created[0].start - 5000)).toBeLessThanOrEqual(20);
  expect(Math.abs(created[0].end - 9000)).toBeLessThanOrEqual(20);
  await expect(page.locator('.waveform-gap-block')).toHaveCount(1);

  const summary = page.locator('#gap-remove-list .gap-remove-total');
  const tips = page.locator('#gap-remove-list .gap-remove-tips');
  await expect(summary).toHaveText(/^已移除 1\/1 段，共 .*秒（占比 [\d.]+%）$/);
  await expect(tips.locator('p').first()).toHaveText(
    `操作提示：波形区内 ${altLabel}+左键拖动 增加/恢复空隙， ${altLabel}+点击 切换状态。`);
  await expect(tips.locator('kbd').first()).toHaveText(`${altLabel}+左键拖动`);
  await expect(tips.locator('kbd').nth(1)).toHaveText(`${altLabel}+点击`);

  await page.locator('#undo-btn').click();
  expect(await gaps(page)).toEqual([]);
  await expect(page.locator('.waveform-gap-block')).toHaveCount(0);
});

test('plain left drag on empty waveform does not create a gap', async ({ page }) => {
  await seed(page);

  const geometry = await page.locator('.waveform-row[data-row-index="0"]').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left + element.clientLeft, width: element.clientWidth,
      top: rect.top, height: rect.height,
      start: Number(element.dataset.startMs), end: Number(element.dataset.endMs) };
  });
  const msPerPx = (geometry.end - geometry.start) / geometry.width;
  const y = geometry.top + geometry.height * 0.75;
  await page.mouse.move(geometry.left + (5000 - geometry.start) / msPerPx, y);
  await page.mouse.down();
  await page.mouse.move(geometry.left + (9000 - geometry.start) / msPerPx, y, { steps: 5 });
  await page.mouse.up();

  expect(await gaps(page)).toEqual([]);
  await expect(page.locator('.waveform-gap-block')).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// 已移除空隙内的 Alt+左键拖动恢复范围（下面的用例都通过真实按下/松手输入，
// 不用 JS 模拟 click，保证 pointer capture 与收尾 click 的真实顺序）。
// ---------------------------------------------------------------------------

// 建立一个 11000–19000 的已移除空隙，渲染在第 1 行（10000–20000ms）。
async function seedWithRemovedGap(page) {
  await seed(page);
  await page.evaluate(() => {
    MaweGapRemoveUi.applyManualGapRange(11000, 19000, true);
  });
  await page.locator('.waveform-gap-block[data-gap-index="0"]').waitFor();
}

async function rowGeometry(page, rowIndex = 1) {
  return page.locator(`.waveform-row[data-row-index="${rowIndex}"]`).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return { left: rect.left + element.clientLeft, width: element.clientWidth,
      top: rect.top, height: rect.height,
      start: Number(element.dataset.startMs), end: Number(element.dataset.endMs) };
  });
}

function xAtMs(geometry, ms) {
  const msPerPx = (geometry.end - geometry.start) / geometry.width;
  return geometry.left + (ms - geometry.start) / msPerPx;
}

// 在第 1 行内 fromMs 按下、toMs 松开；alt/ctrl 控制修饰键。
async function dragInRange(page, fromMs, toMs, { alt = false, ctrl = false, preview, previewText } = {}) {
  const geometry = await rowGeometry(page, 1);
  const y = geometry.top + geometry.height * 0.75;
  if (alt) await page.keyboard.down('Alt');
  if (ctrl) await page.keyboard.down('Control');
  await page.mouse.move(xAtMs(geometry, fromMs), y);
  await page.mouse.down();
  await page.mouse.move(xAtMs(geometry, toMs), y, { steps: 8 });
  if (preview) {
    const label = page.locator(preview);
    await expect(label).toBeVisible();
    if (previewText) await expect(label).toHaveText(previewText);
  }
  await page.mouse.up();
  if (ctrl) await page.keyboard.up('Control');
  if (alt) await page.keyboard.up('Alt');
}

// clientX 取整 + roundMs 引入像素级误差；720px 行宽下 1px ≈ 14ms。
const PX_TOLERANCE_MS = 30;

test('Alt+drag inside a removed gap restores only the dragged range, one undo and redo', async ({ page }) => {
  await seedWithRemovedGap(page);
  const before = await gaps(page);

  // 在 11000–19000 的空隙内部拖 12000–15000：两端保持移除，中段恢复。
  await dragInRange(page, 12000, 15000, { alt: true, preview: '.waveform-gap-range-preview.restore' });

  const restored = await gaps(page);
  expect(restored.length).toBe(3);
  const [head, middle, tail] = restored;
  expect(head.removed).toBe(true);
  expect(Math.abs(head.start - 11000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  expect(Math.abs(head.end - 12000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  expect(middle.removed).toBe(false);
  expect(Math.abs(middle.start - 12000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  expect(Math.abs(middle.end - 15000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  expect(tail.removed).toBe(true);
  expect(Math.abs(tail.start - 15000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  expect(tail.end).toBe(19000);
  await expect(page.locator('.waveform-gap-block')).toHaveCount(3);

  // 撤销、重做各一步恢复完整状态。
  await page.locator('#undo-btn').click();
  expect(await gaps(page)).toEqual(before);

  await page.locator('#redo-btn').click();
  expect(await gaps(page)).toEqual(restored);
});

test('Alt+drag starting inside the gap and releasing on blank audio keeps kept ranges', async ({ page }) => {
  await seedWithRemovedGap(page);

  // 从空隙内 15000 反向拖到空白处 9000：只恢复交集 11000–15000，
  // 空白区不新增任何空隙段。
  await dragInRange(page, 15000, 9000, { alt: true });

  const result = await gaps(page);
  expect(result.map((gap) => gap.removed)).toEqual([false, true]);
  expect(result[0].start).toBe(11000);
  expect(Math.abs(result[0].end - 15000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  expect(result[1].start).toBe(result[0].end);
  expect(result[1].end).toBe(19000);
});

test('Alt+drag highlights only the removed pieces, including across waveform rows', async ({ page }, testInfo) => {
  await seed(page);
  await page.evaluate(() => {
    MaweGapRemoveUi.applyManualGapRange(11000, 13000, true);
    MaweGapRemoveUi.applyManualGapRange(13500, 14500, true);
    MaweGapRemoveUi.applyManualGapRange(13500, 14500, false);
    MaweGapRemoveUi.applyManualGapRange(15000, 23000, true);
  });
  const before = await gaps(page);
  const geometry = await rowGeometry(page);
  const y = geometry.top + geometry.height * 0.75;
  const previews = page.locator('.waveform-gap-range-preview.restore');
  await page.keyboard.down('Alt');
  await page.mouse.move(xAtMs(geometry, 12000), y);
  await page.mouse.down();
  await page.mouse.move(xAtMs(geometry, 22000), y, { steps: 8 });

  const measured = await previews.evaluateAll((elements) => elements.map((element) => {
    const row = element.closest('.waveform-row');
    const rect = element.getBoundingClientRect();
    const rowLeft = row.getBoundingClientRect().left + row.clientLeft;
    const rowStart = Number(row.dataset.startMs);
    const msPerPx = (Number(row.dataset.endMs) - rowStart) / row.clientWidth;
    return {
      start: rowStart + (rect.left - rowLeft) * msPerPx,
      end: rowStart + (rect.right - rowLeft) * msPerPx,
      width: rect.width,
    };
  }));
  const expected = [[12000, 13000], [15000, 20000], [20000, 22000]];
  expect(measured).toHaveLength(expected.length);
  for (const [index, [start, end]] of expected.entries()) {
    expect(Math.abs(measured[index].start - start)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
    expect(Math.abs(measured[index].end - end)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  }
  await expect(previews.first().locator('span')).toHaveText('恢复声音');
  await expect(previews.locator('span')).toHaveCount(1);
  expect(await gaps(page)).toEqual(before);
  await testInfo.attach('preview-geometry', { body: JSON.stringify(measured), contentType: 'application/json' });
  await page.screenshot({ path: testInfo.outputPath('restore-preview.png') });

  await page.mouse.up();
  await page.keyboard.up('Alt');
  await expect(previews).toHaveCount(0);
  const result = (await gaps(page)).map(({ start, end, removed }) => [start, end, removed]);
  // 松手后仍只有两段变化，且预览跨行的两块对应同一个恢复区段。
  const firstStart = result[0][1];
  const secondEnd = result.at(-1)[0];
  expect(Math.abs(firstStart - measured[0].start)).toBeLessThanOrEqual(1);
  expect(Math.abs(secondEnd - measured[2].end)).toBeLessThanOrEqual(1);
  expect(result).toEqual([
    [11000, firstStart, true], [firstStart, 13000, false], [13500, 14500, false],
    [15000, secondEnd, false], [secondEnd, 23000, true],
  ]);
});

test('English gap restore shows localized help, summary, preview and success feedback', async ({ page }) => {
  await seedWithRemovedGap(page);
  await page.locator('#editor-settings-toggle').click();
  await openSettingsPage(page, 'interface');
  await page.locator('#language-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await closeSettingsPanels(page);

  await page.locator('#gap-remove-manage').click();
  await expect(page.locator('#gap-remove-list .gap-remove-total'))
    .toHaveText(/^1\/1 gaps removed, .* of media\) total$/);
  await expect(page.locator('#gap-remove-list .gap-remove-tips')).toContainText('to add or restore gaps');
  await page.locator('#gap-remove-help').click();
  const help = page.locator('#help-tab-panel-gap');
  await expect(help).toBeVisible();
  await expect(help).toContainText('inside a removed gap, restore audio only where you drag');
  await page.locator('#help-close').click();
  await page.locator('#gap-remove-close').click();

  await dragInRange(page, 12000, 15000, {
    alt: true,
    preview: '.waveform-gap-range-preview.restore',
    previewText: 'Restore audio',
  });
  await expect(page.locator('.hint-card.hint-success').filter({ hasText: 'Restored audio in the selected range' }))
    .toBeVisible();
});

test('Alt+click without crossing the drag threshold still toggles the whole gap', async ({ page }) => {
  await seedWithRemovedGap(page);

  const geometry = await rowGeometry(page, 1);
  const y = geometry.top + geometry.height * 0.75;
  const x = xAtMs(geometry, 12000);

  // 真实按下/松开，移动 1px 仍低于阈值：整段切换为未激活。
  await page.keyboard.down('Alt');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 1, y);
  await page.mouse.up();
  await page.keyboard.up('Alt');
  let state = await gaps(page);
  expect(state.length).toBe(1);
  expect(state[0].removed).toBe(false);
  await expect(page.locator('.waveform-gap-block.restored')).toHaveCount(1);

  // 再次 Alt+单击切回移除状态，范围保持不变。
  await page.keyboard.down('Alt');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.up();
  await page.keyboard.up('Alt');
  state = await gaps(page);
  expect(state.length).toBe(1);
  expect(state[0].removed).toBe(true);
  expect(state[0].start).toBe(11000);
  expect(state[0].end).toBe(19000);
});

test('plain left drag on a removed gap block still moves the gap', async ({ page }) => {
  await seedWithRemovedGap(page);

  // 无修饰键拖动仍是「移动」手势：11000–19000 平移 +3000ms。
  await dragInRange(page, 12000, 15000);

  const moved = await gaps(page);
  // 移动把移除区域平移 +3000ms：11000–14000 不再移除，14000–22000 移除。
  // 投影层允许在原边界 19000 处保留相邻记录，这里按并集断言。
  expect(moved.length).toBeGreaterThanOrEqual(1);
  for (const gap of moved) expect(gap.removed).toBe(true);
  expect(Math.abs(moved[0].start - 14000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  expect(Math.abs(moved[moved.length - 1].end - 22000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  const removedTotal = moved.reduce((total, gap) => total + (gap.end - gap.start), 0);
  expect(Math.abs(removedTotal - 8000)).toBeLessThanOrEqual(2 * PX_TOLERANCE_MS);
});

test('Ctrl+drag on a removed gap block still copies the gap', async ({ page }) => {
  await seedWithRemovedGap(page);

  // Ctrl+拖动复制：+9000ms 落到 20000–28000，与原段不重叠。
  await dragInRange(page, 12000, 21000, { ctrl: true });

  const copied = await gaps(page);
  expect(copied.length).toBe(2);
  expect(copied[0].removed).toBe(true);
  expect(copied[0].start).toBe(11000);
  expect(copied[0].end).toBe(19000);
  const copy = copied[1];
  expect(copy.removed).toBe(true);
  expect(Math.abs(copy.start - 20000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
  expect(Math.abs(copy.end - 28000)).toBeLessThanOrEqual(PX_TOLERANCE_MS);
});
