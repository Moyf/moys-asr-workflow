import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweAudioProcessing } from '../media/editor-audio-processing.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweAssFontAliases } from '../styles/editor-wiring-ass-font-aliases.js';
import { htmlSubtitleEnabled, prepareHtmlSubtitleBurn } from '../styles/editor-html-subtitles.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { MaweGapRemoveUi } from '../ui/editor-gap-remove-ui.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweExportSrt } from './editor-export-srt.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweStickerBurnPlan } from './editor-sticker-burn-plan.js';
import { stickerRevisionFields, stickerRevisionError } from './editor-sticker-revision.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
export let MaweBurnVideoExport;
let activeBurnVideoTask;

export function initMaweBurnVideoWiring() {
// === 编辑器「烧录视频」：当前 ASS 或按库样式转换的 SRT，复用同一媒体任务 ===
// 与「去空隙导出 → 重组后视频」同一套媒体任务生命周期（准入令牌 / 轮询 / 流式下载 /
// 取消与临时文件确认），但只支持 jobs API：烧录总是重新编码并输出 MP4。
// 三个入口共享本模块的 runBurnVideoJob：
// - 工具栏「烧录视频」：完整源视频 + 原时间轴 ASS；
// - 「去空隙导出 → 重组后烧录视频」：ffconcat 保留区间 + 收缩时间轴 ASS（帧级精确切点）。
// - 「更多导出 → 生成绿幕视频」：音视频工程的字幕 + 可选源音轨。

const BURN_VIDEO_MIME = 'video/mp4';
// 烧录阶段文本：key 与服务端 MediaJob.stage 对齐。
const BURN_VIDEO_STAGES = {
  preparing: () => MAWE_I18N.t('ui.reading.source.video.information'),
  subtitles: () => MAWE_I18N.t('ui.preparing.subtitles'),
  filters: () => MAWE_I18N.t('ui.preparing.video.filters'),
  burning: () => MAWE_I18N.t('ui.burning.subtitles'),
};
const BURN_FAILURE_STAGES = {
  admission: () => MAWE_I18N.t('ui.start.job'), status: () => MAWE_I18N.t('ui.check.job.status'), preparing: () => MAWE_I18N.t('ui.read.source.file'),
  subtitles: () => MAWE_I18N.t('ui.prepare.subtitles'), filters: () => MAWE_I18N.t('ui.prepare.video.filters'), burning: () => MAWE_I18N.t('ui.encode.video'), picker: () => MAWE_I18N.t('ui.choose.save.location.2'),
  download: () => MAWE_I18N.t('ui.download.video'), write: () => MAWE_I18N.t('ui.write.file'),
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
    throw burnResponseError(MAWE_I18N.feedback(data), response.status, data.code);
  }
  return data;
}

function connectNativeBurn() {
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
      if (grant) MaweHint.flashHint(MAWE_I18N.t('ui.the.launcher.editor.session.is.unavailable.reopen.the.editor'), 'warning');
      return null;
    });
}


function burnVideoMediaCurrent(config, greenScreen = false) {
  if (config?.[greenScreen ? 'canGreenScreenExport' : 'canBurnVideoExport'] !== true || !config.burnVideoJobsUrl) return false;
  const player = MaweCoreState?.player;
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
    && MaweProjectLoad?.projectBindingEpoch === snapshot.bindingEpoch;
}

function burnVideoSafeError(error, fallback) {
  const message = error?.message || error;
  // 流式写盘慢于服务端 socket 兜底超时（慢盘/杀软/同步目录）会主动断流，
  // 浏览器侧只抛「network error / Failed to fetch」；换成人能看懂的提示。
  if (typeof message === 'string' && (/^network error$/i.test(message) || /^failed to fetch$/i.test(message))) {
    return MAWE_I18N.t('ui.the.connection.to.the.local.server.was.interrupted.please');
  }
  if (typeof message !== 'string' || !message || message.length > 240
      || /extract_extradata|No start code|Invalid data found|[\\/]|maw-media-job-/i.test(message)) {
    return fallback;
  }
  return MAWE_I18N.feedback(message);
}

function burnProgressText(state) {
  const { encoder, attempts } = state.burnDiagnostic || {};
  if (state.stage === 'burning' && encoder && attempts?.some(attempt => attempt.encoder !== encoder)) {
    return `${MAWE_I18N.t('ui.the.previous.encoder.failed.retrying.with.another.encoder')} (${encoder.toUpperCase()})`;
  }
  return BURN_VIDEO_STAGES[state.stage]?.() || MAWE_I18N.t('ui.preparing.the.export');
}

function burnResponseError(message, status, code) {
  return Object.assign(new Error(message || `${MAWE_I18N.t('ui.http.request.failed')} (${status})`),
    { burnMessage: true, status, code });
}

function showBurnVideoFailure(error, { stage, mode, jobId, diagnostic, received, expected }) {
  const failure = diagnostic?.failure;
  if (failure) stage = failure.stage;
  const kind = failure?.kind || error?.code;
  const showKnownSubtitleError = stage === 'subtitles' && BURN_ASS_LAYOUT_ERRORS.has(kind);
  const summary = kind === 'disk-full' || error?.name === 'QuotaExceededError'
    ? MAWE_I18N.t('ui.not.enough.disk.space.or.quota.free.up.space')
    : kind === 'permission' || ['NotAllowedError', 'SecurityError'].includes(error?.name)
      ? MAWE_I18N.t('ui.access.denied.check.permissions.for.the.file.or.save')
      : kind === 'native-write-unconfirmed'
        ? MAWE_I18N.t('ui.the.local.connection.was.interrupted.check.the.destination.file')
        : kind === 'local-connection' || (stage === 'download' && error?.name === 'TypeError')
          ? (stage === 'download' ? MAWE_I18N.t('ui.the.video.transfer.was.interrupted.please.retry') : MAWE_I18N.t('ui.the.connection.to.the.local.server.was.interrupted.please'))
          : error?.burnMessage || showKnownSubtitleError
            ? burnVideoSafeError(error, MAWE_I18N.t('ui.no.error.summary.is.available'))
            : ({
              write: MAWE_I18N.t('ui.could.not.write.the.selected.file.check.the.save'),
              picker: MAWE_I18N.t('ui.could.not.open.the.video.save.location.picker'),
              subtitles: MAWE_I18N.t('ui.unable.to.prepare.subtitles'),
            }[stage] || MAWE_I18N.t('ui.no.error.summary.is.available'));
  const stageTitle = `${MAWE_I18N.t('ui.burned.video.export.failed')} · ${BURN_FAILURE_STAGES[stage]?.() || MAWE_I18N.t('ui.prepare.export')}`;
  const headline = `${stageTitle}：${summary}`;
  // Only include structured fields, never arbitrary JS exceptions, request
  // metadata, names, paths, tokens, or the subtitle payload.
  const cleanCode = value => typeof value === 'string' && /^[\w.+~-]{1,96}$/.test(value) ? value : null;
  const data = {
    mawVersion: cleanCode(MaweBoot.SERVER_CONFIG?.burnVideoAppVersion),
    ffmpegVersion: cleanCode(diagnostic?.ffmpegVersion),
    mode: diagnostic?.mode || mode, stage, jobId: cleanCode(jobId),
    errorType: cleanCode(failure?.type || error?.name),
    errorCode: cleanCode(failure?.kind || error?.code),
    httpStatus: Number.isInteger(error?.status) ? error.status : null,
    occurredAt: new Date().toISOString(),
  };
  if (Number.isInteger(expected)) data.transfer = { receivedBytes: received, expectedBytes: expected };
  const lines = [stageTitle];
  const appendReasons = ({ reasons, stderrPresent }) => {
    if (reasons?.length) lines.push(...reasons);
    else if (stderrPresent === false) lines.push(MAWE_I18N.t('ui.ffmpeg.produced.no.error.details'));
    else if (stderrPresent) lines.push(MAWE_I18N.t('ui.ffmpeg.produced.output.but.no.recognized.error.could.be'));
  };
  for (const [i, attempt] of (diagnostic?.attempts || []).entries()) {
    const { encoder, exitCode, elapsedMs, exception } = attempt;
    lines.push(`\n${i + 1}. ${encoder} · ${elapsedMs} ms · ${MAWE_I18N.t('ui.exit.code')}: ${exitCode ?? '—'}${exception ? ` · ${exception}` : ''}`);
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
      toggle.textContent = MAWE_I18N.t('ui.view.diagnostic.details');
      const text = document.createElement('pre');
      text.className = 'hint-burn-report';
      text.textContent = report;
      details.append(toggle, text);
      const actions = document.createElement('div');
      actions.className = 'hint-burn-actions';
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.textContent = MAWE_I18N.t('ui.copy.diagnostics');
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(report);
          copy.textContent = MAWE_I18N.t('ui.copied');
        } catch (_) {
          details.open = true;
          copy.textContent = MAWE_I18N.t('ui.could.not.copy.diagnostics.select.and.copy.the.text');
        }
      });
      actions.append(copy);
      card.append(title, actions, details);
    },
  });
}

function showBurnVideoSuccess(message, name, open = null, syncWarning = false) {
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
        for (const [text, folder] of [[MAWE_I18N.t('ui.open.file'), false], [MAWE_I18N.t('ui.open.folder'), true]]) {
          const action = document.createElement('button');
          action.type = 'button';
          action.className = 'hint-burn-open';
          action.textContent = text;
          action.addEventListener('click', async () => {
            action.disabled = true;
            try {
              const result = await open(folder);
              if (result.openRequested !== true) throw new Error(MAWE_I18N.t('ui.could.not.open.the.saved.video'));
              if (!expired) MaweHint.flashHint(MAWE_I18N.t('ui.open.request.sent.to.the.system'), 'info');
            } catch (error) {
              if (error?.code === 'burn_open_expired') {
                if (!expired) {
                  const detail = MAWE_I18N.t('ui.this.open.action.has.expired.open.it.manually.from');
                  title.textContent += ` · ${detail}`;
                  MaweHint.flashHint(detail, 'warning');
                }
                expired = true;
                openActions.forEach(button => { button.disabled = true; });
              } else if (!expired) {
                MaweHint.flashHint(burnVideoSafeError(error, MAWE_I18N.t('ui.could.not.open.the.saved.video')), 'warning', { error });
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
        detail.textContent = (syncWarning
          ? MAWE_I18N.t('ui.could.not.confirm.that.the.save.location.was.synced')
          : MAWE_I18N.t('ui.this.environment.cannot.open.the.saved.file.or.folder'));
        card.append(detail);
      }
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = MAWE_I18N.t('ui.close');
      close.addEventListener('click', () => MaweHint.dismissHintCard(card));
      actions.appendChild(close);
      card.append(actions);
    },
  });
}

function openBurnEncodingDialog(options) {
  if (activeBurnVideoTask || nativeBurnPicking || document.getElementById('burn-video-encoding')) return false;
  const config = MaweBoot.SERVER_CONFIG;
  if (!burnVideoMediaCurrent(config, options.greenScreen === true) || options.stillCurrent?.() === false) return false;
  const binding = {
    jobsUrl: config.burnVideoJobsUrl, requestToken: config.requestToken,
    bindingGeneration: config.bindingGeneration, sourceMediaId: config.sourceMediaId,
    sourceName: config.burnVideoSourceName, bindingEpoch: MaweProjectLoad?.projectBindingEpoch,
    greenScreen: options.greenScreen === true,
  };
  const presets = ['veryfast', 'fast', 'medium', 'slow', 'veryslow'];
  const bitrates = ['96k', '128k', '160k', '192k', '224k', '256k', '320k'];
  const defaultsKey = 'mawe.burnVideoEncoding';
  let defaults;
  try { defaults = JSON.parse(MaweHost.storage.getItem(defaultsKey)); } catch (_) { /* unavailable storage uses defaults */ }
  const dialog = document.createElement('dialog');
  dialog.id = 'burn-video-encoding';
  dialog.className = 'modal burn-video-encoding';
  dialog.setAttribute('aria-labelledby', 'burn-video-encoding-title');
  dialog.innerHTML = `<h3 id="burn-video-encoding-title"></h3><form><div class="burn-video-encoding-fields">
    <div><label for="burn-video-crf"></label><input id="burn-video-crf" type="number" required min="0" max="51" step="1" aria-describedby="burn-video-crf-help"><small id="burn-video-crf-help"></small></div>
    <div><label for="burn-video-preset"></label><select id="burn-video-preset" aria-describedby="burn-video-preset-help"></select><small id="burn-video-preset-help"></small></div>
    <div><label for="burn-video-audio-bitrate"></label><select id="burn-video-audio-bitrate" aria-describedby="burn-video-audio-help"></select><small id="burn-video-audio-help"></small></div>
    </div><p role="status" hidden></p><div class="actions"><button type="button" data-save-defaults></button><button type="button" data-cancel></button><button type="submit" class="primary"></button></div></form>`;
  const find = selector => dialog.querySelector(selector);
  const labels = {
    h3: MAWE_I18N.t('ui.burn.encoding.settings'), '[for="burn-video-crf"]': MAWE_I18N.t('ui.quality.crf'),
    '#burn-video-crf-help': MAWE_I18N.t('ui.higher.values.lower.quality.and.usually.produce.smaller.files'),
    '[for="burn-video-preset"]': MAWE_I18N.t('ui.encoder.preset'), '#burn-video-preset-help': MAWE_I18N.t('ui.cpu.encoding.only.slower.presets.usually.compress.better'),
    '[for="burn-video-audio-bitrate"]': MAWE_I18N.t('ui.audio.bitrate'), '#burn-video-audio-help': MAWE_I18N.t('ui.bitrate.per.audio.track.higher.rates.usually.produce.larger'),
    '[data-save-defaults]': MAWE_I18N.t('ui.save.as.defaults'), '[data-cancel]': MAWE_I18N.t('ui.cancel'), '[type="submit"]': MAWE_I18N.t('ui.choose.save.location'),
  };
  for (const [selector, text] of Object.entries(labels)) find(selector).textContent = text;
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
    try { MaweHost.storage.setItem(defaultsKey, JSON.stringify(values())); status.textContent = MAWE_I18N.t('ui.saved.as.defaults'); }
    catch (_) { status.textContent = MAWE_I18N.t('ui.could.not.save.defaults'); }
  });
  find('[data-cancel]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const encoding = values();
    dialog.close();
    if (!burnVideoBindingCurrent(config, binding) || options.stillCurrent?.() === false) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.project.or.media.binding.changed.start.the.burn'), 'warning');
      return;
    }
    void runBurnVideoJob({ ...options, encoding });
  });
  document.body.append(dialog);
  dialog.showModal();
  return true;
}

async function runBurnVideoJob({
  button, label, buildRequest, suggestedName, startHint, successText,
  greenScreen = false, gapRemoved = false, encoding = null, stillCurrent = null, plannedGainDb = null,
}) {
  const config = MaweBoot.SERVER_CONFIG;
  if (activeBurnVideoTask) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
  if (!burnVideoMediaCurrent(config, greenScreen) || !Number.isSafeInteger(config.bindingGeneration) || config.bindingGeneration < 1
      || typeof config.sourceMediaId !== 'string' || !config.sourceMediaId
      || typeof config.burnVideoSourceName !== 'string' || !config.burnVideoSourceName) {
    MaweHint.flashHint(MAWE_I18N.t('ui.open.a.project.with.bound.source.media.from.the'), 'warning');
    return;
  }
  const requestToken = config.requestToken;
  const bindingGeneration = config.bindingGeneration;
  const sourceMediaId = config.sourceMediaId;
  const sourceName = config.burnVideoSourceName;
  const jobsUrl = config.burnVideoJobsUrl;
  const bindingEpoch = MaweProjectLoad?.projectBindingEpoch;
  const snapshot = { jobsUrl, requestToken, bindingGeneration, sourceMediaId, sourceName, bindingEpoch, greenScreen };
  const isBindingCurrent = () => stillCurrent?.() !== false && burnVideoBindingCurrent(config, snapshot);
  const nativeSession = nativeBurnConnection ? await nativeBurnConnection : null;
  if (activeBurnVideoTask || nativeBurnPicking) return;
  const mode = greenScreen ? 'green-screen' : gapRemoved ? 'gap-removed' : 'full';
  const failBeforeAdmission = (stage, error) => showBurnVideoFailure(error, {
    stage, mode, jobId: undefined, diagnostic: undefined, received: undefined, expected: undefined,
  });
  if (!isBindingCurrent()) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.project.or.media.binding.changed.start.the.burn'), 'warning');
    return;
  }
  if (!nativeSession && !MaweHost.files.hasSavePicker()) {
    const reason = config.nativeBurnAvailable === true
      ? MAWE_I18N.t('editor.burn.session')
      : window.isSecureContext === false
        ? MAWE_I18N.t('editor.burn.secure')
        : MAWE_I18N.t('editor.burn.picker');
    failBeforeAdmission('picker', burnResponseError(reason, undefined, 'burn-save-unavailable'));
    return;
  }
  const random = crypto.getRandomValues(new Uint8Array(32));
  const admissionToken = Array.from(random, value => value.toString(16).padStart(2, '0')).join('');
  const sessionFields = nativeSession ? { nativeSession } : {};
  const statusHeaders = {
    'X-MAW-Request-Token': requestToken, ...(nativeSession ? { 'X-MAW-Burn-Session': nativeSession } : {}),
  };

  // Start lazily, but keep the save picker inside the original user gesture.
  // Only defer building ASS when inventory is still pending.
  const needsAssFonts = !stillCurrent && (greenScreen || (!htmlSubtitleEnabled() && MaweSettings.EDITOR_SETTINGS.assMode === true));
  const fontsReady = needsAssFonts ? MaweAssFontAliases?.ensureCoverage?.() : null;
  const deferRequest = needsAssFonts && MaweAssFontAliases?.pending?.();
  const audioGainDb = plannedGainDb ?? (MaweAudioProcessing?.settings().gain_db || 0);
  let request;
  let htmlLayers;
  const prepareRequest = () => {
    request = buildRequest();
    if (request) {
      htmlLayers = request.htmlLayers;
      delete request.htmlLayers;
      Object.assign(request, stickerRevisionFields(config, !!request.stickers?.placements?.length));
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

  MaweHint.flashHint(startHint, 'info');
  let handle;
  try {
    if (nativeSession) {
      nativeBurnPicking = true;
      const basename = suggestedName.slice(0, -4).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 220);
      handle = await nativeBurnPost(`${jobsUrl}/native-target`, requestToken, {
        nativeSession, admissionToken, bindingGeneration, sourceMediaId, suggestedName: `${basename || 'export'}.mp4`,
        language: MAWE_I18N?.language || 'zh',
      });
      if (handle.cancelled) return;
      if (typeof handle.nativeTarget !== 'string' || typeof handle.name !== 'string') {
        throw new Error(MAWE_I18N.t('ui.the.export.status.is.invalid.please.retry'));
      }
    } else {
      handle = await MaweHost.files.pickSaveFile({
        suggestedName,
        types: [{ description: label, accept: { [BURN_VIDEO_MIME]: ['.mp4'] } }],
      });
    }
  } catch (error) {
    if (error?.name === 'AbortError') return;
    failBeforeAdmission('picker', error);
    return;
  } finally {
    if (nativeSession) nativeBurnPicking = false;
  }
  // A source replacement can also invalidate the font lookup started for the
  // original project. Reject the stale picker before waiting on that lookup.
  if (!isBindingCurrent()) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.project.or.media.binding.changed.start.the.burn'), 'warning');
    return;
  }
  if (deferRequest) {
    try {
      await fontsReady;
      await MaweAssFontAliases?.whenReady?.();
    } catch (error) {
      failBeforeAdmission('subtitles', error);
      return;
    }
    if (!isBindingCurrent()) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.project.or.media.binding.changed.start.the.burn'), 'warning');
      return;
    }
    try { prepareRequest(); }
    catch (error) {
      failBeforeAdmission('subtitles', error);
      return;
    }
    if (!request) return;
  }
  if (!nativeSession && handle.name.toLowerCase() === sourceName.toLowerCase()) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.output.name.must.differ.from.the.source.video'), 'warning');
    return;
  }
  if (!handle.name.toLowerCase().endsWith('.mp4')) {
    MaweHint.flashHint(MAWE_I18N.t('ui.burned.video.output.requires.the.mp4.extension'), 'warning');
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
    MaweHint.flashHint(burnVideoSafeError(error, MAWE_I18N.t('ui.could.not.confirm.the.export.has.stopped.please.retry')), 'warning', { error });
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
          reject(new Error(MAWE_I18N.t('ui.could.not.confirm.the.export.has.stopped.please.retry')));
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
          if (!reply.ok) throw new Error(MAWE_I18N.feedback(state) || MAWE_I18N.t('ui.could.not.confirm.the.export.has.stopped.please.retry'));
          if (state.cleanupComplete === true) return;
          if (state.cleanupError) throw new Error(MAWE_I18N.t('ui.the.export.has.ended.but.temporary.files.could.not'));
          if (state.state === 'failed') {
            throw new Error(state.cleanupError
              ? MAWE_I18N.t('ui.the.export.has.ended.but.temporary.files.could.not')
              : MAWE_I18N.t('ui.could.not.confirm.the.export.has.stopped.please.retry'));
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
        reject(new Error(MAWE_I18N.t('ui.the.file.was.saved.but.temporary.file.cleanup.could')));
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
          if (!reply.ok) throw new Error(MAWE_I18N.t('ui.the.file.was.saved.but.temporary.file.cleanup.could'));
          if (state.cleanupError) throw new Error(MAWE_I18N.t('ui.the.export.has.ended.but.temporary.files.could.not'));
          if (state.cleanupComplete === true) return;
          if (state.cleanupComplete === undefined && ['completed', 'cancelled'].includes(state.state)) return;
          if (state.state === 'failed') throw new Error(MAWE_I18N.t('ui.the.file.was.saved.but.temporary.file.cleanup.could'));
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
    const error = new Error(MAWE_I18N.t('ui.video.burn.stopped'));
    error.name = 'AbortError';
    rejectStop(error);
    setProgress(MAWE_I18N.t('ui.stopping.the.burn'));
    if (stopButton) stopButton.disabled = true;
    void stopBackend().catch(() => {});
  };
  const ensureCurrent = () => {
    if (!isBindingCurrent() || config.burnVideoJobsUrl !== jobsUrl) {
      requestStop();
      throw new Error(MAWE_I18N.t('ui.the.project.or.media.binding.changed.start.the.burn'));
    }
    if (task?.stopRequested) {
      const error = new Error(MAWE_I18N.t('ui.video.burn.stopped'));
      error.name = 'AbortError';
      throw error;
    }
  };
  try {
    // 选择器等待期间另一个入口可能已经开始任务；二次确认避免并发。
    if (activeBurnVideoTask) return;
    task = { id: null, controller: new AbortController(), stopRequested: false, cancelRequest: null, requestStop };
    activeBurnVideoTask = task;
    button.disabled = true;
    panel = document.createElement('div');
    panel.className = 'gap-video-job';
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    statusLabel = document.createElement('div');
    statusLabel.id = 'burn-video-job-status';
    progressBar = document.createElement('progress');
    progressBar.max = 1;
    progressBar.setAttribute('aria-label', label);
    stopButton = document.createElement('button');
    stopButton.id = 'burn-video-job-stop';
    stopButton.textContent = MAWE_I18N.t('ui.stop.video.burn');
    stopButton.addEventListener('click', requestStop);
    panel.append(statusLabel, progressBar, stopButton);
    document.body.append(panel);
    window.addEventListener('pagehide', requestStop);
    setProgress(MAWE_I18N.t('ui.preparing.the.export'));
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
    if (!admission.ok) throw burnResponseError(stickerRevisionError(state.error, MAWE_I18N?.language) || MAWE_I18N.feedback(state), admission.status, state.code);
    if (typeof state.jobId !== 'string' || !state.jobId) throw new Error(MAWE_I18N.t('ui.the.export.status.is.invalid.please.retry'));
    task.id = state.jobId;
    if (htmlLayers) {
      failureStage = 'subtitles';
      const message = MAWE_I18N.t('ui.rendering.html.subtitle.layers');
      setProgress(message, 0);
      await raceStop(htmlLayers.upload(async (index, png) => {
        ensureCurrent();
        const upload = await burnFetch(`${jobsUrl}/${encodeURIComponent(task.id)}/html-frame`, {
          method: 'POST',
          headers: { ...statusHeaders, 'Content-Type': 'image/png', 'X-MAW-Frame-Index': String(index) },
          body: png,
          signal: task.controller.signal,
        });
        if (!upload.ok) {
          const error = await upload.json().catch(() => ({}));
          throw burnResponseError(MAWE_I18N.feedback(error), upload.status, error.code);
        }
        await upload.json();
        ensureCurrent();
        const total = htmlLayers.manifest.count;
        setProgress(`${message} ${index + 1}/${total}`, (index + 1) / total);
      }, task.controller.signal));
    }
    failureStage = 'status';
    while (true) {
      ensureCurrent();
      if (state.jobId !== task.id || state.bindingGeneration !== bindingGeneration
          || state.sourceMediaId !== sourceMediaId) {
        throw new Error(MAWE_I18N.t('ui.the.export.status.is.invalid.please.retry'));
      }
      diagnostic = state.burnDiagnostic || diagnostic;
      if (state.state === 'ready') break;
      if (state.state === 'failed') {
        failureStage = state.stage || failureStage;
        throw burnResponseError(MAWE_I18N.feedback(state) || MAWE_I18N.t('ui.the.export.status.is.invalid.please.retry'));
      }
      if (['failed', 'cancelled', 'completed'].includes(state.state)) throw new Error(MAWE_I18N.feedback(state) || MAWE_I18N.t('ui.the.export.status.is.invalid.please.retry'));
      const percent = state.stage === 'burning' && typeof state.progress === 'number' ? state.progress : null;
      setProgress(burnProgressText(state)
        + (percent === null ? '' : ` ${Math.round(percent * 100)}%`), percent);
      await raceStop(pause());
      const poll = await raceStop(burnFetch(`${jobsUrl}/${encodeURIComponent(task.id)}`, {
        headers: statusHeaders, signal: task.controller.signal,
      }));
      state = await raceStop(poll.json());
      if (!poll.ok) throw burnResponseError(MAWE_I18N.feedback(state), poll.status, state.code);
    }
    ensureCurrent();
    if (nativeSession) {
      const jobUrl = `${jobsUrl}/${encodeURIComponent(task.id)}`;
      task.nativeSaving = true;
      failureStage = 'write';
      setProgress(MAWE_I18N.t('ui.writing.the.burned.video'));
      let saved;
      try {
        saved = await nativeBurnPost(`${jobUrl}/native-save`, requestToken, sessionFields);
      } catch (error) {
        if (task.stopRequested) throw Object.assign(new Error(MAWE_I18N.t('ui.video.burn.stopped')), { name: 'AbortError' });
        throw error;
      }
      transferComplete = true;
      if (stopButton) stopButton.disabled = true;
      showBurnVideoSuccess(successText, saved.name,
        folder => nativeBurnPost(`${jobUrl}/native-open`, requestToken, { nativeSession, folder }), saved.syncWarning === true);
      try { await confirmBackendCleanup(); }
      catch (error) { warnCleanup(error); }
      return;
    }
    failureStage = 'download';
    const savingLabel = MAWE_I18N.t('ui.burn.complete.downloading.and.saving');
    setProgress(savingLabel, 0);
    response = await raceStop(burnFetch(`${jobsUrl}/${encodeURIComponent(task.id)}/download`, {
      headers: { 'X-MAW-Request-Token': requestToken }, signal: task.controller.signal,
    }));
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw burnResponseError(MAWE_I18N.feedback(error), response.status, error.code);
    }
    const contentType = (response.headers.get('Content-Type') || '').split(';', 1)[0].trim().toLowerCase();
    if (contentType !== BURN_VIDEO_MIME) throw burnResponseError(MAWE_I18N.t('ui.the.exported.file.format.is.unexpected.please.retry'), response.status, 'invalid-content-type');
    if (!response.body?.getReader) throw burnResponseError(MAWE_I18N.t('ui.this.browser.does.not.support.streaming.video.saves'), response.status, 'stream-unavailable');
    expectedLength = Number(response.headers.get('Content-Length'));
    if (!Number.isSafeInteger(expectedLength) || expectedLength <= 0) {
      throw burnResponseError(MAWE_I18N.t('ui.the.server.returned.an.invalid.video.size'), response.status, 'invalid-content-length');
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
      if (receivedLength > expectedLength) throw burnResponseError(MAWE_I18N.t('ui.the.server.returned.more.video.data.than.expected'), response.status, 'length-overflow');
      failureStage = 'write';
      await raceStop(writable.write(value));
      ensureCurrent();
      setProgress(`${savingLabel} ${Math.round(receivedLength / expectedLength * 100)}%`,
        receivedLength / expectedLength);
    }
    if (receivedLength !== expectedLength) throw burnResponseError(MAWE_I18N.t('ui.the.video.transfer.was.incomplete.the.partial.file.was'), response.status, 'truncated-download');
    failureStage = 'write';
    ensureCurrent();
    committing = true;
    if (stopButton) stopButton.disabled = true;
    setProgress(MAWE_I18N.t('ui.finishing.the.save'), 1);
    await writable.close();
    writable = null;
    transferComplete = true;
    showBurnVideoSuccess(successText, handle.name);
    try { await confirmBackendCleanup(); }
    catch (error) { warnCleanup(error); }
  } catch (error) {
    if (task?.stopRequested && error?.name === 'AbortError') {
      try {
        await stopBackend();
        MaweHint.flashHint(MAWE_I18N.t('ui.video.burn.stopped'));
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
      if (activeBurnVideoTask === task) activeBurnVideoTask = null;
      button.disabled = false;
    }
  }
}

// 普通和去空隙烧录分别使用原时间轴和收缩后的字幕。
function buildBurnVideoSubtitles(gapRemoved = false, observeAssPlan = null) {
  if (htmlSubtitleEnabled()) {
    if (gapRemoved) throw new Error(MAWE_I18N.t('ui.html.subtitles.can.be.burned.into.the.full.source.video'));
    const htmlLayers = prepareHtmlSubtitleBurn();
    return {
      htmlLayers,
      htmlFrames: htmlLayers.manifest,
      stickers: MaweStickerBurnPlan.collectStickerPlans({
        resolution: { width: htmlLayers.manifest.width, height: htmlLayers.manifest.height },
        mode: 'fixed',
      }),
    };
  }
  // Burned captions and sticker plans share the media timeline, independently
  // of the subtitle-file preference that extends the first cue to zero.
  let assPlan = null;
  const options = { alignFirstStart: false, onAssPlan: (plan) => {
    assPlan = plan;
    observeAssPlan?.(plan);
  } };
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
  const gapRemoved = MaweGapRemoveUi?.usesGapExport?.() === true;
  const gapTag = gapRemoved ? `${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}_` : '';
  openBurnEncodingDialog({
    button: document.getElementById('burn-video-export-btn'),
    label: gapRemoved ? MAWE_I18N.t('ui.burn.reconstructed.video') : MAWE_I18N.t('ui.burn.video'),
    gapRemoved,
    startHint: gapRemoved ? MAWE_I18N.t('editor.burn.kept')
      : MAWE_I18N.t('ui.ffmpeg.will.re.encode.the.source.video.with.current'),
    successText: gapRemoved ? MAWE_I18N.t('ui.the.reconstructed.burn.video.was.saved') : MAWE_I18N.t('ui.the.burned.video.was.saved'),
    suggestedName: `${MaweBoot.FILENAME_BASE}_${gapTag}${MAWE_I18N?.exportTag?.('subtitled') || 'subtitled'}.mp4`,
    buildRequest: () => {
      if (!gapRemoved) return buildBurnVideoSubtitles();
      const context = MaweExportSrt.gapRemovedExportContext();
      if (!context) return null;
      const subtitles = buildBurnVideoSubtitles(true);
      if (!('ass' in subtitles ? subtitles.ass : 'srt' in subtitles && subtitles.srt)) return null;
      return { ...subtitles, intervals: context.intervals.map(({ start, end }) => ({ startMs: start, endMs: end })) };
    },
  });
});

// 入口二：「去空隙导出 → 重组后烧录视频」。保留区间 + 收缩时间轴 ASS；重新编码使切点帧级精确。
document.getElementById('download-gap-removed-burn-video')?.addEventListener('click', () => {
  openBurnEncodingDialog({
    button: document.getElementById('download-gap-removed-burn-video'),
    label: MAWE_I18N.t('ui.burn.reconstructed.video'),
    gapRemoved: true,
    startHint: MAWE_I18N.t('ui.re.encodes.kept.intervals.and.burns.the.current.ass.2'),
    successText: MAWE_I18N.t('ui.the.reconstructed.burn.video.was.saved'),
    suggestedName: `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}_${MAWE_I18N?.exportTag?.('subtitled') || 'subtitled'}.mp4`,
    buildRequest: () => {
      const context = MaweExportSrt.gapRemovedExportContext();
      if (!context) return null;
      const subtitles = buildBurnVideoSubtitles(true);
      if (!('ass' in subtitles ? subtitles.ass : 'srt' in subtitles && subtitles.srt)) return null;
      return { ...subtitles, intervals: context.intervals.map(({ start, end }) => ({ startMs: start, endMs: end })) };
    },
  });
});

const greenScreenAudioToggle = /** @type {HTMLInputElement} */ (document.getElementById('green-screen-include-audio'));
if (greenScreenAudioToggle) {
  greenScreenAudioToggle.checked = MaweSettings.EDITOR_SETTINGS.greenScreenIncludeAudio === true;
  greenScreenAudioToggle.addEventListener('change', () => {
    MaweSettings.updateEditorSettings({ greenScreenIncludeAudio: greenScreenAudioToggle.checked });
  });
}
document.getElementById('download-green-screen-video')?.addEventListener('click', () => {
  const gapRemoved = MaweGapRemoveUi?.usesGapExport?.() === true;
  const gapTag = gapRemoved ? `${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}_` : '';
  void runBurnVideoJob({
    button: document.getElementById('download-green-screen-video'),
    greenScreen: true, gapRemoved,
    label: MAWE_I18N.t('ui.generate.green.screen.video'),
    startHint: MAWE_I18N.t('editor.burn.green'),
    successText: MAWE_I18N.t('ui.green.screen.video.saved'),
    suggestedName: `${MaweBoot.FILENAME_BASE}_${gapTag}${MAWE_I18N?.exportTag?.('green-screen') || 'green-screen'}.mp4`,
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
function updateBurnVideoButton() {
  const config = MaweBoot.SERVER_CONFIG;
  const visible = burnVideoMediaCurrent(config);
  const button = document.getElementById('burn-video-export-btn');
  if (button) button.hidden = !visible;
  const gapButton = document.getElementById('download-gap-removed-burn-video');
  if (gapButton) gapButton.hidden = !visible;
  const greenVisible = burnVideoMediaCurrent(config, true);
  const greenButton = document.getElementById('download-green-screen-video');
  if (greenButton) {
    greenButton.hidden = !greenVisible;
    greenButton.setAttribute('aria-disabled', String(!greenVisible));
  }
  document.querySelectorAll('[data-settings-export="download-green-screen-video"]').forEach(button => {
    /** @type {HTMLButtonElement} */ (button).disabled = !greenVisible;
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
  activeBurnVideoTask?.requestStop?.();
}
const nativeBurnConnection = connectNativeBurn();
updateBurnVideoButton();
async function prepareWorkbenchRequest({ gapRemoved, intervals, observeAss }) {
  const config = MaweBoot.SERVER_CONFIG;
  if (!burnVideoMediaCurrent(config) || !config.sourceMediaId) return null;
  if (!MaweHost.files.hasSavePicker() && !await nativeBurnConnection) throw new Error('no-video-save-picker');
  if (!burnVideoMediaCurrent(config)) return null;
  if (gapRemoved && !intervals.length) return null;
  const request = !htmlSubtitleEnabled() && MaweSettings.EDITOR_SETTINGS.assMode === true
    ? observeAss(onAssPlan => buildBurnVideoSubtitles(gapRemoved, onAssPlan))
    : buildBurnVideoSubtitles(gapRemoved);
  if (gapRemoved) request.intervals = intervals.map(({ start, end }) => ({ startMs: start, endMs: end }));
  return { request };
}

function openWorkbenchRequest({ button, request, htmlUpload, suggestedName, gapRemoved, gainDb, isCurrent }) {
  return openBurnEncodingDialog({
    button, suggestedName, gapRemoved, plannedGainDb: gainDb, stillCurrent: isCurrent,
    buildRequest: () => {
      const copy = structuredClone(request);
      if (htmlUpload) copy.htmlLayers = { manifest: copy.htmlFrames, upload: htmlUpload };
      return copy;
    },
    label: gapRemoved ? MAWE_I18N.t('ui.burn.reconstructed.video') : MAWE_I18N.t('ui.burn.video'),
    startHint: MAWE_I18N.t('ui.ffmpeg.will.re.encode.the.source.video.with.current'),
    successText: gapRemoved ? MAWE_I18N.t('ui.the.reconstructed.burn.video.was.saved') : MAWE_I18N.t('ui.the.burned.video.was.saved'),
  });
}

MaweBurnVideoExport = Object.freeze({ syncButton: updateBurnVideoButton,
  invalidateBinding: invalidateBurnVideoBinding, prepareWorkbenchRequest, openWorkbenchRequest });


}
