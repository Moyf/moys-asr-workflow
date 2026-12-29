import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { disableLauncherStartupCard } from './launcher-ready.mjs';
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { cleanupTempDir, disableOnboarding, findFreePort, generateWaveformPayload,
  generateWav, makeTempDir, startServer } from './helpers.mjs';


const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const launcherUrl = launcherFixtureUrl();


async function openLauncher(page) {
  await disableLauncherStartupCard(page);
  await page.goto(launcherUrl);
  await page.waitForFunction(() => window.MAWLauncher?.config?.postprocessProviders?.length > 0);
}


test('keeps the Launcher action bar outside the scrolling content and highlights script drops', async ({ page }) => {
  await openLauncher(page);

  const layout = await page.evaluate(() => {
    const scroll = document.querySelector('.shell-scroll');
    const actions = document.querySelector('.actions');
    const style = actions ? getComputedStyle(actions) : null;
    const scrollStyle = scroll ? getComputedStyle(scroll) : null;
    const scrollRect = scroll?.getBoundingClientRect();
    const actionsRect = actions?.getBoundingClientRect();
    return {
      viewportHeight: window.innerHeight,
      pageCanScroll: document.documentElement.scrollHeight > document.documentElement.clientHeight,
      scrollOverflowY: scroll ? getComputedStyle(scroll).overflowY : '',
      actionsPosition: style?.position || '',
      actionsBottom: style?.bottom || '',
      actionsInsideScroll: Boolean(scroll?.contains(actions)),
      scrollPaddingBottom: scrollStyle?.paddingBottom || '',
      scrollBottom: scrollRect?.bottom || 0,
      actionsTop: actionsRect?.top || 0,
      actionsBottomEdge: actionsRect?.bottom || 0,
    };
  });
  expect(layout.pageCanScroll).toBe(false);
  expect(layout.scrollOverflowY).toBe('auto');
  expect(layout.actionsPosition).toBe('static');
  expect(layout.actionsBottom).toBe('auto');
  expect(layout.actionsInsideScroll).toBe(false);
  expect(layout.scrollPaddingBottom).toBe('20px');
  expect(Math.abs(layout.scrollBottom - layout.actionsTop)).toBeLessThanOrEqual(1);
  expect(layout.actionsBottomEdge).toBeLessThanOrEqual(layout.viewportHeight + 1);

  const scrollbarState = await page.evaluate(() => {
    const preview = document.querySelector('#postprocessScriptPreviewText');
    const previewCard = preview?.closest('.script-preview');
    if (preview && previewCard) {
      previewCard.classList.remove('hidden');
      preview.textContent = 'preview line\n'.repeat(80);
    }
    const elements = [
      document.querySelector('.shell-scroll'),
      preview,
      document.querySelector('#log'),
      document.querySelector('textarea'),
    ];
    return elements.map((element) => ({
      scrollbarWidth: element ? getComputedStyle(element).scrollbarWidth : '',
      webkitWidth: element ? getComputedStyle(element, '::-webkit-scrollbar').width : '',
    }));
  });
  for (const state of scrollbarState) {
    expect(state.scrollbarWidth).toBe('thin');
    expect(state.webkitWidth).toBe('6px');
  }

  const dropState = await page.evaluate(() => {
    const input = document.getElementById('postprocessScriptPath');
    const mediaInput = document.getElementById('mediaPath');
    const transfer = new DataTransfer();
    transfer.items.add(new File(['script'], 'script.txt', { type: 'text/plain' }));
    input.dispatchEvent(new DragEvent('dragenter', {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    }));
    const scriptStyle = getComputedStyle(input);
    const mediaStyle = getComputedStyle(mediaInput);
    return {
      scriptHasHighlight: input.classList.contains('drag-over'),
      mediaHasHighlight: mediaInput.classList.contains('drag-over'),
      scriptBorder: scriptStyle.borderTopColor,
      mediaBorder: mediaStyle.borderTopColor,
      scriptBackground: scriptStyle.backgroundColor,
    };
  });
  expect(dropState.scriptHasHighlight).toBe(true);
  expect(dropState.mediaHasHighlight).toBe(false);
  expect(dropState.scriptBorder).not.toBe(dropState.mediaBorder);
  expect(dropState.scriptBackground).not.toBe('rgba(0, 0, 0, 0)');
});


test('shows the installed OCR settings hint and highlights video drops', async ({ page }) => {
  await openLauncher(page);

  const state = await page.evaluate(() => {
    const config = window.MAWLauncher.config;
    config.ocrRuntime = {
      ...(config.ocrRuntime || {}),
      status: 'ready',
      ready: true,
      path: 'D:\\Demo\\ocr-runtime',
      detail: 'OCR 模型已安装，可以在工具箱中使用。',
    };
    config.ocrModels = (config.ocrModels || []).map((model) => ({ ...model, installed: true, status: 'installed' }));
    window.MAWLauncher.onBackendEvent({ type: 'ocrRuntimeReady', runtime: config.ocrRuntime, models: config.ocrModels });

    const field = document.getElementById('ocrVideoPathField');
    const before = {
      borderTopColor: getComputedStyle(field).borderTopColor,
      backgroundColor: getComputedStyle(field).backgroundColor,
    };
    const transfer = new DataTransfer();
    transfer.items.add(new File(['video'], 'video.mp4', { type: 'video/mp4' }));
    field.dispatchEvent(new DragEvent('dragenter', {
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer,
    }));
    const after = getComputedStyle(field);
    const hint = document.getElementById('ocrRuntimeHint');
    const hintText = Array.from(hint?.childNodes || []).map((node) => node.nodeName === 'BR' ? '\n' : node.textContent || '').join('');
    const pathLink = hint?.querySelector('.runtime-path-link');
    return {
      settingsLabel: document.getElementById('openOcrSettings')?.textContent.trim(),
      settingsHint: document.getElementById('openOcrSettings')?.dataset.title,
      status: document.getElementById('ocrModelStatus')?.textContent || '',
      runtimeHint: hintText,
      runtimePath: pathLink?.textContent || '',
      hasHighlight: field.classList.contains('drag-over'),
      borderChanged: before.borderTopColor !== after.borderTopColor,
      backgroundChanged: before.backgroundColor !== after.backgroundColor,
    };
  });

  expect(state.settingsLabel).toBe('OCR 设置');
  expect(state.settingsHint).toBe('在设置中查看 OCR 支持');
  expect(state.status).toBe('已安装，可直接使用');
  expect(state.runtimeHint).toBe('OCR 模型已安装，可以在工具箱中使用。\nOCR 运行环境目录: D:\\Demo\\ocr-runtime');
  expect(state.runtimePath).toBe('D:\\Demo\\ocr-runtime');
  expect(state.hasHighlight).toBe(true);
  expect(state.borderChanged).toBe(true);
  expect(state.backgroundChanged).toBe(true);

  await page.locator('#settingsButton').click();
  await page.locator('[data-settings-tab="runtime"]').click();
  await expect(page.locator('[data-settings-tab="runtime"]')).toHaveAttribute('aria-selected', 'true');
  await page.locator('#ocrSettingsSection > summary').click();
  await page.locator('#ocrRuntimeHint .runtime-path-link').click();
  await expect.poll(() => page.evaluate(() => window.__openedRuntimeFolder)).toEqual({ kind: 'ocr-runtime' });
});


test('keeps every Editor settings gear visible while left toolbar content shrinks', async ({ page }) => {
  const tempDir = makeTempDir('waveform-toolbar-layout');
  let server;
  try {
    const mediaPath = path.join(tempDir, 'layout.wav');
    const projectPath = path.join(tempDir, 'layout.mosp');
    generateWav(mediaPath, 10);
    writeFileSync(projectPath, JSON.stringify({
      media: 'layout.wav', waveform: generateWaveformPayload(10000),
      segments: [{ id: 'layout-main', start: 0, end: 5000, text: 'Layout check',
        items: [{ start: 0, end: 5000, text: 'Layout check' }] }],
    }), 'utf-8');
    server = await startServer(projectPath, mediaPath, await findFreePort());
    await checkEditorSettingsGears(page, server.url);
  } finally {
    await server?.stop();
    cleanupTempDir(tempDir);
  }
});

async function checkEditorSettingsGears(page, url) {
  await disableOnboarding(page);
  await page.goto(url);
  await page.waitForSelector('#editor-workspace');

  for (const width of [620, 480, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.reload();
    await page.waitForSelector('#editor-workspace');
    const gears = await page.evaluate(() => [
      ['.cue-editor-toolbar', '#cue-editor-settings-toggle'],
      ['.waveform-toolbar', '#waveform-settings-toggle'],
      ['.cue-list-toolbar', '#cue-list-settings-toggle'],
    ].map(([toolbarSelector, buttonSelector]) => {
      const toolbar = document.querySelector(toolbarSelector);
      const button = document.querySelector(buttonSelector);
      const toolbarRect = toolbar?.getBoundingClientRect();
      const buttonRect = button?.getBoundingClientRect();
      return {
        buttonWidth: buttonRect?.width || 0,
        buttonRight: buttonRect?.right || 0,
        toolbarLeft: toolbarRect?.left || 0,
        toolbarRight: toolbarRect?.right || 0,
        gearFlexShrink: button?.parentElement ? getComputedStyle(button.parentElement).flexShrink : '',
      };
    }));
    for (const gear of gears) {
      expect(gear.buttonWidth).toBeGreaterThan(0);
      expect(gear.buttonRight).toBeLessThanOrEqual(gear.toolbarRight + 1);
      expect(gear.buttonRight).toBeGreaterThan(gear.toolbarLeft);
      expect(gear.gearFlexShrink).toBe('0');
    }
    const controls = page.locator('.waveform-toolbar-controls');
    const controlsState = await controls.evaluate(element => ({
      overflowX: getComputedStyle(element).overflowX,
      clientWidth: element.clientWidth,
      labelsDoNotWrap: [...element.querySelectorAll('button')]
        .every(button => getComputedStyle(button).whiteSpace === 'nowrap'),
    }));
    expect(controlsState.overflowX).toBe('auto');
    expect(controlsState.clientWidth).toBeGreaterThan(0);
    expect(controlsState.labelsDoNotWrap).toBe(true);
    // Keyboard focus must reveal the last action while the settings stay fixed.
    await controls.locator('button:visible').last().focus();
    expect(await controls.evaluate(element => {
      const rect = element.getBoundingClientRect();
      const last = document.activeElement.getBoundingClientRect();
      const gear = document.getElementById('waveform-settings-toggle').getBoundingClientRect();
      const toolbar = element.closest('.toolbar').getBoundingClientRect();
      return last.left >= rect.left - 1 && last.right <= rect.right + 1
        && gear.left >= toolbar.left && gear.right <= toolbar.right;
    })).toBe(true);
  }

  const editorScrollbarState = await page.evaluate(() => [
    '.cues-container',
    '.waveform-scroll',
    '.multi-subtitle-import-preview',
  ].map((selector) => {
    const element = document.querySelector(selector);
    return {
      selector,
      scrollbarWidth: element ? getComputedStyle(element).scrollbarWidth : '',
      webkitWidth: element ? getComputedStyle(element, '::-webkit-scrollbar').width : '',
    };
  }));
  for (const state of editorScrollbarState) {
    expect(state.scrollbarWidth, state.selector).toBe('thin');
    expect(state.webkitWidth, state.selector).toBe('6px');
  }
}
