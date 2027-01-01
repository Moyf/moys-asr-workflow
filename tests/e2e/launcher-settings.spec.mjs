import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard, openLauncherStorageFixture } from './launcher-ready.mjs';

const productionUrl = new URL('../../web/launcher/index.html', import.meta.url).href;
test.beforeEach(async ({ page }) => disableLauncherStartupCard(page));

async function general(page) {
  await page.goto(productionUrl);
  await completeStaticLauncherDiscovery(page);
  await page.locator('#settingsButton').click();
  await expect(page.locator('#settingsGeneralPanel')).toBeVisible();
}

test('settings theme swatches track system changes and manual selection', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await general(page);
  const active = page.locator('.theme-choice[aria-pressed=true]');
  const light = page.locator('html[data-theme=light]');
  await expect(active).toHaveId('themeSystem');
  await expect(light).toHaveCount(0);
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(light).toHaveCount(1);
  await expect(active).toHaveId('themeSystem');
  await page.locator('#themeDark .theme-swatch').click();
  await expect(active).toHaveId('themeDark');
  await expect(light).toHaveCount(0);
  await page.locator('#themeLight').press('Enter');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(active).toHaveId('themeLight');
  await expect(light).toHaveCount(1);
  await page.locator('#themeSystem').click();
  await expect(light).toHaveCount(0);
  await expect(active).toHaveId('themeSystem');
});

test('zoom dropdown follows Ctrl shortcuts, persists and leaves the language selection intact', async ({ page }) => {
  await openLauncherStorageFixture(page, launcherFixtureUrl());
  await page.locator('#settingsButton').click();
  const zoom = page.locator('#interfaceZoom');
  const locale = page.locator('#interfaceLanguage');
  await expect(zoom).toHaveValue('100');
  await expect(zoom.locator('option')).toHaveCount(15);
  await zoom.selectOption('125');
  await expect.poll(() => page.evaluate(() => document.documentElement.style.zoom)).toBe('125%');
  await page.locator('#settingsGeneralTab').press('Control+-');
  await expect(zoom).toHaveValue('120');
  await page.evaluate(() => document.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: 100, cancelable: true })));
  await expect(zoom).toHaveValue('115');
  await locale.selectOption('ja');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(zoom).toHaveValue('115');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('MAW_GUI_ZOOM_PERCENT'))).toBe('115');
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.locator('#settingsButton').click();
  await expect(zoom).toHaveValue('115');
  await expect(locale).toHaveValue('ja');
  await page.locator('#settingsGeneralTab').press('Control+0');
  await expect(zoom).toHaveValue('100');
});

test('general settings keep preview tiles, grouped preferences and switches usable at all widths', async ({ page }, info) => {
  await general(page);
  const notify = page.locator('#notifyOnComplete');
  await expect(notify).not.toBeChecked();
  await page.locator('#notifyOnCompleteHint').click();
  await expect(notify).toBeChecked();
  await page.locator('#notifyOnCompleteLabel').click();
  await expect(notify).not.toBeChecked();
  const scroll = page.locator('.settings-scroll');
  await scroll.screenshot({ path: info.outputPath('resources.png') });
  for (const [width, theme, locale] of [[884, 'Light', 'zh'], [1040, 'Dark', 'en'], [660, 'Dark', 'ja'], [390, 'Light', 'zh-TW'], [320, 'Light', 'en']]) {
    await page.setViewportSize({ width, height: 880 });
    await page.locator('#interfaceLanguage').selectOption(locale);
    await page.locator('#theme' + theme).click();
    await scroll.evaluate(el => { el.scrollTop = 0; });
    await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {}))));
    const metrics = await scroll.evaluate(el => {
      const box = node => node.getBoundingClientRect();
      const cards = [...el.querySelectorAll('#settingsGeneralPanel > .settings-section')].map(box);
      const tiles = [...el.querySelectorAll('.theme-choice')].map(box);
      const rows = [...el.querySelectorAll('.settings-toggle')];
      const locale = box(el.querySelector('#interfaceLanguage')), zoom = box(el.querySelector('#interfaceZoom'));
      const gap = (first, second) => Math.max(second.left - first.right, second.top - first.bottom);
      return {
        overflow: el.scrollWidth - el.clientWidth,
        tabOverflow: document.querySelector('.settings-page').scrollWidth - document.querySelector('.settings-page').clientWidth,
        cards: cards.slice(1).map((rect, i) => rect.top - cards[i].bottom),
        tileGap: gap(tiles[0], tiles[1]),
        previewHeight: box(el.querySelector('.theme-swatch')).height,
        localeGap: gap(locale, zoom),
        startupGap: box(el.querySelector('#startupPageSettings')).top - box(el.querySelector('#interfaceZoom')).bottom,
        rows: rows.map(row => {
          const label = box(row.querySelector('.settings-toggle-copy')), toggle = box(row.querySelector('input'));
          return { gap: toggle.left - label.right, offset: Math.abs((toggle.top + toggle.bottom - label.top - label.bottom) / 2) };
        }),
      };
    });
    console.log('General settings', width, metrics);
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(metrics.tabOverflow).toBeLessThanOrEqual(1);
    expect(metrics.previewHeight).toBe(44);
    expect(Math.min(...metrics.cards, metrics.tileGap, metrics.localeGap, metrics.startupGap)).toBeGreaterThanOrEqual(8);
    expect(metrics.rows).toHaveLength(9);
    for (const row of metrics.rows) {
      expect(row.gap).toBeGreaterThanOrEqual(8);
      expect(row.offset).toBeLessThan(1);
    }
    await page.screenshot({ path: info.outputPath('general-' + width + '.png') });
  }
});

test('AI settings distinguish saved verification, edits, fetched models and a failed test', async ({ page }) => {
  await openLauncherStorageFixture(page, launcherFixtureUrl());
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  const badge = page.locator('#llmVerification');
  const provider = page.locator('#llmProvider');
  await expect(badge).toHaveAttribute('data-state', 'unverified');
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'test_postprocess_connection' && payload.save && payload.model === 'deepseek-flash') {
        return { ok: true, saved: true, verified: true, maskedApiKey: 'demo…' };
      }
      return original(method, payload);
    };
  });
  await page.locator('#llmApiKey').fill('demo-only');
  await expect(badge).toHaveAttribute('data-state', 'edited');
  await page.locator('#testLlmConnection').click();
  await expect(badge).toHaveAttribute('data-state', 'verified');
  await page.locator('#getLlmModels').click();
  await expect(page.locator('#llmModelStatus')).toContainText('已获取 2 个模型');
  await expect(page.locator('#llmSettingsSaveStatus')).toBeEmpty();
  await page.locator('#llmModelChoicesToggle').click();
  await expect(badge).toHaveAttribute('data-state', 'verified');
  await page.locator('#llmModelOptions [role=option]').last().click();
  await expect(badge).toHaveAttribute('data-state', 'edited');
  await page.locator('#testLlmConnection').click();
  await expect(badge).toHaveAttribute('data-state', 'failed');
  await page.locator('#llmBaseUrl').fill('https://example.test/v1');
  await expect(badge).toHaveAttribute('data-state', 'edited');
  await provider.selectOption('qwen');
  await expect(badge).toHaveAttribute('data-state', 'unverified');
  await provider.selectOption('deepseek');
  await expect(badge).toHaveAttribute('data-state', 'verified');
});

test('LLM diagnostics reveal only the redacted response for the current draft', async ({ page }, info) => {
  await openLauncherStorageFixture(page, launcherFixtureUrl());
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  const toggle = page.locator('#llmResponseToggle');
  const panel = page.locator('#llmResponse');
  const body = page.locator('#llmResponseBody');
  const candidate = page.locator('#llmApiKey');
  const message = '{"error":{"message":"<b>Unsupported parameter</b>","code":"invalid_request"}}';
  await candidate.fill('fixture-only');
  await page.evaluate(text => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => {
      if (method === 'test_postprocess_connection') return {
        ok: false, field: 'postprocessProvider', code: 'postprocess_connection_failed',
        httpStatus: 400, connectionService: 'openai', connectionHint: 'parameters',
        providerResponse: text, requestId: 'request-42', detail: 'never show this',
      };
      if (method === 'get_postprocess_models') return new Promise(resolve => { window.resolveModels = resolve; });
      return original(method, payload);
    };
  }, message);
  await page.locator('#testLlmConnection').click();
  await expect(page.locator('#llmSettingsSaveStatus strong')).toHaveText('HTTP 400');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(body).toBeEmpty();
  await toggle.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  await expect(body).toHaveText(message);
  await expect(body.locator('b')).toHaveCount(0);
  await expect(panel).toContainText('request-42');
  await expect(page.locator('#llmFeedback')).not.toContainText(/never show this|fixture-only/);
  await toggle.press('Space');
  await expect(panel).toBeHidden();
  await expect(body).toBeEmpty();
  await toggle.click();
  await candidate.fill('new-draft');
  await expect(page.locator('#llmFeedback')).toBeHidden();
  await expect(body).toBeEmpty();

  const fetch = page.locator('#getLlmModels');
  await fetch.click();
  await page.waitForFunction(() => typeof window.resolveModels === 'function');
  await candidate.fill('later-draft');
  await page.evaluate(() => {
    window.resolveModels({ ok: false, httpStatus: 401, providerResponse: 'old key' });
    delete window.resolveModels;
  });
  await expect(fetch).toBeEnabled();
  await expect(toggle).toBeHidden();
  await expect(page.locator('#llmFeedback')).toBeHidden();

  await page.setViewportSize({ width: 390, height: 844 });
  await fetch.click();
  await page.waitForFunction(() => typeof window.resolveModels === 'function');
  await page.evaluate(() => window.resolveModels({
    ok: false, field: 'postprocessModel', code: 'postprocess_models_failed', httpStatus: 404,
    connectionService: 'deepseek', providerResponse: 'x'.repeat(32768), providerResponseTruncated: true,
  }));
  await expect(page.locator('#llmModelError')).toContainText('HTTP 404');
  await toggle.click();
  await expect(page.locator('#llmRequestId')).toBeHidden();
  await expect(page.locator('#llmResponseNote')).toContainText('32,768');
  expect(await body.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight > el.clientHeight)).toBe(true);
  await page.screenshot({ path: info.outputPath('llm-diagnostics-narrow.png') });
  await page.locator('#llmProvider').selectOption('qwen');
  await expect(body).toBeEmpty();
  await expect(page.locator('#llmFeedback')).toBeHidden();
});

for (const action of ['getLlmModels', 'testLlmConnection']) {
  test('LLM saved key arriving during ' + action + ' keeps the result on refocus', async ({ page }) => {
    await openLauncherStorageFixture(page, launcherFixtureUrl());
    await page.locator('#settingsButton').click();
    await page.locator('#settingsLlmTab').click();
    await page.evaluate(() => {
      const original = window.MAWLauncher.callBackend;
      window.MAWLauncher.callBackend = async (method, payload) => {
        if (method === 'get_postprocess_settings' && payload.providerId === 'qwen') {
          return new Promise(resolve => { window.finishKey = resolve; });
        }
        if (method === 'get_postprocess_models' || method === 'test_postprocess_connection') {
          return new Promise(resolve => { window.finishProbe = resolve; });
        }
        const response = await original(method, payload);
        if (method === 'get_config' && payload?.postprocessOnly) window.refreshed = true;
        return response;
      };
    });
    await page.locator('#llmProvider').selectOption('qwen');
    await page.waitForFunction(() => !!window.finishKey);
    const button = page.locator('#' + action);
    await button.click();
    await page.waitForFunction(() => !!window.finishProbe);
    await page.evaluate(() => window.finishKey({ ok: true, apiKey: 'saved-fixture' }));
    await expect(page.locator('#llmApiKey')).toHaveValue('saved-fixture');
    const list = action === 'getLlmModels';
    await page.evaluate(models => window.finishProbe({
      ok: false, httpStatus: 403, connectionService: 'qwen', providerResponse: 'No access',
      code: models ? 'postprocess_models_failed' : 'postprocess_connection_failed',
      field: models ? 'postprocessModel' : 'postprocessProvider',
    }), list);
    await expect(button).toBeEnabled();
    await page.locator('#llmResponseToggle').click();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => window.refreshed);
    await expect(page.locator('#llmResponseBody')).toHaveText('No access');
    await expect(page.locator('#llmFeedback')).toContainText('HTTP 403');
  });
}

test('reset saves all five default segmentation values while preserving custom punctuation', async ({ page }) => {
  await openLauncherStorageFixture(page, launcherFixtureUrl());
  await page.locator('#settingsButton').click();
  await page.locator('#settingsProcessingTab').click();
  const values = { gapSplit: '900', minLen: '7', maxLen: '22', minWords: '5', maxWords: '16' };
  const saved = () => page.evaluate(async ids => {
    const config = await window.MAWLauncher.callBackend('get_config', {});
    return Object.fromEntries(ids.map(id => [id, config[id]]));
  }, Object.keys(values));
  for (const [id, value] of Object.entries(values)) await page.locator('#' + id).fill(value);
  await page.locator('#postprocessExtraSplitPunctuation').fill('。\n！');
  await page.locator('#postprocessPreservePunctuation').fill('！');
  await expect.poll(saved).toMatchObject(values);
  await page.locator('#resetSegmentation').click();
  await expect.poll(saved).toMatchObject(Object.fromEntries(Object.keys(values).map(id => [id, ''])));
  await page.locator('#navTranscribe').click();
  await page.locator('#settingsButton').click();
  await page.locator('#settingsProcessingTab').click();
  for (const id of Object.keys(values)) await expect(page.locator('#' + id)).toHaveValue('');
  await expect(page.locator('#postprocessExtraSplitPunctuation')).toHaveValue('。\n！');
  await expect(page.locator('#postprocessPreservePunctuation')).toHaveValue('！');
});

test('settings keep model controls, split rules and runtime actions separated across widths', async ({ page }, info) => {
  await general(page);
  const panels = {
    Llm: [['llmModel', 'getLlmModels'], ['llmApiKey', 'saveLlmSettings'], ['saveLlmSettings', 'testLlmConnection'],
      ['aiBatchDefault', 'aiBatchProvider'], ['aiBatchProvider', 'aiBatchReduce']],
    Processing: [['resetSegmentation', 'segmentationSummary'], ['segmentationSummary', 'gapSplit'], ['gapSplit', 'minLen']],
    Runtime: [['toggleLocalRuntimeInventory', 'refreshLocalRuntime'], ['refreshOcrRuntime', 'ocrRuntimePath']],
  };
  for (const [width, locale] of [[884, 'zh'], [1040, 'en'], [660, 'ja'], [390, 'zh-TW'], [320, 'en']]) {
    await page.setViewportSize({ width, height: 880 });
    await page.locator('#settingsGeneralTab').click();
    await page.locator('#interfaceLanguage').selectOption(locale);
    await page.locator(width === 1040 || width === 390 ? '#themeDark' : '#themeLight').click();
    for (const [tab, pairs] of Object.entries(panels)) {
      await page.locator('#settings' + tab + 'Tab').click();
      if (tab === 'Llm') await page.locator('#llmProvider').selectOption(width === 1040 ? 'custom' : 'deepseek');
      if (tab === 'Runtime') {
        await page.locator('#ocrSettingsSection > summary').click();
        await page.locator('#localRuntimePanel > summary').click();
        const hint = await page.locator('[data-i18n=settings_ocr_hint]').innerText();
        expect((await page.locator('#ocrSettingsSection').innerText()).split(hint)).toHaveLength(2);
        await page.locator('#toggleLocalRuntimeInventory').click();
        await expect(page.locator('#localRuntimeInventory')).toBeVisible();
      }
      const scroll = page.locator('.settings-scroll');
      await scroll.evaluate(el => { el.scrollTop = 0; });
      await page.evaluate(() => Promise.all(document.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {}))));
      const metrics = await scroll.evaluate((el, pairs) => {
        const box = id => document.getElementById(id).getBoundingClientRect();
        const gaps = pairs.map(([first, second]) => {
          const a = box(first), b = box(second);
          return Math.max(b.left - a.right, b.top - a.bottom);
        });
        const inner = [...el.querySelectorAll('.local-model-list,.local-model-list-item,.settings-section,button')]
          .filter(node => node.clientWidth && node.scrollWidth - node.clientWidth > 1)
          .map(node => [node.id || node.className, node.scrollWidth - node.clientWidth]);
        return { overflow: el.scrollWidth - el.clientWidth, inner, gaps };
      }, pairs);
      console.log('Settings', tab, width, metrics);
      await page.screenshot({ path: info.outputPath(tab + '-' + width + '.png') });
      expect.soft(metrics.overflow, tab + ' ' + width).toBeLessThanOrEqual(1);
      expect.soft(metrics.inner, tab + ' ' + width).toEqual([]);
      expect.soft(Math.min(...metrics.gaps), tab + ' ' + width).toBeGreaterThanOrEqual(8);
      if (tab === 'Llm') {
        await page.locator('#aiBatchSettings').screenshot({ path: info.outputPath('batches-' + width + '.png') });
        await page.locator('#getLlmModels').click();
        await page.locator('#llmModelChoicesToggle').click();
        const options = page.locator('#llmModelOptions');
        await expect(options).toBeVisible();
        const fits = await options.evaluate(menu => {
          const frame = menu.closest('.settings-scroll').getBoundingClientRect();
          const box = menu.getBoundingClientRect();
          return box.left >= frame.left && box.right <= frame.right && menu.scrollWidth <= menu.clientWidth + 1;
        });
        expect.soft(fits, 'Model list ' + width).toBeTruthy();
        await page.screenshot({ path: info.outputPath('model-list-' + width + '.png') });
        await options.locator('[role=option]').first().click();
      }
      if (tab === 'Runtime') {
        await page.locator('#toggleLocalRuntimeInventory').click();
        await page.locator('#localRuntimePanel > summary').click();
        await page.locator('#ocrSettingsSection > summary').click();
      }
    }
  }
});

test('runtime overview supports keyboard disclosure, FFmpeg paths and focus on alignment settings', async ({ page }, info) => {
  await general(page);
  const runtime = page.locator('#runtimeComponents');
  const entries = runtime.locator('.component-row');
  for (const [width, locale] of [[1040, 'en'], [884, 'zh'], [660, 'ja'], [390, 'zh-TW'], [320, 'en']]) {
    await page.setViewportSize({ width, height: 850 });
    await page.locator('#settingsGeneralTab').click();
    await page.locator('#interfaceLanguage').selectOption(locale);
    await page.locator(width === 1040 || width === 390 ? '#themeDark' : '#themeLight').click();
    await page.locator('#settingsRuntimeTab').click();
    await expect(entries).toHaveCount(4);
    await expect(runtime.locator('details[open]')).toHaveCount(0);
    await expect(page.locator('#ffmpegDir')).toContainText('FFmpeg');
    await expect(runtime.locator('.settings-badge:visible')).toHaveCount(4);
    const dimensions = await entries.evaluateAll(nodes => nodes.map(el => {
      const rect = selector => el.querySelector(selector).getBoundingClientRect();
      const icon = rect('.component-icon'), copy = rect('.component-copy');
      const status = [...el.querySelectorAll('.settings-badge')].find(node => node.offsetWidth);
      const badge = status.getBoundingClientRect(), action = rect('.component-action,button');
      const gap = (a, b) => Math.max(b.left - a.right, b.top - a.bottom);
      return { icon: icon.width, gaps: [gap(copy, badge), gap(badge, action)],
        overflow: el.scrollWidth - el.clientWidth, labelHeight: badge.height };
    }));
    console.log('Runtime components', width, dimensions);
    await page.screenshot({ path: info.outputPath('components-' + width + '.png') });
    for (const row of dimensions) {
      expect(row.icon).toBe(width === 320 ? 0 : 34);
      expect(row.overflow).toBeLessThanOrEqual(1);
      expect(row.labelHeight).toBeLessThan(32);
      expect(Math.min(...row.gaps)).toBeGreaterThanOrEqual(8);
    }
  }
  const summary = page.locator('#ocrSettingsSection > summary');
  await summary.press('Enter');
  await expect(page.locator('#ocrRuntimePath')).toBeVisible();
  await summary.press('Space');
  await expect(page.locator('#ocrRuntimePath')).toBeHidden();
  await page.locator('#changeFfmpeg').click();
  await expect(page.locator('#ffmpegPath')).toBeFocused();
  await page.locator('#ffmpegPath').fill('D:/Demo/ffmpeg');
  await page.locator('#saveFfmpeg').click();
  await expect(page.locator('#ffmpegPathBox')).toBeHidden();
  await page.locator('#manageAlignmentModels').click();
  await expect(page.locator('#settingsModelsTab')).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#alignmentSettingsTitle')).toBeFocused();
  await expect(page.locator('#alignmentSettingsTitle')).toBeInViewport();
});

test('runtime overview reflects missing FFmpeg, OCR events and actual alignment dependencies', async ({ page }) => {
  await openLauncherStorageFixture(page, launcherFixtureUrl());
  const initial = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(config => {
    const models = config.alignmentModels.map((model, index) => ({
      ...model, installed: true, runtimeAvailable: index === 0, status: 'ready',
    }));
    let directory = '';
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'get_alignment_models') return { ok: true, models };
      if (method === 'install_ocr_runtime') return { ok: true, installing: true, taskId: 'd'.repeat(32) };
      if (method === 'get_ocr_runtime') return { ok: true, ready: Boolean(window.ocrInstalled), status: window.ocrInstalled ? 'ready' : 'missing' };
      if (method === 'check_ffmpeg') return { ok: true, found: Boolean(directory), directory };
      if (method === 'save_ffmpeg_path') directory = payload.path;
      return { ok: true };
    } }) };
  }, initial);
  await page.reload();
  await completeStaticLauncherDiscovery(page);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsRuntimeTab').click();
  await expect(page.locator('#alignmentComponentStatus')).toHaveText('1/2 就绪');
  await expect(page.locator('#modalFfmpegMissing')).toBeVisible();
  await expect(page.locator('#changeFfmpeg')).toBeHidden();
  await page.locator('#ffmpegPath').fill('D:/Demo/ffmpeg');
  await page.locator('#saveFfmpeg').click();
  await expect(page.locator('#ffmpegDir')).toHaveText('D:/Demo/ffmpeg');
  await expect(page.locator('#changeFfmpeg')).toBeVisible();
  const ocr = page.locator('#ocrComponentStatus');
  await expect(ocr).toHaveText('未安装');
  const toggle = page.locator('#ocrSettingsSection > summary');
  await toggle.click();
  await page.locator('#installOcrRuntime').click();
  await toggle.click();
  await expect(ocr).toHaveText('安装中');
  await page.evaluate(() => {
    window.ocrInstalled = true;
    window.MAWLauncher.onBackendEvent({
      type: 'ocrRuntimeReady', taskId: 'd'.repeat(32), runtime: { ready: true, status: 'ready' }, models: [],
    });
  });
  await expect(ocr).toHaveText('已就绪');
  await expect(page.locator('#ocrSettingsSection')).not.toHaveAttribute('open');
});

test('runtime links reveal the expanded component without scrolling the settings shell, including at 125%', async ({ page }) => {
  await openLauncherStorageFixture(page, launcherFixtureUrl());
  for (const [width, zoom, component, field] of [
    [320, '100', 'localRuntimePanel', 'localRuntimePath'],
    [480, '125', 'ocrSettingsSection', 'ocrRuntimePath'],
    [480, '125', 'localRuntimePanel', 'localRuntimePath'],
  ]) {
    await page.setViewportSize({ width, height: 760 });
    await page.locator('#settingsButton').click();
    await page.locator('#settingsGeneralTab').click();
    await page.locator('#interfaceZoom').selectOption(zoom);
    await page.locator('#navTranscribe').click();
    await page.evaluate(id => window.MAWLauncher.openSettings(id), component);
    await expect(page.locator('#' + component)).toHaveJSProperty('open', true);
    await expect(page.locator('#' + field)).toBeInViewport({ ratio: 0.99 });
    await expect(page.locator('#settingsRuntimeTab')).toBeInViewport();
    await expect(page.locator('.settings-page')).toHaveJSProperty('scrollTop', 0);
    await page.locator('#navTranscribe').click();
  }
});

test('About keeps branding, release controls and links readable in both themes', async ({ page }, info) => {
  await general(page);
  for (const [width, locale] of [[1040, 'en'], [884, 'zh'], [660, 'ja'], [390, 'zh-TW'], [320, 'en']]) {
    await page.setViewportSize({ width, height: 840 });
    await page.locator('#settingsGeneralTab').click();
    await page.locator('#interfaceLanguage').selectOption(locale);
    await page.locator(width === 1040 || width === 390 ? '#themeDark' : '#themeLight').click();
    await page.locator('#settingsAboutTab').click();
    const card = page.locator('.about-launcher');
    await card.locator('img').evaluate(img => img.decode());
    await card.screenshot({ path: info.outputPath('about-' + width + '.png') });
    const metrics = await card.evaluate(el => {
      const rect = selector => el.querySelector(selector).getBoundingClientRect();
      const logo = rect('.about-mascot'), copy = rect('.about-copy'), check = rect('#aboutCheckUpdates');
      const buttons = [...el.querySelectorAll('.about-links button')].map(node => node.getBoundingClientRect());
      const gap = (a, b) => Math.max(b.left - a.right, b.top - a.bottom);
      return {
        overflow: el.scrollWidth - el.clientWidth,
        gaps: [gap(logo, copy), gap(copy, check), gap(rect('.about-header'), buttons[0]),
          ...buttons.slice(1).map((b, index) => gap(buttons[index], b))],
        bottom: Math.max(...buttons.map(b => b.bottom)) - el.getBoundingClientRect().bottom,
      };
    });
    console.log('About', width, metrics);
    expect(metrics.overflow).toBeLessThanOrEqual(1);
    expect(Math.min(...metrics.gaps)).toBeGreaterThanOrEqual(8);
    expect(metrics.bottom).toBeLessThan(0);
  }
});
