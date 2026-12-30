import { MAWE_I18N } from '../../shared/editor-i18n.js';
// Stop only this export's wait; the font inventory is shared with other consumers.
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweExportSrt } from './editor-export-srt.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export async function waitForFcp7Fonts(fonts, signal) {
  const stoppedError = () => new DOMException('图片字幕导出已停止', 'AbortError');
  const checkStopped = () => { if (signal.aborted) throw stoppedError(); };
  checkStopped();
  let onAbort;
  const stopped = new Promise((_, reject) => {
    onAbort = () => reject(stoppedError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    const wait = start => Promise.race([
      Promise.resolve().then(() => { checkStopped(); return start(); }), stopped,
    ]);
    await wait(() => fonts?.ensureCoverage?.());
    checkStopped();
    await wait(() => fonts?.whenReady?.());
    checkStopped();
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

// PNG/WebP rendering uses the captured export plan and ASS through the local task API.
export async function runFcp7PngExport({ plan, ass, layers, imageFormat = 'png', includeMedia, size, config, onProgress, signal }) {
  if (!config?.fcp7PngJobsUrl) throw new Error('请从本地编辑器服务导出图片字幕');
  const jobsUrl = config.fcp7PngJobsUrl;
  const binding = { requestToken: config.requestToken, bindingGeneration: config.bindingGeneration,
    sourceMediaId: config.sourceMediaId };
  const epoch = MaweProjectLoad?.projectBindingEpoch;
  const admissionToken = Array.from(crypto.getRandomValues(new Uint8Array(24)), n => n.toString(16).padStart(2, '0')).join('');
  let jobId = null;
  let published = false;
  const current = () => MaweBoot.SERVER_CONFIG === config
    && config.bindingGeneration === binding.bindingGeneration && config.sourceMediaId === binding.sourceMediaId
    && MaweProjectLoad?.projectBindingEpoch === epoch;
  const post = async (url, data, keepalive = false) => {
    const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...binding, ...data }), keepalive });
    const result = await response.json();
    if (!response.ok || result.ok === false) throw new Error(MAWE_I18N.feedback(result) || '图片字幕请求失败');
    return { ...result, openFolderUrl: `${jobsUrl}/${jobId}/open-folder` };
  };
  const cancel = () => post(jobId ? `${jobsUrl}/${jobId}/cancel` : `${jobsUrl}/cancel-admission`, { admissionToken }, true);
  const aborted = () => {
    if (signal.aborted) throw new DOMException('图片字幕导出已停止', 'AbortError');
    if (!current()) throw new Error('工程或媒体绑定已变更，已停止图片字幕导出');
  };
  const cancelOnAbort = () => { void cancel().catch(() => {}); };
  signal.addEventListener('abort', cancelOnAbort, { once: true });
  window.addEventListener('pagehide', cancelOnAbort, { once: true });
  try {
    aborted();
    size ||= MaweExportSrt.currentAssVideoResolution() || { width: 1920, height: 1080 };
    const response = await post(jobsUrl, { ass, layers, fps: plan.frameProfile.name,
      width: size.width, height: size.height, durationMs: plan.outputDurationMs, imageFormat, admissionToken });
    jobId = response.jobId;
    let state = response;
    while (state.state !== 'ready') {
      aborted();
      if (['failed', 'cancelled', 'cancelling'].includes(state.state)) throw new Error(MAWE_I18N.feedback(state) || '图片字幕导出已停止');
      onProgress(state.progress == null ? { messageId: 'ui.preparing.subtitle.images' }
        : { messageId: 'feedback.rendering.subtitle.images.0', args: [Math.round(state.progress * 100)] }, state.progress);
      await new Promise(resolve => setTimeout(resolve, 300));
      aborted();
      const poll = await fetch(`${jobsUrl}/${jobId}`, { headers: { 'X-MAW-Request-Token': binding.requestToken } });
      state = await poll.json();
      if (!poll.ok || state.ok === false) throw new Error(MAWE_I18N.feedback(state) || '无法查询图片字幕任务');
    }
    aborted();
    const sourcePlan = { ...plan, media: { ...plan.media, type: state.manifest.sourceKind } };
    const xml = AsrEditorUtils.serializeFcp7PngXml(sourcePlan, state.manifest, { includeMedia });
    onProgress({ messageId: 'ui.saving.xml.and.image.assets' });
    const result = await post(`${jobsUrl}/${jobId}/publish`, { xml });
    published = true;
    return result;
  } finally {
    signal.removeEventListener('abort', cancelOnAbort);
    window.removeEventListener('pagehide', cancelOnAbort);
    if (!published) {
      if (jobId) onProgress({ messageId: 'ui.stopping.and.cleaning.up.the.image.subtitle.task' });
      try {
        const deadline = Date.now() + 10000;
        let state = await cancel();
        while (!state.cleanupComplete && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 250));
          state = await cancel();
        }
        if (!state.cleanupComplete) throw new Error(state.cleanupError || '清理尚未完成');
      } catch (error) {
        throw new Error(`无法确认图片字幕任务已清理，请稍后重试：${error.message}`);
      }
    }
  }
}
