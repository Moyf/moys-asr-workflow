import { launcherFixtureUrl } from '../helpers/launcher-browser-fixture.mjs';
import { completeStaticLauncherDiscovery, disableLauncherStartupCard } from './launcher-ready.mjs';
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';


async function openLauncher(page, language) {
  await disableLauncherStartupCard(page);
  await page.goto(launcherFixtureUrl());
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length > 0);
  await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
  if (language === 'en') {
    await page.evaluate(() => window.MAWLauncher.openSettings());
    await page.locator('#interfaceLanguage').selectOption('en');
    await page.locator('#navTranscribe').click();
  }
}

async function enterKey(page, value) {
  await page.locator('#asrConfigure').click();
  await page.locator('#apiKey').fill(value);
  await page.locator('#asrModelDone').click();
}

test('WebView2 media drop waits for a native path, recovers and keeps the newest file', async ({ page }, info) => {
  await page.setViewportSize({ width: 760, height: 760 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openLauncher(page, 'zh');
  await page.evaluate(() => {
    window.MAWLauncher.backend = 'real';
    window.MAWLauncher.config.webview2Drop = true;
    window.chrome ??= {};
    const host = window.chrome.webview = new EventTarget();
    window.__requests = [];
    host.postMessageWithAdditionalObjects = ([handler, payload, requestId], files) => {
      window.__requests.push({ handler, payload: JSON.parse(payload), requestId, names: files.map(file => file instanceof File && file.name) });
    };
  });
  const drop = (names, target = 'mediaDropTitle', events = ['dragenter', 'dragover', 'drop']) =>
    page.evaluate(({ names, target, events }) => {
      const dataTransfer = new DataTransfer();
      for (const name of names) dataTransfer.items.add(new File(['test'], name));
      for (const type of events) {
        document.getElementById(target).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
      }
    }, { names: [names].flat(), target, events });
  const reply = (paths, index = -1) => page.evaluate(({ paths, index }) => {
    const { requestId } = window.__requests.at(index);
    window.chrome.webview.dispatchEvent(new MessageEvent('message', { data: { type: 'maw-launcher-drop', requestId, paths } }));
  }, { paths, index });
  const status = page.locator('#mediaReadStatus');
  const input = page.locator('#mediaPath');
  await drop('test.mp4');
  await expect(status).toBeVisible();
  await expect(status).toHaveText('正在读取媒体…');
  await expect(input).toHaveValue('');
  expect(await page.evaluate(() => window.__requests[0])).toMatchObject({
    handler: 'pywebviewEventHandler', names: ['test.mp4'], requestId: expect.any(String),
    payload: { nodeId: 'maw-launcher-drop', event: { type: 'maw-launcher-drop' } },
  });
  const animation = () => status.evaluate(el => getComputedStyle(el, '::before').animationName);
  expect(await animation()).toBe('asr-step-spin');
  const gaps = await status.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return [rect.left - el.previousElementSibling.getBoundingClientRect().right,
      el.nextElementSibling.getBoundingClientRect().left - rect.right];
  });
  expect(Math.min(...gaps)).toBeGreaterThanOrEqual(8);
  await page.locator('#mediaCard').screenshot({ path: info.outputPath('media-reading.png') });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await animation()).toBe('none');
  await reply([]);
  await expect(status).toBeHidden();
  await expect(page.locator('#mediaPathError')).toContainText('重新拖入');
  await expect(input).toHaveValue('');
  await drop('录音%20.wav');
  await drop('录音%20.wav');
  expect(await page.evaluate(() => window.__requests.length)).toBe(2);
  await reply(['C:\\first\\录音%20.wav']);
  await expect(input).toHaveValue('');
  await expect.poll(() => page.evaluate(() => window.__requests.length)).toBe(3);
  await reply(['D:\\last\\录音%20.wav']);
  await expect(input).toHaveValue('D:\\last\\录音%20.wav');
  await expect(page.locator('#mediaPathError')).toBeEmpty();
  await expect(status).toBeHidden();

  // A timeout must not let a late same-name response satisfy a new request.
  await drop('same.wav');
  await expect(page.locator('#mediaPathError')).toContainText('重新拖入');
  await drop('same.wav');
  await reply(['C:/old/same.wav'], -2);
  await reply(['D:/new/same.wav']);
  await expect(input).toHaveValue('D:/new/same.wav');

  // A reply cannot clear the target of a newer drag in another field.
  await drop('new.wav');
  await drop('server.wav', 'serverMediaPath', ['dragenter', 'dragover']);
  await reply(['D:/new.wav']);
  await expect(input).toHaveValue('D:/new.wav');
  await drop('server.wav', 'serverMediaPath', ['drop']);
  await reply(['D:/server.wav']);
  await expect(page.locator('#serverMediaPath')).toHaveValue('D:/server.wav');
  await expect(input).toHaveValue('D:/new.wav');
});

for (const language of ['zh', 'en']) {
  test('known missing tracks block start, failed and pending probes stay unknown (' + language + ')', async ({ page }, testInfo) => {
    await openLauncher(page, language);
    const config = await page.evaluate(() => window.MAWLauncher.config);
    await page.addInitScript(({ config, language }) => {
      window.__probeMode = 'empty';
      window.__probes = [];
      window.__probeDone = 0;
      window.__starts = [];
      window.pywebview = { api: new Proxy({}, { get(_, method) {
        if (method === 'then') return undefined;
        if (method === 'get_config') return async () => ({ ...config, guiLang: language });
        if (method === 'get_recent_projects') return async () => ({ ok: true, enabled: true, entries: [], limit: 30 });
        if (method === 'default_output') return async ({ mediaPath }) => ({ ok: true, path: mediaPath.replace(/\.[^.]+$/u, '.srt') });
        if (method === 'get_audio_tracks') return async (payload) => {
          window.__probes.push(payload.mediaPath);
          if (payload.mediaPath.endsWith('voice.mp3')) return { ok: true, tracks: [] };
          if (window.__probeMode === 'pending') return new Promise(resolve => { window.__releaseProbe = resolve; });
          window.__probeDone += 1;
          if (window.__probeMode === 'failed') return { ok: false, tracks: [], code: 'audio_tracks_unavailable' };
          if (window.__probeMode === 'invalid') return { ok: true, tracks: null };
          return { ok: true, tracks: [] };
        };
        if (method === 'start_transcription') return async (payload) => {
          window.__starts.push(payload);
          if (payload.mediaPath.endsWith('pending.mp4')) return {
            ok: false, code: 'audio_extraction_failed', detail: 'FFmpeg audio extraction failed before the existing probe completed',
          };
          return { ok: false, code: 'transcription_cancelled' };
        };
        return async () => ({ ok: true });
      } }) };
    }, { config, language });
    await page.reload();
    await completeStaticLauncherDiscovery(page);
    await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length > 0);
    await page.waitForFunction(() => document.body.dataset.workflowReady === 'true');
    await enterKey(page, 'sk-test');
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'C:/media/no-audio.mp4' }));
    await expect.poll(() => page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBe(0);
    await expect(page.locator('#start')).toBeDisabled();
    await expect(page.locator('#workflowReadiness')).toContainText(language === 'zh' ? '没有检测到音轨' : 'No audio tracks');
    await expect(page.locator('#stop')).toBeHidden();
    expect(await page.evaluate(() => window.__starts.length)).toBe(0);
    expect(await page.evaluate(() => window.__probes.length)).toBe(1);
    await page.locator('.actions').screenshot({ path: testInfo.outputPath('no-audio-' + language + '.png') });
    for (const [index, mode] of ['failed', 'invalid'].entries()) {
      await page.evaluate(mode => { window.__probeMode = mode; }, mode);
      await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'C:/media/' + mode + '.mp4');
      await page.waitForFunction(count => window.__probeDone === count, index + 2);
      expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBeNull();
      await page.locator('#start').click();
      expect(await page.evaluate(() => window.__starts.length)).toBe(index + 1);
      await expect(page.locator('#errorNoticeMessage')).not.toContainText(language === 'zh' ? '没有检测到音轨' : 'No audio tracks');
      expect(await page.evaluate(() => window.__probes.length)).toBe(index + 2);
    }
    await page.evaluate(() => { window.__probeMode = 'pending'; });
    await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'C:/media/pending.mp4');
    await page.waitForFunction(() => typeof window.__releaseProbe === 'function');
    await expect(page.locator('#mediaReadStatus')).toBeVisible();
    await expect(page.locator('#audioTrackField')).toBeHidden();
    await expect(page.locator('#mediaReadStatus')).toHaveText(language === 'zh' ? '正在读取媒体…' : 'Reading media…');
    await page.locator('#mediaCard').screenshot({ path: testInfo.outputPath('probing-' + language + '.png') });
    expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBeNull();
    await page.locator('#start').click();
    expect(await page.evaluate(() => window.__starts.length)).toBe(3);
    await expect(page.locator('#errorNoticeMessage')).toContainText(language === 'zh' ? '视频可能没有音轨' : 'video may have no audio tracks');
    await expect(page.locator('#errorNoticeMessage')).toContainText(language === 'zh' ? '所选音轨可能不存在' : 'selected track may be missing');
    await expect(page.locator('#errorNoticeMessage')).not.toContainText(language === 'zh' ? '没有检测到音轨' : 'No audio tracks were found');
    expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBeNull();
    await page.locator('#errorNotice').screenshot({ path: testInfo.outputPath('audio-extraction-pending-' + language + '.png') });
    // An old probe finishing after a file change cannot block the new file.
    await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'C:/media/voice.mp3');
    await expect(page.locator('#mediaReadStatus')).toBeHidden();
    await page.evaluate(() => window.__releaseProbe({ ok: true, tracks: [] }));
    expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBeNull();
    // Audio also requests metadata, but must never adopt the old video's track count.
    expect(await page.evaluate(() => window.__probes)).toEqual(
      ['no-audio.mp4', 'failed.mp4', 'invalid.mp4', 'pending.mp4', 'voice.mp3'].map(file => 'C:/media/' + file));
  });

  test('empty recognition uses existing track metadata (' + language + ')', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: language === 'zh' ? 900 : 760, height: 880 });
    await openLauncher(page, language);
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'asr_empty_result', detail: 'original empty ASR response',
    }));
    await expect(page.locator('#errorNoticeMessage')).toContainText(language === 'zh' ? '未能转写出任何有效文本' : 'No usable transcription text');
    await expect(page.locator('#errorNoticeMessage')).not.toContainText(language === 'zh' ? '多条音轨' : 'multiple audio tracks');
    await expect(page.locator('#errorNoticeAction')).toBeHidden();
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({
      type: 'error', code: 'asr_empty_result_multitrack', detail: 'known_count=2, selected audio_index=0',
    }));
    await expect(page.locator('#errorNoticeMessage')).toContainText(language === 'zh' ? '请检查选中的音轨是否有效' : 'check whether the selected track is usable');
    await expect(page.locator('#log')).toContainText('known_count=2');
    await expect(page.locator('#errorNoticeAction')).toHaveText(language === 'zh' ? '检查音轨' : 'Check audio track');
    const gap = await page.evaluate(() => {
      const message = document.querySelector('#errorNoticeMessage').getBoundingClientRect();
      const actions = document.querySelector('#errorNoticeAction').parentElement.getBoundingClientRect();
      return actions.top - message.bottom;
    });
    expect(gap).toBeGreaterThanOrEqual(8);
    await page.locator('#errorNotice').screenshot({ path: testInfo.outputPath('empty-multitrack-' + language + '.png') });
    await page.locator('#errorNoticeAction').click();
    await expect(page.locator('#mediaPath')).toBeFocused();
    // The existing file-selection probe supplies three tracks in the demo bridge.
    await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'C:/media/recording.mkv');
    await expect(page.locator('#audioTrack')).toBeEnabled();
    expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBe(3);
    await page.locator('#errorNoticeAction').click();
    await expect(page.locator('#audioTrack')).toBeFocused();
    await expect(page.locator('#audioTrack')).toHaveValue('0');
    // Changing files clears metadata immediately; do not reuse the previous count.
    await page.evaluate(path => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path }), 'C:/media/voice.mp3');
    expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBeNull();
  });

  test('ASR API failures show guidance, keep diagnostics and redact reports (' + language + ')', async ({ page }, testInfo) => {
    await page.setViewportSize({ width: language === 'zh' ? 900 : 760, height: 880 });
    await openLauncher(page, language);
    await page.evaluate(() => {
      window.__reports = [];
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value: { writeText: async text => window.__reports.push(text) },
      });
    });
    const cases = [
      ['asr_auth_failed', language === 'zh' ? '语音转写认证失败' : 'authentication failed'],
      ['asr_permission_denied', language === 'zh' ? '拒绝访问' : 'denied access'],
      ['asr_rate_limited', language === 'zh' ? '限流或额度限制' : 'rate or quota limit'],
      ['asr_service_unavailable', language === 'zh' ? '暂时不可用' : 'temporarily unavailable'],
      ['asr_endpoint_invalid', 'HTTP 404'],
      ['asr_request_invalid', language === 'zh' ? '请求参数' : 'request parameters'],
      ['asr_timeout', language === 'zh' ? '超时' : 'timed out'],
      ['asr_network_error', language === 'zh' ? '无法连接' : 'Could not connect'],
    ];
    for (const [code, expected] of cases) {
      await page.evaluate(code => window.MAWLauncher.onBackendEvent({
        type: 'error', code,
        detail: 'RuntimeError: HTTP 401 | code=InvalidApiKey | request_id=test-request | api_key=sk-test-only-private-9999',
      }), code);
      await expect(page.locator('#errorNoticeMessage')).toContainText(expected);
      await expect(page.locator('#log')).toContainText('request_id=test-request');
      await expect(page.locator('#log')).not.toContainText('sk-test-only-private-9999');
      if (code === 'asr_auth_failed') {
        await expect(page.locator('#errorNoticeAction')).toHaveText(language === 'zh' ? '检查 API Key' : 'Check API key');
        await page.locator('#errorNotice').screenshot({ path: testInfo.outputPath('api-auth-' + language + '.png') });
        await page.locator('#errorNoticeCopy').click();
        const report = await page.evaluate(() => window.__reports[0]);
        expect(report).toContain('InvalidApiKey');
        expect(report).toContain('test-request');
        expect(report).not.toContain('sk-test-only-private-9999');
        await page.locator('#errorNoticeAction').click();
        await expect(page.locator('#apiKey')).toBeFocused();
      } else {
        await expect(page.locator('#errorNoticeAction')).toBeHidden();
      }
    }
  });

  test('empty and pasted keys block single and batch start locally (' + language + ')', async ({ page }) => {
    await openLauncher(page, language);
    const networkRequests = [];
    page.on('request', request => { if (/^https?:/u.test(request.url())) networkRequests.push(request.url()); });
    await page.evaluate(() => window.MAWLauncher.onBackendEvent({ type: 'dropMedia', path: 'C:/media/clip.mp3' }));
    await page.locator('#outputFolder').fill('C:/media');
    for (const [key, expected] of [
      ['', language === 'zh' ? 'API Key' : 'API key'],
      ['Bearer sk-test-only-private-1234', language === 'zh' ? '检查 API Key 格式' : 'Check the API key format'],
      ['https://example.test/keys', language === 'zh' ? '检查 API Key 格式' : 'Check the API key format'],
    ]) {
      await enterKey(page, key);
      await expect(page.locator('#start')).toBeDisabled();
      await expect(page.locator('#workflowReadiness')).toContainText(expected);
      await expect(page.locator('#stop')).toBeHidden();
      await expect(page.locator('#apiKeyError')).not.toContainText('sk-test-only-private-1234');
    }
    await page.locator('#navBatch').click();
    await page.evaluate(() => {
      window.__batchStarts = 0;
      const call = window.MAWLauncher.callBackend;
      window.MAWLauncher.callBackend = async (method, payload) => {
        if (method === 'start_batch_transcription') window.__batchStarts += 1;
        return call(method, payload);
      };
      window.MAWLauncher.onBatchDrop('C:/media/batch.mp3');
    });
    for (const key of ['', 'Bearer sk-test-only-private-1234']) {
      await page.locator('#navTranscribe').click();
      await enterKey(page, key);
      await page.locator('#navBatch').click();
      await expect(page.locator('#startBatch')).toBeDisabled();
      await expect(page.locator('#batchKeyStatus')).not.toContainText('sk-test-only-private-1234');
      await page.locator('#batchKeyStatus').click();
      await expect(page.locator('#apiKeyError')).toContainText(language === 'zh' ? 'API Key' : 'API key');
      await page.locator('#asrModelDone').click();
    }
    expect(await page.evaluate(() => window.__batchStarts)).toBe(0);
    expect(networkRequests).toEqual([]);
  });
}
