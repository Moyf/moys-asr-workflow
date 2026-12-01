import { test, expect } from '@playwright/test';
import { completeStaticLauncherDiscovery } from './launcher-ready.mjs';

const launcherUrl = new URL('../../web/launcher/index.html', import.meta.url).href;

async function openLauncher(page) {
  await page.goto(launcherUrl);
  await completeStaticLauncherDiscovery(page);
  await expect(page.locator('body')).toHaveClass(/launcher-ready/);
}

test('navigation opens the projects and toolbox pages and reuses the same auto-processing form', async ({ page }) => {
  await openLauncher(page);
  await expect(page.locator('#serverCard')).toBeHidden();
  await page.locator('#projectsPageButton').click();
  await expect(page.locator('#serverCard')).toBeVisible();
  await expect(page.locator('#mediaCard')).toBeHidden();
  await page.locator('#toolboxFab').click();
  await expect(page.getByRole('region', { name: '工具箱' })).toBeVisible();
  await page.locator('#settingsButton').click();
  await expect(page.locator('#settingsModal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#settingsModal')).toBeHidden();
  await expect(page.getByRole('region', { name: '工具箱' })).toBeVisible();
  await page.locator('#toolboxReplaceTab').click();
  const field = page.locator('#postprocessReplacements');
  await field.fill('old => new');
  await page.locator('#singleMode').click();
  const step = page.locator('[data-auto-step-row="replace"]');
  await page.locator('#autoPostprocessEnabled').check();
  await step.locator('button').click();
  await expect(page.getByRole('dialog', { name: '工具箱' })).toBeVisible();
  await expect(field).toHaveValue('old => new');
  await expect(page.locator('#runFixedProcess')).toBeHidden();
  await page.locator('#toolboxConfigSteps').getByRole('button', { name: /OCR/ }).click();
  await expect(page.locator('#toolboxOcrPanel')).toBeVisible();
  await page.locator('#toolboxConfigSteps').getByRole('button', { name: /固定替换/ }).click();
  await expect(field).toHaveValue('old => new');
  await page.keyboard.press('Escape');
  await expect(page.locator('#toolboxDrawer')).toBeHidden();
  await expect(step.locator('button')).toBeFocused();
});

test('a single-file result appears only after completion and clears on media change', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#mediaPath').fill('D:/Demo/clip.mp4');
  await page.locator('#srtPath').fill('D:/Demo/clip.srt');
  await page.locator('#apiKey').fill('sk-mock-key');
  await expect(page.locator('#transcriptionResult')).toBeHidden();
  await page.locator('#start').click();
  await expect(page.locator('#stop')).toBeVisible();
  await expect(page.locator('#transcriptionResult')).toBeVisible();
  await expect(page.locator('#reviewTranscription')).toBeVisible();
  await page.locator('#mediaPath').fill('D:/Demo/other.mp4');
  await expect(page.locator('#transcriptionResult')).toBeHidden();
});

test('retrying earlier post-processing cannot replace the active media’s result fields', async ({ page }) => {
  await openLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(config => {
    window.__retryRequested = false;
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async () => {
      if (method === 'get_config') return config;
      if (method === 'retry_postprocess') window.__retryRequested = true;
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await expect(page.locator('body')).toHaveClass(/launcher-ready/);
  await page.locator('#mediaPath').fill('D:/Demo/first.wav');
  await page.locator('#srtPath').fill('D:/Demo/first.srt');
  await page.locator('#apiKey').fill('sk-mock-key');
  await page.locator('#start').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'error', code: 'postprocess_failed', canRetry: true,
  }));
  await page.locator('#mediaPath').fill('D:/Demo/second.wav');
  await page.locator('#srtPath').fill('D:/Demo/second.srt');
  await page.locator('#retryPostprocess').click();
  await page.waitForFunction(() => window.__retryRequested);
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({
    type: 'done', result: { jsonPath: 'D:/Demo/first.mosp', srtPath: 'D:/Demo/first.srt' },
  }));
  await expect(page.locator('#transcriptionResult')).toBeHidden();
  await expect(page.locator('#srtPath')).toHaveValue('D:/Demo/second.srt');
  await expect(page.locator('#openFolder')).toBeVisible();
});

test('multi-file drop opens the actual batch queue and navigation cannot switch a running batch to single', async ({ page }) => {
  await openLauncher(page);
  await page.evaluate(() => {
    window.MAWLauncher.validateApiKey = () => true;
    window.__calls = [];
    window.MAWLauncher.callBackend = async (method, payload) => {
      window.__calls.push({ method, payload });
      return { ok: true };
    };
    const transfer = new DataTransfer();
    transfer.items.add(new File(['audio'], 'first.wav'));
    transfer.items.add(new File(['audio'], 'second.wav'));
    document.getElementById('dropZone').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: transfer }));
  });
  await expect(page.locator('#batchMode')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.batch-row')).toHaveCount(2);
  await page.locator('#batchSrtOnly').check();
  await page.locator('#startBatch').click();
  await page.locator('#singleMode').click();
  await expect(page.locator('#batchMode')).toHaveAttribute('aria-current', 'page');
  await page.locator('#stopBatch').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'batch_done', cancelled: true }));
  await expect(page.locator('.batch-row.cancelled')).toHaveCount(2);
  const calls = await page.evaluate(() => window.__calls);
  expect(calls.map(({ method }) => method)).toEqual(['start_batch_transcription', 'cancel_batch_transcription']);
  expect(calls[0].payload.settings).toMatchObject({ batchSrtOnly: true, generateHtml: false });
  expect(calls[0].payload.settings.mediaPath).toBeUndefined();
  await page.locator('#singleMode').click();
  await expect(page.locator('#mediaCard')).toBeVisible();
});

test('native grouped media drop routes absolute paths into the same queue', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#mediaPath').dispatchEvent('dragenter');
  await page.evaluate(() => window.MAWLauncher.onBackendEvents([
      { type: 'dropMedia', path: 'D:/Demo/native-first.wav', mediaCount: 2 },
      { type: 'dropMedia', path: 'D:/Demo/native-second.wav' },
    ]));
  await expect(page.locator('#batchMode')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.batch-row .batch-path')).toHaveText([
    'D:/Demo/native-first.wav', 'D:/Demo/native-second.wav',
  ]);
});

test('narrow launcher navigation and batch header have at least 8px spacing without horizontal overflow', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 480, height: 600 });
  await openLauncher(page);
  await page.locator('#batchMode').click();
  const dimensions = await page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
    const scroll = document.querySelector('.shell-scroll');
    return {
      nav: rect('#batchMode').top - rect('#singleMode').bottom,
      queue: rect('.batch-toolbar').top - rect('#modeHint').bottom,
      overflow: scroll.scrollWidth - scroll.clientWidth,
    };
  });
  expect(dimensions.nav).toBeGreaterThanOrEqual(8);
  expect(dimensions.queue).toBeGreaterThanOrEqual(8);
  expect(dimensions.overflow).toBe(0);
  await testInfo.attach('spacing', { body: JSON.stringify(dimensions), contentType: 'application/json' });
  await page.screenshot({ path: testInfo.outputPath('launcher-batch-narrow.png') });
});

for (const [language, theme, width] of [['zh', 'light', 900], ['en', 'dark', 640]]) {
  test(`launcher layout remains accessible in ${language}, ${theme}, ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 720 });
    await openLauncher(page);
    await page.locator('#settingsButton').click();
    await page.locator(language === 'zh' ? '#langZh' : '#langEn').click();
    await page.locator(theme === 'light' ? '#themeLight' : '#themeDark').click();
    await page.locator('#settingsClose').click();
    await expect(page.locator('html')).toHaveAttribute('lang', language === 'zh' ? /zh/ : 'en');
    await expect(page.locator('#projectsPageButton')).toHaveAccessibleName(language === 'zh' ? '工程' : 'Projects');
    for (const [id, card] of [
      ['projectsPageButton', '#serverCard'], ['toolboxFab', '#toolboxDrawer'],
      ['singleMode', '#mediaCard'], ['batchMode', '#batchCard'],
    ]) {
      await page.locator(`#${id}`).click();
      await expect(page.locator(card)).toBeVisible();
      expect(await page.locator('.shell-scroll').evaluate(element => element.scrollWidth - element.clientWidth)).toBe(0);
      if (id === 'projectsPageButton' || id === 'toolboxFab') {
        await page.screenshot({ path: testInfo.outputPath(`${id}-${language}-${theme}.png`) });
      }
    }
    await expect(page.locator('#openHtml, #openBlankHtml, #generateHtml')).toHaveCount(0);
  });
}

test('leaving AI settings discards late connection feedback and never restores the old form', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.locator('#llmApiKey').fill('sk-demo-local');
  await page.locator('#llmBaseUrl').fill('https://example.invalid');
  await page.locator('#llmModel').fill('model-at-submit');
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = (method, payload) => {
      if (method === 'test_postprocess_connection') return new Promise(resolve => { window.__finishConnection = resolve; });
      if (method === 'finish_postprocess_connection') {
        window.__connectionDecision = payload;
        return Promise.resolve({ ok: true, saved: false });
      }
      return original(method, payload);
    };
  });
  await page.locator('#testLlmConnection').click();
  await page.waitForFunction(() => typeof window.__finishConnection === 'function');
  await page.locator('#settingsClose').click();
  await page.evaluate(async () => {
    window.__finishConnection({ ok: true, connectionToken: 'deferred-probe', model: 'late-result' });
    // Flush the promise continuation, not a timer or an arbitrary sleep.
    await Promise.resolve();
  });
  await expect(page.locator('#llmModel')).toHaveValue('model-at-submit');
  await expect(page.locator('#llmSettingsSaveStatus')).toHaveText('');
  expect(await page.evaluate(() => window.__connectionDecision)).toEqual({ connectionToken: 'deferred-probe', save: false });
});

test('a late model list cannot replace or unlock the selected provider’s newer request', async ({ page }) => {
  await openLauncher(page);
  await page.locator('#settingsButton').click();
  await page.locator('#settingsLlmTab').click();
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.__finishModels = {};
    window.MAWLauncher.callBackend = (method, payload) => method === 'get_postprocess_models'
      ? new Promise(resolve => { window.__finishModels[payload.providerId] = resolve; })
      : original(method, payload);
  });
  const provider = page.locator('#llmProvider');
  const fetchModels = page.locator('#getLlmModels');
  await provider.selectOption('deepseek');
  await fetchModels.click();
  await page.waitForFunction(() => Boolean(window.__finishModels.deepseek));
  await provider.selectOption('zhipu');
  await fetchModels.click();
  await page.waitForFunction(() => Boolean(window.__finishModels.zhipu));
  await page.evaluate(() => window.__finishModels.deepseek({ ok: true, models: ['old-model'] }));
  await expect(fetchModels).toBeDisabled();
  await expect(provider).toHaveValue('zhipu');
  await page.evaluate(() => window.__finishModels.zhipu({ ok: true, models: ['selected-model'] }));
  await expect(fetchModels).toBeEnabled();
  await page.locator('#llmModelChoicesToggle').click();
  await expect(page.locator('#llmModelOptions')).toContainText('selected-model');
  await expect(page.locator('#llmModelOptions')).not.toContainText('old-model');
});

test('a changed project cancels an older media check before launching the editor', async ({ page }) => {
  await openLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(config => {
    window.__launches = [];
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'check_server_media') {
        if (payload.jsonPath.endsWith('first.mosp')) return new Promise(resolve => { window.__finishMedia = resolve; });
        return { ok: true, hasMedia: true, mediaExists: true };
      }
      if (method === 'choose_file') return new Promise(resolve => { window.__finishChoose = resolve; });
      if (method === 'start_server') window.__launches.push(payload);
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await expect(page.locator('body')).toHaveClass(/launcher-ready/);
  await page.locator('#projectsPageButton').click();
  await page.locator('#jsonPath').fill('D:/Demo/first.mosp');
  await page.evaluate(() => document.getElementById('openMawe').click());
  await page.waitForFunction(() => typeof window.__finishMedia === 'function');
  await page.locator('#jsonPath').fill('D:/Demo/second.mosp');
  await page.evaluate(() => window.__finishMedia({ ok: true, hasMedia: true, mediaExists: true }));
  await expect(page.locator('#openMawe')).toBeEnabled();
  expect(await page.evaluate(() => window.__launches)).toEqual([]);

  await page.evaluate(() => document.getElementById('pickServerMedia').click());
  await page.waitForFunction(() => typeof window.__finishChoose === 'function');
  await page.locator('#jsonPath').fill('D:/Demo/third.mosp');
  await page.evaluate(() => window.__finishChoose({ ok: true, path: 'D:/Demo/second.wav' }));
  await expect(page.locator('#serverMediaPath')).toHaveValue('');
});

test('project and blank editor opens require explicit consent before replacing the current editor', async ({ page }) => {
  await openLauncher(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(config => {
    window.__launches = [];
    window.pywebview = { api: new Proxy({}, { get: (_target, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return config;
      if (method === 'check_server_media') return { ok: true, hasMedia: true, mediaExists: true };
      if (method === 'start_server') {
        window.__launches.push(payload);
        if (!payload.projectSwitchToken) {
          return { ok: false, code: 'project_switch_confirmation_required', projectSwitchToken: 'approved-test-target' };
        }
      }
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await expect(page.locator('body')).toHaveClass(/launcher-ready/);
  await page.locator('#projectsPageButton').click();
  await page.locator('#jsonPath').fill('D:/Demo/selected.mosp');
  await page.locator('#openMawe').click();
  const dialog = page.getByRole('dialog', { name: '切换工程？' });
  await expect(dialog).toBeVisible();
  await expect(page.locator('#projectSwitchCancel')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.locator('#openMawe')).toBeEnabled();
  expect(await page.evaluate(() => window.__launches.length)).toBe(1);

  await page.locator('#openMawe').click();
  await page.locator('#projectSwitchSave').click();
  await expect(page.locator('#status')).toContainText('回到已打开的编辑器保存');
  expect(await page.evaluate(() => window.__launches.length)).toBe(2);

  await page.locator('#openMawe').click();
  await expect(dialog).toBeVisible();
  await page.evaluate(() => {
    const port = document.getElementById('port');
    port.value = '8251';
    port.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#projectSwitchDiscard').click();
  await expect(page.locator('#openMawe')).toBeEnabled();
  expect(await page.evaluate(() => window.__launches.length)).toBe(3);

  await page.locator('#openBlankProject').click();
  await page.locator('#projectSwitchDiscard').click();
  await expect(dialog).toBeHidden();
  await expect(page.locator('#jsonPath')).toHaveValue('');
  const calls = await page.evaluate(() => window.__launches);
  expect(calls).toHaveLength(5);
  expect(calls[3]).toMatchObject({ blank: true, jsonPath: '', mediaPath: '', port: '8251' });
  expect(calls[4]).toEqual({ ...calls[3], projectSwitchToken: 'approved-test-target' });
});
