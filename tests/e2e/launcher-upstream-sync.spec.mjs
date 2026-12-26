import { test, expect } from '@playwright/test';
import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';

async function open(page) {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
}

test('upstream standalone script alignment remains a visible keyboard-accessible tool', async ({ page }) => {
  await open(page);
  await page.locator('#navToolbox').click();
  const nav = page.locator('#toolboxToolNav');
  await expect(nav.locator('#toolboxScriptAlignmentTab')).toBeVisible();
  await nav.locator('#toolboxScriptAlignmentTab').click();
  await expect(page.locator('#toolboxScriptAlignmentPanel')).toBeVisible();
  await expect(page.locator('#toolboxTimestampScriptInputs')).toBeVisible();
  await expect(page.locator('#toolboxUtilityMediaDropZone')).toBeVisible();
  await expect(page.locator('#toolboxOutputField')).toBeHidden();
  await page.locator('#toolboxScriptAlignmentTab').press('ArrowDown');
  await expect(page.locator('#toolboxBurnSubtitleTab')).toBeFocused();
});

test('leaving the AI drawer and switching pages invalidates delayed automatic-step verification', async ({ page }) => {
  await open(page);
  await page.locator('#autoPostprocessEnabled').check();
  // The unconfigured step opens a prompt, then a modal containing the shared settings form.
  await page.locator('#autoStepTranslate').click();
  await expect(page.locator('#autoStepTranslate')).not.toBeChecked();
  await page.locator('#asrApiPrompt button').click();
  await expect(page.locator('#asrApiSheet')).toBeVisible();
  await page.locator('#llmApiKey').fill('demo-key');
  await page.locator('#llmBaseUrl').fill('https://demo.example/v1');
  await page.locator('#llmModel').fill('demo-model');
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = (method, payload) => {
      if (method !== 'test_postprocess_connection') return original(method, payload);
      return new Promise(resolve => { window.finishLateVerification = () => resolve({
        ok: true, saved: true, verified: true, baseUrl: payload.baseUrl, model: payload.model,
        maskedApiKey: 'demo-***', apiKeyRequired: true,
      }); });
    };
  });
  await page.locator('#testLlmConnection').click();
  await page.waitForFunction(() => typeof window.finishLateVerification === 'function');
  await page.locator('#asrApiSheet footer button').click();
  await expect(page.locator('#asrApiSheet')).toBeHidden();
  await page.locator('#navBatch').click();
  await expect(page.locator('#pageBatch')).toBeVisible();
  await page.evaluate(() => window.finishLateVerification());
  await expect(page.locator('#testLlmConnection')).toBeEnabled();
  await expect(page.locator('#pageBatch')).toBeVisible();
  await page.locator('#navTranscribe').click();
  await expect(page.locator('#autoStepTranslate')).not.toBeChecked();
  expect(await page.evaluate(() => window.MAWLauncher.getAutoPostprocessPayload().steps.find(s => s.id === 'translate').enabled)).toBe(false);
});

test('all editor-open entries confirm before replacing the current project', async ({ page }) => {
  await open(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(initialConfig => {
    window.serverStarts = [];
    let runningProject = null;
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async payload => {
      if (method === 'get_config') return initialConfig;
      if (method === 'default_output') return { ok: true, path: 'D:\\Demo\\result.srt' };
      if (method === 'start_server') {
        window.serverStarts.push(payload.jsonPath);
        runningProject = payload.jsonPath;
        return { ok: true, url: 'http://127.0.0.1:8250/' };
      }
      if (method === 'check_server_media') {
        if (window.holdMediaCheck) return new Promise(resolve => {
          window.finishMediaCheck = () => resolve({ ok: true, hasMedia: true, mediaExists: true });
        });
        return { ok: true, hasMedia: true, mediaExists: true };
      }
      if (method === 'get_server_status') return { ok: true, running: runningProject !== null, url: 'http://127.0.0.1:8250/' };
      if (method === 'get_recent_projects') return { ok: true, entries: [], enabled: true };
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  await page.evaluate(async () => {
    window.MAWLauncher.setJsonPath('D:\\Demo\\current.mosp');
    await window.MAWLauncher.openServerEditor();
  });
  await page.locator('#navProjects').click();
  await page.locator('#projectChoose').click();
  await page.locator('#jsonPath').fill('D:\\Demo\\next.mosp');
  await page.keyboard.press('Escape');
  await page.locator('#projectOpenEditor').click();
  await expect(page.locator('#batchConfirmModal')).toBeVisible();
  expect(await page.evaluate(() => window.serverStarts)).toEqual(['D:\\Demo\\current.mosp']);
  await page.locator('#batchConfirmNo').click();
  await page.locator('#projectChoose').click();
  await page.locator('#projectOpenSelected').click();
  await expect(page.locator('#batchConfirmModal')).toBeVisible();
  await page.locator('#batchConfirmNo').click();
  // The completed-transcription entry must use the same guard, not bypass it.
  await page.locator('#navTranscribe').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'D:\\Demo\\result.wav' }));
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill('test-key');
  await page.locator('#asrModelDone').click();
  await page.locator('#start').click();
  await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'done', result: { jsonPath: 'D:\\Demo\\result.mosp' } }));
  await page.locator('#reviewTranscription').click();
  await expect(page.locator('#batchConfirmModal')).toBeVisible();
  expect(await page.evaluate(() => window.serverStarts)).toHaveLength(1);
  await page.locator('#batchConfirmYes').click();
  await expect.poll(() => page.evaluate(() => window.serverStarts)).toEqual(['D:\\Demo\\current.mosp', 'D:\\Demo\\result.mosp']);
  // Opening a delivered batch project goes through the same switch guard.
  await page.evaluate(() => {
    const api = window.MAWLauncher;
    api.addBatchPaths(['D:\\Demo\\batch.wav']);
    api.onBackendEvent({ type: 'batch_started', total: 1 });
    api.onBackendEvent({ type: 'batch_done', outcomes: [{ index: 0, status: 'done', jsonPath: 'D:\\Demo\\batch.mosp' }] });
  });
  await page.locator('#batchQueue .batch-row-actions .inline-link').click();
  await expect(page.locator('#batchConfirmModal')).toBeVisible();
  await page.locator('#batchConfirmNo').click();
  expect(await page.evaluate(() => window.serverStarts)).toHaveLength(2);
  // A changed target during an awaited probe must not bypass that confirmation.
  await page.locator('#navProjects').click();
  await page.locator('#projectChoose').click();
  await page.locator('#jsonPath').fill('D:\\Demo\\approved.mosp');
  await page.evaluate(() => { window.holdMediaCheck = true; });
  await page.locator('#projectOpenSelected').click();
  await page.locator('#batchConfirmYes').click();
  await page.waitForFunction(() => typeof window.finishMediaCheck === 'function');
  await page.locator('#projectChoose').click();
  await page.locator('#jsonPath').fill('D:\\Demo\\unapproved.mosp');
  await page.evaluate(() => { window.holdMediaCheck = false; window.finishMediaCheck(); });
  await expect(page.locator('#projectOpenEditor')).toBeEnabled();
  expect(await page.evaluate(() => window.serverStarts)).toHaveLength(2);
  await expect(page.locator('#projectServerState')).toContainText('result.mosp');
});

test('projects portable entry obeys the standalone retirement flag', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    window.MAWLauncher.config.standaloneEditorSupported = false;
  });
  // Re-render all version-dependent entry points through the production language path.
  await page.locator('#interfaceLanguage').selectOption('en', { force: true });
  await page.locator('#navProjects').click();
  await expect(page.locator('#projectOpenPortable')).toBeHidden();
  await expect(page.locator('#openBlankHtml')).toBeHidden();
});

test('project stop failures show the actionable error report on the Projects page', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 480, height: 560 });
  await open(page);
  const config = await page.evaluate(() => window.MAWLauncher.config);
  await page.addInitScript(initialConfig => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) { window.copiedReport = text; },
    } });
    let running = false;
    window.pywebview = { api: new Proxy({}, { get: (_, method) => method === 'then' ? undefined : async () => {
      if (method === 'get_config') return initialConfig;
      if (method === 'get_recent_projects') return { ok: true, enabled: true, entries: [] };
      if (method === 'start_server') {
        running = true;
        return { ok: true, url: 'http://127.0.0.1:8250/' };
      }
      if (method === 'get_server_status') return { ok: true, running, url: running ? 'http://127.0.0.1:8250/' : '' };
      if (method === 'stop_server') {
        window.stopRequested = true;
        return { ok: false, field: 'port', code: 'server_stop_failed', detail: 'demo stop refusal' };
      }
      return { ok: true };
    } }) };
  }, config);
  await page.reload();
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  await page.locator('#openMawe').click();
  await expect(page.locator('#jsonPathError')).toHaveText('请先选择或拖入工程文件，再打开编辑器。');
  await expect(page.locator('#projectStopServer')).toBeHidden();
  await page.keyboard.press('Escape');
  await page.locator('#projectOpenBlank').click();
  await page.locator('#projectStopServer').click();
  await page.waitForFunction(() => window.stopRequested);
  const alert = page.locator('#pageProjects').getByRole('alert');
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('无法停止当前端口上的 MAW 字幕编辑服务器');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(alert.getByRole('button', { name: '复制错误报告' })).toBeInViewport();
  const gap = await alert.evaluate(node => node.getBoundingClientRect().top - node.previousElementSibling.getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: testInfo.outputPath('project-stop-error.png') });
  await alert.getByRole('button', { name: '复制错误报告' }).click();
  await expect.poll(() => page.evaluate(() => window.copiedReport)).toContain('server_stop_failed');
  expect(await page.evaluate(() => window.copiedReport)).toContain('demo stop refusal');
  await expect(page.locator('#projectStopServer')).toBeEnabled();
  await alert.getByRole('button', { name: '关闭提示' }).click();
  await expect(alert).toBeHidden();
});

test('immediately refused automatic-postprocess retry leaves running state', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const original = window.MAWLauncher.callBackend;
    window.MAWLauncher.callBackend = async (method, payload) => method === 'retry_postprocess'
      ? { ok: false, code: 'postprocess_failed', detail: 'demo retry refused' } : original(method, payload);
    window.MAWLauncher.onBackendEvent({ type: 'error', code: 'postprocess_failed', canRetry: true,
      originalSrtPath: 'D:\\Demo\\clip.srt' });
  });
  await expect(page.locator('#openFolder')).toBeVisible();
  await page.locator('#retryPostprocess').click();
  await expect(page.locator('#errorNotice')).toBeVisible();
  await expect(page.locator('#transcriptionArtwork')).toHaveAttribute('data-state', 'failed');
  await expect(page.locator('#openFolder')).toBeVisible();
  await expect(page.locator('#workflowStages')).toBeHidden();
  await expect(page.locator('#stop')).toBeHidden();
});


test('redesigned media selection retains upstream thumbnail controls and audio disable state', async ({ page }) => {
  await open(page);
  const drop = mediaPath => page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), mediaPath);
  await drop('D:/Demo/video.mp4');
  await page.locator('#recognitionExpand').click();
  const checkbox = page.locator('#generateKeyframes');
  await expect(checkbox).toBeVisible();
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeEnabled();
  await expect(page.locator('#selectedMediaName')).toHaveText('video.mp4');
  await drop('D:/Demo/audio.mp3');
  await expect(checkbox).toBeDisabled();
  await expect(page.locator('#generateThumbnailsField')).toBeHidden();
  await expect(checkbox).toBeChecked();
  await expect(page.locator('#generateKeyframesField .misc-option-label')).toHaveCSS('opacity', '0.55');
  await expect(page.locator('#selectedMediaName')).toHaveText('audio.mp3');
  await drop('D:/Demo/video.mp4');
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await expect(page.locator('#generateThumbnailsField')).toBeHidden();
  await checkbox.check();
  await expect(page.locator('#generateThumbnailsField')).toBeVisible();
  const gap = await page.evaluate(() => document.querySelector('#generateThumbnailsField .misc-option-copy').getBoundingClientRect().top - document.querySelector('#generateKeyframesField .misc-option-copy').getBoundingClientRect().bottom);
  expect(gap).toBeGreaterThanOrEqual(8);
  await page.screenshot({ path: '.artifacts/pr235-thumbnail-controls.png', fullPage: true });
});
