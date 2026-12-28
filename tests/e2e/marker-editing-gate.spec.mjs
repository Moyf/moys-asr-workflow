import { importProject } from './helpers.mjs';
import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanupTempDir, disableOnboarding, findFreePort,
  generateWaveformPayload, generateWav, makeTempDir, startBlankServer, startServer } from './helpers.mjs';

let tempDir;
let server;
test.beforeAll(async () => {
  tempDir = makeTempDir('marker-editing-gate');
  server = await startBlankServer(await findFreePort(), join(tempDir, '.settings'));
});
test.afterAll(async () => { await server?.stop(); cleanupTempDir(tempDir); });

test('automatic project markers never persist through unrelated settings or an unmarked project', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => localStorage.setItem('moy.asr.editor.settings.v1',
    JSON.stringify({ markerEditingEnabled: false, autoSaveProject: false })));
  await page.goto(server.url);
  await page.evaluate(waveform => {
    MaweProjectLoad.applyCanonicalProject({ segments: [], markers: [{ id: 'review', start: 100 }], waveform }, 'marked.mosp');
    MaweSettings.updateEditorSettings({ toastPosition: 'bottom-right' });
  }, generateWaveformPayload(6000));
  await expect(page.locator('#markers-quick-toggle')).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem(MaweSettings.EDITOR_SETTINGS_KEY)).markerEditingEnabled)).toBe(false);
  await page.locator('#project-settings-toggle').click();
  await expect(page.locator('#project-marker-track-toggle')).toBeChecked();
  await page.locator('#project-settings-close').click();
  await page.locator('#markers-quick-toggle').click();
  await expect(page.locator('#markers-quick-toggle')).toHaveAttribute('aria-pressed', 'false');
  await page.evaluate(waveform => {
    MaweProjectLoad.applyCanonicalProject({ segments: [], markers: [{ id: 'review', start: 100 }], waveform }, 'marked.mosp');
  }, generateWaveformPayload(6000));
  await expect(page.locator('#markers-quick-toggle')).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(waveform => MaweProjectLoad.applyCanonicalProject({ segments: [], waveform }, 'empty.mosp'), generateWaveformPayload(6000));
  await expect(page.locator('#markers-quick-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.waveform-marker-track')).toHaveCount(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem(MaweSettings.EDITOR_SETTINGS_KEY)).markerEditingEnabled)).toBe(false);
});

async function seed(page) {
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(project => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([JSON.stringify(project)], 'marker-gate.mosp', { type: 'application/json' }));
    document.body.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }));
  }, {
    segments: [{ id: 'main', start: 0, end: 4200, text: 'main cue' }],
    overlay_track: { enabled: true, segments: [{ id: 'overlay', start: 500, end: 1500, text: 'overlay cue' }] },
    markers: [{ id: 'original', start: 100, name: 'keep this marker' }],
    waveform: generateWaveformPayload(6000),
  });
  await expect(page.locator('.overlay-track-cue')).toHaveCount(1);
  // 带标记的工程导入后自动开启；这些用例从用户手动关闭后的状态验证门控。
  await expect(page.locator('#markers-quick-toggle')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#markers-quick-toggle').click();
  await page.locator('[data-waveform-mode="multi"]').click();
}

async function point(page, timeMs) {
  return page.locator('.waveform-row').first().evaluate((row, time) => {
    const rect = row.getBoundingClientRect();
    return { x: rect.left + (time - Number(row.dataset.startMs)) / (Number(row.dataset.endMs) - Number(row.dataset.startMs)) * rect.width,
      y: rect.top + 8 };
  }, timeMs);
}
async function markerData(page) {
  return page.evaluate(() => MaweBoot.DATA.markers.map(marker => ({ ...marker })));
}

test('disabling auto-enabled markers leaves imported and rebuilt waveforms free for cue gestures', async ({ page }) => {
  await seed(page);
  const original = await markerData(page);
  await expect(page.locator('#markers-quick-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.waveform-marker-track')).toHaveCount(0);
  const click = await point(page, 2600);
  await page.mouse.click(click.x, click.y);
  expect(await markerData(page)).toEqual(original);
  for (const mode of ['basic', 'multi']) {
    await page.locator(`[data-waveform-mode="${mode}"]`).click();
    await expect(page.locator('.waveform-marker-track')).toHaveCount(0);
  }
  const start = await point(page, 2600);
  const end = await point(page, 3800);
  await page.keyboard.down('ControlOrMeta');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await expect(page.locator('.waveform-create-preview.waveform-overlay-block')).toBeVisible();
  await page.mouse.up();
  await page.keyboard.up('ControlOrMeta');
  await expect(page.locator('.waveform-overlay-block')).toHaveCount(2);
  expect(await markerData(page)).toEqual(original);
  expect(await page.evaluate(() => AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[1])).toMatchObject({ start: 2600, end: 3800 });
});

test('double clicking the marker lane adds and opens a point marker, while dragging adds a region', async ({ page }) => {
  await seed(page);
  await page.locator('#markers-quick-toggle').click();
  await expect(page.locator('.waveform-marker-track')).toHaveCount(1);
  const original = await markerData(page);
  const singleClick = await point(page, 2100);
  await page.mouse.click(singleClick.x, singleClick.y);
  expect(await markerData(page)).toEqual(original);
  await page.mouse.move(singleClick.x, singleClick.y);
  await page.mouse.down();
  await page.mouse.move(singleClick.x, singleClick.y + 5);
  await page.mouse.up();
  expect(await markerData(page)).toEqual(original);
  const click = await point(page, 2600);
  await page.mouse.dblclick(click.x, click.y);
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.markers.length)).toBe(2);
  const popup = page.locator('.waveform-marker-quick-edit');
  const name = popup.getByRole('textbox');
  await expect(name).toBeFocused();
  await name.fill('New point marker');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  expect((await markerData(page)).find(marker => marker.id !== 'original')?.name).toBe('New point marker');
  const existing = await point(page, 100);
  await page.mouse.click(existing.x, existing.y);
  expect(await markerData(page)).toHaveLength(2);
  await page.mouse.dblclick(existing.x, existing.y);
  await expect(popup).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await markerData(page)).toHaveLength(2);
  const start = await point(page, 4600);
  const end = await point(page, 4900);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.markers.length)).toBe(3);
  await expect(popup).toHaveCount(0);
  const created = (await markerData(page)).filter(marker => marker.id !== 'original');
  expect(Math.abs(created[0].start - 2600)).toBeLessThanOrEqual(20);
  expect(Math.abs(created[1].start - 4600)).toBeLessThanOrEqual(20);
  expect(Math.abs(created[1].end - 4900)).toBeLessThanOrEqual(20);
  const saved = await markerData(page);
  await page.locator('#markers-quick-toggle').click();
  for (const mode of ['basic', 'multi']) {
    await page.locator(`[data-waveform-mode="${mode}"]`).click();
    await expect(page.locator('.waveform-marker-track')).toHaveCount(0);
  }
  await page.mouse.dblclick(click.x, click.y);
  expect(await markerData(page)).toEqual(saved);
  await page.locator('#markers-quick-toggle').click();
  await expect(page.locator('.waveform-marker-item:not(.drag-preview)')).toHaveCount(3);
  expect(await markerData(page)).toEqual(saved);
});

test('Enter commits the marker quick edit name and closes the popup in one press', async ({ page }) => {
  await seed(page);
  await page.locator('#markers-quick-toggle').click();
  await expect(page.locator('.waveform-marker-track')).toHaveCount(1);
  // 真实双击空白轨道：只创建一枚标记并自动聚焦快速弹窗的名称输入。
  const click = await point(page, 2600);
  await page.mouse.dblclick(click.x, click.y);
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.markers.length)).toBe(2);
  const popup = page.locator('.waveform-marker-quick-edit');
  const name = popup.getByRole('textbox');
  await expect(name).toBeFocused();
  await name.type('Quick enter save');
  // 输入法组词中的 Enter 只是确认候选词：不提交也不关闭。
  await name.dispatchEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true });
  await expect(popup).toBeVisible();
  expect((await markerData(page)).find(marker => marker.id !== 'original')?.name).toBe('');
  // 裸 Enter 一次提交当前编辑并关闭弹窗。
  await page.keyboard.press('Enter');
  await expect(popup).toHaveCount(0);
  const committed = await markerData(page);
  expect(committed).toHaveLength(2);
  expect(committed.find(marker => marker.id !== 'original')?.name).toBe('Quick enter save');
  // 该按键不冒泡触发其他快捷键，也不会重新打开弹窗。
  await page.waitForTimeout(250);
  expect(await popup.count()).toBe(0);
  expect(await markerData(page)).toEqual(committed);
  // 重开弹窗读回工程数据：再次 Enter 幂等提交（值未变不进命令层）并关闭。
  await page.mouse.dblclick(click.x, click.y);
  await expect(popup).toBeVisible();
  await expect(popup.getByRole('textbox')).toHaveValue('Quick enter save');
  await page.keyboard.press('Enter');
  await expect(popup).toHaveCount(0);
  expect(await markerData(page)).toEqual(committed);
  // Esc / 点击外部不经 Enter 新路径，保留 Chromium 基线语义：关闭本身
  // 不改数据，草稿由输入框的 change（blur / 移除时）按原有机制提交。
  await page.mouse.dblclick(click.x, click.y);
  const escaped = popup.getByRole('textbox');
  await expect(escaped).toBeFocused();
  await escaped.press('End');
  await escaped.type(' plus esc');
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  const afterEscape = await markerData(page);
  expect(afterEscape).toHaveLength(2);
  expect(afterEscape.find(marker => marker.id !== 'original')?.name).toBe('Quick enter save plus esc');
  await page.mouse.dblclick(click.x, click.y);
  const clicked = popup.getByRole('textbox');
  await expect(clicked).toBeFocused();
  await clicked.press('End');
  await clicked.type(' and click');
  const outside = await point(page, 1200);
  await page.mouse.click(outside.x, outside.y + 200);
  await expect(popup).toHaveCount(0);
  const afterClick = await markerData(page);
  expect(afterClick).toHaveLength(2);
  expect(afterClick.find(marker => marker.id !== 'original')?.name).toBe('Quick enter save plus esc and click');
});

test('a focused marker draft survives a multi-row redraw and Enter commits once', async ({ page }) => {
  await seed(page);
  await page.locator('#markers-quick-toggle').click();
  const click = await point(page, 2600);
  await page.mouse.dblclick(click.x, click.y);
  const popup = page.locator('.waveform-marker-quick-edit');
  const name = popup.getByRole('textbox');
  await expect(name).toBeFocused();
  await name.fill('Resize draft');
  await page.evaluate(() => MaweCoreState.waveformEditor.renderMultiVisible(true));
  await expect(name).toBeFocused();
  await expect(name).toHaveValue('Resize draft');
  await page.keyboard.press('Enter');
  await expect(popup).toHaveCount(0);
  const committed = await markerData(page);
  expect(committed).toHaveLength(2);
  expect(committed.find(marker => marker.id !== 'original')?.name).toBe('Resize draft');
});

test('unblurred marker name participates in saving and the desktop close decision', async ({ page }) => {
  const folder = makeTempDir('marker-name-on-close');
  const path = join(folder, 'marker.mosp');
  const media = join(folder, 'synthetic.wav');
  generateWav(media, 6);
  writeFileSync(path, JSON.stringify(importProject({
    segments: [{ id: 'main', start: 0, end: 4200, text: 'main cue' }],
    markers: [{ id: 'original', start: 100, name: 'original name' }],
    waveform: generateWaveformPayload(6000),
  }).project));
  const saveServer = await startServer(path, media, await findFreePort());
  try {
    await disableOnboarding(page);
    await page.addInitScript(() => {
      window.pywebview = { api: { editor_close_available: async () => true } };
      localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ autoSaveProject: false }));
    });
    await page.goto(new URL('?lang=en&maw-webview=1', saveServer.url).href);
    await page.waitForFunction(() => window.MAWE_WINDOW_CLOSE && window.MaweServerSave);
    const openName = async () => {
      await page.locator('.waveform-marker-item[data-marker-id="original"]').first().dblclick();
      const input = page.locator('.waveform-marker-quick-edit').getByRole('textbox');
      await expect(input).toBeFocused();
      return input;
    };
    const dirty = () => page.evaluate(() => MaweServerSave.hasUnsavedProjectChanges());
    const input = await openName();
    expect(await dirty()).toBe(false);
    await input.fill('save without blur');
    expect(await dirty()).toBe(true);
    expect(await page.evaluate(() => MaweProjectSave.saveCurrentProject())).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8')).markers.items[0].name).toBe('save without blur');
    expect(await dirty()).toBe(false);
    if (!await input.isVisible()) await openName();
    await input.fill('close without blur');
    await page.evaluate(() => { window.decision = window.MAWE_WINDOW_CLOSE.request(); });
    await page.locator('#editor-window-close').getByRole('button', { name: 'Save and close' }).click();
    expect(await page.evaluate(() => window.decision)).toBe(true);
    expect(JSON.parse(readFileSync(path, 'utf8')).markers.items[0].name).toBe('close without blur');
  } finally {
    await saveServer.stop();
    cleanupTempDir(folder);
  }
});

test('the Enter-committed marker name persists through project save and reopen', async ({ page }) => {
  // 独立的磁盘工程服务器：保存写回文件并整页重载，验证提交文本落盘。
  const saveTempDir = makeTempDir('marker-editing-gate-enter-save');
  const mediaPath = join(saveTempDir, 'synthetic.wav');
  const projectPath = join(saveTempDir, 'marker-enter.mosp');
  generateWav(mediaPath, 6);
  writeFileSync(projectPath, JSON.stringify(importProject({
    segments: [{ id: 'main', start: 0, end: 4200, text: 'main cue' }],
    markers: [{ id: 'original', start: 100, name: 'keep this marker' }],
    waveform: generateWaveformPayload(6000),
  }).project), 'utf-8');
  const saveServer = await startServer(projectPath, mediaPath, await findFreePort());
  try {
    await disableOnboarding(page);
    await page.goto(saveServer.url);
    await expect(page.locator('#markers-quick-toggle')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.waveform-marker-track')).toHaveCount(1);
    const click = await point(page, 2600);
    await page.mouse.dblclick(click.x, click.y);
    await expect.poll(() => page.evaluate(() => MaweBoot.DATA.markers.length)).toBe(2);
    const popup = page.locator('.waveform-marker-quick-edit');
    await popup.getByRole('textbox').type('Saved by Enter');
    await page.keyboard.press('Enter');
    await expect(popup).toHaveCount(0);
    const response = page.waitForResponse(res => res.url().endsWith('/api/project') && res.request().method() === 'POST');
    await page.locator('#save-project').click();
    expect((await response).ok()).toBe(true);
    await page.reload();
    await expect(page.locator('.waveform-marker-track')).toHaveCount(1);
    const persisted = await markerData(page);
    expect(persisted).toHaveLength(2);
    expect(persisted.find(marker => marker.id !== 'original')?.name).toBe('Saved by Enter');
    // 保存往返只重规范化 id 等字段；字幕内容与时间码保持不变。
    expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(segment => ({
      start: segment.start, end: segment.end, text: segment.text,
    })))).toEqual([{ start: 0, end: 4200, text: 'main cue' }]);
  } finally {
    await saveServer.stop();
    cleanupTempDir(saveTempDir);
  }
});

test('turning marker editing off during a drag cancels the pending region', async ({ page }) => {
  await seed(page);
  const original = await markerData(page);
  await page.locator('#markers-quick-toggle').click();
  const start = await point(page, 4600);
  const end = await point(page, 4900);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await expect(page.locator('.waveform-marker-item.drag-preview')).toBeVisible();
  await page.keyboard.press('m');
  await expect(page.locator('#markers-quick-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.waveform-marker-track')).toHaveCount(0);
  await page.mouse.up();
  expect(await markerData(page)).toEqual(original);
  await page.locator('#markers-quick-toggle').click();
  const click = await point(page, 2600);
  await page.mouse.dblclick(click.x, click.y);
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.markers.length)).toBe(2);
});

test('marker preview follows the actual double-click time and avoids the right edge', async ({page}, testInfo) => {
  await page.route('**/api/new-features', route => route.fulfill({json: {enabled: false, seen: [], recent: ''}}));
  await seed(page);
  await page.locator('#markers-quick-toggle').click();
  const track = page.locator('.waveform-marker-track').first();
  const box = await track.boundingBox();
  const pos = {x: Math.floor(box.width - 30), y: 8};
  await track.hover({position: pos});
  const preview = track.locator('.marker-add-preview');
  await expect(preview).toHaveText('双击添加');
  const x = (await preview.boundingBox()).x;
  await expect(preview.locator('.before-point')).toBeVisible();
  await page.locator('#waveform-pane').screenshot({path: process.env.MAW_MARKER_SCREENSHOT || testInfo.outputPath('marker.png')});
  await track.dblclick({position: pos});
  await expect(preview).toHaveCount(0);
  const marker = track.locator('[data-marker-id]:not([data-marker-id="original"])').first();
  await expect(marker).toBeVisible();
  expect(Math.abs((await marker.boundingBox()).x - x)).toBeLessThan(1);
});
