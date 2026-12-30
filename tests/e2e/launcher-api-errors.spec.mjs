import { completeStaticLauncherDiscovery, dismissLauncherIntro } from './launcher-ready.mjs';
import { test, expect } from '@playwright/test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const launcherPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/launcher/index.html');

async function openLauncher(page, language) {
  await dismissLauncherIntro(page);
  await page.goto('file://' + launcherPath);
  await completeStaticLauncherDiscovery(page);
  await page.waitForFunction(() => window.MAWLauncher?.config?.providers?.length > 0);
  if (language === 'en') {
    await page.evaluate(() => window.MAWLauncher.openSettings());
    await page.locator('#langEn').click();
    await page.locator('#settingsClose').click();
  }
}

test('WebView2 media drop waits for a native path, recovers and keeps the newest file', async ({ page }, info) => {
  await page.setViewportSize({ width: 760, height: 760 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openLauncher(page, 'zh');
  await page.locator('#mediaPath').focus();
  await page.evaluate(() => {
    window.MAWLauncher.backend = 'real';
    window.MAWLauncher.config.webview2Drop = true;
    window.chrome ??= {};
    const host = window.chrome.webview = new EventTarget();
    window.__requests = [];
    host.postMessageWithAdditionalObjects = ([handler, payload, requestId], files) => {
      window.__requests.push({ handler, payload: JSON.parse(payload), requestId, names: files.map(file => file.name) });
    };
  });
  const drop = (names, target = 'dropZone', events = ['dragenter', 'dragover', 'drop']) =>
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
  expect(await animation()).toBe('media-reading-spin');
  const gaps = await status.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return [rect.left - el.previousElementSibling.getBoundingClientRect().right,
      document.getElementById('dropZone').getBoundingClientRect().top - rect.bottom];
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

  await drop(['first.wav', 'last.wav']);
  await input.fill('C:/manual.wav');
  await expect(input).toHaveValue('C:/manual.wav');
  await reply(['C:/first.wav', 'C:/last.wav']);
  await expect(input).toHaveValue('C:/manual.wav');
  await drop(['a.wav', 'b.wav']);
  await drop('c.wav');
  await reply(['C:/a.wav', 'C:/b.wav']);
  await expect(input).toHaveValue('C:/manual.wav');
  await drop('server.wav', 'serverMediaPath', ['dragenter', 'dragover']);
  await reply(['C:/c.wav']);
  await expect(input).toHaveValue('C:/c.wav');
  await drop('server.wav', 'serverMediaPath', ['drop']);
  await reply(['C:/server.wav']);
  await expect(page.locator('#serverMediaPath')).toHaveValue('C:/server.wav');
  await expect(input).toHaveValue('C:/c.wav');

  await page.evaluate(() => Object.defineProperty(window.crypto, 'randomUUID', { value: undefined }));
  await drop(['one.wav', 'two.wav']);
  await reply(['C:/one.wav', 'C:/two.wav']);
  await expect(input).toHaveValue('C:/two.wav');

  await drop('pending.wav');
  await page.locator('#batchMode').click();
  await reply(['C:/pending.wav']);
  await expect(status).toBeHidden();
  await expect(input).toHaveValue('C:/two.wav');
  await expect(page.locator('.batch-path')).toHaveCount(0);
  await drop(['same.wav', 'same.wav']);
  await reply(['C:/one/same.wav', 'D:/two/same.wav']);
  await expect(page.locator('.batch-path')).toHaveText(['C:/one/same.wav', 'D:/two/same.wav']);
});

test('WebView2 batch drops preserve project and hotword routes alongside ordered media', async ({ page }) => {
  await openLauncher(page, 'zh');
  await page.evaluate(() => {
    window.MAWLauncher.backend = 'real';
    window.MAWLauncher.config.webview2Drop = true;
    window.chrome ??= {};
    const host = window.chrome.webview = new EventTarget();
    window.__requests = [];
    host.postMessageWithAdditionalObjects = ([, , requestId], files) => {
      window.__requests.push({ requestId, names: files.map(file => file.name) });
    };
  });
  const drop = (paths, target = 'dropZone', events = ['dragenter', 'dragover', 'drop']) =>
    page.evaluate(({ paths, target, events }) => {
      const dataTransfer = new DataTransfer();
      for (const path of paths) dataTransfer.items.add(new File(['test'], path.split('/').at(-1)));
      for (const type of events) {
        document.getElementById(target).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
      }
    }, { paths, target, events });
  let requestIndex = 0;
  const reply = async paths => {
    await expect.poll(() => page.evaluate(() => window.__requests.length)).toBeGreaterThan(requestIndex);
    await page.evaluate(({ paths, index }) => {
      const { requestId } = window.__requests[index];
      window.chrome.webview.dispatchEvent(new MessageEvent('message', { data: { type: 'maw-launcher-drop', requestId, paths } }));
    }, { paths, index: requestIndex++ });
  };
  const queue = page.locator('.batch-path');
  const project = page.locator('#jsonPath');
  const notice = page.locator('#batchDropNotice');

  // Project-only drops outside an explicit field must reach the editor, not the queue.
  await page.locator('#batchMode').click();
  await drop(['D:/only.MOSP']);
  await reply(['D:/only.MOSP']);
  await expect(project).toHaveValue('D:/only.MOSP');
  await expect(queue).toHaveCount(0);
  await expect(notice).toBeHidden();
  await expect(page.locator('#toolboxDrawer')).toBeHidden();

  // Mixed drops preserve queue order and route nonmedia independently.
  const mixed = ['C:/a.wav', 'C:/first.mosp', 'D:/last.JSON', 'D:/words.txt', 'D:/b.wav', 'D:/unknown.ext'];
  await drop(mixed);
  await reply(mixed);
  await expect(queue).toHaveText(['C:/a.wav', 'D:/b.wav']);
  await expect(project).toHaveValue('D:/last.JSON');
  await expect(page.locator('#qwenAudioHotwordsFile')).toHaveValue('D:\\Demo\\hotwords.txt');
  await expect(notice).toHaveText('已忽略 1 个不支持的文件。');

  // Explicit project/server-media fields must not be swallowed by the batch.
  await drop(['C:/explicit.mosp'], 'jsonPath');
  await reply(['C:/explicit.mosp']);
  await expect(project).toHaveValue('C:/explicit.mosp');
  await drop(['C:/server.wav'], 'serverMediaPath');
  await reply(['C:/server.wav']);
  await expect(page.locator('#serverMediaPath')).toHaveValue('C:/server.wav');
  await expect(queue).toHaveCount(2);

  // Rapid consecutive drops use their own native path results and captured targets.
  await drop(['C:/c.wav', 'C:/next.mosp']);
  await drop(['D:/other.json'], 'jsonPath');
  await reply(['C:/c.wav', 'C:/next.mosp']);
  await reply(['D:/other.json']);
  await expect(project).toHaveValue('D:/other.json');
  await expect(queue).toHaveText(['C:/a.wav', 'D:/b.wav', 'C:/c.wav']);

  // A delayed server-media drop belongs to the project and field at initiation.
  await drop(['C:/stale.wav'], 'serverMediaPath');
  await page.evaluate(() => window.MAWLauncher.setJsonPath('D:/replacement.mosp'));
  await reply(['C:/stale.wav']);
  await expect(page.locator('#serverMediaPath')).toHaveValue('');
  await drop(['C:/roundtrip.wav'], 'serverMediaPath');
  await page.evaluate(() => {
    window.MAWLauncher.setJsonPath('D:/other-project.mosp');
    window.MAWLauncher.setJsonPath('D:/replacement.mosp');
  });
  await reply(['C:/roundtrip.wav']);
  await expect(page.locator('#serverMediaPath')).toHaveValue('');
  await drop(['C:/pending.wav'], 'serverMediaPath');
  await page.locator('#serverMediaPath').evaluate(input => {
    input.value = 'D:/manual-server.wav';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await reply(['C:/pending.wav']);
  await expect(page.locator('#serverMediaPath')).toHaveValue('D:/manual-server.wav');

  // A delayed project drop must not overwrite a newer typed/picked project.
  await drop(['C:/stale.mosp'], 'jsonPath');
  await project.evaluate(input => {
    input.value = 'D:/manual.mosp';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await reply(['C:/stale.mosp']);
  await expect(project).toHaveValue('D:/manual.mosp');
  await drop(['C:/first-project.mosp'], 'jsonPath');
  await drop(['D:/newest-project.mosp'], 'jsonPath');
  await reply(['C:/first-project.mosp']);
  await reply(['D:/newest-project.mosp']);
  await expect(project).toHaveValue('D:/newest-project.mosp');
  // Legacy special-file routes still report the media-field error.
  await drop(['C:/subtitles.srt', 'C:/concat.ffconcat']);
  await reply(['C:/subtitles.srt', 'C:/concat.ffconcat']);
  await expect(page.locator('#mediaPathError')).not.toBeEmpty();
  await expect(queue).toHaveCount(3);

  // Single mode retains the project route and the last media path.
  await page.locator('#singleMode').click();
  const single = ['C:/old.wav', 'C:/single.mosp', 'D:/latest.wav'];
  await drop(single);
  await reply(single);
  await expect(project).toHaveValue('C:/single.mosp');
  await expect(page.locator('#mediaPath')).toHaveValue('D:/latest.wav');
  await expect(queue).toHaveCount(3);

  // A newer media drop supersedes only the media from an earlier mixed drop.
  await drop(['C:/stale-media.wav', 'C:/keep-project.mosp']);
  await drop(['D:/new-media.wav']);
  await reply(['C:/stale-media.wav', 'C:/keep-project.mosp']);
  await reply(['D:/new-media.wav']);
  await expect(project).toHaveValue('C:/keep-project.mosp');
  await expect(page.locator('#mediaPath')).toHaveValue('D:/new-media.wav');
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
        if (method === 'get_audio_tracks') return async (payload) => {
          window.__probes.push(payload.mediaPath);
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
    await page.locator('#apiKey').fill('sk-test');
    await page.locator('#mediaPath').fill('C:/media/no-audio.mp4');
    await expect.poll(() => page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBe(0);
    await page.locator('#start').click();
    await expect(page.locator('#errorNoticeMessage')).toContainText(language === 'zh' ? '没有检测到音轨' : 'No audio tracks');
    await expect(page.locator('#stop')).toBeHidden();
    expect(await page.evaluate(() => window.__starts.length)).toBe(0);
    expect(await page.evaluate(() => window.__probes.length)).toBe(1);
    expect(await page.evaluate(() => document.querySelector('#errorNoticeAction').parentElement.getBoundingClientRect().top
      - document.querySelector('#errorNoticeMessage').getBoundingClientRect().bottom)).toBeGreaterThanOrEqual(8);
    await page.locator('#errorNotice').screenshot({ path: testInfo.outputPath('no-audio-' + language + '.png') });
    for (const [index, mode] of ['failed', 'invalid'].entries()) {
      await page.evaluate(mode => { window.__probeMode = mode; }, mode);
      await page.locator('#mediaPath').fill('C:/media/' + mode + '.mp4');
      await page.waitForFunction(count => window.__probeDone === count, index + 2);
      expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBeNull();
      await page.locator('#start').click();
      expect(await page.evaluate(() => window.__starts.length)).toBe(index + 1);
      await expect(page.locator('#errorNoticeMessage')).not.toContainText(language === 'zh' ? '没有检测到音轨' : 'No audio tracks');
      expect(await page.evaluate(() => window.__probes.length)).toBe(index + 2);
    }
    await page.evaluate(() => { window.__probeMode = 'pending'; });
    await page.locator('#mediaPath').fill('C:/media/pending.mp4');
    await page.waitForFunction(() => typeof window.__releaseProbe === 'function');
    await expect(page.locator('#mediaReadStatus')).toBeVisible();
    await expect(page.locator('#mediaReadStatus')).toHaveText(language === 'zh' ? '正在读取媒体…' : 'Reading media…');
    await expect(page.locator('#audioTrackField')).toBeHidden();
    expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBeNull();
    await page.locator('#start').click();
    expect(await page.evaluate(() => window.__starts.length)).toBe(3);
    await expect(page.locator('#errorNoticeMessage')).toContainText(language === 'zh' ? '视频可能没有音轨' : 'video may have no audio tracks');
    await expect(page.locator('#errorNoticeMessage')).toContainText(language === 'zh' ? '所选音轨可能不存在' : 'selected track may be missing');
    await expect(page.locator('#errorNoticeMessage')).not.toContainText(language === 'zh' ? '没有检测到音轨' : 'No audio tracks were found');
    expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBeNull();
    await page.locator('#errorNotice').screenshot({ path: testInfo.outputPath('audio-extraction-pending-' + language + '.png') });
    // An old probe finishing after a file change cannot block the new file.
    await page.locator('#mediaPath').fill('C:/media/voice.mp3');
    await expect(page.locator('#mediaReadStatus')).toBeHidden();
    await page.evaluate(() => window.__releaseProbe({ ok: true, tracks: [] }));
    expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBeNull();
    expect(await page.evaluate(() => window.__probes.length)).toBe(4);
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
    await page.locator('#mediaPath').fill('C:/media/recording.mkv');
    await expect(page.locator('#audioTrack')).toBeEnabled();
    expect(await page.evaluate(() => window.MAWLauncher.getTranscriptionPayload().audioTrackCount)).toBe(3);
    await page.locator('#errorNoticeAction').click();
    await expect(page.locator('#audioTrack')).toBeFocused();
    await expect(page.locator('#audioTrack')).toHaveValue('0');
    // Changing files clears metadata immediately; do not reuse the previous count.
    await page.locator('#mediaPath').fill('C:/media/voice.mp3');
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
    await page.locator('#mediaPath').fill('C:/media/clip.mp3');
    await page.locator('#srtPath').fill('C:/media/clip.srt');
    for (const [key, expected] of [
      ['', language === 'zh' ? '请填写 API Key' : 'Enter an API Key'],
      ['Bearer sk-test-only-private-1234', language === 'zh' ? 'API Key 格式不正确' : 'Invalid API key format'],
      ['https://example.test/keys', language === 'zh' ? 'API Key 格式不正确' : 'Invalid API key format'],
    ]) {
      await page.locator('#apiKey').fill(key);
      await page.locator('#start').click();
      await expect(page.locator('#apiKeyError')).toContainText(expected);
      await expect(page.locator('#stop')).toBeHidden();
      await expect(page.locator('#apiKeyError')).not.toContainText('sk-test-only-private-1234');
    }
    await page.locator('#batchMode').click();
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
      await page.locator('#apiKey').fill(key);
      await page.locator('#startBatch').click();
      await expect(page.locator('#apiKeyError')).toContainText(language === 'zh' ? 'API Key' : 'API key');
    }
    expect(await page.evaluate(() => window.__batchStarts)).toBe(0);
    expect(networkRequests).toEqual([]);
  });
}
