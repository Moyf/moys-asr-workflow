// 多重字幕 MVP 的浏览器回归：导入/匹配、列表开关、联动拆分和双 lane 操作。
import { expect, test } from '@playwright/test';
import { inlineBoldCrc32 } from '../../web/shared/utils/inline-bold.js';
import { stubAssFontCoverage, waitForAssFonts } from './ass-font-readiness.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  getMainTrack, getExtensionTrack,
  cleanupTempDir,
  disableOnboarding,
  findFreePort,
  buildBrowserEditorFixture,
  generateWaveformPayload,
  makeTempDir,
  startStaticServer, closeSettingsPanels, dragFloatingPanelAwayFrom, openSettingsPage, setProjectTrackEnabled, toggleGlobalSettings, addTextProcessStep, removeTextProcessPrefill } from './helpers.mjs';

let tempDir;
let server;

test.beforeEach(async ({ page }) => disableOnboarding(page));

test.beforeAll(async () => {
  tempDir = makeTempDir('multi-subtitle');
  const blankPath = buildBrowserEditorFixture(join(tempDir, 'blank-editor.html'));
  server = await startStaticServer(blankPath, await findFreePort());
});

test.afterAll(async () => {
  await server?.stop();
  cleanupTempDir(tempDir);
});

function srtSpec(name, text) {
  return { name, type: 'text/plain', base64: Buffer.from(text, 'utf8').toString('base64') };
}

async function dropFiles(page, specs) {
  const dataTransfer = await page.evaluateHandle((fileSpecs) => {
    const dt = new DataTransfer();
    for (const spec of fileSpecs) {
      const bytes = Uint8Array.from(atob(spec.base64), (char) => char.charCodeAt(0));
      dt.items.add(new File([bytes], spec.name, { type: spec.type }));
    }
    return dt;
  }, specs);
  await page.dispatchEvent('body', 'drop', { dataTransfer });
  await dataTransfer.dispose();
}

const mainSrt = [
  '1',
  '00:00:00,000 --> 00:00:02,000',
  'Hello world.',
  '',
  '2',
  '00:00:03,000 --> 00:00:05,000',
  'Second line.',
  '',
].join('\n');

const extensionSrt = [
  '1',
  '00:00:00,050 --> 00:00:01,950',
  '你好，世界。',
  '',
  '2',
  '00:00:03,050 --> 00:00:04,950',
  '第二句。',
  '',
  '3',
  '00:00:08,000 --> 00:00:09,000',
  'unmatched',
  '',
].join('\n');

async function importPair(page, { fixedTail = false } = {}) {
  await page.goto(server.url);
  const srt = fixedTail ? mainSrt + '\n3\n00:00:10,000 --> 00:00:11,000\nTail anchor.\n' : mainSrt;
  await dropFiles(page, [srtSpec('main.srt', srt)]);
  await expect(page.locator('#cues-container > .cue')).toHaveCount(fixedTail ? 3 : 2);
  await dropFiles(page, [srtSpec('translation.srt', extensionSrt)]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  return page;
}

for (const language of ['zh', 'en']) {
  test(`bilingual inline typing preserves caret and project text in ${language}`, async ({ page }) => {
    await importPair(page);
    await page.locator('#multi-subtitle-import-extension').click();
    await page.locator('#multi-subtitle-import-result-confirm').click();
    await page.evaluate((lang) => window.MAWE_I18N.applyLanguage(lang), language);
    for (const kind of ['main', 'extension']) {
      const text = page.locator(`.multi-dual-cue .multi-cue-column.${kind} .text`).first();
      await text.dblclick();
      await expect(text).toHaveAttribute('contenteditable', 'plaintext-only');
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
      await page.keyboard.press('Backspace');
      await page.keyboard.insertText('甲');
      expect(await text.evaluate((element) => {
        const selection = window.getSelection();
        return { text: element.textContent, offset: selection.anchorOffset, inside: element.contains(selection.anchorNode) };
      })).toEqual({ text: '甲', offset: 1, inside: true });
      await page.keyboard.insertText('乙');
      await expect(text).toHaveText('甲乙');
      // A subtitle can exactly match a UI translation key; it must stay raw.
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
      await page.keyboard.insertText('删除');
      await expect(text).toHaveText('删除');
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
      await expect(text).not.toHaveAttribute('contenteditable');
      await page.evaluate(() => window.MAWE_I18N.applyLanguage('en'));
      await expect(text).toHaveText('删除');
      await page.evaluate(() => window.MAWE_I18N.applyLanguage('zh'));
      await expect(text).toHaveText('删除');
      await page.evaluate((lang) => window.MAWE_I18N.applyLanguage(lang), language);
    }
    if (language === 'en') await expect(page.locator('.multi-cue-column-header .index').first()).toHaveText('Main subtitle 1');
    await page.screenshot({ path: test.info().outputPath('bilingual-project-text.png') });
  });
}

async function openMultiSubtitleSettings(page) {
  await openSettingsPage(page, 'multi-subtitle');
  await expect(page.locator('#editor-settings-page-multi-subtitle')).toBeVisible();
}

async function waitForLayoutBox(locator, message) {
  let latestBox = null;
  await expect.poll(async () => {
    latestBox = await locator.boundingBox();
    return Boolean(latestBox && latestBox.width > 0 && latestBox.height > 0);
  }, { timeout: 5000, message }).toBe(true);
  if (!latestBox) throw new Error(message);
  return latestBox;
}

async function moveWaveformPointerToTime(page, blockLocator, timeMs) {
  const blockBox = await waitForLayoutBox(blockLocator, '波形字幕块没有布局');
  const row = blockLocator.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const rowBox = await row.boundingBox();
  const rowStart = Number(await row.getAttribute('data-start-ms'));
  const rowEnd = Number(await row.getAttribute('data-end-ms'));
  const content = await row.evaluate((element) => ({
    clientLeft: element.clientLeft,
    clientWidth: element.clientWidth,
  }));
  expect(rowBox).not.toBeNull();
  expect(rowEnd).toBeGreaterThan(rowStart);
  const ratio = (timeMs - rowStart) / (rowEnd - rowStart);
  await page.mouse.move(
    rowBox.x + content.clientLeft + content.clientWidth * Math.max(0, Math.min(1, ratio)),
    blockBox.y + blockBox.height / 2,
  );
}

test('defaults the waveform shape source to reapeaks', async ({ page }) => {
  await page.goto(server.url);
  await page.locator('#waveform-settings-toggle').click();
  await expect(page.locator('#waveform-settings-panel')).toBeVisible();
  await expect(page.locator('#waveform-shape-source')).toHaveValue('reapeaks');
});

test('explains where to configure automatic timecode splitting', async ({ page }) => {
  await page.goto(server.url);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'split-merge');
  const hint = page.locator('#split-use-word-timestamps-hint');
  await expect(hint).toContainText('开启时，自动按可用时间码拆分');
  await expect(hint).toContainText('关闭后将打开拆分弹窗');
  await expect(hint).not.toContainText('右上角「全局设置 → 拆分合并」');
});

test('creates an empty secondary track on enable and imports subtitles optionally', async ({ page }) => {
  await page.goto(server.url);
  await dropFiles(page, [srtSpec('main.srt', mainSrt)]);
  const displayStates = [];
  const checkDisplaySection = async (stage, expectedDisplay) => {
    // A hidden parent must not make these section-visibility assertions pass.
    await expect(page.locator('#editor-settings-page-multi-subtitle')).toBeVisible();
    const section = page.locator('#multi-subtitle-display-section');
    const metrics = await section.evaluate(element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return { display: style.display, hidden: element.hidden, width: rect.width, height: rect.height,
        rowGap: parseFloat(style.rowGap), columnGap: parseFloat(style.columnGap),
        above: rect.top - element.previousElementSibling.getBoundingClientRect().bottom,
        below: element.nextElementSibling.getBoundingClientRect().top - rect.bottom };
    });
    displayStates.push({ stage, ...metrics });
    writeFileSync(test.info().outputPath('secondary-display-states.json'), JSON.stringify(displayStates, null, 2));
    expect(metrics.display, `${stage}: computed display with the bilingual settings page visible`).toBe(expectedDisplay);
    if (expectedDisplay === 'none') {
      await expect(section).toBeHidden();
      expect(metrics.height).toBe(0);
    } else {
      await expect(section).toBeVisible();
      expect(metrics.rowGap).toBe(8);
      expect(metrics.columnGap).toBe(8);
      expect(metrics.above).toBeGreaterThanOrEqual(8);
      expect(metrics.below).toBeGreaterThanOrEqual(8);
    }
    await page.locator('#project-settings-panel').screenshot({ path: test.info().outputPath(`secondary-display-${stage}.png`) });
  };
  const dialogs = [];
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-toggle')).not.toBeChecked();
  await expect(page.locator('#multi-subtitle-empty-hint')).toBeHidden();
  await expect(page.locator('#multi-subtitle-swap')).toBeDisabled();
  await expect(page.locator('#multi-subtitle-toggle-label'))
    .toHaveAttribute('data-title', '开启后显示副字幕轨，可手动添加或导入第二条字幕。');
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', true);
  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-empty-hint')).toBeVisible();
  await checkDisplaySection('empty', 'none');
  await closeSettingsPanels(page);
  const trackId = await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().id);
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments.length)).toBe(0);
  await page.locator('#undo-btn').click();
  await expect(page.locator('#multi-subtitle-toggle')).not.toBeChecked();
  expect(await page.evaluate(() => AsrEditorUtils.getTracksByRole(MaweBoot.DATA, 'secondary').length)).toBe(0);
  await page.locator('#redo-btn').click();
  await expect(page.locator('#multi-subtitle-toggle')).toBeChecked();
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', false);
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', true);
  expect(await page.evaluate(() => AsrEditorUtils.getTracksByRole(MaweBoot.DATA, 'secondary').length)).toBe(1);
  expect(dialogs).toEqual(Array(2).fill('是否导入第二条字幕？（后续也可以将字幕或工程拖入编辑器加载）'));
  await openMultiSubtitleSettings(page);
  const importGap = await page.locator('#multi-subtitle-import').evaluate((item) => {
    const previous = item.previousElementSibling;
    const next = item.nextElementSibling;
    const range = document.createRange();
    range.selectNodeContents(item);
    const nextRange = document.createRange();
    nextRange.selectNodeContents(next);
    const itemRect = range.getBoundingClientRect();
    const nextRect = nextRange.getBoundingClientRect();
    return { above: itemRect.top - previous.getBoundingClientRect().bottom,
      horizontalGap: nextRect.left - itemRect.right };
  });
  expect(importGap.above).toBeGreaterThanOrEqual(8);
  expect(importGap.horizontalGap).toBeGreaterThanOrEqual(8);
  writeFileSync(test.info().outputPath('secondary-import-spacing.json'), JSON.stringify(importGap, null, 2));
  await page.locator('#editor-settings-page-multi-subtitle').screenshot({ path: test.info().outputPath('empty-track-settings.png') });
  const chooserPromise = page.waitForEvent('filechooser');
  await page.locator('#multi-subtitle-import').click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'translation.srt', mimeType: 'text/plain', buffer: Buffer.from(extensionSrt, 'utf8') });
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-empty-hint')).toBeHidden();
  await checkDisplaySection('populated', 'grid');
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().id)).toBe(trackId);
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments.length)).toBe(3);
  await page.locator('#undo-btn').click();
  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-empty-hint')).toBeVisible();
  await checkDisplaySection('cleared-by-undo', 'none');
  await closeSettingsPanels(page);
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments.length)).toBe(0);
});

test('keeps the quick-import prompt when enabling an empty secondary track', async ({ page }) => {
  await page.goto(server.url);
  await dropFiles(page, [srtSpec('main.srt', mainSrt)]);
  let prompt = '';
  page.once('dialog', async (dialog) => { prompt = dialog.message(); await dialog.accept(); });
  const chooserPromise = page.waitForEvent('filechooser');
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', true);
  const chooser = await chooserPromise;
  expect(prompt).toBe('是否导入第二条字幕？（后续也可以将字幕或工程拖入编辑器加载）');
  await expect(page.locator('#multi-subtitle-toggle')).toBeChecked();
  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-empty-hint')).toBeVisible();
  await closeSettingsPanels(page);
  const trackId = await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().id);
  await chooser.setFiles({ name: 'translation.srt', mimeType: 'text/plain', buffer: Buffer.from(extensionSrt, 'utf8') });
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await expect(page.locator('#multi-subtitle-empty-hint')).toBeHidden();
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().id)).toBe(trackId);
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments.length)).toBe(3);
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', false);
  const dialogs = [];
  page.on('dialog', async (dialog) => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', true);
  expect(dialogs).toEqual([]);
});

test('saves an empty secondary track and supports manual creation, edits, undo and reopen', async ({ page }) => {
  await page.addInitScript(() => {
    window.showSaveFilePicker = async (options) => ({
      name: options.suggestedName,
      async createWritable() { return { async write(blob) { window.__savedEmptyTrackProject = await blob.text(); }, async close() {} }; },
    });
  });
  const project = { segments: [{ id: 'main-1', start: 1000, end: 3000, text: 'Main' }],
    waveform: generateWaveformPayload(7000) };
  const dropProject = async (value) => dropFiles(page, [{ name: 'empty-track.json', type: 'application/json',
    base64: Buffer.from(JSON.stringify(value), 'utf8').toString('base64') }]);
  await page.goto(server.url);
  await dropProject(project);
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', true);
  await expect(page.locator('.waveform-row.multi-subtitle-row').first()).toBeVisible();
  await page.locator('#download-json').click();
  await expect.poll(() => page.evaluate(() => Boolean(window.__savedEmptyTrackProject))).toBe(true);
  const empty = JSON.parse(await page.evaluate(() => window.__savedEmptyTrackProject));
  expect(empty.schema).toBe('moy.asr.project.v2');
  for (const field of ['segments', 'multi_subtitle', 'overlay_track']) expect(empty).not.toHaveProperty(field);
  expect(getExtensionTrack(empty).enabled).toBe(true);
  expect(empty.tracks.filter(track => track.role === 'secondary')).toHaveLength(1);
  expect(getExtensionTrack(empty).segments).toEqual([]);
  await dropProject(empty);
  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-empty-hint')).toBeVisible();
  await closeSettingsPanels(page);
  await page.screenshot({ path: test.info().outputPath('empty-secondary-lane.png') });
  // 旧工程已开启双语但没有轨道，同样补齐可编辑空轨。
  await dropProject({ ...project, multi_subtitle: { enabled: true, tracks: [] } });
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments.length)).toBe(0);
  const row = page.locator('.waveform-row.multi-subtitle-row').first();
  const box = await waitForLayoutBox(row, 'empty secondary lane has no layout');
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height - 2, { button: 'right' });
  await page.locator('#ctxmenu .item').filter({ hasText: '创建副字幕' }).click();
  expect(await page.evaluate(() => MaweCuePanel.getCurrentCuePanelTarget()?.kind)).toBe('extension');
  const editor = page.locator('.waveform-cue-quick-edit textarea');
  await expect(editor).toBeVisible();
  await expect(editor).toBeFocused();
  await editor.fill('手动副字幕');
  await editor.press('ControlOrMeta+Enter');
  await expect(page.locator('.waveform-cue-block[data-track="extension"]')).toHaveCount(1);
  await expect(page.locator('#multi-subtitle-empty-hint')).toBeHidden();
  await page.locator('#undo-btn').click();
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].text)).toBe('');
  await page.locator('#undo-btn').click();
  await expect(page.locator('.waveform-cue-block[data-track="extension"]')).toHaveCount(0);
  await page.locator('#redo-btn').click();
  await page.locator('#redo-btn').click();
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].text)).toBe('手动副字幕');
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', false);
  await expect(page.locator('.waveform-row.multi-subtitle-row')).toHaveCount(0);
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', true);
  expect(await page.evaluate(() => AsrEditorUtils.getTracksByRole(MaweBoot.DATA, 'secondary').length)).toBe(1);
  const previousSave = await page.evaluate(() => window.__savedEmptyTrackProject);
  await page.locator('#download-json').click();
  await expect.poll(() => page.evaluate(() => window.__savedEmptyTrackProject)).not.toBe(previousSave);
  const saved = JSON.parse(await page.evaluate(() => window.__savedEmptyTrackProject));
  expect(saved.schema).toBe('moy.asr.project.v2');
  for (const field of ['segments', 'multi_subtitle', 'overlay_track']) expect(saved).not.toHaveProperty(field);
  expect(getExtensionTrack(saved).segments[0].text).toBe('手动副字幕');
  await dropProject(saved);
  await expect(page.locator('.waveform-cue-block[data-track="extension"]')).toHaveCount(1);
  expect(await page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].text)).toBe('手动副字幕');
});

test('keeps selected waveform outlines visible through hover and dragging in both themes', async ({ page }) => {
  await page.goto(server.url);
  const project = { segments: [{ id: 'main-outline', start: 1000, end: 3000, text: 'main outline' }],
    waveform: generateWaveformPayload(7000), multi_subtitle: { enabled: true,
      tracks: [{ id: 'secondary-outline', segments: [{ id: 'extension-outline', start: 1000, end: 3000, text: 'secondary outline' }] }] } };
  await dropFiles(page, [{ name: 'outline.json', type: 'application/json', base64: Buffer.from(JSON.stringify(project)).toString('base64') }]);
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => { document.documentElement.dataset.theme = value; }, theme);
    for (const track of ['main', 'extension']) {
      const cue = page.locator(`.waveform-cue-block[data-track="${track}"]`).first();
      await cue.click();
      for (const state of ['selected', 'active', 'disabled-dragging']) {
        await cue.evaluate((element, value) => {
          element.classList.add('selected');
          element.classList.toggle('active', value !== 'selected');
          element.classList.toggle('disabled', value === 'disabled-dragging');
          element.classList.toggle('dragging', value === 'disabled-dragging');
        }, state);
        await cue.hover();
        await expect(cue).toHaveCSS('filter', 'none');
        await expect(cue).toHaveCSS('outline-width', '2px');
        await expect(cue).toHaveCSS('opacity', '1');
        const box = await cue.boundingBox();
        const clip = { x: Math.floor(box.x) - 4, y: Math.floor(box.y) - 4,
          width: Math.ceil(box.width) + 8, height: Math.ceil(box.height) + 8 };
        const countOutlinePixels = async (path, brightness = 1) => {
          const png = await page.screenshot({ clip, ...(path ? { path } : {}) });
          return page.evaluate(async ({ base64, brightness }) => {
            const image = new Image(); image.src = `data:image/png;base64,${base64}`; await image.decode();
            const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
            const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0);
            const probe = document.createElement('span'); probe.style.color = 'var(--selection-yellow)';
            document.body.append(probe);
            const expected = getComputedStyle(probe).color.match(/\d+/g).slice(0, 3).map((value) => Math.min(255, Math.round(Number(value) * brightness))); probe.remove();
            const pixels = ctx.getImageData(0, 0, image.width, 4).data;
            let count = 0;
            for (let i = 0; i < pixels.length; i += 4) if (expected.every((value, channel) => Math.abs(value - pixels[i + channel]) <= 2)) count += 1;
            return count;
          }, { base64: png.toString('base64'), brightness });
        };
        const pixels = await countOutlinePixels(state === 'selected' ? test.info().outputPath(`outline-${theme}-${track}.png`) : undefined);
        expect(pixels, `${theme} ${track} ${state}: outline must be painted outside the block`).toBeGreaterThan(20);
        if (theme === 'dark' && track === 'main' && state === 'selected') {
          // 诊断旧滤镜，不仅检查仍然存在的 computed outline 属性。
          await cue.evaluate((element) => { element.style.filter = 'brightness(1.16)'; });
          const legacyPixels = await countOutlinePixels(test.info().outputPath('outline-legacy-filter.png'), 1.16);
          const legacyOriginalColour = await countOutlinePixels();
          expect(legacyOriginalColour).toBe(0);
          console.info(`Outline pixel comparison: legacy adjusted=${legacyPixels}, legacy original colour=${legacyOriginalColour}, fixed=${pixels}`);
          await cue.evaluate((element) => { element.style.removeProperty('filter'); });
        }
      }
    }
  }
});

test('opens project language settings from the split language hint', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'timebase');
  await expect(page.locator('#editor-settings-page-timebase')).toBeVisible();
  await expect(page.locator('#multi-subtitle-extension-language-mode')).toBeVisible();
});

test('raises the last activated window above older floating surfaces', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await toggleGlobalSettings(page);
  const settingsPanel = page.locator('#editor-settings-panel');

  // 再打开工程设置窗口：后激活的窗口应盖在全局设置之上。
  const drag = await dragFloatingPanelAwayFrom(page, '#editor-settings-panel',
    '#editor-settings-drag-handle', '#project-settings-toggle');
  expect(drag.overlaps, JSON.stringify(drag)).toBe(false);
  await page.locator('#project-settings-toggle').click();
  await expect(page.locator('#project-settings-panel')).toBeVisible();
  let layers = await page.evaluate(() => ({
    settings: Number(getComputedStyle(document.getElementById('editor-settings-panel')).zIndex),
    project: Number(getComputedStyle(document.getElementById('project-settings-panel')).zIndex),
  }));
  expect(layers.project).toBeGreaterThan(layers.settings);

  // 点击全局设置窗口内容，窗口应回到最上层，而不是继续被工程设置遮挡。
  await settingsPanel.locator('.editor-settings-window-body').dispatchEvent('pointerdown', {
    bubbles: true,
    button: 0,
  });
  layers = await page.evaluate(() => ({
    settings: Number(getComputedStyle(document.getElementById('editor-settings-panel')).zIndex),
    project: Number(getComputedStyle(document.getElementById('project-settings-panel')).zIndex),
  }));
  expect(layers.settings).toBeGreaterThan(layers.project);
});

test('raises a gear popup without raising its containing editor panel', async ({ page }) => {
  await page.goto(server.url);
  const owner = page.locator('#current-cue-panel');
  const popup = page.locator('#cue-editor-settings-panel');

  await page.locator('#cue-editor-settings-toggle').click();
  await expect(popup).toBeVisible();

  const layers = await page.evaluate(() => {
    const ownerElement = document.getElementById('current-cue-panel');
    const popupElement = document.getElementById('cue-editor-settings-panel');
    return {
      ownerInlineZIndex: ownerElement?.style.zIndex || '',
      popupInlineZIndex: popupElement?.style.zIndex || '',
      popupComputedZIndex: Number(getComputedStyle(popupElement).zIndex),
    };
  });
  expect(await owner.isVisible()).toBe(true);
  expect(layers.ownerInlineZIndex).toBe('');
  expect(layers.popupInlineZIndex).not.toBe('');
  expect(layers.popupComputedZIndex).toBeGreaterThan(420);
});

test('waveform extension cue double-click focuses the extension editor', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    waveform: generateWaveformPayload(3000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [{ id: 'extension-001', start: 0, end: 2000, text: 'extension cue' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'waveform-extension-focus.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const cue = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]').first();
  await expect(cue).toBeVisible();
  await cue.scrollIntoViewIfNeeded();
  await cue.dblclick();
  await expect(page.locator('#cue-panel-target')).toHaveText('副字幕');
  const editor = page.locator('.waveform-cue-quick-edit textarea');
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue('extension cue');
  await editor.fill('edited extension cue');
  await editor.press('ControlOrMeta+Enter');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].text))
    .toBe('edited extension cue');
});

test('light theme keeps the main waveform subtitle white and secondary subtitle lightly gray', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-light-001', start: 0, end: 2000, text: 'main cue' }],
    waveform: generateWaveformPayload(3000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-light-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [{ id: 'extension-light-001', start: 0, end: 2000, text: 'extension cue' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'light-waveform-cues.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const mainCue = page.locator('.waveform-cue-block[data-track="main"]').first();
  const extensionCue = page.locator('.waveform-cue-block[data-track="extension"]').first();
  await expect(mainCue).toBeVisible();
  await expect(extensionCue).toBeVisible();
  await toggleGlobalSettings(page);
  await page.locator('[data-editor-theme="light"]').click();

  const colors = await page.evaluate(() => {
    const read = (selector) => {
      const style = getComputedStyle(document.querySelector(selector));
      return { background: style.backgroundColor, color: style.color };
    };
    return {
      main: read('.waveform-cue-block[data-track="main"]'),
      extension: read('.waveform-cue-block[data-track="extension"]'),
    };
  });
  expect(colors.main.background).toBe('rgba(255, 255, 255, 0.82)');
  // 初始播放位置命中主字幕活动态，使用亮色主题的活动字幕深色令牌。
  expect(colors.main.color).toBe('rgb(29, 29, 32)');
  expect(colors.extension.background).toBe('rgba(238, 240, 244, 0.68)');
  expect(colors.extension.background).not.toBe(colors.main.background);
});

test('light theme keeps mapped subtitle colors visible on main waveform blocks', async ({ page }) => {
  const project = {
    segments: [{
      id: 'main-colored-light-001', start: 0, end: 2000, text: 'colored main cue',
      color: { name: 'red', value: '#e74c3c', start: 0, end: 2000 },
    }],
    waveform: generateWaveformPayload(3000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-colored-light-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [{ id: 'extension-colored-light-001', start: 0, end: 2000, text: 'extension cue' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'light-waveform-colored-cue.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const mainCue = page.locator('.waveform-cue-block[data-track="main"]').first();
  await expect(mainCue).toBeVisible();
  await expect(mainCue).toHaveClass(/has-subtitle-color/);
  await toggleGlobalSettings(page);
  await page.locator('[data-editor-theme="light"]').click();

  const colors = await mainCue.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      defaultBackground: getComputedStyle(document.documentElement)
        .getPropertyValue('--wave-cue-main-bg').trim(),
    };
  });
  expect(colors.background).not.toBe(colors.defaultBackground);
});

test('extension list clicks auto-scroll and double-click places the caret at the pointer', async ({ page }) => {
  const segments = Array.from({ length: 30 }, (_, index) => ({
    id: `main-${index + 1}`,
    start: index * 10000,
    end: index * 10000 + 5000,
    text: `main ${index + 1}`,
    items: [],
  }));
  const extensionSegments = segments.map((segment, index) => ({
    id: `extension-${index + 1}`,
    start: segment.start,
    end: segment.end,
    text: `extension ${index + 1}`,
    items: [],
  }));
  const project = {
    segments,
    waveform: generateWaveformPayload(300000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: extensionSegments,
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'extension-list-edit-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const autoScroll = page.locator('#cue-list-auto-scroll-on-click');
  await toggleGlobalSettings(page);
  await autoScroll.check();
  // 关闭设置面板，避免面板高度压缩列表视口影响后续滚动几何断言。
  await toggleGlobalSettings(page);
  const list = page.locator('#cues-container');
  const target = page.locator('.multi-dual-cue[data-ext-idx="20"] .multi-cue-column.extension');
  const targetRow = page.locator('.multi-dual-cue[data-ext-idx="20"]');
  const mainRow = page.locator('.multi-dual-cue[data-main-idx="20"]');
  await expect(target).toHaveCount(1);
  await list.evaluate((element) => { element.scrollTop = 0; });
  const before = await list.evaluate((element) => element.scrollTop);

  // dispatchEvent 不会先替 Playwright 自动滚动目标，能验证应用自己的点击滚动逻辑。
  await target.dispatchEvent('pointerdown', { bubbles: true, button: 0, clientX: 120, clientY: 120 });
  await target.dispatchEvent('click', { bubbles: true, clientX: 120, clientY: 120 });
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(before);
  await expect.poll(async () => {
    const [listBox, targetBox, mainBox] = await Promise.all([
      list.boundingBox(), targetRow.boundingBox(), mainRow.boundingBox(),
    ]);
    if (!listBox || !targetBox || !mainBox) return false;
    const listCenter = listBox.y + listBox.height / 2;
    const targetDistance = Math.abs(targetBox.y + targetBox.height / 2 - listCenter);
    const mainDistance = Math.abs(mainBox.y + mainBox.height / 2 - listCenter);
    return targetDistance < mainDistance;
  }).toBe(true);
  await expect.poll(async () => {
    const box = await target.boundingBox();
    const viewportHeight = await page.evaluate(() => innerHeight);
    return Boolean(box && box.y >= 0 && box.y + box.height <= viewportHeight);
  }).toBe(true);
  await target.scrollIntoViewIfNeeded();

  const text = target.locator('.text');
  const point = await text.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 5);
    range.setEnd(node, 5);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.dblclick(point.x, point.y);
  await expect(target).toHaveClass(/editing/);
  await expect.poll(() => page.evaluate(() => {
    const element = document.querySelector(
      '.multi-dual-cue[data-ext-idx="20"] .multi-cue-column.extension .text',
    );
    const selection = window.getSelection();
    if (!element || !selection?.rangeCount || !selection.anchorNode) return null;
    if (!element.contains(selection.anchorNode)) return null;
    const range = document.createRange();
    range.selectNodeContents(element);
    range.setEnd(selection.anchorNode, selection.anchorOffset);
    return selection.isCollapsed ? range.toString().length : -1;
  })).toBe(5);
});

test('uses the same text editor box styling in single and dual-column modes', async ({ page }) => {
  await page.goto(server.url);
  await dropFiles(page, [srtSpec('main.srt', mainSrt)]);

  const readEditorStyle = (element) => {
    const style = getComputedStyle(element);
    return {
      display: style.display,
      backgroundColor: style.backgroundColor,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      padding: style.padding,
      whiteSpace: style.whiteSpace,
      boxSizing: style.boxSizing,
      cursor: style.cursor,
    };
  };
  const singleText = page.locator('#cues-container > .cue[data-idx="0"] .text');
  await singleText.dblclick();
  await expect(singleText).toHaveAttribute('contenteditable', 'plaintext-only');
  const singleStyle = await singleText.evaluate(readEditorStyle);
  await page.keyboard.press('Escape');

  await dropFiles(page, [srtSpec('translation.srt', extensionSrt)]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const dualMainText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text');
  await dualMainText.dblclick();
  const dualMainStyle = await dualMainText.evaluate(readEditorStyle);
  await page.keyboard.press('Escape');

  const dualExtensionText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.extension .text');
  await dualExtensionText.dblclick();
  const dualExtensionStyle = await dualExtensionText.evaluate(readEditorStyle);

  expect(dualMainStyle).toEqual(singleStyle);
  expect(dualExtensionStyle).toEqual(singleStyle);
});

test('reserves space for the dirty marker beside main dual-column text', async ({ page }) => {
  const project = {
    segments: [{ id: 'dirty-main-001', start: 0, end: 2000, text: 'main dirty cue' }],
    waveform: generateWaveformPayload(3000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'dirty-extension-1', role: 'extension', name: 'English', language: 'English',
        split_mode: 'word',
        segments: [{ id: 'dirty-extension-001', start: 0, end: 2000, text: 'secondary cue' }],
      }],
      bindings: [{
        id: 'dirty-binding-001',
        track_id: 'dirty-extension-1',
        main_segment_ids: ['dirty-main-001'],
        extension_segment_ids: ['dirty-extension-001'],
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'dirty-marker-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const main = page.locator('.multi-dual-cue .multi-cue-column.main').first();
  await main.locator('.text').click();
  await page.locator('#cue-panel-text').fill('edited main cue');
  await expect(main).toHaveClass(/dirty/);
  const geometry = await main.evaluate((element) => {
    const text = element.querySelector('.text');
    const columnBox = element.getBoundingClientRect();
    const textBox = text?.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      boxSizing: style.boxSizing,
      paddingLeft: style.paddingLeft,
      columnLeft: columnBox.left,
      textLeft: textBox?.left ?? 0,
    };
  });
  expect(geometry.boxSizing).toBe('border-box');
  expect(geometry.paddingLeft).toBe('8px');
  expect(geometry.textLeft).toBeGreaterThanOrEqual(geometry.columnLeft + 3);
});

test('uses the main cue-row layout when displaying only the extension track', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await openMultiSubtitleSettings(page);

  const heightSetting = page.locator('#multi-subtitle-extension-row-height-setting');
  const settingBoxes = await heightSetting.evaluate((element) => {
    const label = element.querySelector(':scope > span');
    const select = element.querySelector('select');
    return {
      labelRight: label?.getBoundingClientRect().right ?? 0,
      selectLeft: select?.getBoundingClientRect().left ?? 0,
      selectWidth: select ? getComputedStyle(select).width : '',
    };
  });
  expect(settingBoxes.selectLeft).toBeGreaterThanOrEqual(settingBoxes.labelRight + 8);
  expect(settingBoxes.selectWidth).toBe('80px');

  await page.locator('#multi-subtitle-display-mode').selectOption('main');
  const mainCue = page.locator('#cues-container > .cue[data-idx="0"]:not(.multi-dual-cue)');
  await expect(mainCue.locator(':scope > .text')).toBeVisible();
  const readCueLayout = (element) => {
    const read = (node) => {
      const style = getComputedStyle(node);
      return {
        display: style.display,
        alignItems: style.alignItems,
        gap: style.gap,
        padding: style.padding,
        margin: style.margin,
        borderLeftWidth: style.borderLeftWidth,
        borderLeftStyle: style.borderLeftStyle,
        borderRadius: style.borderRadius,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
      };
    };
    return {
      children: Array.from(element.children).map((child) => ({
        className: child.className,
        style: read(child),
      })),
      style: read(element),
    };
  };
  const mainLayout = await mainCue.evaluate(readCueLayout);

  await page.locator('#multi-subtitle-display-mode').selectOption('extension');
  const extensionCue = page.locator('#cues-container > .multi-extension-cue').first();
  await expect(extensionCue.locator('.text')).toHaveText('你好，世界。');
  await expect(extensionCue.locator('.index')).toHaveText('1');
  await expect(extensionCue.locator('.time-start')).toHaveText('00:00.050');
  await expect(extensionCue.locator('.charcount')).toBeVisible();
  const extensionLayout = await extensionCue.evaluate(readCueLayout);
  writeFileSync(test.info().outputPath('extension-only-layout.json'), JSON.stringify({ settingBoxes, mainLayout, extensionLayout }, null, 2));
  await closeSettingsPanels(page);
  await page.locator('#cues-container').screenshot({ path: test.info().outputPath('extension-only-layout.png') });
  expect(extensionLayout).toEqual(mainLayout);
});

test('raises both subtitle lanes moderately in basic waveform mode', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 1000, end: 2000, text: '主字幕一', items: [] },
      { id: 'main-002', start: 6000, end: 7000, text: '主字幕二', items: [] },
    ],
    waveform: generateWaveformPayload(10000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1',
        role: 'extension',
        name: 'English',
        language: 'English',
        split_mode: 'word',
        source_name: 'translation.srt',
        segments: [
          { id: 'extension-001', start: 1050, end: 1950, text: 'translation one' },
          { id: 'extension-002', start: 6050, end: 6950, text: 'translation two' },
        ],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'multi-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  await expect(page.locator('.waveform-row.multi-subtitle-row')).not.toHaveCount(0);
  await page.locator('[data-waveform-mode="basic"]').click();

  const laneHeights = await page.locator('.waveform-row.multi-subtitle-row').first().evaluate((row) => ({
    main: parseFloat(getComputedStyle(row.querySelector('[data-track="main"]')).height),
    extension: parseFloat(getComputedStyle(row.querySelector('[data-track="extension"]')).height),
  }));
  expect(laneHeights.main).toBeGreaterThan(35);
  expect(laneHeights.main).toBeLessThan(72);
  expect(laneHeights.extension).toBe(laneHeights.main);
});

test('keeps adjacent corners square on both subtitle lanes across waveform rows', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-cross-row', start: 4000, end: 7000, text: '主字幕跨行', items: [] }],
    waveform: generateWaveformPayload(10000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-cross-row',
        role: 'extension',
        name: 'English',
        language: 'English',
        split_mode: 'word',
        segments: [{ id: 'extension-cross-row', start: 4200, end: 6800, text: '副字幕跨行', items: [] }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'multi-cross-row-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  await expect(page.locator('.waveform-row.multi-subtitle-row')).not.toHaveCount(0);

  await page.evaluate(() => {
    MaweCoreState.waveformEditor.settings.mode = 'multi';
    MaweCoreState.waveformEditor.settings.secondsPerRow = 5;
    MaweCoreState.waveformEditor.multiRange = [-1, -1];
    MaweCoreState.waveformEditor.render();
  });

  const lanes = await page.evaluate(() => ['main', 'extension'].map((track) => {
    const selector = track === 'main'
      ? '[data-track="main"][data-idx="0"]'
      : '[data-track="extension"][data-ext-idx="0"]';
    const readBlock = (rowIndex) => {
      const block = document.querySelector(
        `.waveform-row[data-row-index="${rowIndex}"] .waveform-cue-block${selector}`,
      );
      if (!block) return null;
      const style = getComputedStyle(block);
      return {
        classes: [...block.classList],
        topLeft: style.borderTopLeftRadius,
        topRight: style.borderTopRightRadius,
        bottomLeft: style.borderBottomLeftRadius,
        bottomRight: style.borderBottomRightRadius,
      };
    };
    return { track, first: readBlock(0), second: readBlock(1) };
  }));

  for (const lane of lanes) {
    expect(lane.first).not.toBeNull();
    expect(lane.second).not.toBeNull();
    expect(lane.first.classes).toContain('continues-to-next-row');
    expect(lane.second.classes).toContain('continues-from-previous-row');
    expect(lane.first.topRight).toBe('0px');
    expect(lane.first.bottomRight).toBe('0px');
    expect(lane.second.topLeft).toBe('0px');
    expect(lane.second.bottomLeft).toBe('0px');
    expect(lane.first.topLeft).not.toBe('0px');
    expect(lane.second.topRight).not.toBe('0px');
  }
});

test('keeps main and secondary language types independent and reuses them for counts', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await openSettingsPage(page, 'timebase');

  await expect(page.locator('#multi-subtitle-main-language-mode')).toHaveValue('word');
  await expect(page.locator('#multi-subtitle-extension-language-mode')).toHaveValue('continuous');
  await expect(page.locator('#editor-settings-page-timebase .settings-panel-hint')).toHaveText('英文按词拆，中文按字拆。');

  await closeSettingsPanels(page);
  await openMultiSubtitleSettings(page);
  await page.locator('#multi-subtitle-display-mode').selectOption('main');
  await closeSettingsPanels(page);
  await openSettingsPage(page, 'timebase');
  await expect(page.locator('#cues-container > .cue').first().locator('.charcount')).toHaveText('2');
  await page.locator('#multi-subtitle-main-language-mode').selectOption('continuous');
  await expect(page.locator('#cues-container > .cue').first().locator('.charcount')).toHaveText('10');

  await closeSettingsPanels(page);
  await openMultiSubtitleSettings(page);
  await page.locator('#multi-subtitle-display-mode').selectOption('extension');
  await closeSettingsPanels(page);
  await openSettingsPage(page, 'timebase');
  await expect(page.locator('#cues-container > .cue').first().locator('.charcount')).toHaveText('4');
  await page.locator('#multi-subtitle-extension-language-mode').selectOption('word');
  await expect(page.locator('#cues-container > .cue').first().locator('.charcount')).toHaveText('1');
});

test('switches the active subtitle track with the up and down arrows', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const firstRow = page.locator('.multi-dual-cue').first();
  await firstRow.locator('.multi-cue-column.main .text').click();
  await expect(page.locator('#cue-panel-target')).toHaveText('主字幕');

  await page.keyboard.press('ArrowDown');
  await expect(page.locator('#cue-panel-target')).toHaveText('副字幕');
  await expect(page.locator('#sel-count')).toHaveText('2');

  await page.keyboard.press('ArrowUp');
  await expect(page.locator('#cue-panel-target')).toHaveText('主字幕');
  await expect(firstRow).toHaveClass(/selected/);
});

test('keeps track badges optional and uses striped disabled styling for secondary cues', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-badge-001', start: 1000, end: 2000, text: 'main cue' }],
    waveform: generateWaveformPayload(7000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-badge-1', role: 'extension', name: 'English', language: 'English',
        split_mode: 'word', source_name: 'translation.srt',
        segments: [{ id: 'extension-badge-001', start: 1000, end: 2000, text: 'secondary cue' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'badge-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  const firstRow = page.locator('.multi-dual-cue').first();
  const firstWaveformRow = page.locator('.waveform-row.multi-subtitle-row').first();

  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-show-track-badges')).not.toBeChecked();
  await expect(firstWaveformRow).not.toHaveClass(/show-track-badges/);
  await page.locator('#multi-subtitle-show-track-badges').check();
  await expect(firstWaveformRow).toHaveClass(/show-track-badges/);
  await page.locator('#multi-subtitle-show-track-badges').uncheck();
  await expect(firstWaveformRow).not.toHaveClass(/show-track-badges/);
  await closeSettingsPanels(page);

  const main = page.locator('.multi-cue-column.main:not(.multi-cue-empty)').first();
  await main.click({ modifiers: ['Alt'] });
  await expect(main).toHaveClass(/disabled/);
  await expect(main).toHaveCSS('background-image', 'none');

  await firstRow.locator('.multi-cue-column.extension').click({ modifiers: ['Alt'] });
  await expect(firstRow.locator('.multi-cue-column.extension')).toHaveClass(/disabled/);
  await expect(firstRow.locator('.multi-cue-column.extension')).toHaveCSS(
    'background-image',
    /repeating-linear-gradient/,
  );
});

test('disabling a main cue disables its bound extension cue, while extension disabling stays independent', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-disable-001', start: 1000, end: 3000, text: 'main cue' }],
    waveform: generateWaveformPayload(7000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-disable-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [{ id: 'extension-disable-001', start: 1000, end: 3000, text: 'extension cue' }],
      }],
      bindings: [{
        id: 'binding-disable-001',
        track_id: 'extension-disable-1',
        main_segment_ids: ['main-disable-001'],
        extension_segment_ids: ['extension-disable-001'],
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'disable-bound-pair.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  const firstRow = page.locator('.multi-dual-cue').first();
  const main = firstRow.locator('.multi-cue-column.main');
  const extension = firstRow.locator('.multi-cue-column.extension');

  await main.click({ modifiers: ['Alt'] });
  await expect(main).toHaveClass(/disabled/);
  await expect(extension).toHaveClass(/disabled/);
  const disabledBackground = await page.locator('.waveform-cue-block[data-track="extension"]').first()
    .evaluate((element) => getComputedStyle(element).backgroundImage);
  expect(disabledBackground).toMatch(/repeating-linear-gradient/);

  await extension.click({ modifiers: ['Alt'] });
  await expect(main).toHaveClass(/disabled/);
  await expect(extension).not.toHaveClass(/disabled/);
});

test('Ctrl-clicking an extension waveform cue keeps the extension as the active editor target', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 2000, text: 'main one' },
      { id: 'main-002', start: 3000, end: 5000, text: 'main two' },
    ],
    waveform: generateWaveformPayload(6000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [
          { id: 'extension-001', start: 0, end: 2000, text: 'extension one' },
          { id: 'extension-002', start: 3000, end: 5000, text: 'extension two' },
        ],
      }],
      bindings: [
        { id: 'binding-001', track_id: 'extension-1', main_segment_ids: ['main-001'], extension_segment_ids: ['extension-001'] },
        { id: 'binding-002', track_id: 'extension-1', main_segment_ids: ['main-002'], extension_segment_ids: ['extension-002'] },
      ],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'ctrl-extension.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  const main = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first();
  const extension = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="1"]').first();
  await expect(main).toBeVisible();
  await expect(extension).toBeVisible();
  await main.click();
  await extension.click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('#cue-panel-target')).toHaveText('副字幕');
  expect(await page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[1].id))
    .toBe('extension-002');
});

test('undoing an auto-synced binding restores the extension timing as well as the binding', async ({ page }) => {
  await prepareAlignmentPage(page);
  const project = {
    segments: [{ id: 'main-bind-001', start: 1000, end: 3000, text: 'main cue' }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-bind-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [{ id: 'extension-bind-001', start: 1200, end: 2200, text: 'extension cue' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'binding-auto-sync-undo.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  const main = page.locator('.multi-cue-column.main').first();
  const extension = page.locator('.multi-cue-column.extension[data-ext-idx="0"]').first();
  await main.click();
  await expect(page.locator('#sel-count')).toHaveText('1');
  await extension.click({ button: 'right' });
  await expect(page.locator('#ctxmenu')).toHaveClass(/show/);
  await page.locator('#ctxmenu .item').filter({ hasText: '与选中的主字幕绑定' }).click();
  const waveformExtension = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  expect(await page.evaluate(() => ({
    range: [AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].end],
    bindings: MaweBoot.DATA.bindings.length,
  }))).toEqual({ range: [1000, 3000], bindings: 1 });
  await expect(waveformExtension).toHaveAttribute('data-start', '1000');
  await expect(waveformExtension).toHaveAttribute('data-end', '3000');

  await page.keyboard.press('ControlOrMeta+z');
  expect(await page.evaluate(() => ({
    range: [AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].end],
    bindings: MaweBoot.DATA.bindings.length,
  }))).toEqual({ range: [1200, 2200], bindings: 0 });
  await expect(waveformExtension).toHaveAttribute('data-start', '1200');
  await expect(waveformExtension).toHaveAttribute('data-end', '2200');
});

test('uses the secondary language split mode and caret position for list B splitting', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await openMultiSubtitleSettings(page);
  await closeSettingsPanels(page);
  await openSettingsPage(page, 'timebase');
  await page.locator('#multi-subtitle-extension-language-mode').selectOption('continuous');
  await closeSettingsPanels(page);

  const extensionText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.extension .text');
  await extensionText.click();
  const splitPoint = await extensionText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 3);
    range.setEnd(node, 3);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(splitPoint.x, splitPoint.y);
  await page.keyboard.press('b');

  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-title')).toHaveText('选择副字幕拆分点');
  await expect(page.locator('#multi-subtitle-split-main-lane')).toBeHidden();
  await expect(page.locator('#multi-subtitle-split-text .multi-subtitle-split-gap.active'))
    .toHaveAttribute('data-offset', '3');
  await page.keyboard.press('Escape');
});

test('marquee selection includes secondary waveform cues', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-marquee-001', start: 1000, end: 2000, text: 'main cue' }],
    waveform: generateWaveformPayload(7000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-marquee-1', role: 'extension', name: 'English', language: 'English',
        split_mode: 'word', source_name: 'translation.srt',
        segments: [{ id: 'extension-marquee-001', start: 4000, end: 5000, text: 'secondary cue' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'marquee-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  const extensionBox = await waitForLayoutBox(extensionBlock, '副字幕波形块没有布局');
  const row = extensionBlock.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const rowBox = await waitForLayoutBox(row, '多重字幕波形行没有布局');
  await page.keyboard.down('Shift');
  await page.mouse.move(Math.max(rowBox.x + 4, extensionBox.x - 32), extensionBox.y + extensionBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(extensionBox.x + extensionBox.width / 2, extensionBox.y + extensionBox.height / 2);
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await expect(extensionBlock).toHaveClass(/selected/);
});

test('shows and edits the last clicked main or extension cue in the current subtitle editor', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const panelText = page.locator('#cue-panel-text');
  const panelTarget = page.locator('#cue-panel-target');
  const firstRow = page.locator('.multi-dual-cue').first();
  const mainText = firstRow.locator('.multi-cue-column.main .text');
  const extensionText = firstRow.locator('.multi-cue-column.extension .text');

  await mainText.click();
  await expect(panelTarget).toHaveText('主字幕');
  await expect(panelText).toHaveValue('Hello world.');

  await extensionText.click();
  await expect(panelTarget).toHaveText('副字幕');
  await expect(panelText).toHaveValue('你好，世界。');
  await panelText.fill('你好，世界！');
  await expect(extensionText).toHaveText('你好，世界！');

  await mainText.click();
  await expect(panelTarget).toHaveText('主字幕');
  await expect(panelText).toHaveValue('Hello world.');

  await page.locator('.multi-dual-cue').nth(1).locator('.multi-cue-column.extension .text').click();
  await expect(panelTarget).toHaveText('副字幕');
  await expect(panelText).toHaveValue('第二句。');
});

test('extension cue editor saves at either edge but opens the split dialog inside the cue', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();
  const extension = page.locator('.multi-dual-cue .multi-cue-column.extension .text').first();
  await extension.dblclick();
  await expect(extension).toHaveAttribute('contenteditable', 'plaintext-only');
  await extension.fill('甲乙丙丁');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await expect(extension).not.toHaveAttribute('contenteditable');
  await expect(extension).toHaveText('甲乙丙丁');

  const panel = page.locator('#cue-panel-text');
  const dialog = page.locator('#multi-subtitle-split-modal');
  await panel.focus();
  await panel.evaluate(element => element.setSelectionRange(0, 0));
  await panel.press('Enter');
  await expect(panel).not.toBeFocused();
  await expect(dialog).not.toBeVisible();

  await panel.focus();
  await panel.evaluate(element => element.setSelectionRange(2, 2));
  await panel.press('Enter');
  await expect(dialog).toBeVisible();
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect.poll(() => page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack().segments
    .slice(0, 2).map(cue => cue.text))).toEqual(['甲乙', '丙丁']);
});

test('applies text processing to selected extension subtitles', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-text-process-001', start: 0, end: 2000, text: 'main cue' }],
    waveform: generateWaveformPayload(3000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-text-process-1', role: 'extension', name: 'English', language: 'English',
        split_mode: 'word',
        segments: [{ id: 'extension-text-process-001', start: 0, end: 2000, text: 'extension cue' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'text-process-extension-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const row = page.locator('.multi-dual-cue').first();
  await row.locator('.multi-cue-column.extension .text').click();
  await page.locator('#text-process-btn').click();
  await removeTextProcessPrefill(page);
  await expect(page.locator('#text-process-selected-only')).toBeChecked();
  const step = await addTextProcessStep(page, 'wrap');
  await step.getByRole('button', { name: '自定义' }).click();
  await page.locator('#text-preset-rules').getByRole('textbox', { name: '左侧添加' }).fill('X ');
  await expect(page.locator('#text-process-preview')).toContainText('副字幕第 1 条');
  await page.locator('#text-process-confirm').click();

  const mainRow = page.locator('.multi-dual-cue').filter({
    has: page.locator('.multi-cue-column.main .text'),
  });
  await expect(mainRow.locator('.multi-cue-column.main .text')).toHaveText('main cue');
  await expect(row.locator('.multi-cue-column.extension .text')).toHaveText('X extension cue');
});

test('selects bound subtitle pairs without changing the current editor target', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await openMultiSubtitleSettings(page);

  const pairToggle = page.locator('#multi-subtitle-select-bound-pair');
  await expect(pairToggle).toBeChecked();
  await closeSettingsPanels(page);
  const panelTarget = page.locator('#cue-panel-target');
  const quickEditText = page.locator('.waveform-cue-quick-edit textarea');
  const firstRow = page.locator('.multi-dual-cue').first();
  const mainText = firstRow.locator('.multi-cue-column.main .text');
  const extensionText = firstRow.locator('.multi-cue-column.extension .text');

  await extensionText.click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  await expect(panelTarget).toHaveText('副字幕');
  await page.locator('#media-controls').hover();
  await page.keyboard.press('Enter');
  await expect(panelTarget).toHaveText('副字幕');
  await expect(quickEditText).toBeFocused();
  await expect(quickEditText).toHaveValue('你好，世界。');
  await page.keyboard.press('Escape');
  await mainText.click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  await expect(panelTarget).toHaveText('主字幕');
  await page.locator('#media-controls').hover();
  await page.keyboard.press('Enter');
  await expect(panelTarget).toHaveText('主字幕');
  await expect(quickEditText).toBeFocused();
  await expect(quickEditText).toHaveValue('Hello world.');
  await page.keyboard.press('Escape');

  await mainText.click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  await expect(panelTarget).toHaveText('主字幕');

  await extensionText.click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  await expect(panelTarget).toHaveText('副字幕');

  await openMultiSubtitleSettings(page);
  await pairToggle.uncheck();
  await closeSettingsPanels(page);
  await page.keyboard.press('Escape');
  await extensionText.click();
  await expect(page.locator('#sel-count')).toHaveText('1');
  await expect(panelTarget).toHaveText('副字幕');

  await openMultiSubtitleSettings(page);
  await pairToggle.check();
  await closeSettingsPanels(page);
  await page.keyboard.press('Escape');
  await extensionText.click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  await expect(panelTarget).toHaveText('副字幕');
});

const rangeCues = [
  ['1', 1000], ['2', 5000], ['3', 12000], ['4', 13000],
].map(([id, start]) => ({ id, start, end: start + 1000 }));

async function openBoundRangeProject(page, settings = {}, markHits = false) {
  const segments = (prefix) => rangeCues.map(({ id, start, end }) => ({
    id: prefix + id, start, end,
    text: markHits && prefix === 'M' && ['1', '3'].includes(id) ? 'hit ' + prefix + id : prefix + id,
  }));
  const project = {
    schema: 'moy.asr.project.v2',
    tracks: [
      { id: 'main', role: 'main', name: 'Main', enabled: true, segments: segments('M') },
      { id: 'secondary', role: 'secondary', name: 'Secondary', enabled: true, segments: [
        ...segments('S'), { id: 'S0', start: 3000, end: 3500, text: 'S0' },
      ].sort((a, b) => a.start - b.start) },
      { id: 'overlay', role: 'overlay', name: 'Overlay', enabled: true,
        segments: [{ id: 'O1', start: 3000, end: 3500, text: 'O1' }] },
    ],
    bilingual: { active_track_id: 'secondary', display_mode: 'both' },
    bindings: rangeCues.map(({ id }) => ({
      id: 'B' + id,
      source: { track_id: 'main', segment_id: 'M' + id },
      target: { track_id: 'secondary', segment_id: 'S' + id },
      start_offset_ms: 0, end_offset_ms: 0,
    })),
    subtitle_groups: { next_id: 1, color: [], sticker: [] },
    waveform: generateWaveformPayload(20000),
  };
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate((options) => MaweSettings.updateEditorSettings(options), {
    clickBehavior: 'select-only', ...settings,
  });
  await dropFiles(page, [{
    ...srtSpec('bound-range.mosp', JSON.stringify(project)), type: 'application/json',
  }]);
  await expect(page.locator('.waveform-cue-block[data-ext-idx="0"]').first()).toBeVisible();
  await page.locator('[data-waveform-mode="multi"]').click();
}

test('secondary Shift range accumulates binding pairs across waveform rows and deletes the selected cues', async ({ page }) => {
  await openBoundRangeProject(page);
  const cue = (index) => page.locator(`.waveform-cue-block[data-ext-idx="${index}"]`).first();
  const rowStart = (index) => cue(index).evaluate((element) => element.closest('.waveform-row').dataset.startMs);
  await expect(cue(0)).toBeVisible();
  expect(await rowStart(2)).not.toEqual(await rowStart(3));
  const selectedIds = () => page.evaluate(() => (
    MaweState.selection.getSelectedCueRefs().map(({ segment_id }) => segment_id).sort()
  ));
  await cue(0).click();
  expect(await selectedIds()).toEqual(['M1', 'S1']);
  await cue(2).click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M1', 'M2', 'S0', 'S1', 'S2']);
  await cue(3).click({ modifiers: ['Shift'] });
  const finalSelection = await selectedIds();
  console.log('Cross-row selection:', finalSelection);
  expect.soft(finalSelection).toEqual(['M1', 'M2', 'M3', 'S0', 'S1', 'S2', 'S3']);
  await expect.soft(page.locator('#sel-count')).toHaveText('7');
  await expect.soft(cue(0)).toHaveClass(/\bselected\b/);
  await page.keyboard.press('Delete');
  const remaining = await page.evaluate(() => MaweBoot.DATA.tracks.flatMap(
    (track) => track.segments.map(({ id }) => id),
  ));
  console.log('After waveform Delete:', remaining);
  expect(remaining).toEqual(['M4', 'S4', 'O1']);
});

test('cross-track Shift from secondary to main selects both lanes across waveform rows', async ({ page }) => {
  await openBoundRangeProject(page);
  const source = page.locator('.waveform-cue-block[data-ext-idx="0"]').first();
  const target = page.locator('.waveform-cue-block[data-track="main"][data-idx="2"]').first();
  const rowStart = (cue) => cue.evaluate((element) => element.closest('.waveform-row').dataset.startMs);
  expect(await rowStart(source)).not.toEqual(await rowStart(target));
  await source.click();
  await target.click({ modifiers: ['Shift'] });
  const selection = await page.evaluate(() => MaweState.selection.getSelectedCueRefs().map((ref) => ref.segment_id).sort());
  console.log('Cross-track selection:', selection);
  expect.soft(selection).toEqual(['M1', 'M2', 'M3', 'S0', 'S1', 'S2', 'S3']);
  await expect.soft(page.locator('#sel-count')).toHaveText('7');
  await page.keyboard.press('Delete');
  const remaining = await page.evaluate(() => MaweBoot.DATA.tracks.flatMap((track) => track.segments.map(({ id }) => id)));
  console.log('After cross-track Delete:', remaining);
  expect(remaining).toEqual(['M4', 'S4', 'O1']);
});

for (const [from, to] of [['S1', 'hit M3'], ['hit M3', 'S1'], ['S1', 'S3']]) {
  test(`filtered bilingual Shift from ${from} to ${to} protects hidden rows on Delete`, async ({ page }) => {
    await openBoundRangeProject(page, {}, true);
    await page.evaluate(() => {
      MaweDom.searchEl.value = 'hit';
      MaweSearch.applySearch('hit');
    });
    const cue = (id) => page.locator('#cues-container').getByText(id, { exact: true }).first();
    await expect(cue('S2')).toBeHidden();
    await cue(from).click();
    await cue(to).click({ modifiers: ['Shift'] });
    const ids = await page.evaluate(() => MaweState.selection.getSelectedCueRefs().map(ref => ref.segment_id).sort());
    expect.soft(ids).toEqual(['M1', 'M3', 'S1', 'S3']);
    await page.keyboard.press('Delete');
    expect(await page.evaluate(() => MaweBoot.DATA.tracks.flatMap(
      track => track.segments.map(({ id }) => id),
    ))).toEqual(['M2', 'M4', 'S0', 'S2', 'S4', 'O1']);
  });
}

test('cross-track Shift in the list borrows the main binding and falls back safely', async ({ page }) => {
  await openBoundRangeProject(page);
  const cue = (id) => page.locator('#cues-container').getByText(id, { exact: true }).first();
  const selectedIds = () => page.evaluate(() => MaweState.selection.getSelectedCueRefs().map((ref) => ref.segment_id).sort());
  await cue('M3').click();
  await cue('S1').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M1', 'M2', 'M3', 'S0', 'S1', 'S2', 'S3']);
  expect(await page.evaluate(() => MaweState.selection.getCurrentCueRef()?.segment_id)).toBe('S1');
  await cue('S0').click();
  await cue('M2').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M2', 'S0', 'S2']);
  await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false }));
  await cue('M4').click();
  await cue('S1').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M4', 'S1']);
});

test('cross-track list Shift respects filtered main rows', async ({ page }) => {
  await openBoundRangeProject(page);
  const cue = id => page.locator('#cues-container').getByText(id, { exact: true }).first();
  await cue('S0').click();
  await page.evaluate(() => {
    MaweDom.searchEl.value = 'M3';
    MaweSearch.applySearch('M3');
  });
  await expect(cue('M3')).toBeVisible();
  await expect(cue('M2')).toBeHidden();
  await cue('M3').click({ modifiers: ['Shift'] });
  expect(await page.evaluate(() => MaweState.selection.getSelectedCueRefs()
    .map(({ segment_id }) => segment_id).sort())).toEqual(['M3', 'S0', 'S3']);
});

test('filtered secondary Shift deletes only visible additions and undo restores exact IDs', async ({ page }) => {
  await openBoundRangeProject(page, { selectBoundSubtitlePair: true });
  await page.evaluate(() => {
    const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
    for (const segment of track.segments) {
      if (segment.id === 'S1' || segment.id === 'S3') segment.text = `keep ${segment.id}`;
    }
    MaweCuePanel.renderAll({ waveform: 'none' });
  });
  const secondary = index => page.locator(`.multi-dual-cue[data-ext-idx="${index}"] .multi-cue-column.extension .text`).first();
  const selected = () => page.evaluate(() => MaweState.selection.getSelectedCueRefs().map(ref => ref.segment_id).sort());
  const remaining = () => page.evaluate(() => MaweBoot.DATA.tracks.flatMap(track => track.segments.map(segment => segment.id)).sort());
  const before = await remaining();
  await secondary(0).click();
  await secondary(1).click({ modifiers: ['ControlOrMeta'] }); // S0 is an explicit unbound selection.
  await page.evaluate(() => { MaweDom.searchEl.value = 'keep'; MaweSearch.applySearch('keep'); });
  await expect(secondary(0)).toBeVisible();
  await expect(secondary(2)).toBeHidden();
  await secondary(3).click({ modifiers: ['Shift'] });
  expect(await selected()).toEqual(['M1', 'M3', 'S0', 'S1', 'S3']);
  expect(await page.evaluate(() => MaweState.selection.getCurrentCueRef()?.segment_id)).toBe('S3');
  await secondary(0).click({ modifiers: ['Shift'] });
  expect(await page.evaluate(() => MaweState.selection.getCurrentCueRef()?.segment_id)).toBe('S1');
  await secondary(3).click({ modifiers: ['Shift'] });
  expect(await selected()).toEqual(['M1', 'M3', 'S0', 'S1', 'S3']);
  await page.keyboard.press('Delete');
  expect(await remaining()).toEqual(['M2', 'M4', 'O1', 'S2', 'S4']);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await remaining()).toEqual(before);

  // Waveform ranges are not filtered by the list search.
  const wave = index => page.locator(`.waveform-cue-block[data-track="extension"][data-ext-idx="${index}"]`).first();
  await wave(0).click();
  await wave(3).click({ modifiers: ['Shift'] });
  expect(await selected()).toEqual(['M1', 'M2', 'M3', 'S0', 'S1', 'S2', 'S3']);
});
async function openOffsetRangeProject(page, { includeSingleGap = false } = {}) {
  const clip = (id, start, end, disabled = false) => ({ id, text: id, start, end, disabled });
  const main = [
    clip('leftTouch', 500, 1000), clip('M1', 1000, 1700), clip('M2', 5000, 5500),
    clip('MOffset', 6000, 6500), clip('mainGap', 7600, 8000),
    clip('M3', 9000, 9700), clip('M4', 16000, 17000),
  ];
  const secondary = [
    clip('leftOverlap', 600, 1100), clip('S1', 1200, 1800), clip('hiddenCue', 2200, 2500, true),
    ...(includeSingleGap ? [clip('singleGap', 2650, 3100)] : []),
    clip('S2', 5100, 5710), clip('rightTouch', 5710, 6000), clip('inGap', 7000, 7500),
    clip('outsideWindow', 9700, 9950), clip('S3', 10000, 10800),
    clip('SOffset', 14500, 15000), clip('S4', 16000, 17000),
  ];
  const project = {
    schema: 'moy.asr.project.v2',
    tracks: [
      { id: 'main', role: 'main', name: 'Main', enabled: true, segments: main },
      { id: 'secondary', role: 'secondary', name: 'Secondary', enabled: true, segments: secondary },
      { id: 'overlay', role: 'overlay', name: 'Overlay', enabled: true,
        segments: [clip('O1', 3000, 3500)] },
    ],
    bilingual: { active_track_id: 'secondary', display_mode: 'both' },
    bindings: ['1', '2', '3', '4', 'Offset'].map((suffix) => {
      const source = main.find(({ id }) => id === 'M' + suffix);
      const target = secondary.find(({ id }) => id === 'S' + suffix);
      return {
        id: 'B' + suffix,
        source: { track_id: 'main', segment_id: source.id },
        target: { track_id: 'secondary', segment_id: target.id },
        start_offset_ms: target.start - source.start,
        end_offset_ms: target.end - source.end,
      };
    }),
    subtitle_groups: { next_id: 1, color: [], sticker: [] },
    waveform: generateWaveformPayload(20000),
  };
  await disableOnboarding(page);
  await page.goto(server.url);
  await page.evaluate(() => MaweSettings.updateEditorSettings({
    clickBehavior: 'select-only', selectBoundSubtitlePair: true,
  }));
  await dropFiles(page, [{
    ...srtSpec('offset-range.mosp', JSON.stringify(project)), type: 'application/json',
  }]);
  const cue = (id) => page.locator('#cues-container').getByText(id, { exact: true }).first();
  await expect(cue('M1')).toBeVisible();
  await page.locator('#cue-list-settings-toggle').click();
  await page.locator('#hide-disabled-toggle').check();
  await page.locator('#cue-list-settings-toggle').click();
  await expect(cue('hiddenCue')).toBeHidden();
  const selectedIds = () => page.evaluate(() => (
    MaweState.selection.getSelectedCueRefs().map(({ segment_id }) => segment_id).sort()
  ));
  const remainingIds = () => page.evaluate(() => (
    MaweBoot.DATA.tracks.flatMap((track) => track.segments.map(({ id }) => id)).sort()
  ));
  return { cue, selectedIds, remainingIds };
}

for (const surface of ['list', 'waveform']) {
  test(`cross-track Shift from an unbound anchor in the ${surface} selects the time window`, async ({ page }) => {
    const { cue, selectedIds, remainingIds } = await openOffsetRangeProject(page, { includeSingleGap: true });
    if (surface === 'waveform') await page.locator('[data-waveform-mode="multi"]').click();
    const main = (id, index) => surface === 'list' ? cue(id)
      : page.locator(`.waveform-cue-block[data-track="main"][data-idx="${index}"]`).first();
    const secondary = (id, index) => surface === 'list' ? cue(id)
      : page.locator(`.waveform-cue-block[data-ext-idx="${index}"]`).first();

    await main('leftTouch', 0).click();
    expect(await selectedIds()).toEqual(['leftTouch']);
    await secondary('S2', 4).click({ modifiers: ['Shift'] });
    const forward = ['M1', 'M2', 'S1', 'S2', 'leftOverlap', 'leftTouch', 'singleGap'];
    expect.soft(await selectedIds()).toEqual(forward);
    await expect.soft(page.locator('#sel-count')).toHaveText('7', { timeout: 1200 });
    const before = await remainingIds();
    await page.keyboard.press('Delete');
    expect.soft(await remainingIds()).toEqual(before.filter((id) => !forward.includes(id)));
    await page.keyboard.press('ControlOrMeta+z');
    expect(await remainingIds()).toEqual(before);
    await page.keyboard.press('Escape');

    await secondary('singleGap', 3).click();
    expect(await selectedIds()).toEqual(['singleGap']);
    await main('M3', 5).click({ modifiers: ['Shift'] });
    expect(await selectedIds()).toEqual([
      'M2', 'M3', 'MOffset', 'S2', 'S3', 'inGap', 'mainGap', 'rightTouch', 'singleGap',
    ]);

    await page.keyboard.press('Escape');
    await secondary('singleGap', 3).click();
    await secondary('S4', 10).click({ modifiers: ['ControlOrMeta'] });
    await secondary('singleGap', 3).click({ modifiers: ['ControlOrMeta'] });
    expect(await selectedIds()).toEqual(['M4', 'S4']);
    await main('M2', 2).click({ modifiers: ['Shift'] });
    expect(await selectedIds()).toEqual(['M2', 'M4', 'S4']);

    await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false }));
    await main('leftTouch', 0).click();
    await secondary('S2', 4).click({ modifiers: ['Shift'] });
    expect(await selectedIds()).toEqual(['S2', 'leftTouch']);
  });
}

test('repeated cross-track Shift uses the latest endpoint in both directions', async ({ page }) => {
  const { cue, selectedIds } = await openOffsetRangeProject(page);
  await cue('M1').click();
  await cue('S2').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M1', 'M2', 'S1', 'S2', 'leftOverlap']);
  await cue('M3').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual([
    'M1', 'M2', 'M3', 'MOffset', 'S1', 'S2', 'S3', 'inGap', 'leftOverlap', 'mainGap', 'rightTouch',
  ]);

  await cue('S1').click();
  await cue('M2').click({ modifiers: ['Shift'] });
  await cue('S3').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual([
    'M1', 'M2', 'M3', 'MOffset', 'S1', 'S2', 'S3', 'inGap', 'leftOverlap', 'mainGap',
    'outsideWindow', 'rightTouch',
  ]);
});

test('cross-track Shift pairs an offset secondary endpoint and respects explicit unbinding', async ({ page }) => {
  const { cue, selectedIds } = await openOffsetRangeProject(page);
  await cue('M4').click();
  await cue('S3').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M3', 'M4', 'S3', 'S4', 'SOffset']);

  await cue('S3').click();
  await page.keyboard.press('Shift+G');
  await expect.poll(() => page.evaluate(() => MaweBoot.DATA.bindings.some(({ id }) => id === 'B3'))).toBe(false);
  await cue('M4').click();
  await cue('S3').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M4', 'S3', 'S4', 'SOffset']);
});

test('waveform Shift starts from the clicked bound partner in either direction', async ({ page }) => {
  const { remainingIds } = await openOffsetRangeProject(page);
  await page.locator('[data-waveform-mode="multi"]').click();
  const main = (index) => page.locator(`.waveform-cue-block[data-track="main"][data-idx="${index}"]`).first();
  const secondary = (index) => page.locator(`.waveform-cue-block[data-ext-idx="${index}"]`).first();
  const row = (cue) => cue.evaluate((element) => element.closest('.waveform-row').dataset.startMs);
  const current = () => page.evaluate(() => MaweState.selection.getCurrentCueRef());
  const selected = () => page.evaluate(() => MaweState.selection.getSelectedCueRefs()
    .sort((a, b) => a.track_id.localeCompare(b.track_id) || a.segment_id.localeCompare(b.segment_id)));
  const refs = (mainIds, secondaryIds) => [['main', mainIds], ['secondary', secondaryIds]]
    .flatMap(([track_id, ids]) => [...ids].sort((a, b) => a.localeCompare(b))
      .map((segment_id) => ({ track_id, segment_id })));

  await main(1).click();
  await secondary(1).click();
  expect(await current()).toEqual({ track_id: 'secondary', segment_id: 'S1' });
  expect(await selected()).toEqual(refs(['M1'], ['S1']));
  expect(await row(secondary(1))).toEqual(await row(main(5)));
  await main(5).click({ modifiers: ['Shift'] });
  const forward = refs(
    ['M1', 'M2', 'M3', 'MOffset', 'mainGap'],
    ['S1', 'S2', 'S3', 'inGap', 'leftOverlap', 'rightTouch'],
  );
  expect.soft(await selected()).toEqual(forward);
  const before = await remainingIds();
  await page.keyboard.press('Delete');
  expect.soft(await remainingIds()).toEqual(before.filter((id) => !forward.some((ref) => ref.segment_id === id)));
  await page.keyboard.press('ControlOrMeta+z');
  expect(await remainingIds()).toEqual(before);
  await page.keyboard.press('Escape');

  await page.locator('#waveform-settings-toggle').click();
  await page.locator('#waveform-seconds-per-row').selectOption('5');
  await page.locator('#waveform-settings-toggle').click();
  await secondary(9).click();
  await main(6).click();
  expect(await current()).toEqual({ track_id: 'main', segment_id: 'M4' });
  expect(await selected()).toEqual(refs(['M4'], ['S4']));
  expect(await row(main(6))).not.toEqual(await row(secondary(7)));
  await secondary(7).click({ modifiers: ['Shift'] });
  expect(await selected()).toEqual(refs(['M3', 'M4'], ['S3', 'S4', 'SOffset']));
});

test('waveform same-track Shift uses the reactivated cue in a disjoint selection', async ({ page }) => {
  const { selectedIds } = await openOffsetRangeProject(page);
  await page.locator('[data-waveform-mode="multi"]').click();
  const main = page.locator('.waveform-cue-block[data-track="main"][data-idx="5"]').first();
  const secondary = (index) => page.locator(`.waveform-cue-block[data-ext-idx="${index}"]`).first();
  await main.click();
  await secondary(1).click({ modifiers: ['ControlOrMeta'] });
  await secondary(7).click();
  expect(await selectedIds()).toEqual(['M1', 'M3', 'S1', 'S3']);
  await secondary(9).click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M1', 'M3', 'M4', 'MOffset', 'S1', 'S3', 'S4', 'SOffset']);
});

test('large secondary Shift range preserves a disjoint pair across list and waveform, then undoes exact deletion', async ({ page }) => {
  const { cue, selectedIds, remainingIds } = await openOffsetRangeProject(page, { includeSingleGap: true });
  await page.locator('[data-waveform-mode="multi"]').click();
  await cue('S4').click();
  await cue('S1').click({ modifiers: ['ControlOrMeta'] });
  await page.locator('.waveform-cue-block[data-ext-idx="9"]').first().click({ modifiers: ['Shift'] });
  // Nine secondary indices span S1…SOffset (one hidden); the disjoint S4/M4 must survive.
  const expected = [
    'M1', 'M2', 'M3', 'M4', 'MOffset', 'S1', 'S2', 'S3', 'S4', 'SOffset',
    'inGap', 'outsideWindow', 'rightTouch', 'singleGap',
  ].sort();
  expect(await selectedIds()).toEqual(expected);
  expect(await page.evaluate(() => MaweState.selection.getCurrentCueRef()?.segment_id)).toBe('SOffset');
  const before = await remainingIds();
  await page.keyboard.press('Delete');
  expect(await remainingIds()).toEqual(before.filter((id) => !expected.includes(id)));
  await page.keyboard.press('ControlOrMeta+z');
  expect(await remainingIds()).toEqual(before);
});

for (const entry of ['keyboard', 'main context menu']) {
  test(`cross-track Shift endpoint pairing and exact Delete via ${entry}`, async ({ page }) => {
    const { cue, selectedIds, remainingIds } = await openOffsetRangeProject(page);
    await cue('S1').click();
    await cue('M3').click({ modifiers: ['Shift'] });
    expect.soft(await selectedIds()).toEqual([
      'M1', 'M2', 'M3', 'MOffset', 'S1', 'S2', 'S3', 'inGap', 'leftOverlap', 'mainGap', 'rightTouch',
    ]);
    await expect(page.locator('#sel-count')).toHaveText('11');
    if (entry === 'keyboard') {
      await page.keyboard.press('Delete');
    } else {
      await cue('M3').click({ button: 'right' });
      const del = page.locator('#ctxmenu .item').filter({ has: page.getByText('Delete', { exact: true }) });
      await expect.soft(del.locator('span')).toHaveText('删除 11 条字幕');
      await del.click();
    }
    expect(await remainingIds()).toEqual(['M4', 'O1', 'S4', 'SOffset', 'hiddenCue', 'leftTouch', 'outsideWindow']);
  });
}

for (const surface of ['list', 'waveform']) {
  test(`first Shift click in the ${surface} behaves like a first selection`, async ({ page }) => {
    const { cue, selectedIds } = await openOffsetRangeProject(page);
    if (surface === 'waveform') await page.locator('[data-waveform-mode="multi"]').click();
    const main = (index) => surface === 'list' ? cue(`M${index}`)
      : page.locator(`.waveform-cue-block[data-track="main"][data-idx="${index}"]`).first();
    expect(await selectedIds()).toEqual([]);
    await main(1).click({ modifiers: ['Shift'] });
    expect(await selectedIds()).toEqual(['M1', 'S1']);
    await page.keyboard.press('Escape');
    await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false }));
    expect(await selectedIds()).toEqual([]);
    await main(2).click({ modifiers: ['Shift'] });
    expect(await selectedIds()).toEqual(['M2']);
  });
}

for (const entry of ['keyboard', 'list menu', 'waveform menu']) {
  test(`deletes the exact mixed range with one main cue via ${entry}`, async ({ page }) => {
    const { cue, selectedIds, remainingIds } = await openOffsetRangeProject(page, { includeSingleGap: true });
    const waveform = entry === 'waveform menu';
    if (waveform) await page.locator('[data-waveform-mode="multi"]').click();
    const main = waveform ? page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]').first() : cue('M1');
    const gap = waveform ? page.locator('.waveform-cue-block[data-ext-idx="3"]').first() : cue('singleGap');
    await main.click();
    await gap.click({ modifiers: ['Shift'] });
    const selected = ['M1', 'S1', 'leftOverlap', 'singleGap'];
    expect(await selectedIds()).toEqual(selected);
    const before = await remainingIds();
    if (entry === 'keyboard') {
      await page.keyboard.press('Delete');
    } else {
      await main.click({ button: 'right' });
      const del = page.locator('#ctxmenu .item').filter({ has: page.getByText('Delete', { exact: true }) });
      await expect(del.locator('span')).toHaveText('删除 4 条字幕');
      await expect(page.locator('#ctxmenu').getByText(/^合并 \d+ 条字幕$/)).toHaveCount(0);
      await del.click();
    }
    expect(await remainingIds()).toEqual(before.filter((id) => !selected.includes(id)));
  });
}

test('single main context menu keeps its bound-pair deletion', async ({ page }) => {
  const { cue, remainingIds } = await openOffsetRangeProject(page);
  await cue('M1').click();
  const before = await remainingIds();
  await cue('M1').click({ button: 'right' });
  const del = page.locator('#ctxmenu .item').filter({ has: page.getByText('Delete', { exact: true }) });
  await expect(del.locator('span')).toHaveText('删除字幕');
  await del.click();
  expect(await remainingIds()).toEqual(before.filter((id) => id !== 'M1' && id !== 'S1'));
});

test('list secondary Shift ranges retain active picks and use the clicked endpoint', async ({ page }) => {
  await openBoundRangeProject(page, { selectBoundSubtitlePair: false });
  const cue = (id) => page.locator('#cues-container').getByText(id, { exact: true }).first();
  const selectedIds = () => page.evaluate(() => (
    MaweState.selection.getSelectedCueRefs().map(({ segment_id }) => segment_id).sort()
  ));
  await cue('M4').click();
  await cue('S3').click({ modifiers: ['ControlOrMeta'] });
  await cue('S2').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M4', 'S2', 'S3']);
  expect(await page.evaluate(() => MaweState.selection.getCurrentCueRef()?.segment_id)).toBe('S2');
  await cue('S1').click({ modifiers: ['Shift'] });
  await cue('S2').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M4', 'S0', 'S1', 'S2', 'S3']);
  await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: true }));
  await cue('S1').click({ modifiers: ['Shift'] });
  expect(await selectedIds()).toEqual(['M1', 'M2', 'M4', 'S0', 'S1', 'S2', 'S3']);
  await cue('S1').click({ modifiers: ['ControlOrMeta'] });
  // M1 was only the passive partner of S1. M4 was selected explicitly.
  expect(await selectedIds()).toEqual(['M2', 'M4', 'S0', 'S2', 'S3']);
});

test('ordinary waveform clicks with select and seek reveal the paired list row and playhead', async ({ page }) => {
  await openBoundRangeProject(page, {
    clickBehavior: 'select-and-seek', clickTarget: 'cue-start',
  });
  const list = page.locator('#cues-container');
  await list.evaluate((element) => { element.style.maxHeight = '96px'; });
  const first = list.locator('.multi-dual-cue[data-ext-idx="0"]');
  const target = list.locator('.multi-dual-cue[data-ext-idx="3"]');
  const wave = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="3"]').first();
  await expect(target).not.toBeInViewport();
  await wave.click();
  await expect.poll(() => page.evaluate(() => MaweMediaPlayback.timelineTimeMs())).toBe(12000);
  await expect(wave.locator('xpath=ancestor::div[contains(@class, "waveform-row")][1]')
    .locator('.waveform-playhead')).toBeVisible();
  await expect(target).toBeInViewport();
  await expect(first).not.toBeInViewport();
  await page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]').first().click();
  await expect.poll(() => page.evaluate(() => MaweMediaPlayback.timelineTimeMs())).toBe(1000);
  await expect(first).toBeInViewport();
});

test('ends dual-column inline editing when clicking outside the text input', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const row = page.locator('.multi-dual-cue').first();
  const mainText = row.locator('.multi-cue-column.main .text');
  await mainText.dblclick();
  await expect(mainText).toHaveAttribute('contenteditable', 'plaintext-only');
  await expect.poll(() => mainText.evaluate((element) => getComputedStyle(element).cursor)).toBe('text');
  await row.locator('.multi-cue-column.main .multi-cue-column-header').click();
  await expect(mainText).not.toHaveAttribute('contenteditable');
  await expect(row).not.toHaveClass(/editing/);

  const extensionText = row.locator('.multi-cue-column.extension .text');
  await extensionText.dblclick();
  await expect(extensionText).toHaveAttribute('contenteditable', 'plaintext-only');
  await expect.poll(() => extensionText.evaluate((element) => getComputedStyle(element).cursor)).toBe('text');
  await row.locator('.multi-cue-column.extension .multi-cue-column-header').click();
  await expect(extensionText).not.toHaveAttribute('contenteditable');
  await expect(row.locator('.multi-cue-column.extension')).not.toHaveClass(/editing/);
});

test('keeps inline edits after switching to another dual-column subtitle', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const firstRow = page.locator('.multi-dual-cue').first();
  const secondRow = page.locator('.multi-dual-cue').nth(1);
  const mainText = firstRow.locator('.multi-cue-column.main .text');
  const extensionText = firstRow.locator('.multi-cue-column.extension .text');

  await mainText.dblclick();
  await mainText.fill('主轨修改后保留');
  await secondRow.locator('.multi-cue-column.main .text').click();
  await expect(mainText).toHaveText('主轨修改后保留');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text)).toBe('主轨修改后保留');

  await extensionText.dblclick();
  await extensionText.fill('副轨修改后保留');
  await secondRow.locator('.multi-cue-column.extension .text').click();
  await expect(extensionText).toHaveText('副轨修改后保留');
  expect(await page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].text))
    .toBe('副轨修改后保留');
});

test('imports an extension SRT with 300ms preview, dual columns, split dialog, and pair deletion undo', async ({ page }) => {
  await importPair(page);
  await expect(page.locator('#multi-subtitle-import-description')).toHaveText('请选择你要执行的行为：');
  await expect(page.locator('#multi-subtitle-import-preview')).toContainText('自动绑定 2 条');
  await expect(page.locator('#multi-subtitle-import-result-confirm')).toBeEnabled();
  await expect(page.locator('#multi-subtitle-import-extension')).not.toHaveClass(/primary/);
  await expect(page.locator('#multi-subtitle-import-extension')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#multi-subtitle-import-preview')).toContainText('未绑定 1 条');
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await expect(page.locator('#multi-subtitle-toggle')).toBeChecked();
  await expect(page.locator('#cues-container > .multi-dual-cue')).toHaveCount(3);
  await expect(page.locator('#cues-container .multi-cue-column.extension.unbound')).toHaveCount(1);

  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-cross-track-snap')).toBeChecked();
  await page.locator('#multi-subtitle-display-mode').selectOption('main');
  await expect(page.locator('#cues-container > .multi-dual-cue')).toHaveCount(0);
  await expect(page.locator('#cues-container > .cue[data-idx]')).toHaveCount(2);
  await page.locator('#multi-subtitle-display-mode').selectOption('extension');
  await expect(page.locator('#cues-container > .multi-extension-cue')).toHaveCount(3);
  await page.locator('#multi-subtitle-display-mode').selectOption('both');
  await expect(page.locator('#cues-container > .multi-dual-cue')).toHaveCount(3);

  // 主轨双击进入编辑后按 Enter，绑定状态应打开联动拆分弹窗。
  const mainText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text');
  await mainText.dblclick();
  await mainText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 6);
    range.setEnd(node, 6);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-text span')).not.toHaveCount(0);
  await expect(page.locator('#multi-subtitle-split-confirm')).toBeEnabled();
  const splitText = page.locator('#multi-subtitle-split-text');
  const splitBox = await splitText.boundingBox();
  if (!splitBox) throw new Error('拆分弹窗文本区域没有布局');
  const charBoxes = await splitText.locator('.multi-subtitle-split-char').evaluateAll((elements) => (
    elements.map((element) => {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
    })
  ));
  const leftX = charBoxes[1].right - 1;
  const rightX = charBoxes[4].right - 1;
  const splitY = charBoxes[1].y;
  await page.mouse.move(leftX, splitY);
  const leftSplitMeta = await page.locator('#multi-subtitle-split-meta').textContent();
  await page.mouse.move(rightX, splitY);
  const rightSplitMeta = await page.locator('#multi-subtitle-split-meta').textContent();
  expect(rightSplitMeta).not.toBe(leftSplitMeta);
  await page.mouse.click(rightX, splitY);
  await expect(splitText).toHaveClass(/locked/);
  await expect(splitText).toHaveAttribute('data-title', '拆分点已锁定，点击或按空格解锁');
  await expect(page.locator('#multi-subtitle-split-preview')).toHaveClass(/locked/);
  await page.mouse.move(leftX, splitY);
  await expect(page.locator('#multi-subtitle-split-meta')).toHaveText(rightSplitMeta);
  await page.mouse.click(leftX, splitY);
  await expect(splitText).not.toHaveClass(/locked/);
  await page.mouse.move(charBoxes[2].right - 1, splitY);
  await expect(page.locator('#multi-subtitle-split-confirm')).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  await expect(page.locator('.multi-cue-column.extension .text').filter({ hasText: '你好' })).toHaveCount(1);
  await expect(page.locator('.multi-cue-column.extension .text').filter({ hasText: '世界' })).toHaveCount(1);

  // 默认主轨使用字词时间码，副轨的近似拆分不应反向改写主轨。
  const splitTimings = await page.locator('.multi-cue-column').evaluateAll((elements) => (
    elements.map((element) => ({
      kind: element.classList.contains('main') ? 'main' : 'extension',
      text: element.querySelector('.text')?.textContent.trim() || '',
      start: element.dataset.start,
      end: element.dataset.end,
    }))
  ));
  const mainSegments = splitTimings.filter((entry) => entry.kind === 'main' && entry.start != null);
  const extensionSegments = splitTimings.filter((entry) => entry.kind === 'extension' && entry.start != null);
  expect(mainSegments[0].end).toBe(extensionSegments[0].end);
  expect(mainSegments[0].end).toBe(mainSegments[1].start);
  expect(extensionSegments[0].end).toBe(extensionSegments[1].start);

  // 清空主轨选择后只选中一条已绑定副字幕，Delete 解除绑定但保留主字幕；Ctrl+Z 恢复。
  await page.keyboard.press('Escape');
  await page.evaluate(() => MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false }));
  const counts = () => page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length,
    extension: MaweMultiSubtitleCore.getActiveExtensionTrack().segments.length,
    bindings: MaweMultiSubtitleCore.getMultiSubtitleState().bindings.length,
  }));
  const beforeDelete = await counts();
  await page.locator('.multi-dual-cue').first().locator('.multi-cue-column.extension').click();
  await page.keyboard.press('Delete');
  expect(await counts()).toEqual({
    main: beforeDelete.main, extension: beforeDelete.extension - 1, bindings: beforeDelete.bindings - 1,
  });
  await expect(page.locator('#hint-stack')).toContainText('已解除 1 组绑定，主字幕已保留');
  await page.keyboard.press('ControlOrMeta+z');
  expect(await counts()).toEqual(beforeDelete);
});

test('auto-submits a linked split after both subtitle lanes are confirmed', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const mainText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text');
  await mainText.dblclick();
  await mainText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 6);
    range.setEnd(node, 6);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-auto-submit')).toBeChecked();

  await page.locator('#multi-subtitle-split-main-text .multi-subtitle-split-gap').first()
    .evaluate((element) => element.click());
  await expect(page.locator('#multi-subtitle-split-main-text')).toHaveClass(/locked/);
  await page.locator('#multi-subtitle-split-text .multi-subtitle-split-gap').first()
    .evaluate((element) => element.click());
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  await expect(page.locator('.multi-cue-column.main .text')).toHaveCount(3);
  await expect(page.locator('.multi-cue-column.extension .text')).toHaveCount(4);
});

async function placeCaret(element, offset) {
  await element.evaluate(async (node, caretOffset) => {
    // 双击进入编辑会用 setTimeout(0) 恢复鼠标位置；先让该回调完成，
    // 再放置测试所需的确定性光标，避免它偶发覆盖这里的 selection。
    await new Promise((resolve) => setTimeout(resolve, 0));
    const range = document.createRange();
    range.setStart(node.firstChild, caretOffset);
    range.setEnd(node.firstChild, caretOffset);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, offset);
}

function selectedSnapshot() {
  return Array.from(document.querySelectorAll('.selected'))
    .map((element) => element.textContent.trim().slice(0, 40));
}

test('moves the split point with WASD, switches lanes with Tab and confirms with Space', async ({ page }) => {
  await page.goto(server.url);
  await dropFiles(page, [srtSpec('main.srt', [
    '1',
    '00:00:00,000 --> 00:00:04,000',
    'One two three four.',
    '',
  ].join('\n'))]);
  await expect(page.locator('#cues-container > .cue')).toHaveCount(1);
  await dropFiles(page, [srtSpec('translation.srt', [
    '1',
    '00:00:00,050 --> 00:00:03,950',
    '这是一条用来测试键盘上下移动功能的很长很长的副字幕文本应该会自动折行成多行显示',
    '',
  ].join('\n'))]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const firstMain = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text');
  await firstMain.dblclick();
  await placeCaret(firstMain, 4);
  await page.keyboard.press('Enter');

  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  // 弹窗底部展示结构化按键提示行。
  const keyHints = page.locator('.multi-subtitle-split-key-hints');
  await expect(keyHints).toBeVisible();
  await expect(keyHints).toContainText('W/A/S/D');
  await expect(keyHints).toContainText('方向键');
  await expect(keyHints).toContainText('锁定 / 解锁断点');
  await expect(keyHints).toContainText('切换主/副字幕');
  // 弹窗打开即聚焦主 lane，带虚线边框标识。
  const mainLane = page.locator('#multi-subtitle-split-main-text');
  await expect(mainLane).toBeFocused();
  expect(await mainLane.evaluate((element) => getComputedStyle(element).borderTopStyle)).toBe('dashed');
  const mainActiveGap = mainLane.locator('.multi-subtitle-split-gap.active');
  await expect(mainActiveGap).toHaveAttribute('data-offset', '4');

  // D/→ 按字词边界步进，A/← 回退；期间不得触发全局的选择跳转。
  const selectedBefore = await page.evaluate(selectedSnapshot);
  await page.keyboard.press('d');
  await expect(mainActiveGap).toHaveAttribute('data-offset', '8');
  await page.keyboard.press('ArrowRight');
  await expect(mainActiveGap).toHaveAttribute('data-offset', '14');
  await page.keyboard.press('a');
  await expect(mainActiveGap).toHaveAttribute('data-offset', '8');
  await page.keyboard.press('ArrowLeft');
  await expect(mainActiveGap).toHaveAttribute('data-offset', '4');
  expect(await page.evaluate(selectedSnapshot)).toEqual(selectedBefore);

  // Tab 切到副 lane；多行文本支持上下移动，单行边界外不动作。
  await page.keyboard.press('Tab');
  const extensionLane = page.locator('#multi-subtitle-split-text');
  await expect(extensionLane).toBeFocused();
  const extensionActiveGap = extensionLane.locator('.multi-subtitle-split-gap.active');
  const firstRowOffset = Number(await extensionActiveGap.getAttribute('data-offset'));
  await page.keyboard.press('ArrowDown');
  const secondRowOffset = Number(await extensionActiveGap.getAttribute('data-offset'));
  expect(secondRowOffset - firstRowOffset).toBeGreaterThan(5);
  await page.keyboard.press('ArrowUp');
  const backRowOffset = Number(await extensionActiveGap.getAttribute('data-offset'));
  expect(Math.abs(backRowOffset - firstRowOffset)).toBeLessThanOrEqual(2);

  // Space 锁定当前断点；锁定后焦点自动落到下一条未锁定的 lane。
  await page.keyboard.press('Space');
  await expect(extensionLane).toHaveClass(/locked/);
  await expect(mainLane).toBeFocused();

  // Tab 回到已锁定的 lane，再按 Space 解锁以便继续移动。
  await page.keyboard.press('Tab');
  await expect(extensionLane).toBeFocused();
  await page.keyboard.press('Space');
  await expect(extensionLane).not.toHaveClass(/locked/);

  // 两个 lane 都用 Space 确认后按默认设置自动提交；锁定一条后焦点已自动就位，无需 Tab。
  await page.keyboard.press('Space');
  await expect(extensionLane).toHaveClass(/locked/);
  await expect(mainLane).toBeFocused();
  // 最后一按锁定主 lane 并触发自动提交；弹窗关闭时会清理 locked 标记。
  await page.keyboard.press('Space');
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  await expect(page.locator('#cues-container > .multi-dual-cue')).toHaveCount(2);
});

test('keeps the timecode-anchored main lane out of Tab lane switching', async ({ page }) => {
  const projectPath = join(tempDir, 'kbd-timecode-locked-project.json');
  const project = {
    media: '', language: 'English', model: '',
    segments: [{
      id: 'main-kbd-001', start: 0, end: 2000, text: 'One two three.',
      items: [
        { start: 0, end: 700, text: 'One' },
        { start: 700, end: 1200, text: 'two' },
        { start: 1200, end: 2000, text: 'three.' },
      ],
    }],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      tracks: [{
        id: 'extension-kbd-1', role: 'extension', name: 'Translation', language: '',
        split_mode: 'continuous', source_name: 'translation.srt',
        segments: [{ id: 'extension-kbd-001', start: 50, end: 1950, text: '你好时间码锁定测试' }],
      }],
      bindings: [{
        id: 'binding-kbd-001', track_id: 'extension-kbd-1',
        main_segment_ids: ['main-kbd-001'], extension_segment_ids: ['extension-kbd-001'],
        start_offset_ms: 50, end_offset_ms: -50,
      }],
    },
  };
  writeFileSync(projectPath, JSON.stringify(project), 'utf8');
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'kbd-timecode-locked-project.json',
    type: 'application/json',
    base64: readFileSync(projectPath).toString('base64'),
  }]);

  const mainText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text');
  await mainText.dblclick();
  await placeCaret(mainText, 4);
  await page.keyboard.press('Enter');

  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  // 主轨被 ⌚️ 时间码锚定：不可交互，初始焦点落到副 lane。
  const mainLane = page.locator('#multi-subtitle-split-main-text');
  await expect(mainLane).toHaveClass(/timestamp-locked/);
  const extensionLane = page.locator('#multi-subtitle-split-text');
  await expect(extensionLane).toBeFocused();

  // Tab 不把焦点切到主 lane；副 lane 仍可用 D 步进断点。
  await page.keyboard.press('Tab');
  await expect(mainLane).not.toBeFocused();
  const extensionActiveGap = extensionLane.locator('.multi-subtitle-split-gap.active');
  const startOffset = Number(await extensionActiveGap.getAttribute('data-offset'));
  await page.keyboard.press('d');
  expect(Number(await extensionActiveGap.getAttribute('data-offset'))).toBe(startOffset + 1);
  await page.keyboard.press('Escape');
});

function kbdProjectFileName(name) {
  return join(tempDir, name);
}

test('flashes the border and hints when moving a locked split lane', async ({ page }) => {
  const projectPath = kbdProjectFileName('kbd-locked-move-project.json');
  const project = {
    media: '', language: '', model: '',
    segments: [{ id: 'main-kbd-lock-001', start: 0, end: 2000, text: 'One two three.', items: [] }],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      tracks: [{
        id: 'extension-kbd-lock-1', role: 'extension', name: 'Translation', language: '',
        split_mode: 'continuous', source_name: 'translation.srt',
        segments: [{ id: 'extension-kbd-lock-001', start: 50, end: 1950, text: '锁定移动测试文本' }],
      }],
      bindings: [{
        id: 'binding-kbd-lock-001', track_id: 'extension-kbd-lock-1',
        main_segment_ids: ['main-kbd-lock-001'], extension_segment_ids: ['extension-kbd-lock-001'],
        start_offset_ms: 50, end_offset_ms: -50,
      }],
    },
  };
  writeFileSync(projectPath, JSON.stringify(project), 'utf8');
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'kbd-locked-move-project.json',
    type: 'application/json',
    base64: readFileSync(projectPath).toString('base64'),
  }]);

  const mainText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text');
  await mainText.dblclick();
  await placeCaret(mainText, 4);
  await page.keyboard.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);

  const mainLane = page.locator('#multi-subtitle-split-main-text');
  await expect(mainLane).toBeFocused();
  await page.keyboard.press('Space');
  await expect(mainLane).toHaveClass(/locked/);
  // 锁定后焦点自动落到未锁定的副 lane；Tab 回到已锁定的主 lane 再测移动拦截。
  const extensionLane = page.locator('#multi-subtitle-split-text');
  await expect(extensionLane).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(mainLane).toBeFocused();

  // 锁定后按移动键：断点不动、边缘闪烁并出现解锁提示。
  const mainActiveGap = mainLane.locator('.multi-subtitle-split-gap.active');
  const lockedOffset = await mainActiveGap.getAttribute('data-offset');
  await page.keyboard.press('d');
  await expect(mainActiveGap).toHaveAttribute('data-offset', lockedOffset);
  await expect(mainLane).toHaveClass(/lane-move-blocked/);
  await expect(page.locator('#hint-stack')).toContainText('请先按空格解除锁定，然后再进行移动');
  await expect(mainLane).not.toHaveClass(/lane-move-blocked/);

  // 解锁后同一按键恢复移动。
  await page.keyboard.press('Space');
  await expect(mainLane).not.toHaveClass(/locked/);
  await page.keyboard.press('d');
  await expect(mainActiveGap).not.toHaveAttribute('data-offset', lockedOffset);
  await page.keyboard.press('Escape');
});

test('splits only the main subtitle and unbinds when the extension cannot be split', async ({ page }) => {
  const projectPath = kbdProjectFileName('kbd-main-only-fallback-project.json');
  const project = {
    media: '', language: '', model: '',
    segments: [{ id: 'main-kbd-fallback-001', start: 0, end: 2000, text: '主字幕可以正常拆分', items: [] }],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      tracks: [{
        // 副字幕总时长 120ms < 200ms：无论怎么钳制都无法两侧各留 100ms。
        id: 'extension-kbd-fallback-1', role: 'extension', name: 'Translation', language: '',
        split_mode: 'continuous', source_name: 'translation.srt',
        segments: [{ id: 'extension-kbd-fallback-001', start: 940, end: 1060, text: '过短副字幕' }],
      }],
      bindings: [{
        id: 'binding-kbd-fallback-001', track_id: 'extension-kbd-fallback-1',
        main_segment_ids: ['main-kbd-fallback-001'], extension_segment_ids: ['extension-kbd-fallback-001'],
        start_offset_ms: 940, end_offset_ms: -940,
      }],
    },
  };
  writeFileSync(projectPath, JSON.stringify(project), 'utf8');
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'kbd-main-only-fallback-project.json',
    type: 'application/json',
    base64: readFileSync(projectPath).toString('base64'),
  }]);

  const mainText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text');
  await mainText.dblclick();
  // 光标放在第 5 个字符后：主字幕可以｜正常拆分。
  await placeCaret(mainText, 5);
  await page.keyboard.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);

  // 副字幕救不回来时不再阻塞：错误文案说明降级，拆分按钮保持可用。
  await expect(page.locator('#multi-subtitle-split-error'))
    .toContainText('确认后只拆分主字幕，并解除与副字幕的绑定');
  await expect(page.locator('#multi-subtitle-split-confirm')).toBeEnabled();
  await page.keyboard.press('Enter');

  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => segment.text)))
    .toEqual(['主字幕可以', '正常拆分']);
  // 副字幕保持原样且已解绑。
  expect(await page.evaluate(() => ({
    bindings: MaweBoot.DATA.bindings.length,
    extensionCount: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.length,
  }))).toEqual({ bindings: 0, extensionCount: 1 });
  await expect(page.locator('.multi-cue-column.extension.unbound')).toHaveCount(1);
  await expect(page.locator('#hint-stack')).toContainText('为了拆分主字幕，已解除绑定');
});

test('focuses the main lane first when both lanes are interactive', async ({ page }) => {
  const projectPath = kbdProjectFileName('kbd-pointer-focus-project.json');
  const project = {
    media: '', language: '', model: '',
    segments: [{ id: 'main-kbd-focus-001', start: 0, end: 2000, text: 'One two three four.', items: [] }],
    waveform: generateWaveformPayload(2500),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      tracks: [{
        id: 'extension-kbd-focus-1', role: 'extension', name: 'Translation', language: '',
        split_mode: 'continuous', source_name: 'translation.srt',
        segments: [{ id: 'extension-kbd-focus-001', start: 50, end: 1950, text: '指针入口聚焦测试' }],
      }],
      bindings: [{
        id: 'binding-kbd-focus-001', track_id: 'extension-kbd-focus-1',
        main_segment_ids: ['main-kbd-focus-001'], extension_segment_ids: ['extension-kbd-focus-001'],
        start_offset_ms: 50, end_offset_ms: -50,
      }],
    },
  };
  writeFileSync(projectPath, JSON.stringify(project), 'utf8');
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'kbd-pointer-focus-project.json',
    type: 'application/json',
    base64: readFileSync(projectPath).toString('base64'),
  }]);

  // 波形右键「按音频位置拆分」入口没有文字光标位置；主轨可交互时应先聚焦主 lane。
  const mainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  await mainBlock.click({ button: 'right', position: { x: 150, y: 10 } });
  await page.locator('#ctxmenu .item').filter({ hasText: '按音频位置拆分' }).click();
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-main-text')).toBeFocused();
  await page.keyboard.press('Escape');
});


test('keeps the dual-column index and timecode on the same header row', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const header = page.locator('.multi-dual-cue').first()
    .locator('.multi-cue-column.main .multi-cue-column-header');
  await expect(header.locator('.index')).toHaveText('主字幕 1');
  await expect(page.locator('.multi-dual-cue').first()
    .locator('.multi-cue-column.extension .multi-cue-column-header .index')).toHaveText('副字幕 1');
  const [indexBox, timeBox] = await Promise.all([
    header.locator('.index').boundingBox(),
    header.locator('.time').boundingBox(),
  ]);
  if (!indexBox || !timeBox) throw new Error('双列列头没有布局');
  expect(Math.abs((indexBox.y + indexBox.height / 2) - (timeBox.y + timeBox.height / 2))).toBeLessThan(4);
});

test('swaps main and extension subtitles from the gear menu and supports undo', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const beforeSwap = await page.evaluate(() => {
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, main.segments, [0, 1], 'color',
      { name: 'yellow', value: '#c4a019' });
    return AsrEditorUtils.snapshotProjectContent(MaweBoot.DATA);
  });

  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-swap')).toHaveCSS('border-style', 'solid');
  await expect(page.locator('#multi-subtitle-swap')).toHaveCSS('border-top-width', '1px');
  await page.locator('#multi-subtitle-swap').click();
  await expect(page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text'))
    .toHaveText('你好，世界。');
  await expect(page.locator('.multi-dual-cue').first().locator('.multi-cue-column.extension .text'))
    .toHaveText('Hello world.');
  const afterSwap = await page.evaluate(() => AsrEditorUtils.snapshotProjectContent(MaweBoot.DATA));
  // Track entities retain their own cue attributes when their roles change.
  expect(getMainTrack(afterSwap)).toEqual({ ...getExtensionTrack(beforeSwap), role: 'main', enabled: true });
  expect(getExtensionTrack(afterSwap)).toEqual({ ...getMainTrack(beforeSwap), role: 'secondary', enabled: true });
  expect(afterSwap.subtitle_groups).toEqual(beforeSwap.subtitle_groups);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text'))
    .toHaveText('Hello world.');
  await expect(page.locator('.multi-dual-cue').first().locator('.multi-cue-column.extension .text'))
    .toHaveText('你好，世界。');
  expect(await page.evaluate(() => AsrEditorUtils.snapshotProjectContent(MaweBoot.DATA).tracks)).toEqual(beforeSwap.tracks);
});

test('uses the maximum waveform row height while multiple subtitles are enabled and restores it', async ({ page }) => {
  await page.goto(server.url);
  await dropFiles(page, [srtSpec('main.srt', mainSrt)]);
  await expect(page.locator('#cues-container > .cue')).toHaveCount(2);

  await page.locator('#waveform-settings-toggle').click();
  await page.locator('#waveform-row-height').selectOption('64');
  await expect(page.locator('#waveform-row-height')).toHaveValue('64');
  await page.locator('#waveform-settings-toggle').click();

  await dropFiles(page, [srtSpec('translation.srt', extensionSrt)]);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await expect(page.locator('#multi-subtitle-extension-row-height')).toHaveValue('168');
  await expect(page.locator('#waveform-row-height')).toHaveValue('168');

  await openMultiSubtitleSettings(page);
  await page.locator('#multi-subtitle-extension-row-height').selectOption('144');
  await expect(page.locator('#waveform-row-height')).toHaveValue('144');

  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', false);
  await expect(page.locator('#waveform-row-height')).toHaveValue('64');
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', true);
  await expect(page.locator('#waveform-row-height')).toHaveValue('144');
});

test('auto-binds the earliest unbound main cue when an extension overlaps several cues', async ({ page }) => {
  await prepareAlignmentPage(page);
  const projectPath = join(tempDir, 'binding-overlap-project.json');
  const project = {
    media: '', language: 'English', model: '',
    segments: [
      { id: 'main-001', start: 1000, end: 1400, text: 'Main one', items: [] },
      { id: 'main-002', start: 1500, end: 2500, text: 'Main two', items: [] },
      { id: 'main-003', start: 2600, end: 3200, text: 'Main three', items: [] },
    ],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'Translation', language: '', source_name: 'translation.srt',
        split_mode: 'word',
        segments: [
          { id: 'extension-001', start: 1050, end: 1150, text: 'Already bound' },
          { id: 'extension-002', start: 1200, end: 1400, text: 'Replace me' },
          { id: 'extension-004', start: 1600, end: 2800, text: 'Multi overlap' },
          { id: 'extension-003', start: 3100, end: 3900, text: 'Auto bind me' },
        ],
      }],
      bindings: [{
        id: 'binding-001', track_id: 'extension-1',
        main_segment_ids: ['main-001'], extension_segment_ids: ['extension-001'],
        start_offset_ms: 50, end_offset_ms: -250,
      }],
    },
  };
  writeFileSync(projectPath, JSON.stringify(project), 'utf8');
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'binding-overlap-project.json',
    type: 'application/json',
    base64: readFileSync(projectPath).toString('base64'),
  }]);
  await openMultiSubtitleSettings(page);
  await page.locator('#multi-subtitle-auto-sync-duration').uncheck();
  await closeSettingsPanels(page);
  await page.keyboard.press('ControlOrMeta+d');

  const autoExtension = page.locator('.multi-cue-column.extension').filter({ hasText: 'Auto bind me' });
  await autoExtension.click({ button: 'right' });
  await page.locator('#ctxmenu .item').filter({ hasText: '绑定到主字幕' }).click();
  await expect(autoExtension).not.toHaveClass(/unbound/);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+d');

  const multiOverlapExtension = page.locator('.multi-cue-column.extension').filter({ hasText: 'Multi overlap' });
  await multiOverlapExtension.click({ button: 'right' });
  await page.locator('#ctxmenu .item').filter({ hasText: '绑定到主字幕' }).click();
  await expect(multiOverlapExtension).not.toHaveClass(/unbound/);
  await expect(page.locator('#hint-stack')).toContainText('时间最早的未绑定主字幕');
  await expect(
    multiOverlapExtension.locator('xpath=ancestor::div[contains(@class,"multi-dual-cue")]')
      .locator('.multi-cue-column.main .text'),
  ).toHaveText('Main two');
  await page.keyboard.press('ControlOrMeta+d');

  const replaceExtension = page.locator('.multi-cue-column.extension').filter({ hasText: 'Replace me' });
  const mainOne = page.locator('.multi-cue-column.main').filter({ hasText: 'Main one' });
  await replaceExtension.click({ button: 'right' });
  await page.locator('#ctxmenu .item').filter({ hasText: '绑定到主字幕' }).click();
  await expect(page.locator('#hint-stack')).toContainText('已有绑定');
  let warning = '';
  page.once('dialog', async d => { warning = d.message(); await d.accept(); });
  await mainOne.click();
  expect(warning).toContain('替换已有绑定 1 组');
  expect(warning).not.toMatch(/同步时长|其它轨道/);
  await expect(replaceExtension).not.toHaveClass(/unbound/);
  await expect(page.locator('.multi-cue-column.extension').filter({ hasText: 'Already bound' }))
    .toHaveClass(/unbound/);
});

test('uses B on a single selected extension cue to open the extension split dialog', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await page.locator('.multi-dual-cue').first().locator('.multi-cue-column.extension').click();
  await page.keyboard.press('b');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-title')).toHaveText('选择副字幕拆分点');
  await expect(page.locator('#multi-subtitle-split-confirm')).toHaveText('拆分（Enter / B）');
  await expect(page.locator('#multi-subtitle-split-main-lane')).toBeHidden();
  await expect(page.locator('.multi-cue-column.extension:not(.multi-cue-empty)')).toHaveCount(3);
  await page.locator('#multi-subtitle-split-auto-submit').uncheck();
  await page.locator('#multi-subtitle-split-text .multi-subtitle-split-gap').first()
    .evaluate((element) => element.click());
  await page.keyboard.press('b');
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  await expect(page.locator('.multi-cue-column.extension:not(.multi-cue-empty)')).toHaveCount(4);
});

test('custom split keys stay out of main and extension inline text; configured Enter behavior remains', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await openSettingsPage(page, 'shortcuts');
  const splitKey = page.locator('[data-shortcut-id="split"][data-shortcut-control="key"]');
  await splitKey.click();
  await page.keyboard.press('Alt+e');
  await closeSettingsPanels(page);

  const row = page.locator('.multi-dual-cue').first();
  for (const kind of ['main', 'extension']) {
    const text = row.locator(`.multi-cue-column.${kind} .text`);
    await text.dblclick();
    await page.keyboard.type('bq');
    await expect(text).toContainText('bq');
    await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
    await row.locator(`.multi-cue-column.${kind} .multi-cue-column-header`).click();
    await expect(text).not.toHaveAttribute('contenteditable');
  }

  const extensionCue = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.extension');
  const originalExtensionText = await extensionCue.locator('.text').innerText();
  const preview = page.locator('#multi-subtitle-split-preview .multi-subtitle-split-preview-line');
  await extensionCue.click({ button: 'right' });
  const splitMenuItem = page.locator('#ctxmenu .item').filter({ hasText: '在鼠标位置拆分' });
  await expect(splitMenuItem.locator('kbd')).toHaveText('Alt+E');
  await page.mouse.click(4, 4);
  await extensionCue.click();
  await page.keyboard.press('Alt+e');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect.poll(() => page.evaluate(() => MaweSplitCore.pendingLinkedSplit?.splitTextMode)).toBe(null);
  await expect(preview.locator('.multi-subtitle-split-preview-right')).not.toHaveText(originalExtensionText);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Alt+Shift+e');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect.poll(() => page.evaluate(() => MaweSplitCore.pendingLinkedSplit?.splitTextMode)).toBe('progressive');
  await expect(preview.locator('.multi-subtitle-split-preview-right')).toHaveText(originalExtensionText);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+Alt+Shift+e');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect.poll(() => page.evaluate(() => MaweSplitCore.pendingLinkedSplit?.splitTextMode)).toBe('duplicate');
  await expect(preview.locator('.multi-subtitle-split-preview-left')).toHaveText(originalExtensionText);
  await expect(preview.locator('.multi-subtitle-split-preview-right')).toHaveText(originalExtensionText);
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  const duplicatedExtensionTextCount = await page.evaluate((text) => {
    const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
    return track.segments.filter(segment => segment.text === text).length;
  }, originalExtensionText);
  expect(duplicatedExtensionTextCount).toBe(2);
  await page.locator('#undo-btn').click();
  await expect.poll(() => page.locator('.multi-dual-cue').first()
    .locator('.multi-cue-column.extension:not(.multi-cue-empty) .text').count()).toBe(1);
  await page.keyboard.press('b');
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);

  await openSettingsPage(page, 'split-merge');
  const enterSplit = page.locator('#split-key');
  await enterSplit.selectOption('enter');
  await closeSettingsPanels(page);

  const mainText = row.locator('.multi-cue-column.main .text');
  await mainText.dblclick();
  await page.keyboard.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-split-cancel').click();

  await openSettingsPage(page, 'split-merge');
  await enterSplit.selectOption('ctrl-enter');
  await closeSettingsPanels(page);
  const extensionText = row.locator('.multi-cue-column.extension .text');
  await extensionText.dblclick();
  await page.keyboard.press('Enter');
  await expect(extensionText).not.toHaveAttribute('contenteditable');
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);

  await extensionText.dblclick();
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
});

test('uses B on a waveform-selected extension cue instead of its overlapping main cue', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-waveform-001', start: 1000, end: 3000, text: 'main cue' }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-waveform-1', role: 'extension', name: 'English', language: 'English',
        split_mode: 'word', segments: [{
          id: 'extension-waveform-001', start: 1100, end: 2900, text: 'extension cue',
        }],
      }],
      bindings: [{
        id: 'binding-waveform-001', track_id: 'extension-waveform-1',
        main_segment_ids: ['main-waveform-001'],
        extension_segment_ids: ['extension-waveform-001'],
        start_offset_ms: 100, end_offset_ms: -100,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'waveform-selected-extension-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  await expect(extensionBlock).toBeVisible();
  const mainBefore = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]));
  await extensionBlock.click();
  await expect(extensionBlock).toHaveClass(/selected/);
  await page.keyboard.press('b');

  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-title')).toHaveText('选择副字幕拆分点');
  await expect(page.locator('#multi-subtitle-split-main-lane')).toBeHidden();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end])))
    .toEqual(mainBefore);
  await page.keyboard.press('Escape');
});

test('uses B on a waveform-selected unbound extension cue instead of an overlapping main cue', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-unbound-waveform-001', start: 1000, end: 3000, text: 'main cue' }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-unbound-waveform-1', role: 'extension', name: 'English', language: 'English',
        split_mode: 'word', segments: [{
          id: 'extension-unbound-waveform-001', start: 1100, end: 2900, text: 'unbound extension',
        }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'waveform-selected-unbound-extension-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end])))
    .toEqual([[1000, 3000]]);
  const mainBefore = await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]));
  // Project import and media loading can rebuild the lanes between a geometry
  // read and a raw mouse click. Let locator actionability target the live block.
  await extensionBlock.click();
  await expect(extensionBlock).toHaveClass(/selected/);
  await page.keyboard.press('b');

  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-title')).toHaveText('选择副字幕拆分点');
  await expect(page.locator('#multi-subtitle-split-main-lane')).toBeHidden();
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end])))
    .toEqual(mainBefore);
  await page.keyboard.press('Escape');
});

test('uses the linked split dialog when the main cue is active with its bound extension selected', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'split-merge');
  await page.locator('#split-use-word-timestamps').uncheck();
  await toggleGlobalSettings(page);

  const mainColumn = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main');
  await mainColumn.click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  await page.keyboard.press('b');

  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-title')).toHaveText('分别选择主字幕和副字幕拆分点');
  await expect(page.locator('#multi-subtitle-split-main-lane')).toBeVisible();
  await expect(page.locator('#multi-subtitle-split-extension-lane')).toBeVisible();
  await page.keyboard.press('Escape');
});

test('retries a short linked split with B before forcing both tracks to 100ms', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await page.evaluate(() => {
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    main.start = 1000;
    main.end = 5000;
    main.text = 'Alpha Bravo';
    main.items = [
      { start: 1000, end: 1050, text: 'Alpha' },
      { start: 1050, end: 5000, text: 'Bravo' },
    ];
    const extension = AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0];
    extension.start = 1000;
    extension.end = 5000;
    extension.text = 'One Two';
    extension.items = [
      { start: 1000, end: 1050, text: 'One' },
      { start: 1050, end: 5000, text: 'Two' },
    ];
    MaweCuePanel.renderAll({ waveform: 'none' });
  });

  const mainText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text');
  await mainText.dblclick();
  await mainText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 5);
    range.setEnd(node, 5);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);

  await page.keyboard.press('b');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(2);
  await expect(page.locator('.hint-card.hint-warning', {
    hasText: '请再次按 B 或 Enter 强制拆分',
  })).toBeVisible();

  await page.keyboard.press('b');
  await expect.poll(() => page.locator('.multi-dual-cue').count()).toBe(4);
  expect(await page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.slice(0, 2).map((segment) => segment.end - segment.start),
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.slice(0, 2)
      .map((segment) => segment.end - segment.start),
  }))).toEqual({ main: [100, 3900], extension: [100, 3900] });
});

test('shows unbind in a bound main subtitle context menu', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const main = page.locator('.multi-cue-column.main').filter({ hasText: 'Hello world.' });
  await main.click({ button: 'right' });
  const unbind = page.locator('#ctxmenu .item > span').filter({ hasText: /^解绑$/ }).locator('..');
  await expect(unbind).toBeVisible();
  await expect(unbind.locator('kbd')).toHaveText('Shift+G');
  const before = await page.evaluate(() => MaweBoot.DATA.bindings);
  await unbind.click();
  await expect(page.locator('.waveform-binding-marker')).toHaveCount(0);
  expect(await page.evaluate(() => MaweBoot.DATA.bindings)).toHaveLength(1);
  expect(await page.evaluate(() => [...MaweSelection.selectedExtensionIdxs])).toEqual([]);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await page.evaluate(() => MaweBoot.DATA.bindings)).toEqual(before);
});

test('applies Subtitle Ninja feedback after a linked split-modal split', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('moy.asr.editor.settings.v1', JSON.stringify({ ninjaMode: true }));
  });
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main').click();
  await page.keyboard.press('b');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-split-auto-submit').uncheck();
  await page.locator('#multi-subtitle-split-main-text .multi-subtitle-split-gap').first()
    .evaluate((element) => element.click());
  await page.locator('#multi-subtitle-split-text .multi-subtitle-split-gap').first()
    .evaluate((element) => element.click());
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  await expect(page.locator('#ninja-slash-flash')).toHaveClass(/show/);
});

test('keeps the subtitle-list caret position as the linked main split point', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'split-merge');
  await page.locator('#split-use-word-timestamps').uncheck();
  await toggleGlobalSettings(page);

  await page.evaluate(() => {
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
    main.text = '那更加离谱的就是这颗卫星上搭载了一颗';
    main.items = [
      { text: '那更加离谱的就是这', start: main.start, end: 1000 },
      { text: '颗卫星上搭载了一颗', start: 1000, end: main.end },
    ];
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).split_mode_override = 'continuous';
    MaweCuePanel.renderAll({ waveform: 'none' });
  });

  const mainText = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.main .text');
  await mainText.click();
  const splitPoint = await mainText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 8); // 「就是｜这颗」
    range.setEnd(node, 8);
    const rect = range.getBoundingClientRect();
    return { x: rect.x, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(splitPoint.x, splitPoint.y);
  await page.keyboard.press('b');

  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  const activeGap = page.locator('#multi-subtitle-split-main-text .multi-subtitle-split-gap.active');
  await expect(activeGap).toHaveAttribute('data-offset', '8');
  await expect(activeGap).toHaveCSS('opacity', '1');
  expect(await activeGap.evaluate((gap) => getComputedStyle(gap, '::before').content)).toBe('"✂️"');
  await expect(page.locator('#multi-subtitle-split-main-text')).not.toHaveClass(/timestamp-locked/);
  await page.keyboard.press('Escape');
});

test('binds an unbound extension cue directly from its context menu', async ({ page }) => {
  await prepareAlignmentPage(page);
  // Keep the project length fixed. Moving an 8–9 s cue to 0–2 s otherwise shortens
  // the entire timeline, which correctly requires painting the resized waveform.
  await importPair(page, { fixedTail: true });
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const mainCue = page.locator('.multi-cue-column.main .text').filter({ hasText: 'Hello world.' });
  const unboundExtension = page.locator('.multi-cue-column.extension').filter({ hasText: 'unmatched' });
  await expect(unboundExtension).toHaveCount(1);
  await expect(unboundExtension).toHaveClass(/unbound/);
  // Keep duration fixed: binding the last cue otherwise changes the
  // subtitle-only timeline extent and legitimately redraws its canvas.
  await page.evaluate(payload => MaweCoreState.waveformEditor.setPayload(payload), generateWaveformPayload(12000));
  await mainCue.click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  await page.evaluate(() => {
    window.__mawWaveformDraws = 0;
    const contextPrototype = window.CanvasRenderingContext2D.prototype;
    if (!contextPrototype.__mawOriginalFillRect) {
      contextPrototype.__mawOriginalFillRect = contextPrototype.fillRect;
      contextPrototype.fillRect = function (...args) {
        window.__mawWaveformDraws += 1;
        return contextPrototype.__mawOriginalFillRect.apply(this, args);
      };
    }
  });
  await unboundExtension.click({ button: 'right' });
  await expect(page.locator('#sel-count')).toHaveText('2');
  let warning = '';
  page.once('dialog', async d => { warning = d.message(); await d.accept(); });
  await page.locator('#ctxmenu .item').filter({ hasText: '与选中的主字幕绑定' }).click();
  expect(warning).toContain('删除 1 条');

  await expect(unboundExtension).not.toHaveClass(/unbound/);
  expect(await page.evaluate(() => window.__mawWaveformDraws)).toBe(0);

  await unboundExtension.click({ button: 'right' });
  await page.locator('#ctxmenu .item > span').filter({ hasText: /^解绑$/ }).locator('..').click();
  await expect(unboundExtension).toHaveClass(/unbound/);
  expect(await page.evaluate(() => window.__mawWaveformDraws)).toBe(0);
});

test('uses G to bind a single extension cue and labels extension context shortcuts', async ({ page }) => {
  await prepareAlignmentPage(page);
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const mainCue = page.locator('.multi-cue-column.main .text').filter({ hasText: 'Hello world.' });
  const unboundExtension = page.locator('.multi-cue-column.extension').filter({ hasText: 'unmatched' });
  await unboundExtension.click({ button: 'right' });
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '在鼠标位置拆分' }).locator('kbd'))
    .toHaveText('B');
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '绑定到主字幕' }).locator('kbd'))
    .toHaveText('G');
  await page.keyboard.press('Escape');

  await openMultiSubtitleSettings(page);
  await page.locator('#multi-subtitle-select-bound-pair').uncheck();
  await closeSettingsPanels(page);
  await mainCue.click();
  await unboundExtension.click({ modifiers: ['ControlOrMeta'] });
  let warning = '';
  page.once('dialog', async d => { warning = d.message(); await d.accept(); });
  await page.keyboard.press('g');
  expect(warning).toContain('删除 1 条');
  await expect(unboundExtension).not.toHaveClass(/unbound/);

  await unboundExtension.click({ button: 'right' });
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '对齐主字幕时间范围' }).locator('kbd'))
    .toHaveText('H');
  await expect(page.locator('#ctxmenu .item > span').filter({ hasText: /^解绑$/ }).locator('..').locator('kbd'))
    .toHaveText('Shift+G');
  await page.keyboard.press('Escape');

  await unboundExtension.click();
  await page.keyboard.press('h');
  await expect(unboundExtension.locator('.time')).toHaveText('00:00.000 → 00:02.000');
  await page.keyboard.press('Shift+G');
  await expect(unboundExtension).toHaveClass(/unbound/);
});

test('background secondary selection restoration preserves the active cue', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  const result = await page.evaluate(() => {
    const selection = MaweState.selection;
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const secondary = MaweMultiSubtitleCore.getActiveExtensionTrack();
    selection.reset();
    selection.add('main', 0);
    selection.add('extension', 0, { activate: false });
    const originalMain = selection.getCurrentCueRef();
    secondary.segments.reverse();
    MaweMultiSubtitleCore.sortExtensionTrackSegments(secondary);
    const mainAfterSort = selection.getCurrentCueRef();
    const secondaryRef = selection.getSelectedCueRefs().find(ref => ref.track_id === secondary.id);
    selection.activateRef(secondaryRef);
    secondary.segments.reverse();
    MaweMultiSubtitleCore.sortExtensionTrackSegments(secondary);
    const secondaryAfterSort = selection.getCurrentCueRef();
    const snapshot = MaweMultiSubtitleCore.extensionTrackSelectionSnapshot(secondary);
    secondary.segments = secondary.segments.filter(segment => segment.id !== secondaryRef.segment_id);
    MaweMultiSubtitleCore.restoreExtensionTrackSelection(secondary, snapshot);
    return { mainId: main.id, secondaryId: secondary.id, originalMain, mainAfterSort,
      secondaryRef, secondaryAfterSort, afterRemoved: selection.getCurrentCueRef(),
      selectedAfterRemoved: selection.getSelectedCueRefs() };
  });
  expect(result.mainAfterSort).toEqual(result.originalMain);
  expect(result.originalMain.track_id).toBe(result.mainId);
  expect(result.secondaryAfterSort).toEqual(result.secondaryRef);
  expect(result.secondaryRef.track_id).toBe(result.secondaryId);
  expect(result.afterRemoved).toEqual(result.originalMain);
  expect(result.selectedAfterRemoved).toEqual([result.originalMain]);
});

test('normal extension clicks replace stale main selection with the clicked binding', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const mainOne = page.locator('.multi-cue-column.main .text').filter({ hasText: 'Hello world.' });
  const extensionTwo = page.locator('.multi-cue-column.extension').filter({ hasText: '第二句。' });
  const unmatchedExtension = page.locator('.multi-cue-column.extension').filter({ hasText: 'unmatched' });

  await mainOne.click();
  await expect(page.locator('#sel-count')).toHaveText('2');
  expect(await page.evaluate(() => [...window.MAWE_EDITOR_BRIDGE.selectedIdxs])).toEqual([0]);

  // 普通点击已绑定副字幕时，旧主字幕必须被替换为该副字幕实际绑定的主字幕。
  await extensionTwo.click();
  await expect(page.locator('#cue-panel-target')).toHaveText('副字幕');
  await expect(page.locator('#sel-count')).toHaveText('2');
  expect(await page.evaluate(() => [...window.MAWE_EDITOR_BRIDGE.selectedIdxs])).toEqual([1]);

  // 普通点击未绑定副字幕时，不应保留任何旧主字幕；G 不能因此误替换主字幕 2 的绑定。
  await unmatchedExtension.click();
  await expect(page.locator('#sel-count')).toHaveText('1');
  expect(await page.evaluate(() => [...window.MAWE_EDITOR_BRIDGE.selectedIdxs])).toEqual([]);
  await page.keyboard.press('g');
  await expect(page.locator('#hint-stack')).toContainText('请点击一条主字幕完成绑定');
  const mainIds = await page.evaluate(() => Object.fromEntries(
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(segment => [segment.text, segment.id]),
  ));
  const extensionIds = await page.evaluate(() => Object.fromEntries(
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => [segment.text, segment.id]),
  ));
  expect(await page.evaluate(() => MaweBoot.DATA.bindings.map((binding) => ({
    main: [binding.source.segment_id],
    extension: [binding.target.segment_id],
  })))).toEqual([
    { main: [mainIds['Hello world.']], extension: [extensionIds['你好，世界。']] },
    { main: [mainIds['Second line.']], extension: [extensionIds['第二句。']] },
  ]);
  await page.keyboard.press('Escape');
});

test('waits for a main cue when binding starts without a selected main cue', async ({ page }) => {
  await prepareAlignmentPage(page);
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const mainCue = page.locator('.multi-cue-column.main').filter({ hasText: 'Hello world.' });
  const unboundExtension = page.locator('.multi-cue-column.extension').filter({ hasText: 'unmatched' });
  await unboundExtension.click({ button: 'right' });
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '绑定到主字幕' })).toBeVisible();
  await page.locator('#ctxmenu .item').filter({ hasText: '绑定到主字幕' }).click();
  await expect(page.locator('#hint-stack')).toContainText('请点击一条主字幕完成绑定');
  await page.keyboard.press('Escape');
  await expect(page.locator('#hint-stack')).toContainText('已取消绑定副字幕');

  await unboundExtension.click({ button: 'right' });
  await page.locator('#ctxmenu .item').filter({ hasText: '绑定到主字幕' }).click();
  let warning = '';
  page.once('dialog', async d => { warning = d.message(); await d.accept(); });
  await mainCue.click();
  expect(warning).toContain('删除 1 条');
  await expect(unboundExtension).not.toHaveClass(/unbound/);
});

test('disables rebinding until the existing extension binding is removed', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const boundExtension = page.locator('.multi-cue-column.extension').filter({ hasText: '你好，世界。' });
  await boundExtension.click({ button: 'right' });
  const rebinding = page.locator('#ctxmenu .item').filter({ hasText: '重新绑定需先解绑' });
  await expect(rebinding).toHaveClass(/disabled/);
  await expect(rebinding).toHaveAttribute('aria-disabled', 'true');
  await rebinding.click();
  await expect(boundExtension).not.toHaveClass(/unbound/);
});

test('merges selected extension cues from the context menu and C, with undo', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const first = page.locator('.multi-cue-column.extension').filter({ hasText: '你好，世界。' });
  const second = page.locator('.multi-cue-column.extension').filter({ hasText: '第二句。' });
  await page.locator('.multi-cue-column.main').filter({ hasText: 'Hello world.' }).click();
  await first.click();
  await second.click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('#sel-count')).toHaveText('4');
  await page.evaluate(() => MaweCoreState.waveformEditor.options.seek(0.5));
  await expect(page.locator('#overlay-extension-text')).toHaveText('你好，世界。');
  await second.click({ button: 'right' });
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '合并副字幕块' })).toBeVisible();
  await page.locator('#ctxmenu .item').filter({ hasText: '合并副字幕块' }).click();
  await expect(page.locator('#overlay-extension-text')).toHaveText('你好，世界。第二句。');
  await expect(page.locator('.multi-cue-column.extension').filter({ hasText: '你好，世界。第二句。' })).toHaveCount(1);
  await expect(page.locator('.multi-cue-column.extension:not(.multi-cue-empty)')).toHaveCount(2);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.multi-cue-column.extension:not(.multi-cue-empty)')).toHaveCount(3);

  await page.locator('.multi-cue-column.main').filter({ hasText: 'Hello world.' }).click();
  await page.locator('.multi-cue-column.extension').filter({ hasText: '你好，世界。' }).click();
  await page.locator('.multi-cue-column.extension').filter({ hasText: '第二句。' }).click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('c');
  await expect(page.locator('.multi-cue-column.extension:not(.multi-cue-empty)')).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.multi-cue-column.extension:not(.multi-cue-empty)')).toHaveCount(3);
});

const coloredMainSrt = [
  '1', '00:00:00,000 --> 00:00:02,000', 'First main.', '',
  '2', '00:00:03,000 --> 00:00:05,000', 'Second main.', '',
  '3', '00:00:08,000 --> 00:00:09,000', 'Third main.', '',
].join('\n');

const coloredExtensionSrt = [
  '1', '00:00:00,050 --> 00:00:01,950', '第一句。', '',
  '2', '00:00:03,050 --> 00:00:04,950', '第二句。', '',
  '3', '00:00:08,000 --> 00:00:09,000', '第三句。', '',
  '4', '00:00:10,000 --> 00:00:11,000', '后置一。', '',
  '5', '00:00:11,500 --> 00:00:12,500', '后置二。', '',
].join('\n');

// 从旧格式导入颜色组，再验证 v2 组引用在合并和删除后仍能正确物化。
async function importColoredPair(page) {
  await page.goto(server.url);
  await dropFiles(page, [srtSpec('main.srt', coloredMainSrt)]);
  await expect(page.locator('#cues-container > .cue')).toHaveCount(3);
  await dropFiles(page, [srtSpec('translation.srt', coloredExtensionSrt)]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  // 红色组横跨将被合并的副轨段（head@0 + 成员 1/2），绿色组整体位于合并点之后。
  await page.evaluate(() => {
    const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, track.segments, [0, 1, 2], 'color',
      { name: 'red', value: '#e74c3c' });
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, track.segments, [3, 4], 'color',
      { name: 'green', value: '#2ecc71' });
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
  });
}

function inspectExtensionColorRefs() {
  const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
  const segments = AsrEditorUtils.materializeTrackSegments(MaweBoot.DATA, track.id);
  const invalid = [];
  segments.forEach((segment, index) => {
    const ref = segment.color_ref;
    if (!ref) return;
    if (!Number.isInteger(ref.headIdx) || ref.headIdx < 0 || ref.headIdx >= index) {
      invalid.push([index, 'earlier', ref.headIdx]);
    } else if (!segments[ref.headIdx]?.color) {
      invalid.push([index, 'not-head', ref.headIdx]);
    }
  });
  return {
    invalid,
    count: segments.length,
    refs: segments.map((segment) => segment.color_ref?.headIdx ?? null),
    colors: segments.map((segment) => segment.color?.name ?? null),
  };
}

async function extensionColorRefState(page) {
  return page.evaluate(inspectExtensionColorRefs);
}

test('merging bound main cues keeps extension color group refs valid', async ({ page }) => {
  await importColoredPair(page);

  await page.locator('.multi-cue-column.main').filter({ hasText: 'First main.' }).click();
  await page.locator('.multi-cue-column.main').filter({ hasText: 'Second main.' }).click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('c');

  // 绑定副轨段 0/1 被联动合并成 1 条：红色组随合并产物延续，绿色组整体前移。
  const merged = await extensionColorRefState(page);
  expect(merged.invalid).toEqual([]);
  expect(merged.count).toBe(4);
  expect(merged.colors[0]).toBe('red');
  expect(merged.refs[3]).toBe(2);

  // 撤销必须完整恢复合并前的颜色组布局（拆组/平移都发生在同一条历史记录里）。
  await page.keyboard.press('ControlOrMeta+z');
  const undone = await extensionColorRefState(page);
  expect(undone.invalid).toEqual([]);
  expect(undone.count).toBe(5);
  expect(undone.colors[0]).toBe('red');
  expect(undone.refs[4]).toBe(3);
});

test('merging and deleting extension cues directly keeps color group refs valid', async ({ page }) => {
  await importColoredPair(page);

  await page.locator('.multi-cue-column.extension').filter({ hasText: '第二句。' }).click();
  await page.locator('.multi-cue-column.extension').filter({ hasText: '第三句。' }).click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('c');

  const merged = await extensionColorRefState(page);
  expect(merged.invalid).toEqual([]);
  expect(merged.count).toBe(4);
  expect(merged.refs[1]).toBe(0);
  expect(merged.refs[3]).toBe(2);

  // 数据层删除绿色组 head：剩余成员按删除语义晋升新 head，颜色不丢失。
  await page.evaluate(() => window.MaweSegmentOps.deleteExtensionSegments([2]));
  const deleted = await extensionColorRefState(page);
  expect(deleted.invalid).toEqual([]);
  expect(deleted.count).toBe(3);
  expect(deleted.colors[2]).toBe('green');
});

test('hides the extension preview while the playhead is in its timing gap', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await page.evaluate(() => {
    const player = document.getElementById('player');
    player.currentTime = 0.5;
    player.dispatchEvent(new Event('timeupdate'));
  });
  await expect(page.locator('#overlay-main-text')).toHaveText('Hello world.');
  await expect(page.locator('#overlay-extension-text')).toHaveText('你好，世界。');

  await page.evaluate(() => {
    const player = document.getElementById('player');
    player.currentTime = 2.5;
    player.dispatchEvent(new Event('timeupdate'));
  });
  await expect(page.locator('#overlay-main-text')).toHaveClass(/hidden/);
  await expect(page.locator('#overlay-extension-text')).toHaveClass(/hidden/);
  await expect(page.locator('#overlay')).toHaveClass(/hidden/);
});

test('keeps extension selection, timing, disabled, and hide shortcuts in parity with main cues', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const extensionColumn = page.locator('.multi-dual-cue').first().locator('.multi-cue-column.extension');
  await extensionColumn.click();
  const originalStart = await page.evaluate(() => (
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start
  ));
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => page.evaluate(() => (
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start
  ))).toBe(originalStart + 50);
  await page.keyboard.press('ControlOrMeta+ArrowLeft');
  await expect.poll(() => page.evaluate(() => (
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start
  ))).toBe(originalStart);

  await page.keyboard.press('ControlOrMeta+a');
  await expect(page.locator('#sel-count')).toHaveText('5');
  await page.keyboard.press('Escape');
  await expect(page.locator('#sel-count')).toHaveText('0');

  await extensionColumn.click({ modifiers: ['Alt'] });
  await expect(extensionColumn).toHaveClass(/disabled/);
  const saved = await page.evaluate(() => JSON.parse(MaweJsonRepair.buildJson()));
  expect(saved.schema).toBe('moy.asr.project.v2');
  for (const field of ['segments', 'multi_subtitle', 'overlay_track']) expect(saved).not.toHaveProperty(field);
  expect(getExtensionTrack(saved).segments[0].disabled).toBe(true);

  await page.locator('#cue-list-settings-toggle').click();
  await page.locator('#hide-disabled-toggle').check();
  await expect(extensionColumn).toBeHidden();
  await page.locator('#hide-disabled-toggle').uncheck();
  await page.locator('#cue-list-settings-toggle').click();
  await extensionColumn.click({ modifiers: ['Alt'] });
  await expect(extensionColumn).not.toHaveClass(/disabled/);
});

test('Shift+arrow snaps selected main and secondary cues in multiple-subtitle mode', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = 2500;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start = 3000;
    const extension = AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments;
    extension[0].end = 2400;
    extension[1].start = 3000;
    MaweCuePanel.renderAll();
  });

  await page.locator('.multi-cue-column.main').filter({ hasText: 'Second line.' }).click();
  await expect(page.locator('#cue-panel-target')).toHaveText('主字幕');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start)).toBe(2500);

  await page.locator('.multi-cue-column.extension').filter({ hasText: '你好，世界。' }).click();
  await expect(page.locator('#cue-panel-target')).toHaveText('副字幕');
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => page.evaluate(() => (
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].end
  ))).toBe(3000);
});

test('选中的主字幕与绑定副字幕一起合并并支持撤销', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await openMultiSubtitleSettings(page);
  await expect(page.locator('#multi-subtitle-auto-sync-duration')).toBeChecked();
  await closeSettingsPanels(page);

  const first = page.locator('.multi-cue-column.main').filter({ hasText: 'Hello world.' });
  const second = page.locator('.multi-cue-column.main').filter({ hasText: 'Second line.' });
  await first.click();
  await second.click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('c');

  await expect(page.locator('.multi-dual-cue')).toHaveCount(2);
  const merged = page.locator('.multi-dual-cue').filter({ hasText: 'Hello world.' });
  await expect(merged.locator('.multi-cue-column.main .time')).toHaveText('00:00.000 → 00:05.000');
  await expect(merged.locator('.multi-cue-column.extension .time')).toHaveText('00:00.000 → 00:05.000');
  expect(await page.evaluate(() => MaweBoot.DATA.bindings.map((binding) => ({
    start: binding.start_offset_ms,
    end: binding.end_offset_ms,
  })))).toEqual([{ start: 0, end: 0 }]);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.multi-dual-cue')).toHaveCount(3);
  await expect(page.locator('.multi-cue-column.extension').filter({ hasText: '你好，世界。' })).toHaveCount(1);
  await expect(page.locator('.multi-cue-column.extension').filter({ hasText: '第二句。' })).toHaveCount(1);
});

test('ignores a tiny unbound extension overlap at the main merge boundary', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 1000, end: 2000, text: '主字幕一', items: [] },
      { id: 'main-002', start: 2000, end: 3000, text: '主字幕二', items: [] },
    ],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'en', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [
          { id: 'extension-001', start: 1100, end: 1900, text: '已绑定副字幕' },
          { id: 'extension-002', start: 2990, end: 3990, text: '边界副字幕' },
        ],
      }],
      bindings: [{
        id: 'binding-001', track_id: 'extension-1',
        main_segment_ids: ['main-001'], extension_segment_ids: ['extension-001'],
        start_offset_ms: 100, end_offset_ms: -100,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'tiny-merge-overlap-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  // 该用例验证未绑定的微小边界重叠仍被保留；关闭自动同步，
  // 避免把新的“绑定后按 H 整理冲突”语义混入本用例。
  await openMultiSubtitleSettings(page);
  await page.locator('#multi-subtitle-auto-sync-duration').uncheck();
  await closeSettingsPanels(page);

  await page.locator('.multi-cue-column.main').filter({ hasText: '主字幕一' }).click();
  await page.locator('.multi-cue-column.main').filter({ hasText: '主字幕二' }).click({ modifiers: ['ControlOrMeta'] });
  await page.keyboard.press('c');

  expect(await page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => ({
    id: segment.id,
    start: segment.start,
    end: segment.end,
    text: segment.text,
  })))).toEqual([
    { id: 'extension-001', start: 1100, end: 1900, text: '已绑定副字幕' },
    { id: 'extension-002', start: 2990, end: 3990, text: '边界副字幕' },
  ]);
});

test('拼合主字幕时同步延展绑定副字幕并支持撤销', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 0, end: 1000, text: '第一句', items: [] },
      { id: 'main-002', start: 1100, end: 2000, text: '第二句', items: [] },
    ],
    waveform: generateWaveformPayload(3000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'en', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [
          { id: 'extension-001', start: 50, end: 950, text: 'first' },
          { id: 'extension-002', start: 1150, end: 1950, text: 'second' },
        ],
      }],
      bindings: [
        {
          id: 'binding-001', track_id: 'extension-1',
          main_segment_ids: ['main-001'], extension_segment_ids: ['extension-001'],
          start_offset_ms: 50, end_offset_ms: -50,
        },
        {
          id: 'binding-002', track_id: 'extension-1',
          main_segment_ids: ['main-002'], extension_segment_ids: ['extension-002'],
          start_offset_ms: 50, end_offset_ms: -50,
        },
      ],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'auto-merge-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  await page.locator('#auto-merge-manage').click();
  await page.locator('#auto-merge-gap-ms').fill('200');
  await page.locator('#auto-merge-absorb-short').uncheck();
  await page.locator('#auto-merge-run').click();

  const secondRow = page.locator('.multi-dual-cue').filter({ hasText: '第二句' });
  await expect(secondRow.locator('.multi-cue-column.main .time')).toHaveText('00:01.000 → 00:02.000');
  await expect(secondRow.locator('.multi-cue-column.extension .time')).toHaveText('00:01.050 → 00:01.950');

  await page.keyboard.press('ControlOrMeta+z');
  await expect(secondRow.locator('.multi-cue-column.main .time')).toHaveText('00:01.100 → 00:02.000');
  await expect(secondRow.locator('.multi-cue-column.extension .time')).toHaveText('00:01.150 → 00:01.950');

  await page.locator('#auto-merge-snap-direction').selectOption('forward');
  await page.locator('#auto-merge-run').click();
  const firstRow = page.locator('.multi-dual-cue').filter({ hasText: '第一句' });
  await expect(firstRow.locator('.multi-cue-column.main .time')).toHaveText('00:00.000 → 00:01.100');
  await expect(firstRow.locator('.multi-cue-column.extension .time')).toHaveText('00:00.050 → 00:01.050');
  await page.keyboard.press('ControlOrMeta+z');
});

test('bilingual switch refreshes a paused preview and undo redo', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await page.evaluate(() => {
    const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
    track.segments[0].start = 0;
    MawePlaybackLoop.refreshSubtitlePreview();
  });
  const extension = page.locator('#overlay-extension-text');
  await expect(extension).toContainText('你好');
  await expect(extension).not.toHaveClass(/hidden/);
  await page.locator('#multi-subtitle-quick-toggle').click();
  await expect(extension).toHaveClass(/hidden/);
  await page.locator('#multi-subtitle-quick-toggle').click();
  await expect(extension).not.toHaveClass(/hidden/);
  await page.evaluate(() => MaweHistory.performUndo());
  await expect(extension).toHaveClass(/hidden/);
  await page.evaluate(() => MaweHistory.performRedo());
  await expect(extension).not.toHaveClass(/hidden/);
});

test('shows independent extension preview controls with yellow defaults', async ({ page }) => {
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  await expect(page.locator('#overlay')).toHaveCSS('flex-direction', 'column');
  await expect(page.locator('#overlay')).toHaveCSS('gap', '0px');
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'subtitle-preview');
  await expect(page.locator('#editor-settings-page-subtitle-preview')).toBeVisible();
  await expect(page.locator('#extension-overlay-toggle-wrap')).toBeVisible();
  await expect(page.locator('#extension-overlay-toggle')).toBeChecked();
  await openSettingsPage(page, 'subtitle-style');
  await expect(page.locator('#editor-settings-page-subtitle-style')).toBeVisible();
  await expect(page.locator('#extension-subtitle-preview-title')).toBeVisible();
  await expect(page.locator('#extension-subtitle-preview-settings')).toBeVisible();
  await expect(page.locator('#subtitle-color')).toHaveValue('#ffffff');
  await expect(page.locator('#extension-subtitle-color')).toHaveValue('#f9ca1f');
  await expect(page.locator('#extension-subtitle-background-color')).toHaveValue('#000000');
  await page.locator('#extension-subtitle-font-size').selectOption('14');
  await expect(page.locator('#overlay-extension-text')).toHaveCSS('font-size', '14px');
  await page.locator('#extension-subtitle-background-color').evaluate((element) => {
    element.value = '#123456';
    element.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await expect(page.locator('#overlay-extension-text')).toHaveCSS('background-color', 'rgba(18, 52, 86, 0.65)');
  await openSettingsPage(page, 'subtitle-preview');
  await expect(page.locator('#extension-overlay-toggle-wrap')).toBeVisible();
  // The custom toggle hides the native input; click its visible label so the
  // browser exercises the same interaction a user can perform.
  await page.locator('#extension-overlay-toggle-wrap').click();
  await expect(page.locator('#extension-overlay-toggle')).not.toBeChecked();
  await closeSettingsPanels(page);
});

test('refreshes local font options for both main and extension subtitles', async ({ page }) => {
  await page.addInitScript(() => {
    window.queryLocalFonts = async () => [
      { family: 'MAW Test Sans' },
      { family: 'MAW Test Serif' },
    ];
  });
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'subtitle-style');

  const scanButton = page.locator('#subtitle-font-family-scan');
  await expect(scanButton).toBeEnabled();
  await scanButton.click();
  // 主字幕字体输入是 combobox：点开下拉后点击选项即写入并映射存储值。
  const fontInput = page.locator('#subtitle-font-family');
  await fontInput.click();
  const scannedOption = page.locator('#subtitle-font-family-options .font-combobox-option', { hasText: 'MAW Test Sans' });
  await expect(scannedOption).toHaveCount(1);
  await scannedOption.click();
  await page.locator('#extension-subtitle-font-family').selectOption('MAW Test Serif');
  const fontFamilies = await page.evaluate(() => ({
    main: document.getElementById('overlay-main-text').style.fontFamily,
    extension: document.getElementById('overlay-extension-text').style.fontFamily,
  }));
  expect(fontFamilies.main).toContain('MAW Test Sans');
  expect(fontFamilies.extension).toContain('MAW Test Serif');
});

test('localizes approved scanned font labels in both selectors', async ({ page }) => {
  await page.addInitScript(() => {
    window.queryLocalFonts = async () => [
      { family: 'Microsoft YaHei' },
      { family: 'SimSun' },
      { family: 'Source Han Sans SC' },
      { family: 'MAW Test Sans' },
    ];
  });
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'subtitle-style');
  await page.locator('#subtitle-font-family-scan').click();
  // 主字体 combobox 展示本地化显示名，副字体 select 用真实族名做 value。
  await page.locator('#subtitle-font-family').click();
  const mainLabels = await page.evaluate(() => Array.from(
    document.querySelectorAll('#subtitle-font-family-options .font-combobox-option'),
    (option) => option.textContent,
  ));
  const extensionValues = await page.evaluate(() => Array.from(
    document.getElementById('extension-subtitle-font-family').options,
    (option) => option.value,
  ));
  expect(mainLabels).toEqual(expect.arrayContaining([
    '微软雅黑', '宋体', '思源黑体', 'MAW Test Sans',
  ]));
  expect(extensionValues).toEqual(expect.arrayContaining([
    'Microsoft YaHei', 'SimSun', 'Source Han Sans SC', 'MAW Test Sans',
  ]));
  await page.locator('#subtitle-font-family-options .font-combobox-option', { hasText: '思源黑体' }).click();
  await page.locator('#extension-subtitle-font-family').selectOption('SimSun');
  await openSettingsPage(page, 'interface');
  await page.locator('#language-toggle').selectOption('en');
  await openSettingsPage(page, 'subtitle-style');
  await expect(page.locator('#subtitle-font-family')).toHaveValue('Source Han Sans SC');
  await expect(page.locator('#extension-subtitle-font-family option:checked')).toHaveText('SimSun');
  expect(await page.evaluate(() => ({
    main: document.getElementById('subtitle-font-family').value,
    extension: document.getElementById('extension-subtitle-font-family').value,
  }))).toEqual({ main: 'Source Han Sans SC', extension: 'SimSun' });
});



async function prepareAlignmentPage(page) {
  await disableOnboarding(page);
  await page.addInitScript(() => sessionStorage.setItem('maw.new-features.editor.session.v1', 'done'));
}

test.describe('binding sync conflict', () => {
  const row = (page, kind, text) => page.locator('.multi-cue-column.' + kind).filter({ hasText: text });
  const state = page => page.evaluate(() => ({
    cues: MaweState.segmentsFingerprint(),
    undo: MaweHistory.editorHistory.canUndo(), redo: MaweHistory.editorHistory.canRedo(),
    dirty: MaweServerSave.hasUnsavedProjectChanges(),
  }));
  const results = page => page.evaluate(() => {
    const multi = MaweBoot.DATA;
    return {
      cues: AsrEditorUtils.getExtensionTrack(multi).segments.map(cue => [cue.id, cue.start, cue.end]),
      links: multi.bindings.map(b => [b.source.segment_id, b.target.segment_id]),
    };
  });

  async function setup(page, { sync = true, conflict = true, bound = true, idleLink = false } = {}) {
    await prepareAlignmentPage(page);
    await page.goto(server.url);
    const main = [
      { id: 'primary0', start: 1000, end: 2500, text: 'primary0' },
      { id: 'primary1', start: 3000, end: 4500, text: 'primary1' },
    ];
    const secondary = [
      { id: 'sub0', start: 1150, end: 1800, text: 'sub0' },
      { id: 'sub1', start: conflict ? 2000 : 2500, end: conflict ? 2200 : 2700, text: 'sub1' },
      { id: 'sub2', start: conflict ? 2300 : 2800, end: 3200, text: 'sub2' },
      { id: 'sub3', start: 8000, end: 8050, text: 'sub3' },
    ];
    const project = {
      segments: main, waveform: generateWaveformPayload(12000),
      multi_subtitle: {
        schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
        tracks: [{ id: 'sub', role: 'extension', name: '译文', segments: secondary }],
        bindings: bound ? [{
          id: 'old', track_id: 'sub', main_segment_ids: ['primary1'], extension_segment_ids: ['sub1'],
          start_offset_ms: secondary[1].start - main[1].start, end_offset_ms: secondary[1].end - main[1].end,
        }] : [],
      },
    };
    if (idleLink) {
      // v2 has one secondary track. Keep the displaced partner outside the edited range.
      secondary.splice(3, 0, { id: 'sub4', start: 4000, end: 4550, text: 'sub4' });
      project.multi_subtitle.bindings.push({
        id: 'displaced', track_id: 'sub', main_segment_ids: ['primary0'], extension_segment_ids: ['sub4'],
        start_offset_ms: 3000, end_offset_ms: 2050,
      });
    }
    await dropFiles(page, [{
      name: 'sync.json', type: 'application/json', base64: Buffer.from(JSON.stringify(project)).toString('base64'),
    }]);
    await page.evaluate(sync => MaweSettings.updateEditorSettings({
      selectBoundSubtitlePair: false, multiSubtitleAutoSyncDuration: sync, autoSaveProject: false,
    }), sync);
    await row(page, 'main', 'primary0').click();
    await row(page, 'extension', 'sub0').click({ modifiers: ['ControlOrMeta'] });
  }

  for (const entry of ['keyboard', 'context menu']) {
    test(entry + ' confirms before writing, cancel is inert and one Undo restores links and times', async ({ page }) => {
      await setup(page);
      const before = await state(page);
      const invoke = async () => {
        if (entry === 'keyboard') return page.keyboard.press('g');
        await row(page, 'extension', 'sub0').click({ button: 'right' });
        await page.locator('#ctxmenu .item').filter({ hasText: '与选中的主字幕绑定' }).click();
      };
      let warning = '';
      page.once('dialog', async d => { warning = d.message(); await d.dismiss(); });
      await invoke();
      expect(warning).toContain('绑定');
      expect(warning).toContain('删除 1 条');
      expect(warning).toContain('裁短 1 条');
      expect(warning).toContain('解除 1 组绑定');
      expect(await state(page)).toEqual(before);
      page.once('dialog', async d => { await d.accept(); });
      await invoke();
      const expected = {
        cues: [['sub0', 1000, 2500], ['sub2', 2500, 3200], ['sub3', 8000, 8050]],
        links: [['primary0', 'sub0']],
      };
      expect(await results(page)).toEqual(expected);
      const notice = page.locator('.hint-card').filter({ hasText: '删除 1 条' });
      await expect(notice).toContainText('裁短 1 条');
      if (entry === 'keyboard') await page.keyboard.press('ControlOrMeta+z');
      else await notice.locator('.hint-undo').click();
      expect((await state(page)).cues).toBe(before.cues);
      await page.keyboard.press('ControlOrMeta+Shift+z');
      expect(await results(page)).toEqual(expected);
    });
  }

  for (const sync of [false, true]) {
    test(sync ? 'a non-overlap sync is silent and preserves short cues' : 'switching off automatic sync binds only', async ({ page }) => {
      await setup(page, { sync, conflict: !sync, bound: false });
      const before = await results(page);
      const warnings = [];
      page.on('dialog', async d => { warnings.push(d.message()); await d.dismiss(); });
      await page.keyboard.press('g');
      const expected = [...before.cues];
      if (sync) expected[0] = ['sub0', 1000, 2500];
      expect(await results(page)).toEqual({ cues: expected, links: [['primary0', 'sub0']] });
      expect(warnings).toEqual([]);
      await page.keyboard.press('ControlOrMeta+z');
      expect(await results(page)).toEqual(before);
    });
  }

  test('the automatic context-menu match cannot remove a neighbour without consent', async ({ page }) => {
    await setup(page, { bound: false });
    const before = await state(page);
    await row(page, 'extension', 'sub0').click();
    await row(page, 'extension', 'sub0').click({ button: 'right' });
    let warning = '';
    page.once('dialog', async d => { warning = d.message(); await d.dismiss(); });
    await page.locator('#ctxmenu .item').filter({ hasText: '绑定到主字幕' }).click();
    expect(warning).toContain('删除 1 条');
    expect(warning).not.toContain('解除');
    expect(await state(page)).toEqual(before);
  });

  test('a cancelled replacement keeps the previous pairing and its offsets', async ({ page }) => {
    await setup(page);
    await page.evaluate(() => {
      const link = MaweBoot.DATA.bindings[0];
      link.source.segment_id = 'primary0';
      MaweMultiSubtitleCore.syncBindingOffsets();
      MaweCuePanel.renderAll();
    });
    const before = await state(page);
    let warning = '';
    page.once('dialog', async d => { warning = d.message(); await d.dismiss(); });
    await page.keyboard.press('g');
    expect(warning).toContain('删除 1 条');
    expect((await results(page)).links).toEqual([['primary0', 'sub1']]);
    expect(await state(page)).toEqual(before);
  });

  test('G counts a displaced pair once when the previous partner is also deleted', async ({ page }) => {
    await setup(page);
    await page.evaluate(() => {
      MaweBoot.DATA.bindings[0].source.segment_id = 'primary0';
      MaweMultiSubtitleCore.syncBindingOffsets();
    });
    const before = await state(page);
    let warning = '';
    page.once('dialog', async d => { warning = d.message(); await d.accept(); });
    await page.keyboard.press('g');
    expect(warning).toContain('删除 1 条');
    expect(warning).toContain('替换已有绑定 1 组');
    expect(warning).not.toContain('解除 1 组绑定');
    expect((await results(page)).links).toEqual([['primary0', 'sub0']]);
    await page.keyboard.press('ControlOrMeta+z');
    expect((await state(page)).cues).toBe(before.cues);
  });

  for (const [sync, conflict] of [[true, true], [true, false], [false, false]]) {
    test('G discloses a displaced pairing outside the edited range, sync=' + sync + ' conflict=' + conflict, async ({ page }) => {
      await setup(page, { sync, conflict, idleLink: true });
      const before = await state(page);
      const original = await results(page);
      expect(original.links).toContainEqual(['primary0', 'sub4']);
      const idle = () => page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.find(cue => cue.id === 'sub4')?.text);
      const warnings = [];
      page.on('dialog', async d => {
        warnings.push(d.message());
        await (warnings.length === 1 ? d.dismiss() : d.accept());
      });
      await page.keyboard.press('g');
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('替换已有绑定 1 组');
      if (conflict) {
        expect(warnings[0]).toContain('删除 1 条');
        expect(warnings[0]).toContain('因删除解除 1 组绑定');
      } else {
        expect(warnings[0]).not.toMatch(/删除|裁短|解除 1 组绑定/);
      }
      if (!sync) expect(warnings[0]).not.toContain('同步时长');
      expect(await state(page)).toEqual(before);
      await page.keyboard.press('g');
      expect(warnings).toEqual([warnings[0], warnings[0]]);
      const after = await results(page);
      expect(after.links).toEqual(conflict ? [['primary0', 'sub0']] : [['primary1', 'sub1'], ['primary0', 'sub0']]);
      expect(await idle()).toBe('sub4');
      if (!sync) expect(after.cues).toEqual(original.cues);
      const notice = page.locator('.hint-card').filter({ hasText: '替换已有绑定 1 组' });
      if (conflict) await expect(notice).toContainText('因删除解除 1 组绑定');
      if (!sync) await expect(notice).not.toContainText('同步时长');
      await notice.locator('.hint-undo').click();
      expect((await state(page)).cues).toBe(before.cues);
    });
  }

  test('changing sync settings invalidates the explicit rebind before any writes', async ({ page }) => {
    await setup(page, { sync: false, idleLink: true, conflict: false });
    const before = await state(page);
    await page.evaluate(() => {
      window.MAWE_I18N.applyLanguage('en');
      window.confirm = text => {
        document.body.dataset.warning = text;
        MaweSettings.updateEditorSettings({ multiSubtitleAutoSyncDuration: true });
        return true;
      };
    });
    await page.keyboard.press('g');
    await expect(page.locator('body')).toHaveAttribute('data-warning', /Replace existing bindings: 1/);
    expect(await state(page)).toEqual(before);
  });

  test('the same one-to-one pairing does not prompt about displacement', async ({ page }) => {
    await setup(page, { conflict: false, bound: false });
    await page.keyboard.press('g');
    const warnings = [];
    page.on('dialog', async d => { warnings.push(d.message()); await d.dismiss(); });
    await page.keyboard.press('g');
    expect(warnings).toEqual([]);
    expect((await results(page)).links).toEqual([['primary0', 'sub0']]);
  });

  test('changing selection during confirmation cannot create a stale binding', async ({ page }) => {
    await setup(page);
    const before = await state(page);
    await page.evaluate(() => {
      window.MAWE_I18N.applyLanguage('en');
      window.confirm = text => {
        document.body.dataset.warning = text;
        MaweSelection.selectOnly(1);
        return true;
      };
    });
    await page.keyboard.press('g');
    await expect(page.locator('body')).toHaveAttribute('data-warning', /Trim: 1.*Delete: 1.*Unlink: 1/);
    expect(await state(page)).toEqual(before);
  });
});

test.describe('alignment scope', () => {
  const cue = (page, index) => page.locator('.multi-cue-column.extension').filter({ hasText: 'sub' + index });
  const menu = page => page.locator('#ctxmenu .item').filter({ hasText: /对齐|Align/ });
  const state = page => page.evaluate(() => ({
    project: MaweState.segmentsFingerprint(),
    undo: MaweHistory.editorHistory.canUndo(), redo: MaweHistory.editorHistory.canRedo(),
    dirty: MaweServerSave.hasUnsavedProjectChanges(),
  }));
  const ranges = page => page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments
    .map(s => [s.text, s.start, s.end]));

  async function loadAlignmentProject(page, mainRanges, secondaryRanges) {
    await prepareAlignmentPage(page);
    await page.goto(server.url);
    const cues = (prefix, rows) => rows.map(([start, end], i) => ({
      id: prefix + i, text: prefix + i, start, end, items: [],
    }));
    const main = cues('main', mainRanges);
    const secondary = cues('sub', secondaryRanges);
    const project = {
      segments: main, waveform: generateWaveformPayload(12000),
      multi_subtitle: {
        schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
        tracks: [{ id: 'sub', role: 'extension', name: '译文', segments: secondary }],
        bindings: [0, 1, 2].map(i => ({
          id: 'link' + i, track_id: 'sub', main_segment_ids: [main[i].id],
          extension_segment_ids: [secondary[i].id],
          start_offset_ms: secondary[i].start - main[i].start,
          end_offset_ms: secondary[i].end - main[i].end,
        })),
      },
    };
    await dropFiles(page, [{
      name: 'alignment.json', type: 'application/json', base64: Buffer.from(JSON.stringify(project)).toString('base64'),
    }]);
  }

  async function setup(page, conflict, shortCue = null) {
    await loadAlignmentProject(page, [[1000, 2500], [3000, 4500], [5000, 6500], [7000, 8500]], [
      [1150, 1700], conflict ? [2000, 2200] : [3000, 4500],
      [5150, 6100], conflict ? [6200, 7100] : [6500, 7100],
      ...(shortCue ? [shortCue] : []),
    ]);
    await cue(page, 0).click();
    await cue(page, 2).click({ modifiers: ['ControlOrMeta'] });
    await expect(page.locator('#sel-count')).toHaveText('4');
  }

  for (const source of ['keyboard', 'menu', 'right-click linked row', 'linked only']) {
    test(source + ' respects explicit secondary selection when the editor tracks linked rows', async ({ page }) => {
      await setup(page, false);
      await page.locator('.multi-cue-column.main').filter({ hasText: 'main0' }).click();
      if (source !== 'linked only') await cue(page, 2).click({ modifiers: ['ControlOrMeta'] });
      const before = await ranges(page);
      if (source === 'keyboard' || source === 'linked only') await page.keyboard.press('h');
      else {
        await cue(page, source === 'menu' ? 2 : 0).click({ button: 'right' });
        await expect(menu(page)).not.toContainText('选中');
        await menu(page).click();
      }
      const after = before.slice();
      if (source === 'right-click linked row') after[0] = ['sub0', 1000, 2500];
      if (source !== 'linked only' && source !== 'right-click linked row') {
        after[2] = ['sub2', 5000, 6500];
      }
      expect(await ranges(page)).toEqual(after);
      if (source === 'linked only') expect((await state(page)).undo).toBe(false);
    });
  }

  test('batch menu matches H and does not prompt on touching edges', async ({ page }) => {
    await setup(page, false);
    const dialogs = [];
    page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
    const before = await ranges(page);
    await cue(page, 2).click({ button: 'right' });
    await expect(menu(page)).toContainText('选中');
    await menu(page).click();
    await expect(page.locator('#hint-stack')).toContainText('已批量对齐 2 条副字幕');
    const after = [['sub0', 1000, 2500], before[1], ['sub2', 5000, 6500], before[3]];
    expect(await ranges(page)).toEqual(after);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await ranges(page)).toEqual(before);
    // Undo may restore the selection, but the following clicks make the two targets explicit.
    await cue(page, 0).click();
    await cue(page, 2).click({ modifiers: ['ControlOrMeta'] });
    await page.keyboard.press('h');
    expect(await ranges(page)).toEqual(after);
    expect(dialogs).toEqual([]);
  });

  for (const trimNeighbor of [false, true]) {
    test('counts a trimmed alignment target' + (trimNeighbor ? ' and its unselected neighbor' : ' alone'), async ({ page }) => {
      // The 50 ms primary cue imports intact. Its 100 ms minimum secondary range overlaps the next target.
      const neighborStart = trimNeighbor ? 4300 : 5150;
      await loadAlignmentProject(page, [[1000, 1050], [1050, 4500], [5000, 6500]], [
        [1150, 1700], [2700, 4100], [neighborStart, 6100],
      ]);
      await cue(page, 0).click();
      await cue(page, 1).click({ modifiers: ['ControlOrMeta'] });
      const before = await state(page);
      const count = trimNeighbor ? 2 : 1;
      let warning;
      page.once('dialog', async dialog => { warning = dialog.message(); await dialog.accept(); });
      await page.keyboard.press('h');
      expect(warning).toContain(`裁短 ${count} 条副字幕。`);
      expect(await ranges(page)).toEqual([
        ['sub0', 1000, 1100], ['sub1', 1100, 4500], ['sub2', trimNeighbor ? 4500 : 5150, 6100],
      ]);
      const notice = page.locator('.hint-card').filter({ hasText: '已批量对齐 2 条副字幕' });
      await expect(notice).toContainText(`挤压 ${count} 条副字幕`);
      await notice.locator('.hint-undo').click();
      expect((await state(page)).project).toEqual(before.project);
    });
  }

  for (const conflict of [false, true]) {
    test('keeps an unrelated 50 ms subtitle intact ' + (conflict ? 'after confirmation' : 'without prompting'), async ({ page }) => {
      await setup(page, conflict, [8000, 8050]);
      const shortCue = () => page.evaluate(() => MaweMultiSubtitleCore.getActiveExtensionTrack()
        .segments.find(cue => cue.id === 'sub4'));
      const original = await shortCue();
      expect(original).toMatchObject({ start: 8000, end: 8050 });
      const warnings = [];
      page.on('dialog', async dialog => { warnings.push(dialog.message()); await dialog.accept(); });
      await page.keyboard.press('h');
      expect(warnings).toEqual(conflict ? [expect.stringContaining('删除 1 条')] : []);
      expect((await ranges(page))[0]).toEqual(['sub0', 1000, 2500]);
      expect(await shortCue()).toEqual(original);
      await page.keyboard.press('ControlOrMeta+z');
      expect(await shortCue()).toEqual(original);
      await page.keyboard.press('ControlOrMeta+Shift+z');
      expect(await shortCue()).toEqual(original);
    });
  }

  for (const source of ['menu', 'keyboard']) {
    test(source + ' reports both collision counts, cancels cleanly, and restores bindings in one undo', async ({ page }) => {
      await setup(page, true);
      const before = await state(page);
      const originalRanges = await ranges(page);
      const invoke = async () => {
        if (source === 'keyboard') return page.keyboard.press('h');
        await cue(page, 2).click({ button: 'right' });
        await menu(page).click();
      };
      let warning;
      page.once('dialog', async dialog => { warning = dialog.message(); await dialog.dismiss(); });
      await invoke();
      expect(warning).toContain('裁短 1 条');
      expect(warning).toContain('删除 1 条');
      expect(warning).toContain('解除 1 组绑定');
      expect(await state(page)).toEqual(before);
      await expect(page.locator('#sel-count')).toHaveText('4');
      await page.evaluate(() => window.MAWE_I18N.applyLanguage('en'));
      page.once('dialog', async dialog => { warning = dialog.message(); await dialog.accept(); });
      await invoke();
      expect(warning).toContain('Trim: 1');
      expect(warning).toContain('Delete: 1');
      expect(await ranges(page)).toEqual([['sub0', 1000, 2500], ['sub2', 5000, 6500], ['sub3', 6500, 7100]]);
      expect(await page.evaluate(() => MaweBoot.DATA.bindings.length)).toBe(2);
      await page.keyboard.press('ControlOrMeta+z');
      expect(await ranges(page)).toEqual(originalRanges);
      expect((await state(page)).project).toEqual(before.project);
      await page.keyboard.press('ControlOrMeta+Shift+z');
      expect((await ranges(page)).length).toBe(3);
    });
  }

  test('mixed binding selection aligns only bound cues even when opening the menu on the unbound member', async ({ page }) => {
    await setup(page, false);
    await cue(page, 3).click({ modifiers: ['ControlOrMeta'] });
    const before = await ranges(page);
    await cue(page, 3).click({ button: 'right' });
    await menu(page).click();
    await expect(page.locator('#hint-stack')).toContainText('跳过 1 条未绑定副字幕');
    expect(await ranges(page)).toEqual([['sub0', 1000, 2500], before[1], ['sub2', 5000, 6500], before[3]]);
  });

  test('right click outside the selection aligns only the clicked cue; a stale menu is inert', async ({ page }) => {
    await setup(page, false);
    await page.evaluate(() => {
      MaweMultiSubtitleCore.getActiveExtensionTrack().segments[1].start = 3100;
      MaweCuePanel.renderAll();
    });
    const before = await ranges(page);
    await cue(page, 1).click({ button: 'right' });
    await expect(menu(page)).not.toContainText('选中');
    await menu(page).click();
    expect(await ranges(page)).toEqual([before[0], ['sub1', 3000, 4500], before[2], before[3]]);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await ranges(page)).toEqual(before);
    await cue(page, 2).click({ button: 'right' });
    await page.evaluate(() => MaweSelection.selectOnlyExtension(1));
    await menu(page).click();
    await expect(page.locator('#hint-stack')).toContainText('请重新对齐');
    expect(await ranges(page)).toEqual(before);
  });

  test('confirming an overlap can be undone with one click on the matching notice', async ({ page }) => {
    await setup(page, true);
    const before = await state(page);
    page.once('dialog', async dialog => { await dialog.accept(); });
    await page.keyboard.press('h');
    await page.locator('.hint-card').filter({ hasText: '删除 1 条副字幕' }).locator('.hint-undo').click();
    expect((await state(page)).project).toEqual(before.project);
  });

  for (const kind of ['selection', 'content', 'project']) {
    test('discards a stale confirmation after a change in ' + kind, async ({ page }) => {
      await setup(page, true);
      const before = await state(page);
      const originalRanges = await ranges(page);
      await page.evaluate(kind => {
        window.confirm = () => {
          if (kind === 'selection') MaweSelection.selectOnlyExtension(1);
          if (kind === 'content') AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'changed externally';
          if (kind === 'project') MaweBoot.DATA.tracks = structuredClone(MaweBoot.DATA.tracks);
          return true;
        };
      }, kind);
      await page.keyboard.press('h');
      await expect(page.locator('#hint-stack')).toContainText('请重新对齐');
      expect(await ranges(page)).toEqual(originalRanges);
      expect((await state(page)).undo).toBe(before.undo);
    });
  }
});

test('aligns a bound extension cue to the main subtitle range from its context menu', async ({ page }) => {
  await prepareAlignmentPage(page);
  await importPair(page);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const row = page.locator('.multi-dual-cue').filter({ hasText: 'Hello world.' });
  const extensionColumn = row.locator('.multi-cue-column.extension');
  await expect(extensionColumn.locator('.time')).toHaveText('00:00.050 → 00:01.950');
  await extensionColumn.click({ button: 'right' });
  await page.locator('#ctxmenu .item').filter({ hasText: '对齐主字幕时间范围' }).click();
  await expect(row.locator('.multi-cue-column.extension .time')).toHaveText('00:00.000 → 00:02.000');

  await page.keyboard.press('ControlOrMeta+z');
  await expect(row.locator('.multi-cue-column.extension .time')).toHaveText('00:00.050 → 00:01.950');
});

test('aligns multiple selected extension cues with H and undoes the batch once', async ({ page }) => {
  await prepareAlignmentPage(page);
  await importPair(page);
  await page.locator('#multi-subtitle-import-result-confirm').click();

  const first = page.locator('.multi-cue-column.extension').filter({ hasText: '你好，世界。' });
  const second = page.locator('.multi-cue-column.extension').filter({ hasText: '第二句。' });
  await first.click();
  await second.click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('#sel-count')).toHaveText('4');

  await page.keyboard.press('h');
  await expect(page.locator('#hint-stack')).toContainText('已批量对齐 2 条副字幕');
  await expect(first.locator('.time')).toHaveText('00:00.000 → 00:02.000');
  await expect(second.locator('.time')).toHaveText('00:03.000 → 00:05.000');

  await page.keyboard.press('ControlOrMeta+z');
  await expect(first.locator('.time')).toHaveText('00:00.050 → 00:01.950');
  await expect(second.locator('.time')).toHaveText('00:03.050 → 00:04.950');
});

test('keeps the main range fixed and removes a fully covered extension cue on H alignment', async ({ page }) => {
  await prepareAlignmentPage(page);
  page.once('dialog', async dialog => { await dialog.accept(); });
  const project = {
    segments: [
      { id: 'main-001', start: 1000, end: 4000, text: '主字幕', items: [] },
      { id: 'main-002', start: 5000, end: 6000, text: '下一条主字幕', items: [] },
    ],
    waveform: generateWaveformPayload(8000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [
          { id: 'extension-001', start: 1100, end: 1900, text: 'bound extension' },
          { id: 'extension-002', start: 2500, end: 3000, text: 'overlapping extension' },
        ],
      }],
      bindings: [{
        id: 'binding-001', track_id: 'extension-1',
        main_segment_ids: ['main-001'], extension_segment_ids: ['extension-001'],
        start_offset_ms: 100, end_offset_ms: -2100,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'h-overlap-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const extension = page.locator('.multi-cue-column.extension').filter({ hasText: 'bound extension' });
  await extension.click();
  await page.keyboard.press('h');
  await expect(page.locator('#hint-stack')).toContainText('删除 1 条副字幕');
  expect(await page.evaluate(() => ({
    main: [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end],
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]),
    bindings: MaweBoot.DATA.bindings.map((binding) => [binding.target.segment_id]),
  }))).toEqual({
    main: [1000, 4000],
    extension: [[1000, 4000]],
    bindings: [['extension-001']],
  });
});

test('keeps the longer remaining side and restores extension time order after H alignment', async ({ page }) => {
  await prepareAlignmentPage(page);
  page.once('dialog', async dialog => { await dialog.accept(); });
  const project = {
    segments: [{ id: 'main-001', start: 2000, end: 3000, text: '主字幕', items: [] }],
    waveform: generateWaveformPayload(6000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [
          { id: 'extension-001', start: 1000, end: 4500, text: 'longer remaining side' },
          { id: 'extension-002', start: 5000, end: 5500, text: 'bound extension' },
        ],
      }],
      bindings: [{
        id: 'binding-001', track_id: 'extension-1',
        main_segment_ids: ['main-001'], extension_segment_ids: ['extension-002'],
        start_offset_ms: 3000, end_offset_ms: 2500,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'h-order-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  await page.locator('.multi-cue-column.extension').filter({ hasText: 'bound extension' }).click();
  await page.keyboard.press('h');
  await expect(page.locator('#hint-stack')).toContainText('挤压 1 条副字幕');
  expect(await page.evaluate(() => ({
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => [segment.id, segment.start, segment.end]),
    bindings: MaweBoot.DATA.bindings.map((binding) => [binding.target.segment_id]),
  }))).toEqual({
    extension: [
      ['extension-002', 2000, 3000],
      ['extension-001', 3000, 4500],
    ],
    bindings: [['extension-002']],
  });
});

test('keeps the main range fixed when its extension follower hits another extension cue', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-001', start: 1000, end: 3000, text: '主字幕', items: [] }],
    waveform: generateWaveformPayload(6000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [
          { id: 'extension-001', start: 1000, end: 2000, text: 'bound extension' },
          { id: 'extension-002', start: 2500, end: 4000, text: 'blocking extension' },
        ],
      }],
      bindings: [{
        id: 'binding-001', track_id: 'extension-1',
        main_segment_ids: ['main-001'], extension_segment_ids: ['extension-001'],
        start_offset_ms: 0, end_offset_ms: -1000,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'main-follower-overlap-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const mainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  const handle = mainBlock.locator('.waveform-cue-handle.right');
  const row = mainBlock.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const [handleBox, rowBox, rowStart, rowEnd] = await Promise.all([
    handle.boundingBox(),
    row.boundingBox(),
    row.getAttribute('data-start-ms'),
    row.getAttribute('data-end-ms'),
  ]);
  if (!handleBox || !rowBox || rowStart == null || rowEnd == null) {
    throw new Error('主字幕右边界没有有效波形布局');
  }
  const targetMs = 3800;
  const targetX = rowBox.x + ((targetMs - Number(rowStart)) / (Number(rowEnd) - Number(rowStart))) * rowBox.width;
  const centerY = handleBox.y + handleBox.height / 2;
  await page.mouse.move(handleBox.x + handleBox.width / 2, centerY);
  await page.mouse.down();
  await page.mouse.move(targetX, centerY, { steps: 4 });
  await page.mouse.up();

  await expect(page.locator('#hint-stack')).toContainText('已裁短 1 条副字幕');
  const timing = await page.evaluate(() => ({
    main: [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end],
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]),
  }));
  expect(timing.main[0]).toBe(1000);
  expect(timing.main[1]).toBeGreaterThan(3000);
  expect(timing.extension[0][0]).toBe(1000);
  expect(timing.extension[0][1]).toBe(timing.extension[1][0]);
  expect(timing.extension[1][1]).toBe(4000);
  expect(timing.extension[0][1]).toBe(timing.main[1] - 1000);
});

test('lets an extension drag move only the extension cue beyond the main-track boundary', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 1000, end: 3000, text: '主字幕', items: [] },
      { id: 'main-002', start: 3200, end: 5000, text: '下一条主字幕', items: [] },
    ],
    waveform: generateWaveformPayload(6000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [{ id: 'extension-001', start: 1000, end: 2000, text: 'bound extension' }],
      }],
      bindings: [{
        id: 'binding-001', track_id: 'extension-1',
        main_segment_ids: ['main-001'], extension_segment_ids: ['extension-001'],
        start_offset_ms: 0, end_offset_ms: -1000,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'extension-boundary-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const block = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  const handle = block.locator('.waveform-cue-handle.right');
  await expect(handle).toBeVisible();
  const row = block.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const [handleBox, rowBox, rowStart, rowEnd] = await Promise.all([
    handle.boundingBox(),
    row.boundingBox(),
    row.getAttribute('data-start-ms'),
    row.getAttribute('data-end-ms'),
  ]);
  if (!handleBox || !rowBox || rowStart == null || rowEnd == null) {
    throw new Error('副字幕右边界没有有效波形布局');
  }
  const targetMs = 4000;
  const targetX = rowBox.x + ((targetMs - Number(rowStart)) / (Number(rowEnd) - Number(rowStart))) * rowBox.width;
  const centerY = handleBox.y + handleBox.height / 2;
  await page.mouse.move(handleBox.x + handleBox.width / 2, centerY);
  await page.mouse.down();
  await page.mouse.move(targetX, centerY, { steps: 4 });
  await page.mouse.up();

  await expect.poll(() => page.evaluate(() => [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end]))
    .toEqual([1000, 3000]);
  const timing = await page.evaluate(() => ({
    main: [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end],
    extension: [AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].end],
  }));
  expect(timing.main).toEqual([1000, 3000]);
  expect(timing.extension[0]).toBe(1000);
  expect(timing.extension[1]).toBeGreaterThan(3000);
  await expect(page.locator('#hint-stack')).not.toContainText('限制副字幕拖动');
});

test('opens the extension-only split dialog from the waveform context menu and undoes it', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 1000, end: 3000, text: 'Main sentence.', items: [] },
    ],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: '中文', language: 'zh', split_mode: 'continuous',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-001', start: 1050, end: 2950, text: '这是一条副字幕。' }],
      }],
      bindings: [{
        id: 'binding-001', track_id: 'extension-1',
        main_segment_ids: ['main-001'], extension_segment_ids: ['extension-001'],
        start_offset_ms: 50, end_offset_ms: -50,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'extension-split-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  await expect(extensionBlock).toBeVisible();
  // 右键位置由块几何推导（块中部 → 字幕中点切点）：固定像素在波形面板变窄后
  // 会把切点推到字幕末尾附近，右侧不足 100ms 时弹窗无法自动提交。
  const blockBox = await waitForLayoutBox(extensionBlock, '副字幕块没有布局');
  await extensionBlock.click({ button: 'right', position: { x: Math.round(blockBox.width / 2), y: 10 } });
  await page.locator('#ctxmenu .item').filter({ hasText: '在鼠标位置拆分' }).click();

  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-title')).toHaveText('选择副字幕拆分点');
  await expect(page.locator('#multi-subtitle-split-main-lane')).toBeHidden();
  await expect(page.locator('#multi-subtitle-split-preview')).toContainText(' / ');
  await expect(page.locator('#multi-subtitle-split-preview')).toContainText('副：');
  await expect(page.locator('#multi-subtitle-split-preview')).not.toContainText('✂️');
  await expect(page.locator('#multi-subtitle-split-auto-submit')).toBeChecked();
  await page.locator('#multi-subtitle-split-text .multi-subtitle-split-gap').first().evaluate((element) => element.click());
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  await expect(page.locator('.waveform-cue-block[data-track="extension"]')).toHaveCount(2);
  await expect(page.locator('.multi-cue-column.extension.unbound')).toHaveCount(2);

  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.waveform-cue-block[data-track="extension"]')).toHaveCount(1);
  await expect(page.locator('.multi-cue-column.extension.unbound')).toHaveCount(0);
});

test('renders one scissors marker per word-space split and trims the split text', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-word-001', start: 1000, end: 3000, text: '主字幕' }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-word-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-word-001', start: 1000, end: 3000, text: 'A B C' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'word-split-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  await expect(extensionBlock).toBeVisible();
  // 右键取块内 1/4 处（切点约 1500ms，明显更靠近第一个空格断点）：
  // 固定像素在波形面板变窄后会使初始断点偏向第二个空格。
  const blockBox = await waitForLayoutBox(extensionBlock, '副字幕块没有布局');
  await extensionBlock.click({ button: 'right', position: { x: Math.round(blockBox.width * 0.25), y: 10 } });
  await page.locator('#ctxmenu .item').filter({ hasText: '在鼠标位置拆分' }).click();
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  const splitText = page.locator('#multi-subtitle-split-text');
  await expect(splitText.locator('.multi-subtitle-split-gap')).toHaveCount(2);
  expect(await splitText.evaluate((element) => element.textContent)).toBe('A B C');
  expect(await splitText.locator('.multi-subtitle-split-gap').evaluateAll((gaps) => gaps.map((gap) => ({
    text: gap.textContent,
    active: gap.classList.contains('active'),
  })))).toEqual([
    { text: ' ', active: true },
    { text: ' ', active: false },
  ]);
  expect(await splitText.locator('.multi-subtitle-split-gap').first().evaluate((gap) => {
    const style = getComputedStyle(gap, '::before');
    return { content: style.content, color: style.color, opacity: style.opacity };
  })).toMatchObject({ content: '"✂️"', opacity: '1' });

  await splitText.locator('.multi-subtitle-split-gap').first().evaluate((element) => element.click());
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  expect(await page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => segment.text)))
    .toEqual(['A', 'B C']);
});

test('renders a scissors marker for a symbol-connected word split', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-symbol-001', start: 1000, end: 3000, text: '主字幕' }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-symbol-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-symbol-001', start: 1000, end: 3000, text: 'the story—you' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'symbol-split-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  await expect(extensionBlock).toBeVisible();
  // 右键取块内 1/4 处（切点约 1500ms，靠近开头断点）：固定像素在波形面板
  // 变窄后可能把初始断点推到 offset 10，导致下面的「未激活」断言抖动。
  const blockBox = await waitForLayoutBox(extensionBlock, '副字幕块没有布局');
  await extensionBlock.click({ button: 'right', position: { x: Math.round(blockBox.width * 0.25), y: 10 } });
  await page.locator('#ctxmenu .item').filter({ hasText: '在鼠标位置拆分' }).click();
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  const splitText = page.locator('#multi-subtitle-split-text');
  const gaps = splitText.locator('.multi-subtitle-split-gap');
  await expect(gaps).toHaveCount(3);
  expect(await splitText.evaluate((element) => element.textContent)).toBe('the story—you');
  expect(await gaps.evaluateAll((elements) => elements.map((gap) => ({
    offset: Number(gap.dataset.offset), text: gap.textContent,
  })))).toEqual([
    { offset: 4, text: ' ' },
    { offset: 9, text: '' },
    { offset: 10, text: '' },
  ]);
  const symbolGap = splitText.locator('.multi-subtitle-split-gap[data-offset="10"]');
  await expect(symbolGap).not.toHaveClass(/active/);
  const inactiveBox = await symbolGap.boundingBox();
  await symbolGap.hover();
  await expect(symbolGap).toHaveClass(/active/);
  const activeBox = await symbolGap.boundingBox();
  if (!inactiveBox || !activeBox) throw new Error('连接符断点没有可测量的布局盒子');
  expect(activeBox.width).toBeGreaterThan(inactiveBox.width * 2);
  expect(await symbolGap.evaluate((gap) => {
    const style = getComputedStyle(gap, '::before');
    return { content: style.content, opacity: style.opacity };
  })).toEqual({ content: '"✂️"', opacity: '1' });

  await symbolGap.evaluate((element) => element.click());
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  expect(await page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => segment.text)))
    .toEqual(['the story—', 'you']);
});

test('renders a post-period word split without dropping the period', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-period-001', start: 1000, end: 3000, text: '主字幕' }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-period-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-period-001', start: 1000, end: 3000, text: 'quickly.And' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'period-split-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  await expect(extensionBlock).toBeVisible();
  // 右键取块内 1/4 处：固定像素在波形面板变窄后可能让切点逼近字幕末尾，
  // 使切点不再满足两侧各 100ms，弹窗无法自动提交。
  const blockBox = await waitForLayoutBox(extensionBlock, '副字幕块没有布局');
  await extensionBlock.click({ button: 'right', position: { x: Math.round(blockBox.width * 0.25), y: 10 } });
  await page.locator('#ctxmenu .item').filter({ hasText: '在鼠标位置拆分' }).click();
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  const splitText = page.locator('#multi-subtitle-split-text');
  const gaps = splitText.locator('.multi-subtitle-split-gap');
  await expect(gaps).toHaveCount(1);
  expect(await gaps.evaluateAll((elements) => elements.map((gap) => Number(gap.dataset.offset))))
    .toEqual([8]);
  expect(await splitText.evaluate((element) => element.textContent)).toBe('quickly.And');

  await gaps.first().click();
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  expect(await page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => segment.text)))
    .toEqual(['quickly.', 'And']);
});

test('renders one scissors marker for a continuous split across repeated spaces', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-continuous-001', start: 1000, end: 3000, text: '主字幕' }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-continuous-1', role: 'extension', name: '中文', language: 'zh', split_mode: 'continuous',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-continuous-001', start: 1000, end: 3000, text: '甲  乙' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'continuous-split-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  await extensionBlock.click({ button: 'right', position: { x: 120, y: 10 } });
  await page.locator('#ctxmenu .item').filter({ hasText: '在鼠标位置拆分' }).click();
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  const splitText = page.locator('#multi-subtitle-split-text');
  await expect(splitText.locator('.multi-subtitle-split-gap')).toHaveCount(1);
  expect(await splitText.evaluate((element) => element.textContent)).toBe('甲  乙');
  expect(await splitText.locator('.multi-subtitle-split-gap').textContent()).toBe('  ');
  await expect(splitText.locator('.multi-subtitle-split-gap').first()).toHaveClass(/active/);
  expect(await splitText.locator('.multi-subtitle-split-gap').first().evaluate((gap) => {
    const style = getComputedStyle(gap, '::before');
    return { content: style.content, opacity: style.opacity };
  })).toEqual({ content: '"✂️"', opacity: '1' });

  await splitText.locator('.multi-subtitle-split-gap').first().evaluate((element) => element.click());
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  expect(await page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => segment.text)))
    .toEqual(['甲', '乙']);
});

test('keeps only the left text in the first main cue after a linked word split', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-word-linked-001', start: 1000, end: 5000, text: '说实话 那是因为确实如此' }],
    waveform: generateWaveformPayload(8000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      main_split_mode: 'word',
      tracks: [{
        id: 'extension-word-linked-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-word-linked-001', start: 1000, end: 5000, text: 'to be honest because it is.' }],
      }],
      bindings: [{
        id: 'binding-word-linked-001', track_id: 'extension-word-linked-1',
        main_segment_ids: ['main-word-linked-001'], extension_segment_ids: ['extension-word-linked-001'],
        start_offset_ms: 0, end_offset_ms: 0,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'linked-word-split-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const mainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  await mainBlock.click({ button: 'right', position: { x: 150, y: 10 } });
  await page.locator('#ctxmenu .item').filter({ hasText: '按音频位置拆分' }).click();
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-split-auto-submit').uncheck();
  await page.locator('#multi-subtitle-split-main-text .multi-subtitle-split-gap').first().click();
  await page.locator('#multi-subtitle-split-text .multi-subtitle-split-gap').first().click();
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => segment.text)))
    .toEqual(['说实话', '那是因为确实如此']);
});

test('offers extension cue creation on the empty extension lane and makes it undoable', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-001', start: 1000, end: 2000, text: '主字幕', items: [] },
    ],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-001', start: 1050, end: 1950, text: 'translation' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'extension-create-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  await page.locator('.multi-cue-column.extension').filter({ hasText: 'translation' }).click();
  await expect(page.locator('#cue-panel-target')).toHaveText('副字幕');
  const row = page.locator('.waveform-row.multi-subtitle-row').first();
  const box = await row.boundingBox();
  if (!box) throw new Error('双 lane 波形行没有布局');
  await page.mouse.click(box.x + box.width * 0.8, box.y + box.height - 2, { button: 'right' });
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '创建副字幕' })).toBeVisible();
  await page.locator('#ctxmenu .item').filter({ hasText: '创建副字幕' }).click();
  await expect(page.locator('.waveform-cue-block[data-track="extension"]')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('.waveform-cue-block[data-track="extension"]')).toHaveCount(1);
});

test('uses the waveform lane to choose blank-area context-menu semantics', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-001', start: 1000, end: 3000, text: '主字幕', items: [] }],
    waveform: generateWaveformPayload(7000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-001', start: 4000, end: 5000, text: '副字幕' }],
      }],
      bindings: [],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'blank-lane-semantics-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const row = page.locator('.waveform-row.multi-subtitle-row').first();
  const box = await waitForLayoutBox(row, '双 lane 波形行没有布局');
  const rowStart = Number(await row.getAttribute('data-start-ms'));
  const rowEnd = Number(await row.getAttribute('data-end-ms'));
  const extensionBlock = await waitForLayoutBox(
    row.locator('.waveform-cue-block[data-track="extension"]').first(),
    '副字幕波形块没有布局',
  );
  const mainBlock = await waitForLayoutBox(
    row.locator('.waveform-cue-block[data-track="main"]').first(),
    '主字幕波形块没有布局',
  );
  if (!Number.isFinite(rowStart) || !Number.isFinite(rowEnd)) {
    throw new Error('双 lane 波形行没有有效布局');
  }
  const x = box.x + ((2000 - rowStart) / (rowEnd - rowStart)) * box.width;
  const extensionY = extensionBlock.y + extensionBlock.height / 2;

  // 右键落在副字幕 lane 的空白处时，创建动作按当前 lane 判定；两条轨道
  // 的拆分入口则按鼠标时间分别显示，当前没有对应字幕时置灰。
  await page.mouse.click(x, extensionY, { button: 'right' });
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '创建副字幕' })).toBeVisible();
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '按音频位置拆分主字幕' })).toBeVisible();
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '按音频位置拆分主字幕' })).not.toHaveClass(/disabled/);
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '按音频位置拆分副字幕' })).toHaveClass(/disabled/);
  await page.keyboard.press('Escape');

  // 同一行的主字幕 lane 空白处仍按主轨处理；两条轨道仍保留拆分入口，
  // 但当前位置没有字幕时不可用。
  const mainBlankX = box.x + ((3500 - rowStart) / (rowEnd - rowStart)) * box.width;
  const mainY = mainBlock.y + mainBlock.height / 2;
  await page.mouse.click(mainBlankX, mainY, { button: 'right' });
  const mainSplitItem = page.locator('#ctxmenu .item').filter({ hasText: '按音频位置拆分主字幕' });
  await expect(mainSplitItem).toHaveClass(/disabled/);
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '按音频位置拆分副字幕' })).toHaveClass(/disabled/);
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '创建字幕' })).toBeVisible();
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length)).toBe(1);
});

test('keeps one shared waveform background with two lanes, switch visibility, and Alt drag semantics', async ({ page }) => {
  const projectPath = join(tempDir, 'multi-project.json');
  const project = {
    segments: [
      { id: 'main-001', start: 1000, end: 2000, text: '主字幕一', items: [] },
      { id: 'main-002', start: 6000, end: 7000, text: '主字幕二', items: [] },
    ],
    waveform: generateWaveformPayload(10000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1',
        role: 'extension',
        name: 'English',
        language: 'English',
        split_mode: 'word',
        source_name: 'translation.srt',
        segments: [
          { id: 'extension-001', start: 1050, end: 1950, text: 'translation one' },
          { id: 'extension-002', start: 6050, end: 6950, text: 'translation two' },
        ],
      }],
      bindings: [
        {
          id: 'binding-001', track_id: 'extension-1',
          main_segment_ids: ['main-001'], extension_segment_ids: ['extension-001'],
          start_offset_ms: 50, end_offset_ms: -50,
        },
        {
          id: 'binding-002', track_id: 'extension-1',
          main_segment_ids: ['main-002'], extension_segment_ids: ['extension-002'],
          start_offset_ms: 50, end_offset_ms: -50,
        },
      ],
    },
  };
  writeFileSync(projectPath, JSON.stringify(project), 'utf8');
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'multi-project.json',
    type: 'application/json',
    base64: readFileSync(projectPath).toString('base64'),
  }]);

  await expect(page.locator('.waveform-row.multi-subtitle-row')).not.toHaveCount(0);
  await expect(page.locator('#multi-subtitle-waveform-controls')).toBeVisible();
  await expect(page.locator('.row-actions #multi-subtitle-bind')).toHaveCount(0);
  await expect(page.locator('.waveform-cue-block[data-track="main"]')).toHaveCount(2);
  await expect(page.locator('.waveform-cue-block[data-track="extension"]')).toHaveCount(2);

  const mainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');
  await page.keyboard.press('ControlOrMeta+d');
  await expect(mainBlock.locator('.waveform-binding-marker')).toHaveCount(0);
  await expect(extensionBlock.locator('.waveform-binding-marker')).toHaveCount(0);
  await page.locator('.multi-cue-column.main .text').first().click();
  await expect(mainBlock.locator('.waveform-binding-marker')).toHaveText('🔗');
  await expect(extensionBlock.locator('.waveform-binding-marker')).toHaveText('🔗');

  await page.locator('.multi-cue-column.extension .text').first().click();
  await expect(mainBlock.locator('.waveform-binding-marker')).toHaveText('🔗');
  await expect(extensionBlock.locator('.waveform-binding-marker')).toHaveText('🔗');

  await extensionBlock.click();
  await expect(page.locator('#cue-panel-target')).toHaveText('副字幕');
  await mainBlock.click();
  await expect(page.locator('#cue-panel-target')).toHaveText('主字幕');

  await openMultiSubtitleSettings(page);
  await page.locator('#multi-subtitle-show-track-badges').check();
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', false);
  await expect(page.locator('#multi-subtitle-toggle')).not.toBeChecked();
  await expect(page.locator('.waveform-row.multi-subtitle-row')).toHaveCount(0);
  await expect(page.locator('#download-multi-srt')).toBeHidden();
  // 关闭多重字幕后副轨数据保留，但「拆分副字幕」不再出现在右键菜单，「仅看超长」恢复显示。
  await expect(page.locator('#filter-over')).toBeVisible();
  await page.evaluate(() => MaweContextMenus.showWaveformBlankMenu(1500, 100, 100, 'main'));
  await expect(page.locator('#ctxmenu .item').filter({ hasText: '按音频位置拆分副字幕' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await setProjectTrackEnabled(page, 'multi-subtitle-toggle', true);
  await expect(page.locator('.waveform-row.multi-subtitle-row')).not.toHaveCount(0);
  await expect(page.locator('#project-multi-subtitle-settings')).toBeHidden();
  await expect(page.locator('#filter-over')).toBeHidden();
  await expect(page.locator('#filter-over-sep')).toBeHidden();

  const [mainRect, extensionRect] = await Promise.all([
    mainBlock.boundingBox(),
    extensionBlock.boundingBox(),
  ]);
  if (!mainRect || !extensionRect) throw new Error('双字幕 lane 没有布局');
  const laneBadgeContent = await mainBlock.evaluate((element) => {
    const row = element.closest('.waveform-row');
    return {
      main: getComputedStyle(row, '::before').content,
      secondary: getComputedStyle(row, '::after').content,
    };
  });
  expect(laneBadgeContent).toEqual({ main: '"1"', secondary: '"2"' });
  const laneBadgeColors = await mainBlock.evaluate((element) => {
    const row = element.closest('.waveform-row');
    const mainBadge = getComputedStyle(row, '::before');
    const extensionBadge = getComputedStyle(row, '::after');
    return {
      mainBackground: mainBadge.backgroundColor,
      extensionBackground: extensionBadge.backgroundColor,
      mainText: mainBadge.color,
      extensionText: extensionBadge.color,
    };
  });
  expect(laneBadgeColors.mainBackground).not.toBe(laneBadgeColors.extensionBackground);
  expect(laneBadgeColors.mainText).not.toBe(laneBadgeColors.extensionText);
  const expectedAmber = await mainBlock.evaluate((element) => {
    const row = element.closest('.waveform-row');
    const probe = document.createElement('span');
    probe.style.backgroundColor = getComputedStyle(row).getPropertyValue('--amber').trim();
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  const expectedMarkForeground = await mainBlock.evaluate((element) => {
    const row = element.closest('.waveform-row');
    const probe = document.createElement('span');
    probe.style.color = getComputedStyle(row).getPropertyValue('--mark-fg').trim();
    document.body.appendChild(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  expect(laneBadgeColors.extensionBackground).toBe(expectedAmber);
  expect(laneBadgeColors.extensionText).toBe(expectedMarkForeground);
  const laneStyles = await mainBlock.evaluate((element) => {
    const row = element.closest('.waveform-row');
    const style = getComputedStyle(element);
    const extension = element.parentElement.querySelector('[data-track="extension"]');
    const extensionStyle = getComputedStyle(extension);
    const rowStyle = getComputedStyle(row);
    const mainLabelStyle = getComputedStyle(row, '::before');
    const extensionLabelStyle = getComputedStyle(row, '::after');
    return {
      mainBottom: parseFloat(style.bottom),
      mainHeight: parseFloat(style.height),
      extensionBottom: parseFloat(extensionStyle.bottom),
      extensionHeight: parseFloat(extensionStyle.height),
      mainLabelBottom: parseFloat(mainLabelStyle.bottom),
      mainLabelHeight: parseFloat(mainLabelStyle.height),
      extensionLabelBottom: parseFloat(extensionLabelStyle.bottom),
      extensionLabelHeight: parseFloat(extensionLabelStyle.height),
    };
  });
  expect(laneStyles.mainBottom).not.toBe(laneStyles.extensionBottom);
  expect(laneStyles.mainHeight).toBe(laneStyles.extensionHeight);
  expect(laneStyles.mainLabelBottom).toBeCloseTo(
    laneStyles.mainBottom + (laneStyles.mainHeight - laneStyles.mainLabelHeight) / 2,
    4,
  );
  expect(laneStyles.extensionLabelBottom).toBeCloseTo(
    laneStyles.extensionBottom + (laneStyles.extensionHeight - laneStyles.extensionLabelHeight) / 2,
    4,
  );
  expect(extensionRect.y).toBeGreaterThan(mainRect.y);
  expect(extensionRect.y).toBeGreaterThanOrEqual(mainRect.y + mainRect.height - 0.5);
  for (const block of [mainBlock, extensionBlock]) {
    const blockRect = await block.boundingBox();
    const labelRect = await block.locator('.waveform-cue-label').boundingBox();
    if (!blockRect || !labelRect) throw new Error('字幕块文字没有布局');
    expect(Math.abs(
      (labelRect.y + labelRect.height / 2) - (blockRect.y + blockRect.height / 2),
    )).toBeLessThan(2);
  }
  const before = await Promise.all([
    mainBlock.evaluate((element) => parseFloat(element.style.left)),
    extensionBlock.evaluate((element) => parseFloat(element.style.left)),
  ]);
  const box = await mainBlock.boundingBox();
  if (!box) throw new Error('主字幕 waveform block 没有布局');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, y, { steps: 4 });
  await page.mouse.up();
  const afterNormal = await Promise.all([
    mainBlock.evaluate((element) => parseFloat(element.style.left)),
    extensionBlock.evaluate((element) => parseFloat(element.style.left)),
  ]);
  expect(afterNormal[0]).toBeGreaterThan(before[0]);
  expect(afterNormal[1]).toBeGreaterThan(before[1]);

  // Alt 拖动临时允许挤压相邻字幕；主字幕拖动仍带着绑定的副字幕一起移动
  // 没有位移的 Alt 点击则切换禁用。
  const beforeAlt = await Promise.all([
    mainBlock.evaluate((element) => parseFloat(element.style.left)),
    extensionBlock.evaluate((element) => parseFloat(element.style.left)),
  ]);
  const altBox = await mainBlock.boundingBox();
  if (!altBox) throw new Error('主字幕 waveform block 没有布局');
  await page.keyboard.down('Alt');
  await page.mouse.move(altBox.x + altBox.width / 2, altBox.y + altBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(altBox.x + altBox.width / 2 + 55, altBox.y + altBox.height / 2, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.up('Alt');
  const afterAlt = await Promise.all([
    mainBlock.evaluate((element) => parseFloat(element.style.left)),
    extensionBlock.evaluate((element) => parseFloat(element.style.left)),
  ]);
  expect(afterAlt[0]).toBeGreaterThan(beforeAlt[0]);
  expect(afterAlt[1]).toBeGreaterThan(beforeAlt[1]);

  const clickBox = await mainBlock.boundingBox();
  if (!clickBox) throw new Error('主字幕 waveform block 没有布局');
  await page.keyboard.down('Alt');
  await page.mouse.click(clickBox.x + clickBox.width / 2, clickBox.y + clickBox.height / 2);
  await page.keyboard.up('Alt');
  await expect(mainBlock).toHaveClass(/disabled/);
});

test('restores squeezed bound extension subtitles when an Alt drag is pulled back', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-squeeze-1', start: 1000, end: 3000, text: '主字幕一', items: [] },
      { id: 'main-squeeze-2', start: 3200, end: 5000, text: '主字幕二', items: [] },
    ],
    waveform: generateWaveformPayload(10000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-squeeze', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [
          { id: 'extension-squeeze-1', start: 1000, end: 3000, text: 'first', items: [] },
          { id: 'extension-squeeze-2', start: 3200, end: 5000, text: 'second', items: [] },
        ],
      }],
      bindings: [
        {
          id: 'binding-squeeze-1', track_id: 'extension-squeeze',
          main_segment_ids: ['main-squeeze-1'], extension_segment_ids: ['extension-squeeze-1'],
        },
        {
          id: 'binding-squeeze-2', track_id: 'extension-squeeze',
          main_segment_ids: ['main-squeeze-2'], extension_segment_ids: ['extension-squeeze-2'],
        },
      ],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'squeeze-restore-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const mainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  const row = mainBlock.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const box = await waitForLayoutBox(mainBlock, '主字幕挤压恢复测试没有波形块');
  const rowGeometry = await row.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    startMs: Number(element.dataset.startMs),
    endMs: Number(element.dataset.endMs),
  }));
  const deltaPx = (500 / (rowGeometry.endMs - rowGeometry.startMs)) * rowGeometry.width;
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  await page.keyboard.down('Alt');
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + deltaPx, centerY, { steps: 4 });
  await page.mouse.move(centerX, centerY, { steps: 4 });
  await page.waitForTimeout(50);
  await page.mouse.up();
  await page.keyboard.up('Alt');

  expect(await page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(({ id, start, end }) => ({ id, start, end })),
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map(({ id, start, end }) => ({ id, start, end })),
  }))).toEqual({
    main: [
      { id: 'main-squeeze-1', start: 1000, end: 3000 },
      { id: 'main-squeeze-2', start: 3200, end: 5000 },
    ],
    extension: [
      { id: 'extension-squeeze-1', start: 1000, end: 3000 },
      { id: 'extension-squeeze-2', start: 3200, end: 5000 },
    ],
  });
});

test('moves an unbound main cue across successive Alt drag frames with a secondary track open', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-unbound', start: 1000, end: 3000, text: '主字幕', items: [] }],
    waveform: generateWaveformPayload(10000),
    multi_subtitle: { enabled: true, display_mode: 'both',
      tracks: [{ id: 'secondary', segments: [{ id: 'sub', start: 1000, end: 3000, text: 'secondary', items: [] }] }],
      bindings: [] },
  };
  await page.goto(server.url);
  await dropFiles(page, [{ name: 'unbound.json', type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64') }]);
  const mainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  const row = mainBlock.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const box = await waitForLayoutBox(mainBlock, '主字幕波形块没有布局');
  const geometry = await row.evaluate(element => ({ width: element.getBoundingClientRect().width,
    start: Number(element.dataset.startMs), end: Number(element.dataset.endMs) }));
  const delta = 500 / (geometry.end - geometry.start) * geometry.width;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.keyboard.down('Alt');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + delta / 4, y);
  await page.evaluate(() => new Promise(requestAnimationFrame));
  expect(await page.evaluate(() => Boolean(MaweCoreState.waveformEditor.drag?.moveTracks))).toBe(false);
  await page.mouse.move(x + delta, y);
  await page.evaluate(() => new Promise(requestAnimationFrame));
  const moved = await page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start,
    secondary: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start,
  }));
  await page.mouse.up();
  await page.keyboard.up('Alt');
  expect(moved.main).toBeGreaterThan(1300);
  expect(moved.secondary).toBe(1000);
});

test('keeps bound extensions synced when a main shared boundary is dragged independently', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-shared-1', start: 1000, end: 2000, text: '主字幕一', items: [] },
      { id: 'main-shared-2', start: 2000, end: 3000, text: '主字幕二', items: [] },
    ],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-shared', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [
          { id: 'extension-shared-1', start: 1000, end: 2000, text: 'first', items: [] },
          { id: 'extension-shared-2', start: 2000, end: 3000, text: 'second', items: [] },
        ],
      }],
      bindings: [
        {
          id: 'binding-shared-1', track_id: 'extension-shared',
          main_segment_ids: ['main-shared-1'], extension_segment_ids: ['extension-shared-1'],
        },
        {
          id: 'binding-shared-2', track_id: 'extension-shared',
          main_segment_ids: ['main-shared-2'], extension_segment_ids: ['extension-shared-2'],
        },
      ],
    },
  };
  // 该测试验证传统模式同轨独立拖动路径，显式关闭自动吸附（默认已开启）。
  await page.addInitScript(() => {
    localStorage.setItem(
      'moy.asr.editor.settings.v1',
      JSON.stringify({ autoSnapAdjacentCues: false, adjacentBoundaryMode: 'classic' }),
    );
  });
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'main-shared-boundary-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const readRanges = () => page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]),
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]),
  }));
  const dragHandleBy = async (selector, deltaMs) => {
    const handle = page.locator(selector);
    const handleBox = await waitForLayoutBox(handle, '主字幕共享边界手柄没有布局');
    const row = handle.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
    const rowBox = await waitForLayoutBox(row, '共享边界所在波形行没有布局');
    const rowStart = Number(await row.getAttribute('data-start-ms'));
    const rowEnd = Number(await row.getAttribute('data-end-ms'));
    const y = handleBox.y + handleBox.height / 2;
    const startX = handleBox.x + handleBox.width / 2;
    const targetX = startX + (deltaMs / (rowEnd - rowStart)) * rowBox.width;
    await page.mouse.move(startX, y);
    await page.mouse.down();
    await page.mouse.move(targetX, y, { steps: 4 });
    await page.mouse.up();
  };

  // 自动吸附已显式关闭：同轨相邻主字幕保持独立，但绑定副字幕仍跟随主字幕边界。
  await dragHandleBy(
    '.waveform-cue-block[data-track="main"][data-idx="0"] .waveform-cue-handle.right',
    -200,
  );
  await expect.poll(readRanges).toEqual({
    main: [[1000, 1800], [2000, 3000]],
    extension: [[1000, 1800], [2000, 3000]],
  });

  await page.evaluate(() => {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end = 2000;
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[1].start = 2000;
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].end = 2000;
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[1].start = 2000;
    MaweCuePanel.renderAll();
  });

  await dragHandleBy(
    '.waveform-cue-block[data-track="main"][data-idx="1"] .waveform-cue-handle.left',
    200,
  );
  await expect.poll(readRanges).toEqual({
    main: [[1000, 2000], [2200, 3000]],
    extension: [[1000, 2000], [2200, 3000]],
  });
});

test('snaps an extension cue to main-track boundaries when cross-track snapping is enabled', async ({ page }) => {
  const projectPath = join(tempDir, 'cross-track-snap-project.json');
  const project = {
    segments: [{ id: 'main-001', start: 1000, end: 2000, text: '主字幕', items: [] }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1',
        role: 'extension',
        name: 'English',
        language: 'English',
        split_mode: 'word',
        segments: [{ id: 'extension-001', start: 2100, end: 2900, text: 'Extension' }],
      }],
      bindings: [],
    },
  };
  writeFileSync(projectPath, JSON.stringify(project), 'utf8');
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'cross-track-snap-project.json',
    type: 'application/json',
    base64: readFileSync(projectPath).toString('base64'),
  }]);

  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"]').first();
  await expect(extensionBlock).toBeVisible();
  await expect(page.locator('#multi-subtitle-cross-track-snap')).toBeChecked();
  const row = extensionBlock.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const rowGeometry = await row.evaluate((element) => ({
    width: element.getBoundingClientRect().width,
    startMs: Number(element.dataset.startMs),
    endMs: Number(element.dataset.endMs),
  }));
  const box = await extensionBlock.boundingBox();
  if (!box || !Number.isFinite(rowGeometry.width) || rowGeometry.endMs <= rowGeometry.startMs) {
    throw new Error('跨轨道吸附测试缺少有效波形布局');
  }
  const deltaMs = -150;
  const deltaPx = (deltaMs / (rowGeometry.endMs - rowGeometry.startMs)) * rowGeometry.width;
  const centerX = box.x + box.width / 2;
  const centerY = box.y + box.height / 2;
  await page.mouse.move(centerX, centerY);
  await page.mouse.down();
  await page.mouse.move(centerX + deltaPx, centerY, { steps: 3 });
  await page.mouse.up();
  await expect(extensionBlock).toHaveAttribute('data-start', '2000');

  await openMultiSubtitleSettings(page);
  await page.locator('#multi-subtitle-cross-track-snap').uncheck();
  await closeSettingsPanels(page);
  await expect(page.locator('#project-multi-subtitle-settings')).toBeHidden();

  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'cross-track-snap-project.json',
    type: 'application/json',
    base64: readFileSync(projectPath).toString('base64'),
  }]);
  await expect(page.locator('#multi-subtitle-cross-track-snap')).not.toBeChecked();
  const resetBlock = page.locator('.waveform-cue-block[data-track="extension"]').first();
  await expect(resetBlock).toBeVisible();
  await expect(resetBlock).toHaveAttribute('data-start', '2100');
  const resetBox = await waitForLayoutBox(resetBlock, '重新加载后副字幕波形块没有布局');
  const resetCenterX = resetBox.x + resetBox.width / 2;
  const resetCenterY = resetBox.y + resetBox.height / 2;
  await page.mouse.move(resetCenterX, resetCenterY);
  await page.mouse.down();
  await page.mouse.move(resetCenterX + deltaPx, resetCenterY, { steps: 3 });
  await page.mouse.up();
  await expect(resetBlock).toHaveAttribute('data-start', '1950');
});

test('confirms main replacement and makes both replacement paths undoable', async ({ page }) => {
  const replacementSrt = [
    '1',
    '00:00:00,000 --> 00:00:02,000',
    'Replaced subtitle.',
    '',
  ].join('\n');

  await page.goto(server.url);
  await dropFiles(page, [srtSpec('main.srt', mainSrt)]);
  await expect(page.locator('#cues-container .cue .text').first()).toHaveText('Hello world.');

  await dropFiles(page, [srtSpec('replacement.srt', replacementSrt)]);
  await expect(page.locator('#multi-subtitle-import-modal')).toHaveClass(/show/);
  await page.locator('#multi-subtitle-import-replace').click();
  await expect(page.locator('#multi-subtitle-import-result-confirm')).toBeEnabled();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await expect(page.locator('#cues-container .cue .text').first()).toHaveText('Replaced subtitle.');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#cues-container .cue .text').first()).toHaveText('Hello world.');

  await dropFiles(page, [srtSpec('translation.srt', extensionSrt)]);
  await page.locator('#multi-subtitle-import-extension').click();
  await page.locator('#multi-subtitle-import-result-confirm').click();
  await expect(page.locator('#multi-subtitle-toggle')).toBeChecked();
  await page.keyboard.press('ControlOrMeta+z');
  await openSettingsPage(page, 'multi-subtitle');
  await expect(page.locator('#multi-subtitle-toggle-label')).toBeVisible();
  await closeSettingsPanels(page);
  await expect(page.locator('#multi-subtitle-toggle')).not.toBeDisabled();
  await expect(page.locator('#multi-subtitle-toggle-label'))
    .toHaveAttribute('data-title', '开启后显示副字幕轨，可手动添加或导入第二条字幕。');
  await expect(page.locator('#cues-container .multi-dual-cue')).toHaveCount(0);
  await expect(page.locator('#cues-container .cue .text').first()).toHaveText('Hello world.');
});

test('uses the split dialog for waveform main splitting when word timestamps are disabled', async ({ page }) => {
  const project = {
    segments: [{
      id: 'main-only-001',
      start: 1000,
      end: 5000,
      text: '这是一句主字幕',
      items: [
        { start: 1000, end: 2500, text: '这是一句' },
        { start: 2500, end: 5000, text: '主字幕' },
      ],
    }],
    waveform: generateWaveformPayload(8000),
  };

  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'main-only.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'split-merge');
  await expect(page.locator('#split-use-word-timestamps')).toBeChecked();
  await page.locator('#split-use-word-timestamps').uncheck();
  await toggleGlobalSettings(page);

  await page.locator('[data-waveform-tool="razor"]').click();
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  await expect(block).toBeVisible();
  const box = await waitForLayoutBox(block, '主字幕波形块没有布局');
  const row = block.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const rowBox = await waitForLayoutBox(row, '主字幕波形行没有布局');
  const rowStart = Number(await row.getAttribute('data-start-ms'));
  const rowEnd = Number(await row.getAttribute('data-end-ms'));
  const rowContent = await row.evaluate((element) => ({
    clientLeft: element.clientLeft,
    clientWidth: element.clientWidth,
  }));
  if (!rowBox || !Number.isFinite(rowStart) || !Number.isFinite(rowEnd)) {
    throw new Error('主字幕波形行没有有效时间范围');
  }
  const clickX = box.x + box.width * 0.62;
  const clickY = box.y + box.height / 2;
  const expectedCut = Math.round(rowStart + (
    (clickX - rowBox.x - rowContent.clientLeft) / rowContent.clientWidth
  ) * (rowEnd - rowStart));
  await page.mouse.click(clickX, clickY);
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-title')).toHaveText('选择主字幕拆分点');
  await expect(page.locator('#multi-subtitle-split-preview')).toContainText('主：');
  await expect(page.locator('#multi-subtitle-split-preview')).toContainText(' / ');
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(page.locator('#cues-container > .cue')).toHaveCount(2);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(expectedCut);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#cues-container > .cue')).toHaveCount(1);
});

test('splits a timestamped main subtitle directly when automatic timecode splitting is enabled', async ({ page }) => {
  const project = {
    segments: [{
      id: 'main-direct-timestamped-001',
      start: 1000,
      end: 5000,
      text: '这是一句主字幕',
      items: [
        { start: 1000, end: 2500, text: '这是一句' },
        { start: 2500, end: 5000, text: '主字幕' },
      ],
    }],
    waveform: generateWaveformPayload(8000),
  };

  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'main-direct-timestamped.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  await page.locator('[data-waveform-tool="razor"]').click();
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  await expect(block).toBeVisible();
  const box = await waitForLayoutBox(block, '带时间码的主字幕波形块没有布局');
  await page.mouse.click(box.x + box.width * 0.62, box.y + box.height / 2);
  await expect(page.locator('#multi-subtitle-split-modal')).not.toHaveClass(/show/);
  await expect(page.locator('#cues-container > .cue')).toHaveCount(2);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(2500);
});

test('uses the split dialog for SRT-style main subtitles without word timestamps', async ({ page }) => {
  const project = {
    segments: [{
      id: 'srt-main-001',
      start: 1000,
      end: 5000,
      text: '这是一句没有字词时间码',
    }],
    waveform: generateWaveformPayload(8000),
  };

  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'srt-style-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'split-merge');
  await expect(page.locator('#split-use-word-timestamps')).toBeChecked();
  await toggleGlobalSettings(page);

  await page.locator('[data-waveform-tool="razor"]').click();
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  await expect(block).toBeVisible();
  const box = await waitForLayoutBox(block, 'SRT 主字幕波形块没有布局');
  await page.mouse.click(box.x + box.width * 0.62, box.y + box.height / 2);
  await expect(page.locator('#hint-stack'))
    .toContainText('没有可用的字词时间码，本次设置不生效');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-title')).toHaveText('选择主字幕拆分点');
  await expect(page.locator('#multi-subtitle-split-main-lane')).toBeVisible();
  await expect(page.locator('#multi-subtitle-split-preview')).toContainText(' / ');
  await page.evaluate(() => {
    MaweHint.flashHint('Unrelated persistent notice', 'info', { durationMs: 0, passive: true });
  });
  await page.locator('#multi-subtitle-split-confirm').click();
  const hintsAfterClosing = await page.locator('#hint-stack').textContent();
  expect(hintsAfterClosing).not.toContain('没有可用的字词时间码，本次设置不生效');
  expect(hintsAfterClosing).toContain('Unrelated persistent notice');
  await expect(page.locator('#cues-container > .cue')).toHaveCount(2);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.locator('#cues-container > .cue')).toHaveCount(1);
});

test('can split a hand-created subtitle while keeping the original text on both sides', async ({ page }) => {
  const project = {
    segments: [{
      id: 'duplicate-text-main-001',
      start: 1000,
      end: 5000,
      text: 'AABBCC',
    }],
    waveform: generateWaveformPayload(8000),
  };

  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'duplicate-text-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  await expect(page.locator('.cue[data-idx="0"] .text')).toHaveText('AABBCC');
  expect(await page.evaluate(() => MaweSplitCore.openMainWaveformSplitModal(0, 3000))).toBe(true);
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-duplicate'))
    .toHaveText('拆分并保留原文');
  await expect(page.locator('#multi-subtitle-split-duplicate')).toBeEnabled();
  await page.locator('#multi-subtitle-split-duplicate').click();

  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => ({
    start: segment.start,
    end: segment.end,
    text: segment.text,
    items: segment.items,
  })))).toEqual([
    { start: 1000, end: 3000, text: 'AABBCC', items: null },
    { start: 3000, end: 5000, text: 'AABBCC', items: null },
  ]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => segment.text)))
    .toEqual(['AABBCC']);
});

test('keeps the waveform pointer as the absolute cut in a linked split dialog', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-linked-001', start: 1000, end: 5000, text: 'main subtitle' }],
    waveform: generateWaveformPayload(8000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-linked-001', start: 1000, end: 5000, text: 'translated subtitle' }],
      }],
      bindings: [{
        id: 'binding-linked-001', track_id: 'extension-1',
        main_segment_ids: ['main-linked-001'], extension_segment_ids: ['extension-linked-001'],
        start_offset_ms: 0, end_offset_ms: 0,
      }],
    },
  };

  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'linked-pointer-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'split-merge');
  await expect(page.locator('#split-use-word-timestamps')).toBeChecked();
  await page.locator('#split-use-word-timestamps').uncheck();
  await toggleGlobalSettings(page);

  await page.locator('[data-waveform-tool="razor"]').click();
  const block = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  await expect(block).toBeVisible();
  const blockBox = await waitForLayoutBox(block, '联动拆分主字幕波形块没有布局');
  const row = block.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " waveform-row ")][1]');
  const rowBox = await waitForLayoutBox(row, '联动拆分波形行没有布局');
  const rowStart = Number(await row.getAttribute('data-start-ms'));
  const rowEnd = Number(await row.getAttribute('data-end-ms'));
  const rowContent = await row.evaluate((element) => ({
    clientLeft: element.clientLeft,
    clientWidth: element.clientWidth,
  }));
  if (!Number.isFinite(rowStart) || !Number.isFinite(rowEnd)) {
    throw new Error('联动拆分测试缺少有效波形布局');
  }
  const clickX = blockBox.x + blockBox.width * 0.62;
  const clickY = blockBox.y + blockBox.height / 2;
  const expectedCut = Math.round(rowStart + (
    (clickX - rowBox.x - rowContent.clientLeft) / rowContent.clientWidth
  ) * (rowEnd - rowStart));
  await page.mouse.click(clickX, clickY);
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-main-lane')).toBeVisible();
  await expect(page.locator('#multi-subtitle-split-extension-lane')).toBeVisible();
  await expect(page.locator('#multi-subtitle-split-meta'))
    .toContainText('当前切分位置固定为波形指针位置');
  await page.locator('#multi-subtitle-split-confirm').click();
  await expect(page.locator('.multi-dual-cue')).toHaveCount(2);
  expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].end)).toBe(expectedCut);
  expect(await page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].end)).toBe(expectedCut);
});

test('labels a linked split time inferred from main word timestamps', async ({ page }) => {
  const project = {
    segments: [{
      id: 'main-timestamped-001', start: 1000, end: 5000, text: 'main subtitle',
      items: [
        { start: 1000, end: 2800, text: 'main' },
        { start: 3200, end: 5000, text: 'subtitle' },
      ],
    }],
    waveform: generateWaveformPayload(8000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-timestamped-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        source_name: 'translation.srt',
        segments: [{ id: 'extension-timestamped-001', start: 1000, end: 5000, text: 'translated subtitle' }],
      }],
      bindings: [{
        id: 'binding-timestamped-001', track_id: 'extension-timestamped-1',
        main_segment_ids: ['main-timestamped-001'], extension_segment_ids: ['extension-timestamped-001'],
        start_offset_ms: 0, end_offset_ms: 0,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'timestamped-linked-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const mainText = page.locator('.multi-dual-cue .multi-cue-column.main .text').first();
  await mainText.dblclick();
  await mainText.evaluate((element) => {
    const node = element.firstChild;
    const range = document.createRange();
    range.setStart(node, 5);
    range.setEnd(node, 5);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  });
  await page.keyboard.press('Enter');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-meta'))
    .toContainText('当前切分位置由字词时间码推定');
  await expect(page.locator('#multi-subtitle-split-title'))
    .toHaveText('主字幕按时间码定位，选择副字幕拆分点');
  await expect(page.locator('#multi-subtitle-split-main-lane')).toBeVisible();
  await expect(page.locator('#multi-subtitle-split-main-lane'))
    .toHaveClass(/timestamp-locked-lane/);
  await expect(page.locator('#multi-subtitle-split-main-text'))
    .toHaveClass(/timestamp-locked/);
  await expect(page.locator('#multi-subtitle-split-main-text'))
    .toHaveAttribute('aria-readonly', 'true');
  await expect(page.locator('#multi-subtitle-split-main-lane h4'))
    .toHaveText('⌚️ 主字幕按时间码会拆在这里');
  await expect(page.locator('#multi-subtitle-split-timestamp-hint'))
    .toBeVisible();
  await expect(page.locator('#multi-subtitle-split-timestamp-hint'))
    .toContainText('右上角「全局设置 → 拆分合并」');
  await page.keyboard.press('Escape');

  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'split-merge');
  await page.locator('#split-use-word-timestamps').uncheck();
  await toggleGlobalSettings(page);
  await mainText.click();
  await page.keyboard.press('b');
  await expect(page.locator('#multi-subtitle-split-modal')).toHaveClass(/show/);
  await expect(page.locator('#multi-subtitle-split-meta'))
    .toContainText('默认位置参考主字幕字词时间码，可继续调整');
  await expect(page.locator('#multi-subtitle-split-meta'))
    .toContainText('共用绝对切点 00:02.800');
  await expect(page.locator('#multi-subtitle-split-main-lane'))
    .not.toHaveClass(/timestamp-locked-lane/);
  await expect(page.locator('#multi-subtitle-split-timestamp-hint')).toBeHidden();
  await page.keyboard.press('Escape');
});

test('Z/X align a bound pair and keep edits from the active secondary independent', async ({ page }) => {
  const project = {
    segments: [
      { id: 'main-pointer-001', start: 1000, end: 4000, text: 'main one' },
      { id: 'main-pointer-002', start: 5000, end: 7000, text: 'main two' },
    ],
    waveform: generateWaveformPayload(8000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-pointer-1', role: 'extension', name: 'English', language: 'English',
        split_mode: 'word', segments: [
          { id: 'extension-pointer-001', start: 1200, end: 3800, text: 'extension one' },
        ],
      }],
      bindings: [{
        id: 'binding-pointer-001', track_id: 'extension-pointer-1',
        main_segment_ids: ['main-pointer-001'],
        extension_segment_ids: ['extension-pointer-001'],
        start_offset_ms: 200, end_offset_ms: -200,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'pointer-boundary-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const readRanges = () => page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]),
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]),
  }));
  const mainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  const secondMainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="1"]');
  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');

  // 主字幕当前面板激活时，绑定副字幕对齐同一边界。
  await mainBlock.click();
  await moveWaveformPointerToTime(page, mainBlock, 2000);
  await page.keyboard.press('z');
  await expect.poll(readRanges).toEqual({
    main: [[2000, 4000], [5000, 7000]],
    extension: [[2000, 3800]],
  });
  await moveWaveformPointerToTime(page, mainBlock, 3500);
  await page.keyboard.press('x');
  await expect.poll(readRanges).toEqual({
    main: [[2000, 3500], [5000, 7000]],
    extension: [[2000, 3500]],
  });

  // 副字幕当前面板激活时，即使主副同时处于选中状态，也只改变副字幕。
  await extensionBlock.click();
  await moveWaveformPointerToTime(page, extensionBlock, 2500);
  await page.keyboard.press('z');
  await expect.poll(readRanges).toEqual({
    main: [[2000, 3500], [5000, 7000]],
    extension: [[2500, 3500]],
  });
  await moveWaveformPointerToTime(page, extensionBlock, 3000);
  await page.keyboard.press('x');
  await expect.poll(readRanges).toEqual({
    main: [[2000, 3500], [5000, 7000]],
    extension: [[2500, 3000]],
  });

  await mainBlock.click();
  await moveWaveformPointerToTime(page, mainBlock, 2000);
  await page.keyboard.press('z');
  await expect.poll(readRanges).toEqual({ main: [[2000, 3500], [5000, 7000]], extension: [[2000, 3000]] });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(readRanges).toEqual({ main: [[2000, 3500], [5000, 7000]], extension: [[2500, 3000]] });
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(readRanges).toEqual({ main: [[2000, 3500], [5000, 7000]], extension: [[2000, 3000]] });
  await page.keyboard.press('ControlOrMeta+z');

  // 同轨多选不能共享同一个合法边界。
  await mainBlock.click();
  await secondMainBlock.click({ modifiers: ['ControlOrMeta'] });
  await moveWaveformPointerToTime(page, secondMainBlock, 6000);
  await page.keyboard.press('z');
  await expect.poll(readRanges).toEqual({
    main: [[2000, 3500], [5000, 7000]],
    extension: [[2500, 3000]],
  });
});

test('Z/X distinguish passive main selection across overlay clicks from explicit extension selection', async ({ page }) => {
  await disableOnboarding(page);
  await page.addInitScript(() => sessionStorage.setItem('maw.new-features.editor.session.v1', 'done'));
  const project = {
    segments: [
      { id: 'main-pointer-001', start: 1000, end: 4000, text: 'main one' },
      { id: 'main-pointer-002', start: 5000, end: 7000, text: 'main two' },
    ],
    overlay_track: { enabled:true, segments:[{id:'overlay-001',start:1000,end:4000,text:'overlay'}] },
    waveform: generateWaveformPayload(8000),
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-pointer-1', role: 'extension', name: 'English', language: 'English',
        split_mode: 'word', segments: [
          { id: 'extension-pointer-001', start: 1200, end: 3800, text: 'extension one' },
        ],
      }],
      bindings: [{
        id: 'binding-pointer-001', track_id: 'extension-pointer-1',
        main_segment_ids: ['main-pointer-001'],
        extension_segment_ids: ['extension-pointer-001'],
        start_offset_ms: 200, end_offset_ms: -200,
      }],
    },
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'pointer-boundary-project.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);

  const readRanges = () => page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]),
    extension: AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map((segment) => [segment.start, segment.end]),
  }));
  const mainBlock = page.locator('.waveform-cue-block[data-track="main"][data-idx="0"]');
  const extensionBlock = page.locator('.waveform-cue-block[data-track="extension"][data-ext-idx="0"]');


  const overlay = page.locator('.overlay-track-cue[data-overlay-idx="0"]');
  await extensionBlock.click();
  await expect(mainBlock).toHaveCSS('outline-width', '1px');
  await expect(extensionBlock).toHaveCSS('outline-width', '2px');
  await overlay.click({modifiers:['ControlOrMeta']});
  expect(await page.evaluate(() => MaweSelection.activeMainIndices())).toEqual([]);
  await moveWaveformPointerToTime(page, extensionBlock, 2200);
  await page.keyboard.press('z');
  const starts = () => page.evaluate(() => [
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].start, AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].start,
    AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].start, MaweState.selection.isPassiveMain(0),
  ]);
  expect(await starts()).toEqual([1000, 2200, 2200, true]);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await starts()).toEqual([1000, 1200, 1000, true]);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect(await starts()).toEqual([1000, 2200, 2200, true]);
  await page.keyboard.press('1');
  const colors = () => page.evaluate(() => [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0], AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0]]
    .map(cue => Boolean(cue.color_group_id)));
  expect(await colors()).toEqual([false, true]);
  const menu = page.locator('#ctxmenu');
  await overlay.click({ button: 'right' });
  await menu.getByText('清除颜色', { exact: true }).click();
  expect(await colors()).toEqual([false, false]);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await colors()).toEqual([false, true]);
  await extensionBlock.click();
  await overlay.click({ modifiers: ['ControlOrMeta'] });
  await overlay.click({ button: 'right' });
  await menu.locator('.speaker-context-swatches').getByRole('button').nth(1).click();
  expect(await colors()).toEqual([false, true]);
  await overlay.click({ button: 'right' });
  await menu.getByRole('button', { name: '左右添加字符' }).click();
  await menu.getByText('中括号', { exact: true }).click();
  expect(await page.evaluate(() => [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text,
    AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].text])).toEqual(['main one', '[overlay]']);
  const rightClickMain = async () => {
    await page.evaluate(() => MaweSelection.clearSelection());
    await extensionBlock.click();
    expect(await page.evaluate(() => MaweState.selection.isPassiveMain(0))).toBe(true);
    await mainBlock.click({ button: 'right' });
    expect(await page.evaluate(() => MaweSelection.activeMainIndices())).toEqual([0]);
  };
  await rightClickMain();
  await menu.locator('.speaker-context-swatches').getByRole('button').first().click();
  expect(await colors()).toEqual([true, true]);
  await rightClickMain();
  await menu.getByText('清除颜色', { exact: true }).click();
  expect(await colors()).toEqual([false, true]);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await colors()).toEqual([true, true]);
  await rightClickMain();
  await menu.getByRole('button', { name: '左右添加字符' }).click();
  await menu.getByText('中括号', { exact: true }).click();
  const texts = () => page.evaluate(() => [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text,
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments[0].text, AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments[0].text]);
  expect(await texts()).toEqual(['[main one]', 'extension one', '[overlay]']);
  await page.keyboard.press('ControlOrMeta+z');
  expect(await texts()).toEqual(['main one', 'extension one', '[overlay]']);
  await page.evaluate(() => {
    MaweSelection.clearSelection();
    MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: false });
  });
  await mainBlock.click();
  await extensionBlock.click({modifiers:['ControlOrMeta']});
  expect(await page.evaluate(() => MaweSelection.activeMainIndices())).toEqual([0]);
  await moveWaveformPointerToTime(page, extensionBlock, 2800);
  await page.keyboard.press('z');
  expect((await readRanges()).main[0][0]).toBe(2800);
  expect((await readRanges()).extension[0][0]).toBe(2800);
  await page.keyboard.press('ControlOrMeta+z');
  expect((await readRanges()).main[0][0]).toBe(1000);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  expect((await readRanges()).main[0][0]).toBe(2800);
});

test('ASS mode previews and exports extension cues with their track style', async ({ page }) => {
  await stubAssFontCoverage(page);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [{ id: 'extension-001', start: 0, end: 2000, text: 'extension cue' }],
      }],
      bindings: [],
    },
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 0, end: 2000, text: 'overlay cue' }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'ass-extension-preview.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  await expect(page.locator('.cue[data-idx="0"]')).toBeVisible();

  await waitForAssFonts(page);
  const result = await page.evaluate(() => {
    MaweBoot.DATA.media_metadata = { video_width: 1920, video_height: 1080 };
    ASS_STYLE_LIBRARY = window.AsrEditorUtils.defaultAssStyleLibrary();
    MaweSettings.EDITOR_SETTINGS.assMode = true;
    MaweDom.overlayToggle.checked = true;
    MawePlaybackLoop.refreshSubtitlePreview(1000, 0);
    const tracks = window.MaweAssCanvas.lastRender.tracks;
    const extension = tracks[1] || {};
    const overlay = tracks[2] || {};
    return {
      trackDebug: tracks.map((track) => track ? 'ok' : 'undefined'),
      mainNative: tracks[0].nativeFontSize,
      mainAnchor: tracks[0].anchor,
      mainHeight: tracks[0].blockHeight,
      extensionHeight: extension.blockHeight,
      extensionNative: extension.nativeFontSize || 0,
      extensionFill: (extension.lines || []).flatMap((line) => line.items)[0]?.fill || '',
      extensionAlignment: extension.alignment || 0,
      extensionAnchor: extension.anchor || { x: 0, y: 0 },
      overlayOffset: (overlay.margins || {}).vertical || 0,
      overlayAnchor: overlay.anchor || { x: 0, y: 0 },
      ass: MaweExportSrt.buildAss(),
    };
  });
  // 副字幕共用样式库的「ASS 副字幕样式」：字号 64（主样式 86 的 64/86）、
  // 默认黄色，跟随其样式预设固定在主字幕下方（MarginV 100）。
  expect(result.trackDebug).toEqual(['ok', 'ok', 'ok']);
  expect(result.mainNative).toBe(86);
  expect(result.extensionNative).toBe(64);
  expect(result.extensionFill.toLowerCase()).toBe('#f9ca1f');
  expect(result.extensionAlignment).toBe(2);
  // 底部对齐时主文本块在锚点上方：副字幕锚点低于主字幕锚点即为主下方。
  expect(result.extensionAnchor.y).toBeGreaterThan(result.mainAnchor.y);
  expect(result.extensionAnchor.x).toBeCloseTo(960, 3);
  // 叠加字幕固定锚定在主字幕上方（180 + round(1.2 * 86) = 283）。
  expect(result.overlayAnchor.y).toBeLessThan(result.mainAnchor.y - result.mainHeight);
  // 导出：副字幕 Layer 1 + 独立 Extension 样式；叠加轨 Layer 2 + 固化
  // 主样式 marginV 180 + 1.2 × 字号 86 = 283 的 Overlay 样式。
  const dialogueLines = result.ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  expect(dialogueLines).toHaveLength(3);
  expect(dialogueLines[1]).toMatch(/^Dialogue: 1,/);
  expect(dialogueLines[1]).toContain(`\\pos(${result.extensionAnchor.x},${result.extensionAnchor.y})`);
  expect(dialogueLines[2]).toMatch(/^Dialogue: 2,/);
  expect(dialogueLines[2]).toContain(`\\pos(${result.overlayAnchor.x},${result.overlayAnchor.y})`);
  const extensionStyleLine = result.ass.split('\n').find((line) => line.startsWith('Style: Extension,'));
  expect(extensionStyleLine).toBeTruthy();
  expect(extensionStyleLine).toMatch(/,10,10,100,1$/);
  const overlayStyleLine = result.ass.split('\n').find((line) => line.startsWith('Style: Overlay,'));
  expect(overlayStyleLine).toBeTruthy();
  expect(overlayStyleLine).toMatch(/,10,10,283,1$/);

  const variants = await page.evaluate(() => {
    const mainStyle = ASS_STYLE_LIBRARY.styles.find((style) => style.id === 'ass');
    const extensionStyle = ASS_STYLE_LIBRARY.styles.find((style) => style.id === 'ass-extension');
    const mainTrack = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const extensionTrack = AsrEditorUtils.getExtensionTrack(MaweBoot.DATA);
    const results = [];
    for (const mainAlignment of [2, 5, 8]) {
      for (const extensionAlignment of [1, 6, 9]) {
        AsrEditorUtils.applyTrackStyle(MaweBoot.DATA, mainTrack, { ...mainStyle, alignment: mainAlignment, marginV: 160 });
        AsrEditorUtils.applyTrackStyle(MaweBoot.DATA, extensionTrack,
          { ...extensionStyle, alignment: extensionAlignment, marginL: 40, marginR: 50 });
        MawePlaybackLoop.refreshSubtitlePreview(1000, 0);
        const tracks = window.MaweAssCanvas.lastRender.tracks;
        results.push({ mainAlignment, extensionAlignment,
          main: { alignment: tracks[0].alignment, anchor: tracks[0].anchor, height: tracks[0].blockHeight },
          extension: { alignment: tracks[1].alignment, anchor: tracks[1].anchor, height: tracks[1].blockHeight },
          overlay: { alignment: tracks[2].alignment, anchor: tracks[2].anchor },
          ass: MaweExportSrt.buildAss(),
        });
      }
    }
    return results;
  });
  const windowRow = alignment => alignment >= 7 ? 0 : alignment >= 4 ? 1 : 2;
  for (const variant of variants) {
    const alignment = variant.extensionAlignment;
    expect(variant.extension.alignment).toBe(alignment);
    // 叠加字幕的对齐列跟随主字幕。
    const overlayAlignment = (variant.mainAlignment - 1) % 3 + 1;
    expect(variant.overlay.alignment).toBe(overlayAlignment);
    const mainRow = windowRow(variant.main.alignment);
    const mainTop = variant.main.anchor.y - variant.main.height * mainRow / 2;
    // 副字幕固定在其样式行位的预设位置（MarginV 100）；底部行位于主字幕下方。
    const extRow = windowRow(variant.extensionAlignment);
    const extExpectedY = [100, 540, 1080 - 100][extRow];
    expect(variant.extension.anchor.y).toBeCloseTo(extExpectedY, 0);
    // 叠加字幕固定锚定在主字幕上方。
    expect(variant.overlay.anchor.y).toBeLessThan(mainTop);
    expect(variant.overlay.anchor.y).toBeGreaterThan(0);
    const events = variant.ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
    for (const [index, item, rowAlignment] of [[1, variant.extension, alignment], [2, variant.overlay, overlayAlignment]]) {
      const position = /\\pos\(([^)]+)\)/.exec(events[index]);
      expect(position, 'layer event carries an explicit position').not.toBeNull();
      const [posX, posY] = position[1].split(',').map(Number);
      expect(posX).toBeCloseTo(item.anchor.x, 3);
      expect(posY).toBeCloseTo(item.anchor.y, 3);
      expect(events[index]).toContain(`\\an${rowAlignment}\\q2`);
    }
  }
  await page.screenshot({ path: test.info().outputPath('top-right-ass-anchor.png') });
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('ASS mode uses track selectors that leave library defaults independent', async ({ page }) => {
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: true,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [{ id: 'extension-001', start: 0, end: 2000, text: 'extension cue' }],
      }],
      bindings: [],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'ass-style-settings.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  await expect(page.locator('.cue[data-idx="0"]')).toBeVisible();

  // 打开设置 → 字幕样式；ASS 模式关闭时保持 CSS 控件。
  await toggleGlobalSettings(page);
  await openSettingsPage(page, 'subtitle-style');
  await expect(page.locator('#main-subtitle-css-fields')).toBeVisible();
  await expect(page.locator('#main-ass-style-fields')).toBeHidden();
  await expect(page.locator('#subtitle-style-ass-mode-hint')).toBeHidden();

  // 「颜色字幕样式」常驻「字幕颜色」页：ASS 关闭时隐藏，显示 CSS「预览颜色样式」。
  await openSettingsPage(page, 'project-color');
  await expect(page.locator('#ass-color-style-row')).toBeHidden();
  await expect(page.locator('#ass-color-speaker-hint')).toBeHidden();
  await expect(page.locator('#subtitle-color-style-control')).toBeVisible();
  await openSettingsPage(page, 'subtitle-style');

  // 开启 ASS 模式：hint 出现，CSS 控件换成样式库选择器（主/副都换）。
  await page.locator('#ass-mode-toggle').check();
  await expect(page.locator('#subtitle-style-ass-mode-hint')).toBeVisible();
  await expect(page.locator('#main-subtitle-css-fields')).toBeHidden();
  await expect(page.locator('#main-ass-style-fields')).toBeVisible();
  await expect(page.locator('#extension-subtitle-preview-settings')).toBeVisible();
  await expect(page.locator('#extension-subtitle-css-fields')).toBeHidden();
  await expect(page.locator('#extension-ass-style-fields')).toBeVisible();
  await expect(page.locator('#main-ass-style-select')).toHaveValue('ass');
  await expect(page.locator('#extension-ass-style-select')).toHaveValue('ass-extension');

  // 「编辑样式」按钮：打开样式库窗口并定位到下拉当前选中的样式。
  await page.locator('#main-ass-style-edit').click();
  await expect(page.locator('#ass-style-window')).toHaveClass(/show/);
  const mainSelectedId = await page
    .locator('#ass-style-list [data-ass-selection-id][aria-selected="true"]')
    .getAttribute('data-ass-selection-id');
  await expect(page.locator('#main-ass-style-select')).toHaveValue(mainSelectedId);
  await page.locator('#ass-style-window-close').click();
  await page.locator('#extension-ass-style-edit').click();
  const extensionSelectedId = await page
    .locator('#ass-style-list [data-ass-selection-id][aria-selected="true"]')
    .getAttribute('data-ass-selection-id');
  await expect(page.locator('#extension-ass-style-select')).toHaveValue(extensionSelectedId);
  await page.locator('#ass-style-window-close').click();

  // ASS 模式下「颜色字幕样式」在「字幕颜色」页替代「预览颜色样式」显示。
  await openSettingsPage(page, 'project-color');
  await expect(page.locator('#ass-color-style-row')).toBeVisible();
  await expect(page.locator('#subtitle-color-style-control')).toBeHidden();
  await page.locator('#ass-color-style').selectOption('speaker');
  await expect(page.locator('#ass-color-speaker-hint')).toBeVisible();
  await expect(page.locator('#ass-color-speaker-hint')).toContainText('先分配说话人，并勾选');
  await expect(page.locator('#ass-color-speaker-export-link')).toHaveText('导出带上说话人');
  await page.locator('#ass-color-speaker-export-link').click();
  await expect(page.locator('#editor-settings-page-project-color')).toBeVisible();
  await openSettingsPage(page, 'project-color');
  await page.locator('#ass-color-style').selectOption('stroke');
  await expect(page.locator('#ass-color-style')).toHaveValue('stroke');
  await openSettingsPage(page, 'subtitle-style');

  // 选择样式写入各自的轨道快照。用户级方案仍提供新工程的默认值。
  await page.locator('#main-ass-style-select').selectOption('default');
  await page.locator('#extension-ass-style-select').selectOption('default');
  const savedStyles = await page.evaluate(() => {
    const library = window.AsrEditorUtils.normalizeAssStyleLibrary(ASS_STYLE_LIBRARY);
    const profile = window.AsrEditorUtils.assProfileForId(
      library, library.assignments.assExportProfileId,
    );
    const project = JSON.parse(MaweJsonRepair.buildJson({ forFileExport: true }));
    const main = AsrEditorUtils.getMainTrack(project);
    const secondary = AsrEditorUtils.getExtensionTrack(project);
    return {
      profileStyleId: profile.styleId,
      libraryExtensionStyleId: library.assignments.assExtensionStyleId,
      main: AsrEditorUtils.resolveTrackStyle(project, main, library).libraryStyle?.id,
      secondary: AsrEditorUtils.resolveTrackStyle(project, secondary, library).libraryStyle?.id,
    };
  });
  expect(savedStyles).toEqual({ profileStyleId: 'ass', libraryExtensionStyleId: 'ass-extension',
    main: 'default', secondary: 'default' });

  await expect(page.locator('#ass-style-manager-open')).toBeVisible();
  await page.locator('#ass-style-manager-open').click();
  await page.locator('#ass-profile-list [data-ass-selection-kind="profile"]').first().click();
  await expect(page.locator('#ass-profile-form')).toBeVisible();
  await expect(page.locator('#ass-profile-extension-style-field')).toBeVisible();
  await expect(page.locator('#ass-profile-extension-style')).toHaveValue('ass-extension');

  await page.locator('#ass-style-window-close').click();
  await expect(page.locator('#extension-ass-style-select')).toHaveValue('default');
  await page.locator('#extension-ass-style-select').selectOption('ass-extension');
  await expect(page.locator('#extension-ass-style-select')).toHaveValue('ass-extension');
  await page.locator('#main-ass-style-select').selectOption('ass');
  await expect(page.locator('#main-ass-style-select')).toHaveValue('ass');
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('ASS export gates extension cues on the multi-subtitle toggle and keeps gap-removed ASS three-track', async ({ page }) => {
  await stubAssFontCoverage(page);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error?.stack || error)));
  const project = {
    segments: [{ id: 'main-001', start: 0, end: 2000, text: 'main cue' }],
    multi_subtitle: {
      schema: 'moy.asr.multi_subtitle.v1',
      enabled: false,
      display_mode: 'both',
      tracks: [{
        id: 'extension-1', role: 'extension', name: 'English', language: 'English', split_mode: 'word',
        segments: [{ id: 'extension-001', start: 3200, end: 3700, text: 'extension cue' }],
      }],
      bindings: [],
    },
    overlay_track: {
      enabled: true,
      segments: [{ id: 'overlay-001', start: 3300, end: 3800, text: 'overlay cue' }],
    },
    gap_remove: {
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
      gaps: [{ start: 2000, end: 3000, removed: true }],
    },
    waveform: generateWaveformPayload(3000),
  };
  await page.goto(server.url);
  await dropFiles(page, [{
    name: 'ass-extension-gate.json',
    type: 'application/json',
    base64: Buffer.from(JSON.stringify(project), 'utf8').toString('base64'),
  }]);
  await expect(page.locator('.cue[data-idx="0"]')).toBeVisible();

  // 多重字幕关闭（轨道数据保留）：常规 ASS 与去空隙 ASS 都不输出副字幕；
  // 叠加轨照常导出，去空隙时间统一压缩。
  // 此用例同时核对动画跨分片时钟；显式开启 fad，不依赖内置默认开关。
  await page.evaluate(() => {
    ASS_STYLE_LIBRARY.assProfiles.find(profile => profile.id === 'ass').animations.fad.enabled = true;
  });
  await waitForAssFonts(page);
  const disabled = await page.evaluate(() => ({
    ass: MaweExportSrt.buildAss(),
    gapRemoved: MaweExportSrt.buildGapRemovedAss(),
  }));
  const disabledLines = disabled.ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  expect(disabledLines).toHaveLength(2);
  expect(disabledLines.every((line) => !line.startsWith('Dialogue: 1,'))).toBe(true);
  expect(disabled.ass).not.toContain('Style: Extension,');
  expect(disabledLines[1]).toContain(',Overlay,,0,0,0,,{\\an2\\q2\\pos(');
  expect(disabledLines[1]).toMatch(/\{\\fad\(250,250\)\}overlay cue$/u);
  const gapRemovedLines = disabled.gapRemoved.split('\n').filter((line) => line.startsWith('Dialogue:'));
  expect(gapRemovedLines).toHaveLength(2);
  expect(gapRemovedLines.every((line) => !line.includes(',Extension,'))).toBe(true);
  expect(gapRemovedLines[1]).toContain('0:00:02.30,0:00:02.80');
  expect(gapRemovedLines[1]).toContain(',Overlay,,0,0,0,,{\\an2\\q2\\pos(');
  expect(gapRemovedLines[1]).toMatch(/\{\\fad\(250,250\)\}overlay cue$/u);

  // 开启多重字幕（不重载工程，直接翻转状态）：副字幕恢复导出，
  // 去空隙 ASS 与常规 ASS 同一三轨契约（3200-3700 → 2200-2700）。
  const enabled = await page.evaluate(() => {
    AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).enabled = true;
    return { ass: MaweExportSrt.buildAss(), gapRemoved: MaweExportSrt.buildGapRemovedAss() };
  });
  const enabledLines = enabled.ass.split('\n').filter((line) => line.startsWith('Dialogue:'));
  // Active-cue boundaries split the two overlapping secondary cues. They keep
  // their original coverage and clocks, rather than one Dialogue per track.
  const assertSecondaryCoverage = (lines, offset) => {
    expect(lines).toHaveLength(5);
    const extension = lines.filter(line => line.startsWith('Dialogue: 1,'));
    const overlay = lines.filter(line => line.startsWith('Dialogue: 2,'));
    const time = ms => `0:00:${String(Math.floor(ms / 1000)).padStart(2, '0')}.${String((ms % 1000) / 10).padStart(2, '0')}`;
    const ranges = events => events.map(line => line.split(',').slice(1, 3));
    expect(ranges(extension)).toEqual([[time(3200 - offset), time(3300 - offset)], [time(3300 - offset), time(3700 - offset)]]);
    expect(ranges(overlay)).toEqual([[time(3300 - offset), time(3700 - offset)], [time(3700 - offset), time(3800 - offset)]]);
    for (const [events, style, text] of [[extension, 'Extension', 'extension cue'], [overlay, 'Overlay', 'overlay cue']]) {
      for (const line of events) {
        expect(line).toContain(`,${style},,0,0,0,,{\\an2\\q2\\pos(`);
        expect(line.endsWith(text)).toBe(true);
        expect(line).toContain('\\fade(255,0,255,');
      }
    }
    expect(extension[1]).toContain('\\fade(255,0,255,-100,150,150,400)');
    expect(overlay[1]).toContain('\\fade(255,0,255,-400,-150,-150,100)');
  };
  assertSecondaryCoverage(enabledLines, 0);
  const enabledGapRemovedLines = enabled.gapRemoved.split('\n').filter((line) => line.startsWith('Dialogue:'));
  assertSecondaryCoverage(enabledGapRemovedLines, 1000);
  expect(pageErrors, `Page errors: ${pageErrors.join(' | ')}`).toEqual([]);
});

test('Z/X edits the selected overlay cue and undo restores it without changing main', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-zx', start: 1000, end: 4000, text: 'main' }],
    overlay_track: { enabled: true, segments: [{ id: 'overlay-zx', start: 1200, end: 3800, text: 'overlay' }] },
    waveform: generateWaveformPayload(5000),
  };
  await page.goto(server.url);
  await dropFiles(page, [{ name: 'overlay-zx.json', type: 'application/json', base64: Buffer.from(JSON.stringify(project)).toString('base64') }]);
  const block = page.locator('.waveform-cue-block[data-track="overlay"][data-overlay-idx="0"]');
  await block.click();
  await moveWaveformPointerToTime(page, block, 2000);
  await page.keyboard.press('z');
  const ranges = () => page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(s => [s.start, s.end]),
    overlay: AsrEditorUtils.getOverlayTrack(MaweBoot.DATA).segments.map(s => [s.start, s.end]),
  }));
  await expect.poll(ranges).toEqual({ main: [[1000, 4000]], overlay: [[2000, 3800]] });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(ranges).toEqual({ main: [[1000, 4000]], overlay: [[1200, 3800]] });
});


test('binding auto-sync reports an extra subtitle removed and undo restores both', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-bind-impact', start: 1000, end: 3000, text: 'main' }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: { schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      tracks: [{ id: 'ext-bind-impact', role: 'extension', name: 'English', language: 'en', split_mode: 'word',
        segments: [
          { id: 'bound', start: 1200, end: 2000, text: 'bound' },
          { id: 'covered', start: 2400, end: 2800, text: 'covered' },
        ] }], bindings: [] },
  };
  await page.goto(server.url);
  await dropFiles(page, [{ name: 'binding-impact.json', type: 'application/json', base64: Buffer.from(JSON.stringify(project)).toString('base64') }]);
  await page.locator('.multi-cue-column.main').first().click();
  await page.locator('.multi-cue-column.extension[data-ext-idx="0"]').first().click({ button: 'right' });
  let impact = '';
  page.once('dialog', async dialog => {
    impact = dialog.message();
    await dialog.accept();
  });
  await page.locator('#ctxmenu .item').filter({ hasText: '与选中的主字幕绑定' }).click();
  expect(impact).toContain('删除 1 条副字幕');
  await expect(page.locator('#hint-stack')).toContainText('删除 1 条副字幕');
  const ranges = () => page.evaluate(() => AsrEditorUtils.getExtensionTrack(MaweBoot.DATA).segments.map(s => [s.id, s.start, s.end]));
  await expect.poll(ranges).toEqual([['bound', 1000, 3000]]);
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(ranges).toEqual([['bound', 1200, 2000], ['covered', 2400, 2800]]);
});

test('same-speaker merge reports linked trimming and undo restores the project', async ({ page }) => {
  const project = {
    segments: [{ id: 'main-a', start: 1000, end: 1800, text: 'one', speaker: 'person' },
      { id: 'main-b', start: 1800, end: 3000, text: 'two', speaker: 'person' }],
    waveform: generateWaveformPayload(5000),
    multi_subtitle: { schema: 'moy.asr.multi_subtitle.v1', enabled: true, display_mode: 'both',
      tracks: [{ id: 'ext', segments: [{ id: 'bound', start: 1100, end: 1500, text: 'bound', speaker: 'person' },
        { id: 'nearby', start: 2950, end: 3500, text: 'nearby', speaker: 'person' }] }],
      bindings: [{ id: 'binding', track_id: 'ext', main_segment_ids: ['main-a'], extension_segment_ids: ['bound'] }] },
  };
  await page.goto(server.url);
  await dropFiles(page, [{ name: 'same-speaker-merge.json', type: 'application/json', base64: Buffer.from(JSON.stringify(project)).toString('base64') }]);
  const snapshot = () => page.evaluate(() => AsrEditorUtils.snapshotProjectContent(MaweBoot.DATA));
  const before = await snapshot();
  await page.evaluate(() => { MaweSettings.EDITOR_SETTINGS.multiSubtitleAutoSyncDuration = true; MaweSegmentOps.mergeSegments([0, 1]); });
  await expect(page.locator('#hint-stack')).toContainText('裁剪 1 条其他副字幕');
  const after = await snapshot();
  expect(after.tracks.find(t => t.role === 'main').segments).toHaveLength(1);
  expect(after.tracks.find(t => t.role === 'secondary').segments.find(s => s.id === 'nearby').start).toBe(3000);
  await page.evaluate(() => MaweHistory.performUndo());
  expect(await snapshot()).toEqual(before);
});

test('bulk selection keeps crossed bilingual binding order, hidden cues and waveform markers', async ({ page }) => {
  const makeTrack = (id, role, disabled) => ({
    id, role, name: id, enabled: true,
    segments: Array.from({ length: 12 }, (_, i) => ({
      id: id + i, start: i * 500, end: i * 500 + 400, text: id + i, disabled: i === disabled,
    })),
  });
  const main = makeTrack('m', 'main', 7);
  const secondary = makeTrack('s', 'secondary', 3);
  const bindings = main.segments.flatMap((cue, i) => {
    if (i === 5) return [];
    const other = secondary.segments[11 - i];
    return [{ id: 'b' + i, source: { track_id: 'm', segment_id: cue.id },
      target: { track_id: 's', segment_id: other.id },
      start_offset_ms: other.start - cue.start, end_offset_ms: other.end - cue.end }];
  });
  const project = { schema: 'moy.asr.project.v2', tracks: [main, secondary], bindings,
    bilingual: { active_track_id: 's', display_mode: 'both' },
    subtitle_groups: { next_id: 1, color: [], sticker: [] } };
  await page.goto(server.url);
  await dropFiles(page, [{ name: 'crossed.mosp', type: 'application/json',
    base64: Buffer.from(JSON.stringify(project)).toString('base64') }]);
  await expect(page.locator('.cue[data-idx]')).toHaveCount(12);
  await page.evaluate(() => {
    MaweDom.hideDisabled = true;
    MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair = true;
    document.getElementById('cues-container').focus();
  });
  await page.keyboard.press('Control+a');
  const selection = () => page.evaluate(() => {
    const markers = MaweMultiSubtitleCore.getBindingMarkerTargets();
    return { main: [...MaweSelection.selectedIdxs], secondary: [...MaweSelection.selectedExtensionIdxs],
      markedMain: [...markers.main].sort((a, b) => a - b), markedSecondary: [...markers.extension].sort((a, b) => a - b) };
  });
  expect(await selection()).toEqual({
    main: [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11],
    secondary: [11, 10, 9, 8, 7, 5, 2, 1, 0, 4, 6],
    markedMain: [0, 1, 2, 3, 4, 6, 7, 8, 9, 10, 11],
    markedSecondary: [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11],
  });
  await page.keyboard.press('Control+d');
  expect(await selection()).toEqual({ main: [], secondary: [], markedMain: [], markedSecondary: [] });
  await page.evaluate(() => { MaweSelection.clearSelection(); MaweSelection.selectExtensionRange(0, 11); });
  const secondaryRange = await selection();
  expect(secondaryRange.secondary).toEqual([0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11]);
  expect(secondaryRange.main).toEqual([11, 10, 9, 6, 4, 3, 2, 1, 0]);
  await expect(page.locator('.multi-cue-column.main.selected')).toHaveCount(9);
  await page.evaluate(() => { MaweSelection.clearSelection(); MaweSelection.selectRange(0, 11); });
  const mainRange = await selection();
  expect(mainRange.main).toEqual([0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11]);
  expect(mainRange.secondary).toEqual([11, 10, 9, 8, 7, 5, 2, 1, 0]);
});

test.describe('selected subtitle roles', () => {
  test.beforeEach(async ({ page }) => {
    await disableOnboarding(page);
    await page.addInitScript(() => {
      sessionStorage.setItem('maw.new-features.editor.session.v1', 'done');
      window.showSaveFilePicker = async (options) => ({
        name: options.suggestedName,
        async createWritable() { return { async write(blob) { window.__roleSave = await blob.text(); }, async close() {} }; },
      });
    });
    await importPair(page);
    await page.locator('#multi-subtitle-import-extension').click();
    await page.locator('#multi-subtitle-import-result-confirm').click();
  });

  const cue = (page, text, side = 'extension') => page.locator('.multi-cue-column.' + side).filter({ hasText: text });
  const action = (page, kind) => page.locator('#ctxmenu [data-subtitle-role="' + kind + '"]');
  const read = (page) => page.evaluate(() => ({
    main: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map(s => s.text),
    secondary: MaweMultiSubtitleCore.getActiveExtensionTrack().segments.map(s => s.text),
    links: MaweBoot.DATA.bindings.length,
  }));

  async function reopen(page, ready = '.multi-dual-cue') {
    await page.locator('#download-json').click();
    await expect.poll(() => page.evaluate(() => !!window.__roleSave)).toBe(true);
    const json = await page.evaluate(() => window.__roleSave);
    await page.reload();
    await dropFiles(page, [{ name: 'role.json', type: 'application/json', base64: Buffer.from(json).toString('base64') }]);
    await expect(page.locator(ready).first()).toBeVisible();
  }

  test('promotes unbound secondary at a touching edge, with one-step undo and redo', async ({ page }) => {
    await page.evaluate(() => {
      MaweMultiSubtitleCore.getActiveExtensionTrack().segments[2].start = 5000;
      for (const track of MaweBoot.DATA.tracks) for (const cue of track.segments) delete cue._dirty;
      window.MAWE_I18N.applyLanguage('en');
    });
    const before = await read(page);
    await cue(page, 'unmatched').click({ button: 'right' });
    await expect(action(page, 'swap')).toHaveCount(0);
    await expect(action(page, 'promote')).toHaveText('Convert to primary subtitle');
    await action(page, 'promote').focus();
    await page.keyboard.press('Enter');
    const after = { main: [...before.main, 'unmatched'], secondary: before.secondary.slice(0, 2), links: 2 };
    expect(await read(page)).toEqual(after);
    expect(await page.evaluate(() => MaweBoot.DATA.tracks.flatMap(track =>
      track.segments.filter(cue => cue._dirty).map(cue => cue.text)))).toEqual(['unmatched']);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await read(page)).toEqual(before);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await read(page)).toEqual(after);
  });

  test('keeps both speaker identities and bindings intact on a rejected merge', async ({ page }) => {
    await page.evaluate(() => {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].speaker = 'A';
      MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].speaker = 'B';
    });
    const before = await page.evaluate(() => MaweState.segmentsFingerprint());
    await cue(page, 'Hello world.', 'main').click({ button: 'right' });
    await action(page, 'merge').click();
    await expect(page.locator('#hint-stack')).toContainText('不同说话人');
    expect(await page.evaluate(() => MaweState.segmentsFingerprint())).toBe(before);
  });

  test('invalidates the planned role replacement if the project changes while confirming', async ({ page }) => {
    const before = await read(page);
    await cue(page, '你好，世界。').click({ button: 'right' });
    await page.evaluate(() => {
      window.confirm = () => {
        AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].text = 'New text';
        return true;
      };
    });
    await action(page, 'promote').click();
    await expect(page.locator('#hint-stack')).toContainText('选区已变化');
    expect(await read(page)).toEqual({ ...before, main: ['New text', before.main[1]] });
  });

  test('confirms entire overlapping primaries once; leaves unrelated secondary unbound through save and reopen', async ({ page }) => {
    // The selected secondary overlaps both primaries but not the second secondary.
    await page.evaluate(() => {
      MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].end = 3020;
      MaweMultiSubtitleCore.syncBindingOffsets();
    });
    const before = await read(page);
    const prompts = [];
    page.on('dialog', async dialog => {
      prompts.push(dialog.message());
      if (prompts.length === 1) await dialog.dismiss();
      else await dialog.accept();
    });
    for (const commit of [false, true]) {
      await cue(page, '你好，世界。').click({ button: 'right' });
      if (!commit) await page.locator('#ctxmenu').screenshot({ path: test.info().outputPath('role-menu.png') });
      await action(page, 'promote').click();
      expect(prompts.at(-1)).toContain('整条覆盖 2 条');
      if (!commit) expect(await read(page)).toEqual(before);
    }
    const after = { main: ['你好，世界。'], secondary: ['第二句。', 'unmatched'], links: 0 };
    expect(prompts).toHaveLength(2);
    expect(await read(page)).toEqual(after);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await read(page)).toEqual(before);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await read(page)).toEqual(after);
    await reopen(page);
    expect(await read(page)).toEqual(after);
  });

  test('swaps only selected explicit pairs, keeping their stickers, speaker IDs and reversing offsets', async ({ page }) => {
    await page.evaluate(() => {
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      MaweBoot.DATA.speakers = [{ id: 'speaker-1', name: 'Alice', color: '#cc3333' }];
      main[0].speaker = 'speaker-1';
      AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, main, [0], 'sticker',
        { name: 'sample', filename: 'sample.png', rel: 'sample.png' });
    });
    const before = await read(page);
    await cue(page, '你好，世界。').click();
    await cue(page, 'unmatched').click({ modifiers: ['ControlOrMeta'] });
    await cue(page, '你好，世界。').click({ button: 'right' });
    await expect(action(page, 'swap')).toHaveText('交换主副字幕');
    await expect(action(page, 'promote')).toHaveText('转为主字幕');
    await action(page, 'swap').click();
    expect(await read(page)).toEqual({ main: ['你好，世界。', 'Second line.'], secondary: ['Hello world.', '第二句。', 'unmatched'], links: 2 });
    const data = await page.evaluate(() => {
      const primary = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
      const { bindings } = MaweBoot.DATA;
      const secondary = MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0];
      return { sticker: primary.sticker_group_id, secondarySticker: AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, secondary, 'sticker'), speaker: secondary.speaker, id: primary.id, sid: secondary.id, binding: bindings[0] };
    });
    expect(data.sticker).toBeUndefined();
    expect(data.secondarySticker).toMatchObject({ name: 'sample' });
    expect(data.speaker).toBe('speaker-1');
    expect(data.binding).toMatchObject({ source: { segment_id: data.id }, target: { segment_id: data.sid },
      start_offset_ms: -50, end_offset_ms: 50 });
    await page.keyboard.press('ControlOrMeta+z');
    expect(await read(page)).toEqual(before);
    await cue(page, 'Hello world.', 'main').click();
    await cue(page, 'Second line.', 'main').click({ modifiers: ['ControlOrMeta'] });
    await cue(page, 'Second line.', 'main').click({ button: 'right' });
    await expect(action(page, 'swap')).toHaveText('交换主副字幕');
    await action(page, 'swap').click();
    await expect(page.locator('#hint-stack')).toContainText('已互换 2 对主副字幕');
    expect((await read(page)).main).toEqual(before.secondary.slice(0, 2));
  });

  test('disjoint promotions keep the primary between them and preserve its group and binding', async ({ page }) => {
    page.on('dialog', dialog => dialog.accept());
    await page.evaluate(() => {
      const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, segments, [0, 1], 'color', { name: 'yellow', value: '#c4a019' });
    });
    await cue(page, '你好，世界。').click();
    await cue(page, 'unmatched').click({ modifiers: ['ControlOrMeta'] });
    await cue(page, 'unmatched').click({ button: 'right' });
    await action(page, 'promote').click();
    expect(await read(page)).toEqual({ main: ['你好，世界。', 'Second line.', 'unmatched'], secondary: ['第二句。'], links: 1 });
    const result = await page.evaluate(() => {
      const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      return {
        ids: segments.map(s => s.id), binding: [MaweBoot.DATA.bindings[0].source.segment_id],
        color: AsrEditorUtils.materializeTrackSegments(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id)[1].color,
        ref: segments[1].color_ref,
      };
    });
    expect(new Set(result.ids).size).toBe(3);
    expect(result.binding).toEqual([result.ids[1]]);
    expect(result.color).toEqual({ name: 'yellow', value: '#c4a019', start: 3000, end: 5000 });
    expect(result.ref).toBeFalsy();
  });

  test('does not replay a stale action or force a swap across an unselected neighbor', async ({ page }) => {
    const before = await read(page);
    await cue(page, 'unmatched').click({ button: 'right' });
    await page.evaluate(() => MaweSelection.selectOnlyExtension(0));
    await action(page, 'promote').click();
    expect(await read(page)).toEqual(before);
    await page.evaluate(() => {
      MaweSelection.clearSelection();
      MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].end = 3020;
      MaweMultiSubtitleCore.syncBindingOffsets();
    });
    await cue(page, '你好，世界。').click({ button: 'right' });
    await action(page, 'swap').click();
    await expect(page.locator('#hint-stack')).toContainText('调整时间范围');
    expect(await read(page)).toEqual(before);
  });

  test('right-clicking a passive primary narrows the swap to the visible selection', async ({ page }) => {
    await cue(page, '你好，世界。').click();
    await cue(page, '第二句。').click({ modifiers: ['ControlOrMeta'] });
    await expect(page.locator('#sel-count')).toHaveText('4');
    await cue(page, 'Hello world.', 'main').click({ button: 'right' });
    await expect(page.locator('#sel-count')).toHaveText('1');
    await expect(action(page, 'swap')).toHaveText('交换主副字幕');
    await action(page, 'swap').click();
    await expect(page.locator('#hint-stack')).toContainText('已互换 1 对主副字幕');
    expect((await read(page)).main).toEqual(['你好，世界。', 'Second line.']);
  });

  test('right-click keeps the secondary target after a pending sidebar edit redraws the row', async ({ page }) => {
    await cue(page, '你好，世界。').click();
    await page.locator('#cue-panel-text').fill('已编辑');
    await cue(page, '已编辑').click({ button: 'right' });
    page.once('dialog', dialog => dialog.accept());
    await action(page, 'promote').click();
    expect(await read(page)).toEqual({ main: ['已编辑', 'Second line.'], secondary: ['第二句。', 'unmatched'], links: 1 });
    await page.keyboard.press('ControlOrMeta+z');
    expect(await read(page)).toEqual({ main: ['Hello world.', 'Second line.'], secondary: ['已编辑', '第二句。', 'unmatched'], links: 2 });
  });

  test('combines only bound pairs, keeping styles, distinct Undo and compatible timed words through reopen', async ({ page }) => {
    const data = () => page.evaluate(() => {
      const [primary, second] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      const [sub, other] = MaweMultiSubtitleCore.getActiveExtensionTrack().segments;
      return JSON.parse(JSON.stringify({ primary, second, sub, other }, (key, value) => ['_dirty', 'start_frame', 'end_frame'].includes(key) ? undefined : value));
    });
    await page.evaluate(crc => {
      const [p, next] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      const [s] = MaweMultiSubtitleCore.getActiveExtensionTrack().segments;
      p.items = [{ text: p.text, start: 55, end: 900 }];
      s.items = [{ text: s.text, start: 1000, end: 1500 }];
      p.inline_bold = { schema: 'maw.inline-bold.v1', text_crc32: crc, ranges: [[0, 5]] };
      p.inline_color = { schema: 'maw.inline-color.v1', text_crc32: crc, ranges: [[6, 11, '#168A69']] };
      p.assOverride = { scale: 1.22, pos: { x: 320, y: 240 } };
      AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, [0],
        'color', { name: 'yellow', value: '#c4a019' });
      next.items = [{ text: next.text, start: 3250, end: 4750 }];
    }, inlineBoldCrc32('Hello world.'));
    const before = await data();
    await cue(page, '你好，世界。').click();
    await cue(page, 'unmatched').click({ modifiers: ['ControlOrMeta'] });
    await cue(page, '你好，世界。').click({ button: 'right' });
    await expect(action(page, 'merge')).toHaveText('合并主副字幕');
    page.once('dialog', async dialog => {
      expect(dialog.message()).not.toContain('逐字时间');
      await dialog.accept();
    });
    await action(page, 'merge').click();
    const merged = await data();
    expect(merged.primary).toMatchObject({ id: before.primary.id, start: 0, end: 2000,
      text: 'Hello world.\n你好，世界。', color_group_id: before.primary.color_group_id, assOverride: before.primary.assOverride,
      items: [before.primary.items[0], { ...before.sub.items[0], text: '\n你好，世界。' }] });
    const crc = inlineBoldCrc32(merged.primary.text);
    expect(merged.primary.inline_bold).toEqual({ ...before.primary.inline_bold, text_crc32: crc });
    expect(merged.primary.inline_color).toEqual({ ...before.primary.inline_color, text_crc32: crc });
    expect(merged.second).toEqual(before.second);
    expect(merged.sub).toEqual(before.other);
    expect((await read(page)).links).toBe(1);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await data()).toEqual(before);
    expect((await read(page)).links).toBe(2);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await data()).toEqual(merged);
    await reopen(page);
    const after = await data();
    expect(after.primary).toMatchObject({ id: merged.primary.id, text: merged.primary.text, items: merged.primary.items,
      inline_bold: merged.primary.inline_bold, inline_color: merged.primary.inline_color });
    expect((await read(page)).links).toBe(1);
  });

  test('warns before discarding overlapping word timing and restores it on Undo', async ({ page }) => {
    const timing = await page.evaluate(() => {
      const [a] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      const [b] = MaweMultiSubtitleCore.getActiveExtensionTrack().segments;
      a.items = [{ text: a.text, start: 0, end: 1500 }];
      b.items = [{ text: b.text, start: 1000, end: 1950 }];
      return [a.items, b.items];
    });
    const items = () => page.evaluate(() => [AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].items, MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].items]
      .map(value => value?.map(({ text, start, end }) => ({ text, start, end })) ?? null));
    for (const accept of [false, true]) {
      await cue(page, 'Hello world.', 'main').click({ button: 'right' });
      page.once('dialog', async dialog => {
        expect(dialog.message()).toContain('1 对无法保留原逐字时间');
        await (accept ? dialog.accept() : dialog.dismiss());
      });
      await action(page, 'merge').click();
      if (!accept) expect(await items()).toEqual(timing);
    }
    expect((await items())[0]).toBeNull();
    await page.keyboard.press('ControlOrMeta+z');
    expect(await items()).toEqual(timing);
  });

  test('guards mixed visibility and ASS seams, and hides actions when bilingual subtitles are off', async ({ page }) => {
    await page.evaluate(() => { MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0].disabled = true; });
    await cue(page, 'Hello world.', 'main').click({ button: 'right' });
    await action(page, 'merge').click();
    await expect(page.locator('#hint-stack')).toContainText('启用状态不同');
    await page.evaluate(() => {
      MaweSelection.clearSelection();
      const [p] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      const [s] = MaweMultiSubtitleCore.getActiveExtensionTrack().segments;
      p.text = 'main*';
      s.text = 'sub*';
      s.disabled = false;
    });
    await cue(page, 'Hello world.', 'main').click({ button: 'right' });
    await action(page, 'merge').click();
    await expect(page.locator('#hint-stack')).toContainText('合并会改变行内特效');
    await setProjectTrackEnabled(page, 'multi-subtitle-toggle', false);
    const plain = page.locator('#cues-container > .cue').first();
    await plain.click({ button: 'right' });
    await expect(page.locator('#ctxmenu [data-subtitle-role]')).toHaveCount(0);
    await expect(page.locator('#ctxmenu .item').filter({ hasText: '解绑' })).toHaveCount(0);
    await expect(page.locator('#ctxmenu .item').filter({ hasText: '删除字幕' })).toBeVisible();
  });

  test('moves primary cues into an empty secondary track without warning; even the last cue survives reopen', async ({ page }) => {
    await page.evaluate(() => {
      const m = MaweBoot.DATA;
      MaweMultiSubtitleCore.getActiveExtensionTrack().segments.length = 0;
      m.bindings.length = 0;
    });
    const first = cue(page, 'Hello world.', 'main');
    await first.click();
    await cue(page, 'Second line.', 'main').click({ modifiers: ['ControlOrMeta'] });
    await first.click({ button: 'right' });
    const dialogs = [];
    const collectDialog = async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); };
    page.on('dialog', collectDialog);
    await action(page, 'demote').click();
    page.off('dialog', collectDialog);
    expect(dialogs).toEqual([]);
    const allSecondary = { main: [], secondary: ['Hello world.', 'Second line.'], links: 0 };
    expect(await read(page)).toEqual(allSecondary);
    await expect(page.locator('#hint-stack')).toContainText('已将 2 条主字幕转为副字幕');
    await page.keyboard.press('ControlOrMeta+z');
    expect((await read(page)).main).toEqual(allSecondary.secondary);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await read(page)).toEqual(allSecondary);
    await reopen(page, '#cues-container .multi-cue-column.extension');
    expect(await read(page)).toEqual(allSecondary);
  });

  test('demotion counts entire overlaps and keeps v2 sticker groups and per-cue scale through reopen', async ({ page }) => {
    await page.evaluate(() => {
      const [main, retained] = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      const m = MaweBoot.DATA;
      MaweMultiSubtitleCore.getActiveExtensionTrack().segments[1].start = 1999;
      main.assOverride = { scale: 1.25, pos: { x: 250, y: 240 } };
      AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, [main, retained], [0, 1], 'sticker',
        { name: 'sample', filename: 'sample.png', rel: 'sample.png' });
      MaweMultiSubtitleCore.syncBindingOffsets();
    });
    const before = await read(page);
    const messages = [];
    page.on('dialog', async d => { messages.push(d.message()); await (messages.length === 1 ? d.dismiss() : d.accept()); });
    for (const confirm of [false, true]) {
      await cue(page, 'Hello world.', 'main').click({ button: 'right' });
      await action(page, 'demote').click();
      expect(messages.at(-1)).toContain('整条覆盖 2 条重叠的副字幕');
      expect(messages.at(-1)).toContain('解除 2 对主副字幕绑定');
      expect(messages.at(-1)).not.toContain('表情包将移除');
      expect(messages.at(-1)).not.toContain('独立缩放不会生效');
      if (!confirm) expect(await read(page)).toEqual(before);
    }
    const after = { main: ['Second line.'], secondary: ['Hello world.', 'unmatched'], links: 0 };
    expect(await read(page)).toEqual(after);
    await expect(page.locator('#hint-stack')).toContainText('已将 1 条主字幕转为副字幕');
    const inspect = () => page.evaluate(() => {
      const first = MaweMultiSubtitleCore.getActiveExtensionTrack().segments[0];
      const original = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0];
      return { override: first.assOverride, sticker: first.sticker_group_id, sourceSticker: original.sticker_group_id,
        value: AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, first, 'sticker') };
    });
    const demoted = await inspect();
    expect(demoted).toMatchObject({ override: { scale: 1.25, pos: { x: 250, y: 240 } }, value: { filename: 'sample.png' } });
    expect(demoted.sticker).toBe(demoted.sourceSticker);
    await page.keyboard.press('ControlOrMeta+z');
    expect(await read(page)).toEqual(before);
    expect((await inspect()).sourceSticker).toBe(demoted.sourceSticker);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    expect(await read(page)).toEqual(after);
    await reopen(page);
    expect(await read(page)).toEqual(after);
    expect(await inspect()).toEqual(demoted);
    await cue(page, 'Hello world.').click({ button: 'right' });
    await action(page, 'promote').click();
    expect(await page.evaluate(() => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[0].assOverride)).toEqual(demoted.override);
  });

  test('role menu has exact local labels without counts and one divider on either side', async ({ page }) => {
    for (const [lang, side, direction, expected] of [
      ['zh', 'main', 'demote', ['转为副字幕', '交换主副字幕', '合并主副字幕']],
      ['zh', 'extension', 'promote', ['转为主字幕', '交换主副字幕', '合并主副字幕']],
      ['en', 'main', 'demote', ['Convert to secondary subtitle', 'Swap primary and secondary subtitles', 'Merge primary and secondary subtitles']],
      ['en', 'extension', 'promote', ['Convert to primary subtitle', 'Swap primary and secondary subtitles', 'Merge primary and secondary subtitles']],
    ]) {
      await page.evaluate(value => window.MAWE_I18N.applyLanguage(value), lang);
      await cue(page, side === 'main' ? 'Hello world.' : '你好，世界。', side).click({ button: 'right' });
      for (const [i, kind] of [direction, 'swap', 'merge'].entries()) {
        await expect(action(page, kind)).toHaveText(expected[i]);
        await expect(action(page, kind)).toHaveAccessibleName(expected[i]);
      }
      expect(await action(page, direction).evaluate(el => [
        el.previousElementSibling.className, el.nextElementSibling.dataset.subtitleRole,
        el.nextElementSibling.nextElementSibling.dataset.subtitleRole, el.nextElementSibling.nextElementSibling.nextElementSibling.className,
      ])).toEqual(['sep', 'swap', 'merge', 'sep']);
      await page.keyboard.press('Escape');
    }
  });
});
