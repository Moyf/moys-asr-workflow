// === 编辑器「烧录视频」：当前 ASS 或按库样式转换的 SRT，复用同一媒体任务 ===
// 与「去空隙导出 → 重组后视频」同一套媒体任务生命周期（准入令牌 / 轮询 / 流式下载 /
// 取消与临时文件确认），但只支持 jobs API：烧录总是重新编码并输出 MP4。
// 三个入口共享本模块的 runBurnVideoJob：
// - 工具栏「烧录视频」：完整源视频 + 原时间轴 ASS；
// - 工具栏勾选去空隙时：保留区间 + 收缩时间轴字幕（帧级精确切点）。
// - 「更多导出 → 生成绿幕视频」：音视频工程的字幕 + 可选源音轨。

const BURN_VIDEO_MIME = 'video/mp4';
// 烧录阶段文本：key 与服务端 MediaJob.stage 对齐。
const BURN_VIDEO_STAGES = {
  preparing: '正在读取源视频信息…',
  subtitles: '正在准备字幕…',
  filters: '正在准备视频滤镜…',
  burning: '正在烧录字幕…',
};
const BURN_FAILURE_STAGES = {
  admission: '启动任务', status: '查询任务状态', preparing: '读取源文件',
  subtitles: '准备字幕', filters: '准备视频滤镜', burning: '烧录编码', picker: '选择保存位置',
  download: '下载视频', write: '写入文件',
};
const BURN_ASS_LAYOUT_ERRORS = new Set([
  'ass-negative-spacing', 'ass-unsupported-geometry', 'ass-fixed-track-too-large',
  'ass-fixed-track-overlap', 'ass-stack-too-large',
]);
const BURN_SESSION_KEY = 'maw-native-burn-session';
let nativeBurnPicking = false;

async function burnFetch(url, options, networkCode = 'local-connection') {
  try {
    return await MaweHost.server.fetch(url, options);
  } catch (error) {
    if (error?.name !== 'TypeError' && error?.name !== 'NetworkError') throw error;
    throw Object.assign(new Error(), {name: error.name, code: networkCode});
  }
}

async function nativeBurnPost(url, requestToken, fields) {
  const nativeSave = url.endsWith('/native-save');
  const response = await burnFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestToken, ...fields }),
  }, nativeSave ? 'native-write-unconfirmed' : 'local-connection');
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (nativeSave) throw Object.assign(new Error(), {name: error.name, code: 'native-write-unconfirmed', status: response.status});
    throw error;
  }
  if (!response.ok) {
    throw burnResponseError(data.error, response.status, data.code);
  }
  return data;
}

// Reuse the per-tab Launcher grant for native file dialogs, not just exports.
function connectLauncherSession() {
  const config = MaweBoot.SERVER_CONFIG;
  if (config?.nativeBurnAvailable !== true) return null;
  const { hash, pathname, search } = window.location;
  const fragmentPrefix = '#maw-burn-host=';
  let grant = '';
  if (hash.startsWith(fragmentPrefix)) {
    grant = hash.slice(fragmentPrefix.length);
    window.history.replaceState(window.history.state, '', pathname + search);
  }
  let stored = null;
  try { stored = window.sessionStorage.getItem(BURN_SESSION_KEY); }
  catch (_) { /* A new Launcher grant still works without session storage. */ }
  if (!grant && !stored) return null;
  return nativeBurnPost(`${config.burnVideoJobsUrl}/native-session`, config.requestToken,
    grant ? { launchGrant: grant } : { nativeSession: stored })
    .then(({ nativeSession }) => {
      if (typeof nativeSession !== 'string' || !nativeSession) throw new Error('Invalid native session');
      try { window.sessionStorage.setItem(BURN_SESSION_KEY, nativeSession); }
      catch (_) { /* Session storage is only for refreshes. */ }
      return nativeSession;
    }).catch(() => {
      try { window.sessionStorage.removeItem(BURN_SESSION_KEY); }
      catch (_) { /* Storage is unavailable. */ }
      if (grant) MaweHint.flashHint(burnVideoText('启动器编辑器会话无效，请从启动器重新打开'), 'warning');
      return null;
    });
}

function burnVideoText(text) {
  return window.MAWE_I18N?.translateText?.(text) || text;
}

function burnVideoMediaCurrent(config, greenScreen = false) {
  if (config?.[greenScreen ? 'canGreenScreenExport' : 'canBurnVideoExport'] !== true || !config.burnVideoJobsUrl) return false;
  const player = window.MaweCoreState?.player;
  const source = player?.currentSrc || player?.querySelector?.('source')?.src || player?.src;
  if (!source) return false;
  try {
    const url = new URL(source, location.href);
    return url.origin === location.origin && url.pathname === '/media';
  } catch (_) { return false; }
}

function burnVideoBindingCurrent(config, snapshot) {
  return burnVideoMediaCurrent(config, snapshot.greenScreen) && MaweBoot.SERVER_CONFIG === config
    && config.burnVideoJobsUrl === snapshot.jobsUrl
    && config.requestToken === snapshot.requestToken
    && config.bindingGeneration === snapshot.bindingGeneration
    && config.sourceMediaId === snapshot.sourceMediaId
    && config.burnVideoSourceName === snapshot.sourceName
    && window.MaweProjectLoad?.projectBindingEpoch === snapshot.bindingEpoch;
}

function burnVideoSafeError(error, fallback) {
  const message = error?.message || error;
  // 流式写盘慢于服务端 socket 兜底超时（慢盘/杀软/同步目录）会主动断流，
  // 浏览器侧只抛「network error / Failed to fetch」；换成人能看懂的提示。
  if (typeof message === 'string' && (/^network error$/i.test(message) || /^failed to fetch$/i.test(message))) {
    return burnVideoText('与本地服务的连接中断，请重试');
  }
  if (typeof message !== 'string' || !message || message.length > 240
      || /extract_extradata|No start code|Invalid data found|[\\/]|maw-media-job-/i.test(message)) {
    return burnVideoText(fallback);
  }
  return burnVideoText(message);
}

function burnProgressText(state) {
  const { encoder, attempts } = state.burnDiagnostic || {};
  const previous = attempts?.at(-1);
  if (state.stage === 'burning' && encoder && previous && previous.encoder !== encoder) {
    return `${burnVideoText('上一次编码失败，正在换编码器从头烧录…')} (${previous.encoder.toUpperCase()} → ${encoder.toUpperCase()})`;
  }
  return burnVideoText(BURN_VIDEO_STAGES[state.stage] || '正在准备导出…');
}

function burnResponseError(message, status, code) {
  return Object.assign(new Error(message || `${burnVideoText('HTTP 请求失败')} (${status})`),
    { burnMessage: true, status, code });
}

function showBurnVideoFailure(error, { stage, mode, jobId, diagnostic, received, expected }) {
  const tr = burnVideoText;
  const failure = diagnostic?.failure;
  if (failure) stage = failure.stage;
  const browserFileError = error?.name === 'QuotaExceededError' ? 'disk-full'
    : ['NotAllowedError', 'SecurityError'].includes(error?.name) ? 'permission' : null;
  const kind = failure?.kind || browserFileError || error?.code;
  const showKnownSubtitleError = stage === 'subtitles' && BURN_ASS_LAYOUT_ERRORS.has(kind);
  const saving = stage === 'write' || stage === 'picker' || error?.name === 'QuotaExceededError';
  const diskFull = saving
    ? '保存位置空间或配额不足，请释放空间或换一个保存位置'
    : '源媒体所在盘空间或配额不足，请释放空间后重试';
  const permission = saving
    ? '无法写入保存位置，请检查权限或更换目录'
    : '没有访问权限，请检查源媒体及其所在目录的权限';
  const knownSummary = {
    'disk-full': diskFull,
    permission,
    'media-decode': '无法解码源媒体，请检查源文件能否正常播放',
    'native-write-unconfirmed': '与本地服务的连接中断，无法确认保存结果，请先检查目标文件',
  };
  const summary = Object.hasOwn(knownSummary, kind)
    ? tr(knownSummary[kind])
    : kind === 'local-connection' || (stage === 'download' && error?.name === 'TypeError')
      ? tr(stage === 'download' ? '视频传输中断，请重试' : '与本地服务的连接中断，请重试')
      : error?.burnMessage || showKnownSubtitleError
        ? burnVideoSafeError(error, '没有可显示的错误摘要')
        : tr({
          write: '无法写入所选文件，请检查保存位置后重试',
          picker: '无法打开视频保存位置选择器',
          subtitles: '无法准备字幕内容',
        }[stage] || '没有可显示的错误摘要');
  const stageTitle = `${tr('烧录视频导出失败')} · ${tr(BURN_FAILURE_STAGES[stage] || '准备导出')}`;
  const headline = `${stageTitle}：${summary}`;
  // Only include structured fields, never arbitrary JS exceptions, request
  // metadata, names, paths, tokens, or the subtitle payload.
  const cleanCode = value => typeof value === 'string' && /^[\w.+~-]{1,96}$/.test(value) ? value : null;
  const data = {
    mawVersion: cleanCode(MaweBoot.SERVER_CONFIG?.burnVideoAppVersion),
    ffmpegVersion: cleanCode(diagnostic?.ffmpegVersion),
    mode: diagnostic?.mode || mode, stage, jobId: cleanCode(jobId),
    errorType: cleanCode(failure?.type || error?.name),
    errorCode: cleanCode(kind),
    httpStatus: Number.isInteger(error?.status) ? error.status : null,
    occurredAt: new Date().toISOString(),
  };
  if (Number.isInteger(expected)) data.transfer = { receivedBytes: received, expectedBytes: expected };
  const lines = [stageTitle];
  const appendReasons = ({ reasons, stderrPresent }) => {
    if (reasons?.length) lines.push(...reasons);
    else if (stderrPresent === false) lines.push(tr('FFmpeg 未输出错误详情'));
    else if (stderrPresent) lines.push(tr('FFmpeg 有输出，但没有可安全分享的已知报错'));
  };
  for (const [i, attempt] of (diagnostic?.attempts || []).entries()) {
    const { encoder, exitCode, elapsedMs, exception } = attempt;
    lines.push(`\n${i + 1}. ${encoder} · ${elapsedMs} ms · ${tr('退出码')}: ${exitCode ?? '—'}${exception ? ` · ${exception}` : ''}`);
    if (exitCode !== 0) appendReasons(attempt);
  }
  if (failure && !diagnostic.attempts?.length) appendReasons(failure);
  lines.push('', JSON.stringify(data, (_, value) => value ?? undefined, 2));
  const report = lines.join('\n');
  return MaweHint.flashHint(headline, 'warning', {
    durationMs: 0, dismissible: true,
    contentBuilder(card) {
      const title = document.createElement('div');
      title.textContent = headline;
      const details = document.createElement('details');
      details.className = 'hint-burn-detail';
      const toggle = document.createElement('summary');
      toggle.textContent = tr('查看诊断详情');
      const text = document.createElement('pre');
      text.className = 'hint-burn-report';
      text.textContent = report;
      details.append(toggle, text);
      const actions = document.createElement('div');
      actions.className = 'hint-burn-actions';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.textContent = tr('复制诊断');
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(report);
          copy.textContent = tr('已复制');
        } catch (_) {
          details.open = true;
          copy.textContent = tr('复制失败，请手动选中诊断文字');
        }
      });
      actions.append(copy);
      card.append(title, actions, details);
    },
  });
}

function showBurnVideoSuccess(message, name, open = null, syncWarning = false) {
  const tr = burnVideoText;
  MaweHint.flashHint(message, 'success', {
    durationMs: 0,
    position: 'bottom-right',
    contentBuilder(card) {
      const title = document.createElement('div');
      title.textContent = `${message}：${name}`;
      card.append(title);
      const actions = document.createElement('div');
      actions.className = 'hint-burn-actions';
      if (open) {
        const openActions = [];
        let expired = false;
        for (const [text, folder] of [['打开文件', false], ['打开文件夹', true]]) {
          const action = document.createElement('button');
          action.type = 'button';
          action.className = 'hint-burn-open';
          action.textContent = tr(text);
          action.addEventListener('click', async () => {
            action.disabled = true;
            try {
              const result = await open(folder);
              if (result.openRequested !== true) throw new Error(tr('无法打开已保存的烧录视频'));
              if (!expired) MaweHint.flashHint(tr('已向系统发出打开请求'), 'info');
            } catch (error) {
              if (error?.code === 'burn_open_expired') {
                if (!expired) {
                  const detail = tr('打开操作已过期，请从保存位置手动打开');
                  title.textContent += ` · ${detail}`;
                  MaweHint.flashHint(detail, 'warning');
                }
                expired = true;
                openActions.forEach(button => { button.disabled = true; });
              } else if (!expired) {
                MaweHint.flashHint(burnVideoSafeError(error, '无法打开已保存的烧录视频'), 'warning', { error });
              }
            } finally {
              action.disabled = expired;
            }
          });
          openActions.push(action);
          actions.append(action);
        }
      }
      if (!open || syncWarning) {
        const detail = document.createElement('div');
        detail.className = 'hint-burn-detail';
        detail.textContent = tr(syncWarning
          ? '无法确认保存位置的更新已同步到磁盘。'
          : '当前环境无法直接打开已保存的文件或文件夹，请在保存位置手动打开。');
        card.append(detail);
      }
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = tr('关闭');
      close.addEventListener('click', () => MaweHint.dismissHintCard(card));
      actions.appendChild(close);
      card.append(actions);
    },
  });
}

// Use the same portable suggestion in the summary and either save picker.
function safeBurnSuggestedName(suggestedName) {
  const basename = suggestedName.slice(0, -4).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 220);
  return `${basename || 'export'}.mp4`;
}

function openBurnEncodingDialog(options) {
  if (window.__maweBurnVideoTask || nativeBurnPicking || document.getElementById('burn-video-encoding')) return;
  const tr = burnVideoText;
  const config = MaweBoot.SERVER_CONFIG;
  if (!burnVideoMediaCurrent(config)) return;
  const binding = {
    jobsUrl: config.burnVideoJobsUrl, requestToken: config.requestToken,
    bindingGeneration: config.bindingGeneration, sourceMediaId: config.sourceMediaId,
    sourceName: config.burnVideoSourceName, bindingEpoch: window.MaweProjectLoad?.projectBindingEpoch,
  };
  const defaultsKey = 'mawe.burnVideoEncoding';
  const presets = ['veryfast', 'fast', 'medium', 'slow', 'veryslow'];
  const bitrates = ['96k', '128k', '160k', '192k', '224k', '256k', '320k'];
  const storage = MaweHost.storage;
  let defaults;
  try { defaults = JSON.parse(storage.getItem(defaultsKey)); } catch { /* storage unavailable */ }
  const dialog = document.createElement('dialog');
  dialog.id = 'burn-video-encoding';
  dialog.className = 'modal burn-video-encoding';
  dialog.setAttribute('aria-labelledby', 'burn-video-encoding-title');
  dialog.innerHTML = `<h3 id="burn-video-encoding-title"></h3>
    <form>
      <dl class="burn-video-summary"></dl>
      <div class="burn-video-encoding-fields">
        <div><label for="burn-video-crf"></label>
          <input id="burn-video-crf" type="number" required min="0" max="51" step="1" aria-describedby="burn-video-crf-help">
          <small id="burn-video-crf-help"></small></div>
        <div><label for="burn-video-preset"></label>
          <select id="burn-video-preset" aria-describedby="burn-video-preset-help"></select>
          <small id="burn-video-preset-help"></small></div>
        <div><label for="burn-video-audio-bitrate"></label>
          <select id="burn-video-audio-bitrate" aria-describedby="burn-video-audio-help"></select>
          <small id="burn-video-audio-help"></small></div>
      </div>
      <p role="status" hidden></p>
      <div class="actions">
        <button type="button" data-save-defaults></button>
        <button type="button" data-cancel></button>
        <button type="submit" class="primary"></button>
      </div>
    </form>`;
  const find = selector => dialog.querySelector(selector);
  const labels = {
    h3: '烧录编码设置',
    '[for="burn-video-crf"]': '画质 CRF',
    '#burn-video-crf-help': '数值越大，画质越低、文件通常越小；不保证与原片同大小。',
    '[for="burn-video-preset"]': '编码预设',
    '#burn-video-preset-help': '仅 CPU 编码使用；较慢的预设通常压缩得更好。',
    '[for="burn-video-audio-bitrate"]': '音频码率',
    '#burn-video-audio-help': '每条音轨的码率；数值越高，音频通常越大。',
    '[data-save-defaults]': '保存为默认参数',
    '[data-cancel]': '取消',
    '[type="submit"]': '选择保存位置…',
  };
  for (const [selector, text] of Object.entries(labels)) find(selector).textContent = tr(text);
  const summary = find('.burn-video-summary');
  const row = (label, value) => {
    const key = document.createElement('dt');
    key.textContent = tr(label);
    const detail = document.createElement('dd');
    detail.textContent = value;
    summary.append(key, detail);
  };
  const ass = MaweSettings.EDITOR_SETTINGS.assMode === true;
  const { overlay, secondaryAvailable } = MaweExportSrt.burnTrackSelection();
  const tracks = [tr('主字幕')];
  if (ass && secondaryAvailable) tracks.push(tr('副字幕'));
  if (overlay) tracks.push(tr('叠加字幕'));
  row('字幕来源', `${ass ? 'ASS' : 'SRT'} · ${tracks.join(' + ')}`
    + (!ass && secondaryAvailable ? ` · ${tr('启用 ASS 才会烧录副字幕')}` : ''));
  row('输出音轨', tr('保留源视频的所有音轨（如有）'));
  row('空隙处理', tr(options.gapRemoved ? '移除已标记的空隙' : '保留完整时间线'));
  row('建议文件名', options.suggestedName);
  row('保存位置', tr('下一步选择文件夹和文件名'));
  const crf = find('#burn-video-crf');
  crf.value = Number.isInteger(defaults?.crf) && defaults.crf >= 0 && defaults.crf <= 51 ? defaults.crf : 21;
  const preset = find('#burn-video-preset');
  preset.append(...presets.map(value => new Option(value, value)));
  preset.value = presets.includes(defaults?.preset) ? defaults.preset : 'medium';
  const audioBitrate = find('#burn-video-audio-bitrate');
  audioBitrate.append(...bitrates.map(value => new Option(`${parseInt(value, 10)} kbps`, value)));
  audioBitrate.value = bitrates.includes(defaults?.audioBitrate) ? defaults.audioBitrate : '192k';
  const form = find('form');
  const values = () => ({ crf: crf.valueAsNumber, preset: preset.value, audioBitrate: audioBitrate.value });
  const status = find('[role="status"]');
  dialog.addEventListener('keydown', event => event.stopPropagation());
  form.addEventListener('input', () => { status.hidden = true; });
  find('[data-save-defaults]').addEventListener('click', () => {
    if (!form.reportValidity()) return;
    status.hidden = false;
    try {
      storage.setItem(defaultsKey, JSON.stringify(values()));
      status.textContent = tr('已保存为默认参数');
    } catch {
      status.textContent = tr('无法保存默认参数');
    }
  });
  find('[data-cancel]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  form.addEventListener('submit', event => {
    event.preventDefault();
    dialog.close();
    if (!burnVideoBindingCurrent(config, binding)) {
      MaweHint.flashHint(tr('工程或媒体绑定已变更，请重新发起视频烧录'), 'warning');
      return;
    }
    // Call directly from the submit gesture so the browser save picker has activation.
    void runBurnVideoJob({ ...options, encoding: values() });
  });
  document.body.append(dialog);
  dialog.showModal();
}

async function runBurnVideoJob({
  button, label, buildRequest, suggestedName, startHint, successText,
  greenScreen = false, gapRemoved = false, encoding = null,
}) {
  const tr = burnVideoText;
  const config = MaweBoot.SERVER_CONFIG;
  if (window.__maweBurnVideoTask) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
  if (!burnVideoMediaCurrent(config, greenScreen) || !Number.isSafeInteger(config.bindingGeneration) || config.bindingGeneration < 1
      || typeof config.sourceMediaId !== 'string' || !config.sourceMediaId
      || typeof config.burnVideoSourceName !== 'string' || !config.burnVideoSourceName) {
    MaweHint.flashHint(tr('请从启动器打开关联源媒体的工程，再烧录视频'), 'warning');
    return;
  }
  const nativeSession = launcherSessionConnection ? await launcherSessionConnection : null;
  if (window.__maweBurnVideoTask || nativeBurnPicking) return;
  const mode = greenScreen ? 'green-screen' : gapRemoved ? 'gap-removed' : 'full';
  const failBeforeAdmission = (stage, error) => showBurnVideoFailure(error, { stage, mode });
  if (!nativeSession && !MaweHost.files.hasSavePicker()) {
    const reason = config.nativeBurnAvailable === true
      ? '当前页面没有有效的启动器保存会话，浏览器也未提供文件保存选择器。请回到 MAW 启动器，点击「打开编辑器」后重试。'
      : window.isSecureContext === false
        ? '当前页面不是安全上下文，浏览器无法在这里打开文件保存选择器。请从 MAW 启动器点击「打开编辑器」，使用它打开的本机地址。'
        : '当前浏览器未提供文件保存选择器。请从 MAW 启动器点击「打开编辑器」，或用桌面版 Chrome 打开本机编辑器。';
    failBeforeAdmission('picker', burnResponseError(reason, undefined, 'burn-save-unavailable'));
    return;
  }
  const requestToken = config.requestToken;
  const bindingGeneration = config.bindingGeneration;
  const sourceMediaId = config.sourceMediaId;
  const sourceName = config.burnVideoSourceName;
  const jobsUrl = config.burnVideoJobsUrl;
  const bindingEpoch = window.MaweProjectLoad?.projectBindingEpoch;
  const snapshot = { jobsUrl, requestToken, bindingGeneration, sourceMediaId, sourceName, bindingEpoch, greenScreen };
  const isBindingCurrent = () => burnVideoBindingCurrent(config, snapshot);
  const random = crypto.getRandomValues(new Uint8Array(32));
  const admissionToken = Array.from(random, value => value.toString(16).padStart(2, '0')).join('');
  const sessionFields = nativeSession ? { nativeSession } : {};
  const statusHeaders = {
    'X-MAW-Request-Token': requestToken, ...(nativeSession ? { 'X-MAW-Burn-Session': nativeSession } : {}),
  };

  // Start lazily, but keep the save picker inside the original user gesture.
  // Only defer building ASS when inventory is still pending.
  const needsAssFonts = greenScreen || MaweSettings.EDITOR_SETTINGS.assMode === true;
  const fontsReady = needsAssFonts ? window.MaweAssFontAliases?.ensureCoverage?.() : null;
  const deferRequest = needsAssFonts && window.MaweAssFontAliases?.pending?.();
  const audioGainDb = window.MaweAudioProcessing?.settings().gain_db || 0;
  let request;
  const prepareRequest = () => {
    request = buildRequest();
    if (request) {
      request.audioGainDb = audioGainDb;
      if (encoding) request.encoding = encoding;
    }
  };
  if (!deferRequest) {
    try { prepareRequest(); }
    catch (error) {
      failBeforeAdmission('subtitles', error);
      return;
    }
    if (!request) return;
  }

  if (!nativeSession) MaweHint.flashHint(tr(startHint), 'info');
  let pickerHint;
  let handle;
  try {
    if (nativeSession) {
      nativeBurnPicking = true;
      pickerHint = MaweHint.flashHint(tr('请稍等片刻，在 Launcher 的文件选择器中选择保存路径。'), 'info', { durationMs: 0 });
      handle = await nativeBurnPost(`${jobsUrl}/native-target`, requestToken, {
        nativeSession, admissionToken, bindingGeneration, sourceMediaId, suggestedName: safeBurnSuggestedName(suggestedName),
        language: window.MAWE_I18N?.language === 'en' ? 'en' : 'zh',
      });
      if (handle.cancelled) return;
      if (typeof handle.nativeTarget !== 'string' || typeof handle.name !== 'string') {
        throw new Error(tr('导出状态异常，请重试'));
      }
    } else {
      handle = await MaweHost.files.pickSaveFile({
        suggestedName,
        types: [{ description: tr(label), accept: { [BURN_VIDEO_MIME]: ['.mp4'] } }],
      });
    }
  } catch (error) {
    if (error?.name === 'AbortError') return;
    failBeforeAdmission('picker', error);
    return;
  } finally {
    if (nativeSession) nativeBurnPicking = false;
    if (pickerHint) MaweHint.dismissHintCard(pickerHint);
  }
  if (deferRequest) {
    try {
      await fontsReady;
      await window.MaweAssFontAliases?.whenReady?.();
    } catch (error) {
      failBeforeAdmission('subtitles', error);
      return;
    }
    if (!isBindingCurrent()) {
      MaweHint.flashHint(tr('工程或媒体绑定已变更，请重新发起视频烧录'), 'warning');
      return;
    }
    try { prepareRequest(); }
    catch (error) {
      failBeforeAdmission('subtitles', error);
      return;
    }
    if (!request) return;
  }
  // 选择器等待期间工程或绑定可能已切换；绝不混合旧字幕快照与新绑定。
  if (!isBindingCurrent()) {
    MaweHint.flashHint(tr('工程或媒体绑定已变更，请重新发起视频烧录'), 'warning');
    return;
  }
  if (!nativeSession && handle.name.toLowerCase() === sourceName.toLowerCase()) {
    MaweHint.flashHint(tr('保存目标不能与源视频同名'), 'warning');
    return;
  }
  if (!handle.name.toLowerCase().endsWith('.mp4')) {
    MaweHint.flashHint(tr('烧录视频请使用 .mp4 扩展名'), 'warning');
    return;
  }

  let failureStage = 'admission';
  let diagnostic;
  let expectedLength;
  let receivedLength = 0;
  let writable = null;
  let reader = null;
  let response = null;
  let transferComplete = false;
  let task = null;
  let panel = null;
  let stopButton = null;
  let statusLabel = null;
  let progressBar = null;
  let rejectStop;
  let committing = false;
  let cleanupWarningShown = false;
  const warnCleanup = (error) => {
    if (cleanupWarningShown) return;
    cleanupWarningShown = true;
    MaweHint.flashHint(burnVideoSafeError(error, '无法确认导出已停止，请重试'), 'warning', { error });
  };
  const stopped = new Promise((_, reject) => { rejectStop = reject; });
  void stopped.catch(() => {});
  const raceStop = (promise) => task ? Promise.race([promise, stopped]) : promise;
  const pause = () => new Promise(resolve => setTimeout(resolve, 250));
  const setProgress = (text, value = null) => {
    if (!panel) return;
    statusLabel.textContent = text;
    if (value === null) progressBar.removeAttribute('value');
    else progressBar.value = Math.max(0, Math.min(1, value));
  };
  const stopBackend = () => {
    if (!task) return Promise.resolve();
    if (task.cancelRequest) return task.cancelRequest;
    task.cancelRequest = (async () => {
      const controller = new AbortController();
      let deadlineTimer;
      const timeout = new Promise((_, reject) => {
        deadlineTimer = setTimeout(() => {
          reject(new Error(tr('无法确认导出已停止，请重试')));
          controller.abort();
        }, 30000);
      });
      try {
        await Promise.race([(async () => { while (true) {
          const cancelUrl = task.id ? `${jobsUrl}/${encodeURIComponent(task.id)}/cancel` : `${jobsUrl}/cancel-admission`;
          const reply = await MaweHost.server.fetch(cancelUrl, {
            method: 'POST', keepalive: true, signal: controller.signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ requestToken, admissionToken, ...sessionFields }),
          });
          const state = await reply.json();
          if (!reply.ok) throw new Error(state.error || tr('无法确认导出已停止，请重试'));
          if (state.cleanupComplete === true) return;
          if (state.cleanupError) throw new Error(tr('导出已结束，但临时文件清理失败，请重试'));
          if (state.state === 'failed') {
            throw new Error(state.cleanupError
              ? tr('导出已结束，但临时文件清理失败，请重试')
              : tr('无法确认导出已停止，请重试'));
          }
          if (['cancelled', 'completed'].includes(state.state) && state.cleanupComplete !== false) return;
          await pause();
        } })(), timeout]);
      } finally {
        clearTimeout(deadlineTimer);
        controller.abort();
      }
    })();
    return task.cancelRequest;
  };
  const confirmBackendCleanup = async () => {
    if (!task?.id) return;
    const controller = new AbortController();
    let deadlineTimer;
    const timeout = new Promise((_, reject) => {
      deadlineTimer = setTimeout(() => {
        reject(new Error(tr('文件已保存，但无法确认临时文件已清理，请重试')));
        controller.abort();
      }, 30000);
    });
    try {
      await Promise.race([(async () => {
        while (true) {
          const reply = await MaweHost.server.fetch(`${jobsUrl}/${encodeURIComponent(task.id)}`, {
            headers: statusHeaders, signal: controller.signal,
          });
          const state = await reply.json();
          if (!reply.ok) throw new Error(tr('文件已保存，但无法确认临时文件已清理，请重试'));
          if (state.cleanupError) throw new Error(tr('导出已结束，但临时文件清理失败，请重试'));
          if (state.cleanupComplete === true) return;
          if (state.cleanupComplete === undefined && ['completed', 'cancelled'].includes(state.state)) return;
          if (state.state === 'failed') throw new Error(tr('文件已保存，但无法确认临时文件已清理，请重试'));
          await pause();
        }
      })(), timeout]);
    } finally {
      clearTimeout(deadlineTimer);
      controller.abort();
    }
  };
  const requestStop = () => {
    if (!task || task.stopRequested || committing || transferComplete) return;
    task.stopRequested = true;
    // If publication already won the server's race with cancel, keep its
    // response so the file still gets a success card.
    if (!task.nativeSaving) task.controller.abort();
    const error = new Error(tr('视频烧录已停止'));
    error.name = 'AbortError';
    rejectStop(error);
    setProgress(tr('正在停止烧录…'));
    if (stopButton) stopButton.disabled = true;
    void stopBackend().catch(() => {});
  };
  const ensureCurrent = () => {
    if (!isBindingCurrent() || config.burnVideoJobsUrl !== jobsUrl) {
      requestStop();
      throw new Error(tr('工程或媒体绑定已变更，请重新发起视频烧录'));
    }
    if (task?.stopRequested) {
      const error = new Error(tr('视频烧录已停止'));
      error.name = 'AbortError';
      throw error;
    }
  };
  try {
    // 选择器等待期间另一个入口可能已经开始任务；二次确认避免并发。
    if (window.__maweBurnVideoTask) return;
    if (nativeSession) MaweHint.flashHint(tr(startHint), 'info');
    task = { id: null, controller: new AbortController(), stopRequested: false, cancelRequest: null, requestStop };
    window.__maweBurnVideoTask = task;
    button.disabled = true;
    panel = document.createElement('div');
    panel.className = 'gap-video-job';
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    statusLabel = document.createElement('div');
    statusLabel.id = 'burn-video-job-status';
    progressBar = document.createElement('progress');
    progressBar.max = 1;
    progressBar.setAttribute('aria-label', tr(label));
    stopButton = document.createElement('button');
    stopButton.id = 'burn-video-job-stop';
    stopButton.textContent = tr('停止视频烧录');
    stopButton.addEventListener('click', requestStop);
    panel.append(statusLabel, progressBar, stopButton);
    document.body.append(panel);
    window.addEventListener('pagehide', requestStop);
    setProgress(tr('正在准备导出…'));
    // 客户端令牌让取消在服务器返回任务 ID 之前也安全（含页面关闭）。
    const admission = await raceStop(burnFetch(jobsUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MAW-Request-Token': requestToken },
      body: JSON.stringify({
        requestToken, bindingGeneration, sourceMediaId, ...request, ...sessionFields,
        ...(nativeSession ? { nativeTarget: handle.nativeTarget } : {}),
        admissionToken, admissionDeadline: Date.now() + 60000,
      }),
      signal: task.controller.signal,
    }));
    let state = await raceStop(admission.json());
    if (!admission.ok) throw burnResponseError(state.error, admission.status, state.code);
    if (typeof state.jobId !== 'string' || !state.jobId) throw new Error(tr('导出状态异常，请重试'));
    task.id = state.jobId;
    failureStage = 'status';
    while (true) {
      ensureCurrent();
      if (state.jobId !== task.id || state.bindingGeneration !== bindingGeneration
          || state.sourceMediaId !== sourceMediaId) {
        throw new Error(tr('导出状态异常，请重试'));
      }
      diagnostic = state.burnDiagnostic || diagnostic;
      if (state.state === 'ready') break;
      if (state.state === 'failed') {
        failureStage = state.stage || failureStage;
        throw burnResponseError(state.error || tr('导出状态异常，请重试'));
      }
      if (['failed', 'cancelled', 'completed'].includes(state.state)) throw new Error(state.error || tr('导出状态异常，请重试'));
      const percent = state.stage === 'burning' && typeof state.progress === 'number' ? state.progress : null;
      setProgress(burnProgressText(state)
        + (percent === null ? '' : ` ${Math.round(percent * 100)}%`), percent);
      await raceStop(pause());
      const poll = await raceStop(burnFetch(`${jobsUrl}/${encodeURIComponent(task.id)}`, {
        headers: statusHeaders, signal: task.controller.signal,
      }));
      state = await raceStop(poll.json());
      if (!poll.ok) throw burnResponseError(state.error, poll.status, state.code);
    }
    ensureCurrent();
    if (nativeSession) {
      const jobUrl = `${jobsUrl}/${encodeURIComponent(task.id)}`;
      task.nativeSaving = true;
      failureStage = 'write';
      setProgress(tr('正在写入烧录视频…'));
      let saved;
      try {
        saved = await nativeBurnPost(`${jobUrl}/native-save`, requestToken, sessionFields);
      } catch (error) {
        if (task.stopRequested) throw Object.assign(new Error(tr('视频烧录已停止')), { name: 'AbortError' });
        throw error;
      }
      transferComplete = true;
      if (stopButton) stopButton.disabled = true;
      showBurnVideoSuccess(tr(successText), saved.name,
        folder => nativeBurnPost(`${jobUrl}/native-open`, requestToken, { nativeSession, folder }), saved.syncWarning === true);
      try { await confirmBackendCleanup(); }
      catch (error) { warnCleanup(error); }
      return;
    }
    failureStage = 'download';
    const savingLabel = tr('烧录完成，正在下载并保存…');
    setProgress(savingLabel, 0);
    response = await raceStop(burnFetch(`${jobsUrl}/${encodeURIComponent(task.id)}/download`, {
      headers: { 'X-MAW-Request-Token': requestToken }, signal: task.controller.signal,
    }));
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw burnResponseError(error.error, response.status, error.code);
    }
    const contentType = (response.headers.get('Content-Type') || '').split(';', 1)[0].trim().toLowerCase();
    if (contentType !== BURN_VIDEO_MIME) throw burnResponseError('导出文件格式不符合预期，请重试', response.status, 'invalid-content-type');
    if (!response.body?.getReader) throw burnResponseError('当前浏览器不支持流式保存视频', response.status, 'stream-unavailable');
    expectedLength = Number(response.headers.get('Content-Length'));
    if (!Number.isSafeInteger(expectedLength) || expectedLength <= 0) {
      throw burnResponseError('服务器返回的视频大小无效', response.status, 'invalid-content-length');
    }
    ensureCurrent();
    failureStage = 'write';
    const writablePromise = handle.createWritable();
    // 浏览器存储权限操作可能在停止之后才完成；迟到的 writable 也要丢弃。
    if (task) void writablePromise.then(value => {
      if (task.stopRequested) void value.abort().catch(() => {});
    }).catch(() => {});
    writable = await raceStop(writablePromise);
    ensureCurrent();
    failureStage = 'download';
    reader = response.body.getReader();
    while (true) {
      failureStage = 'download';
      const { done, value } = await raceStop(reader.read());
      ensureCurrent();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength === 0) continue;
      receivedLength += value.byteLength;
      if (receivedLength > expectedLength) throw burnResponseError('服务器返回的视频长度超出预期', response.status, 'length-overflow');
      failureStage = 'write';
      await raceStop(writable.write(value));
      ensureCurrent();
      setProgress(`${savingLabel} ${Math.round(receivedLength / expectedLength * 100)}%`,
        receivedLength / expectedLength);
    }
    if (receivedLength !== expectedLength) throw burnResponseError('视频传输不完整，未保存部分文件', response.status, 'truncated-download');
    failureStage = 'write';
    ensureCurrent();
    committing = true;
    if (stopButton) stopButton.disabled = true;
    setProgress(tr('正在完成保存…'), 1);
    await writable.close();
    writable = null;
    transferComplete = true;
    showBurnVideoSuccess(tr(successText), handle.name);
    try { await confirmBackendCleanup(); }
    catch (error) { warnCleanup(error); }
  } catch (error) {
    if (task?.stopRequested && error?.name === 'AbortError') {
      try {
        await stopBackend();
        MaweHint.flashHint(tr('视频烧录已停止'));
      } catch (cleanupError) {
        warnCleanup(cleanupError);
      }
    } else {
      showBurnVideoFailure(error, { stage: failureStage, mode, jobId: task?.id, diagnostic,
        received: receivedLength, expected: expectedLength });
    }
  } finally {
    if (!transferComplete && response?.body) {
      // 释放读取锁不会取消网络层；主动 cancel 让服务器尽快结束流并清理。
      try {
        const cancellation = reader ? reader.cancel() : response.body.cancel();
        void cancellation.catch(() => {});
      } catch (_) {}
    }
    if (reader) reader.releaseLock();
    if (writable) await writable.abort().catch(() => {});
    if (task && !transferComplete) {
      try { await stopBackend(); }
      catch (error) { warnCleanup(error); }
    }
    if (task) {
      window.removeEventListener('pagehide', requestStop);
      panel.remove();
      if (window.__maweBurnVideoTask === task) window.__maweBurnVideoTask = null;
      button.disabled = false;
    }
  }
}

// 普通和去空隙烧录分别使用原时间轴和收缩后的字幕。
function buildBurnVideoSubtitles(gapRemoved = false) {
  // Burned captions and sticker plans share the media timeline, independently
  // of the subtitle-file preference that extends the first cue to zero.
  let assPlan = null;
  const options = { alignFirstStart: false, onAssPlan: (plan) => { assPlan = plan; } };
  const subtitles = MaweSettings.EDITOR_SETTINGS.assMode === true
    ? { ass: gapRemoved ? MaweExportSrt.buildGapRemovedAss(options) : MaweExportSrt.buildAss(options) }
    : { srt: gapRemoved ? MaweExportSrt.buildGapRemovedSrt(options) : MaweExportSrt.buildSrt(options) };
  return {
    ...subtitles,
    stickers: MaweStickerBurnPlan.collectStickerPlans({
      gapRemoved: gapRemoved ? MaweGapRemoveData.getRemovedGapRanges() : null,
      resolution: MaweExportSrt.currentAssVideoResolution(),
      mode: MaweSettings.EDITOR_SETTINGS.stickerBurnMode === 'cue-left' ? 'cue-left' : 'fixed',
      // SRT has no browser ASS plan and keeps the existing fixed-box fallback.
      plan: assPlan,
    }),
  };
}

document.getElementById('burn-video-export-btn')?.addEventListener('click', () => {
  const gapRemoved = window.MaweGapRemoveUi.usesGapExport();
  const gapTag = gapRemoved ? `${window.MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}_` : '';
  openBurnEncodingDialog({
    button: document.getElementById('burn-video-export-btn'),
    label: gapRemoved ? '重组后烧录视频' : '烧录视频',
    gapRemoved,
    startHint: gapRemoved ? '按保留区域重新编码并烧录当前字幕；切点帧级精确。'
      : 'FFmpeg 将重新编码源视频并烧录当前字幕；长视频可能需要较长时间。',
    successText: gapRemoved ? '重组后烧录视频已保存' : '烧录视频已保存',
    suggestedName: safeBurnSuggestedName(`${MaweBoot.FILENAME_BASE}_${gapTag}${window.MAWE_I18N?.exportTag?.('subtitled') || 'subtitled'}.mp4`),
    buildRequest: () => {
      if (!gapRemoved) return buildBurnVideoSubtitles();
      const context = MaweExportSrt.gapRemovedExportContext();
      if (!context) return null;
      const subtitles = buildBurnVideoSubtitles(true);
      if (!(subtitles.ass || subtitles.srt)) return null;
      return { ...subtitles, intervals: context.intervals.map(({ start, end }) => ({ startMs: start, endMs: end })) };
    },
  });
});

const greenScreenAudioToggle = document.getElementById('green-screen-include-audio');
if (greenScreenAudioToggle) {
  greenScreenAudioToggle.checked = MaweSettings.EDITOR_SETTINGS.greenScreenIncludeAudio === true;
  greenScreenAudioToggle.addEventListener('change', () => {
    MaweSettings.updateEditorSettings({ greenScreenIncludeAudio: greenScreenAudioToggle.checked });
  });
}
document.getElementById('download-green-screen-video')?.addEventListener('click', () => {
  const gapRemoved = window.MaweGapRemoveUi.usesGapExport();
  const gapTag = gapRemoved ? `${window.MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}_` : '';
  void runBurnVideoJob({
    button: document.getElementById('download-green-screen-video'),
    greenScreen: true, gapRemoved,
    label: '生成绿幕视频',
    startHint: '正在生成绿幕字幕视频…（绿幕导出不含表情包）',
    successText: '绿幕视频已保存',
    suggestedName: `${MaweBoot.FILENAME_BASE}_${gapTag}${window.MAWE_I18N?.exportTag?.('green-screen') || 'green-screen'}.mp4`,
    buildRequest: () => {
      const request = { greenScreen: true, includeAudio: MaweSettings.EDITOR_SETTINGS.greenScreenIncludeAudio === true };
      if (!gapRemoved) return { ...request, ass: MaweExportSrt.buildAss() };
      const context = MaweExportSrt.gapRemovedExportContext();
      if (!context) return null;
      const ass = MaweExportSrt.buildGapRemovedAss({ alignFirstStart: false });
      return ass ? { ...request, ass, intervals: context.intervals.map(({ start, end }) => ({ startMs: start, endMs: end })) } : null;
    },
  });
});

// 绿幕适用于音视频工程，不要求打开 ASS 预览模式。
// 服务端视频工程可烧录：ASS 使用当前方案，SRT 由服务端应用样式库默认槽位。
// ASS 模式切换由 editor-wiring-ass-manager.js 的 syncAssModeControl 调用 syncButton 同步。
const burnSourceHelp = document.getElementById('burn-source-help');
const burnSourceInfo = document.getElementById('burn-source-info');
const burnSourcePanel = document.getElementById('burn-source-panel');
const burnSourceLocate = document.getElementById('burn-source-locate');
function setBurnSourceHelpOpen(open) {
  if (burnSourcePanel) burnSourcePanel.hidden = !open;
  burnSourceInfo?.setAttribute('aria-expanded', String(open));
}
function syncBurnSourceHelp(available) {
  if (!burnSourceHelp) return;
  burnSourceHelp.hidden = available;
  if (available) { setBurnSourceHelpOpen(false); return; }
  const config = MaweBoot.SERVER_CONFIG;
  const inputs = window.MaweProjectMediaInputs;
  const local = Boolean(inputs?.currentMediaBlobUrl);
  const located = local && Boolean(inputs?.nativeMediaReference);
  const player = window.MaweCoreState?.player;
  const missing = !local && Boolean(MaweBoot.DATA.media) && document.getElementById('media-name')?.classList.contains('empty');
  const audio = (local && player?.tagName === 'AUDIO') || config?.gapRemovedMediaKind === 'audio'
    || (missing && /\.(wav|mp3|m4a|aac|flac|ogg|opus|wma|aiff?|ape)$/i.test(MaweBoot.DATA.media))
    || (!missing && !local && config?.autoLoadedMediaPath && player?.tagName === 'AUDIO');
  const locator = document.getElementById('media-link-action');
  const canLocate = !audio && !located && (local || missing) && locator && !locator.hidden
    && window.MaweProjectSave?.canLocateBurnSource && window.MaweServerSave?.serverProjectSavingEnabled();
  const reason = audio ? '当前是纯音频；烧录字幕需要视频源。'
    : located ? '视频路径已定位。请保存工程，再从 Launcher 重新打开后烧录。'
    : canLocate ? (local ? '当前视频仅在浏览器中预览。请定位同一份原视频以记录路径。' : '工程找不到原视频。请重新选择原视频，再绑定文件路径。')
    : local ? '当前视频仅在浏览器中预览。请从 Launcher 打开工程并关联原视频。'
    : missing ? '工程找不到原视频。请从 Launcher 重新关联原视频。'
    : !config?.autoLoadedMediaPath ? '烧录需要本机视频。请从 Launcher 打开工程并关联原视频。'
    : '当前工程的视频烧录不可用。请在 Launcher 检查视频和 FFmpeg 环境。';
  document.getElementById('burn-source-reason').textContent = burnVideoText(reason);
  if (burnSourceLocate) burnSourceLocate.hidden = !canLocate;
}
burnSourceInfo?.addEventListener('click', () => {
  syncBurnSourceHelp(burnVideoMediaCurrent(MaweBoot.SERVER_CONFIG));
  if (!burnSourceHelp.hidden) setBurnSourceHelpOpen(burnSourcePanel.hidden);
});
burnSourceLocate?.addEventListener('click', () => {
  syncBurnSourceHelp(burnVideoMediaCurrent(MaweBoot.SERVER_CONFIG));
  if (!burnSourceHelp.hidden && !burnSourceLocate.hidden) document.getElementById('media-link-action')?.click();
});
burnSourceHelp?.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || burnSourcePanel.hidden) return;
  event.preventDefault(); event.stopPropagation(); setBurnSourceHelpOpen(false); burnSourceInfo.focus();
});
document.addEventListener('pointerdown', event => {
  if (burnSourcePanel && !burnSourcePanel.hidden && !burnSourceHelp.contains(event.target)) setBurnSourceHelpOpen(false);
});
document.addEventListener('mawe:languagechange', () => syncBurnSourceHelp(burnVideoMediaCurrent(MaweBoot.SERVER_CONFIG)));

function updateBurnVideoButton() {
  const config = MaweBoot.SERVER_CONFIG;
  const visible = burnVideoMediaCurrent(config);
  const button = document.getElementById('burn-video-export-btn');
  if (button) button.hidden = !visible;
  syncBurnSourceHelp(visible);
  const greenVisible = burnVideoMediaCurrent(config, true);
  const greenButton = document.getElementById('download-green-screen-video');
  if (greenButton) {
    greenButton.hidden = !greenVisible;
    greenButton.setAttribute('aria-disabled', String(!greenVisible));
  }
  document.querySelectorAll('[data-settings-export="download-green-screen-video"]').forEach(button => {
    button.disabled = !greenVisible;
  });
}

function invalidateBurnVideoBinding() {
  const config = MaweBoot.SERVER_CONFIG;
  if (config) {
    config.canBurnVideoExport = false;
    config.canGreenScreenExport = false;
    config.burnVideoSourceName = null;
    config.burnVideoJobsUrl = null;
  }
  updateBurnVideoButton();
  // Admission/body/write operations may be pending without another poll.
  // Cancel through the task's captured URL/token, not the invalidated config.
  window.__maweBurnVideoTask?.requestStop?.();
}
let launcherSessionRejected = false;
const launcherSessionConnection = connectLauncherSession()?.then(session => {
  launcherSessionRejected = !session;
  return session;
});
updateBurnVideoButton();
window.MaweBurnVideoExport = Object.freeze({ syncButton: updateBurnVideoButton, invalidateBinding: invalidateBurnVideoBinding });
