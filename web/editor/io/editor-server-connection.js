import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweLoadingProgress } from './editor-loading-progress.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
export let MaweServerConnection;
export function initServerConnectionModule() {
  // 服务器连接：健康检查、断联横幅与启动进度轮询。
  // 由 split-cluster codemod 自 editor.js 拆出。
  // Server-editor 页面可能在本地服务退出后继续留在浏览器中。定期复用
  // startup-status 这个轻量 JSON 接口：断联时保留页面里的编辑内容，并显示
  // 持久横幅；服务恢复后自动清掉横幅，不刷新页面，避免覆盖未保存的改动。
  const SERVER_CONNECTION_CHECK_INTERVAL_MS = 2000;


  const SERVER_CONNECTION_REQUEST_TIMEOUT_MS = 1500;


  const SERVER_CONNECTION_FAILURE_THRESHOLD = 2;


  const serverConnectionBanner = document.getElementById('server-connection-banner');


  let serverConnectionCheckTimer = 0;


  let serverConnectionCheckInFlight = false;


  let serverConnectionFailureCount = 0;



  function serverConnectionCheckUrl() {
    return MaweBoot.SERVER_CONFIG?.healthUrl || MaweBoot.SERVER_CONFIG?.startupStatusUrl || '';
  }



  function renderServerConnectionBanner(disconnected) {
    if (serverConnectionBanner) serverConnectionBanner.hidden = !disconnected;
  }



  function scheduleServerConnectionCheck(delayMs = SERVER_CONNECTION_CHECK_INTERVAL_MS) {
    if (!serverConnectionCheckUrl()) return;
    if (serverConnectionCheckTimer) window.clearTimeout(serverConnectionCheckTimer);
    serverConnectionCheckTimer = window.setTimeout(() => {
      serverConnectionCheckTimer = 0;
      void checkServerConnection();
    }, Math.max(0, delayMs));
  }



  async function checkServerConnection() {
    const url = serverConnectionCheckUrl();
    if (!url || serverConnectionCheckInFlight) return;
    serverConnectionCheckInFlight = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), SERVER_CONNECTION_REQUEST_TIMEOUT_MS);
    let healthy = false;
    try {
      const response = await MaweHost.server.fetch(url, { cache: 'no-store', signal: controller.signal });
      const result = await response.json().catch(() => null);
      healthy = response.ok && result?.ok === true;
    } catch (_error) {
      // A refused/aborted local request is the expected signal that the server disappeared.
    } finally {
      window.clearTimeout(timeout);
      serverConnectionCheckInFlight = false;
    }

    if (healthy) {
      serverConnectionFailureCount = 0;
      renderServerConnectionBanner(false);
    } else {
      serverConnectionFailureCount += 1;
      if (serverConnectionFailureCount >= SERVER_CONNECTION_FAILURE_THRESHOLD) {
        renderServerConnectionBanner(true);
      }
    }
    scheduleServerConnectionCheck();
  }



  function startServerConnectionMonitor() {
    if (!serverConnectionBanner || !serverConnectionCheckUrl()) return;
    renderServerConnectionBanner(false);
    void checkServerConnection();
  }



  const SERVER_STARTUP_LABELS = {
    starting: () => MAWE_I18N.t('ui.starting.editor'),
    reading_project: () => MAWE_I18N.t('ui.reading.project'),
    validating_project: () => MAWE_I18N.t('ui.validating.project'),
    preparing_media: () => MAWE_I18N.t('ui.preparing.media'),
    verifying_media: () => MAWE_I18N.t('editor.startup.verify'),
    loading_waveform_cache: () => MAWE_I18N.t('ui.reading.waveform.cache'),
    generating_waveform: () => MAWE_I18N.t('ui.no.usable.cache.found.generating.waveform'),
    waveform_ready: () => MAWE_I18N.t('ui.waveform.ready'),
    waveform_unavailable: () => MAWE_I18N.t('ui.waveform.cache.unavailable.continuing'),
    loading_spectral_cache: () => MAWE_I18N.t('ui.reading.spectral.cache'),
    loading_reapeaks_waveform: () => MAWE_I18N.t('ui.reading.reaper.waveform.cache'),
    loading_loudness_stats: () => MAWE_I18N.t('ui.reading.loudness.stats'),
    waveform_skipped: () => MAWE_I18N.t('ui.waveform.processing.skipped'),
    finalizing: () => MAWE_I18N.t('ui.finishing.project.loading'),
    ready: () => MAWE_I18N.t('ui.project.loaded'),
    error: () => MAWE_I18N.t('ui.project.loading.failed'),
    preparing: () => MAWE_I18N.t('ui.preparing.project'),
  };



  function serverStartupLabel(stage) {
    const label = Object.hasOwn(SERVER_STARTUP_LABELS, stage) ? SERVER_STARTUP_LABELS[stage] : SERVER_STARTUP_LABELS.preparing;
    return label();
  }



  async function loadServerStartup() {
    const url = MaweBoot.SERVER_CONFIG?.startupStatusUrl;
    const status = MaweBoot.SERVER_CONFIG?.startupStatus;
    if (!url || status === 'ready') return;
    if (status === 'error') {
      const detail = MaweBoot.SERVER_CONFIG.startupError || serverStartupLabel('error');
      MaweHint.flashHint(`${serverStartupLabel('error')}：${detail}`, 'warning');
      return;
    }

    const finishLoading = MaweLoadingProgress.beginEditorLoading(
      serverStartupLabel(MaweBoot.SERVER_CONFIG.startupStage),
      MaweBoot.SERVER_CONFIG.startupProgress,
    );
    const poll = async () => {
      try {
        const response = await MaweHost.server.fetch(url, { cache: 'no-store' });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.ok !== true) {
          throw new Error(MAWE_I18N.feedback(result) || `服务器返回 ${response.status}`);
        }
        if (result.status === 'ready') {
          MaweLoadingProgress.updateEditorLoading(100, serverStartupLabel('ready'));
          finishLoading();
          // 页面中的 DATA、媒体标签和保存能力都由服务端工程一起渲染；
          // 工程准备好后刷新一次即可无竞态地接管完整工程和波形。
          window.MawFeatureStartup?.carryReload();
          window.location.reload();
          return;
        }
        if (result.status === 'error') {
          finishLoading();
          MaweHint.flashHint(
            `${serverStartupLabel('error')}：${MAWE_I18N.feedback(result) || serverStartupLabel('error')}`,
            'warning',
          );
          return;
        }
        MaweLoadingProgress.updateEditorLoading(result.progress, serverStartupLabel(result.stage));
        window.setTimeout(() => { void poll(); }, 500);
      } catch (_error) {
        window.setTimeout(() => { void poll(); }, 1000);
      }
    };
    await poll();
  }

  MaweServerConnection = Object.freeze({
    SERVER_CONNECTION_CHECK_INTERVAL_MS,
    SERVER_CONNECTION_REQUEST_TIMEOUT_MS,
    SERVER_CONNECTION_FAILURE_THRESHOLD,
    serverConnectionBanner,
    get serverConnectionCheckTimer() { return serverConnectionCheckTimer; },
    set serverConnectionCheckTimer(v) { serverConnectionCheckTimer = v; },
    get serverConnectionCheckInFlight() { return serverConnectionCheckInFlight; },
    set serverConnectionCheckInFlight(v) { serverConnectionCheckInFlight = v; },
    get serverConnectionFailureCount() { return serverConnectionFailureCount; },
    set serverConnectionFailureCount(v) { serverConnectionFailureCount = v; },
    serverConnectionCheckUrl,
    renderServerConnectionBanner,
    scheduleServerConnectionCheck,
    checkServerConnection,
    startServerConnectionMonitor,
    SERVER_STARTUP_LABELS,
    serverStartupLabel,
    loadServerStartup
  });
}
