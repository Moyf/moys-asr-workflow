import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweProjectLoad } from '../io/editor-project-load.js';
import { MaweServerSave } from '../io/editor-server-save.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweState } from '../state/editor-state.js';
import { MaweFloatingPanel } from '../ui/editor-floating-panel.js';
import { MaweGapPlayback } from './editor-gap-playback.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
export let MaweAudioProcessing;
export function initEditorAudioProcessing() {
  // Project gain is separate from the player's listening volume. Loudness results
  // belong to a live server/media binding and are deliberately never persisted.
  const global = typeof window !== 'undefined' ? window : globalThis;
  const MIN_GAIN = -60, MAX_GAIN = 24, PEAK_CEILING = -1;
  const NORMAL_MIN_GAIN = -6, NORMAL_MAX_GAIN = 12, TARGET_PRESETS = [-14, -16, -23];
  const boundPlayers = new WeakSet();
  let context = null, activeRoute = null, activePlayer = null;
  let measurement = null, measurementSnapshot = null, measurementState = 'idle', measurementError = '';
  let controller = null, revision = 0, previewError = '', initialized = false, pendingGainUndo = null;
  let expandedGain = false, customTarget = false;
  let gapPlaybackMuted = false;
  const el = id => document.getElementById(id);
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const clamp = value => Math.min(MAX_GAIN, Math.max(MIN_GAIN, value));

  function normalize(value) {
    return { gain_db: finite(value?.gain_db) ? clamp(value.gain_db) : 0,
      target_lufs: finite(value?.target_lufs) && value.target_lufs >= -70 && value.target_lufs <= 0 ? value.target_lufs : -14,
      peak_ceiling_dbtp: PEAK_CEILING };
  }
  function settings() { return normalize(MaweBoot.DATA.audio_processing); }
  function sourceOf(player) { return player?.currentSrc || player?.querySelector?.('source')?.src || player?.src || ''; }
  function serverSource() {
    const config = MaweBoot.SERVER_CONFIG;
    if (MaweState.projectLoadPending || !config?.requestToken || !Number.isSafeInteger(config.bindingGeneration)
        || config.bindingGeneration < 1 || !config.sourceMediaId) return false;
    try {
      const url = new URL(sourceOf(MaweCoreState.player), global.location.href);
      return url.origin === global.location.origin && url.pathname === '/media';
    } catch (_) { return false; }
  }
  function snapshot() {
    const config = MaweBoot.SERVER_CONFIG;
    return { config, player: MaweCoreState.player, source: sourceOf(MaweCoreState.player),
      epoch: MaweProjectLoad?.projectBindingEpoch, generation: MaweState.projectLoadGeneration,
      bindingGeneration: config?.bindingGeneration, sourceMediaId: config?.sourceMediaId,
      requestToken: config?.requestToken, revision };
  }
  function isCurrent(s) {
    const now = snapshot();
    return !MaweState.projectLoadPending && Object.keys(s).every(key => now[key] === s[key]);
  }
  function invalidateMeasurement() {
    revision++;
    controller?.abort();
    controller = null;
    measurement = null;
    measurementSnapshot = null;
    measurementState = 'idle';
    measurementError = '';
    render();
  }
  function loadProject(value) {
    pendingGainUndo = null;
    invalidateMeasurement();
    MaweBoot.DATA.audio_processing = normalize(value);
    expandedGain = false;
    customTarget = !TARGET_PRESETS.includes(settings().target_lufs);
    MaweState.changes.audioProcessingDirty = false;
    previewError = '';
    setGapPlaybackMuted(false);
    if (activeRoute) activeRoute.gain.gain.value = 10 ** (settings().gain_db / 20);
    render();
  }

  function needsPreview(player) {
    return settings().gain_db !== 0 || activeRoute || MaweGapPlayback?.needsAudioGate(player);
  }
  async function applyPreview({ gesture = false } = {}) {
    if (!activePlayer || activePlayer !== MaweCoreState.player || MaweState.projectLoadPending
        || !needsPreview(activePlayer)) return;
    let audioContext = context;
    try {
      const source = new URL(sourceOf(activePlayer), global.location.href);
      if (source.protocol !== 'blob:' && !(source.origin === global.location.origin && source.pathname === '/media')) {
        throw new Error(MAWE_I18N.t('ui.gain.preview.is.unavailable.for.this.media.source.open'));
      }
      const AudioContextClass = global.AudioContext || global.webkitAudioContext;
      if (!AudioContextClass) throw new Error(MAWE_I18N.t('ui.this.browser.does.not.support.gain.preview'));
      if (!audioContext) context = audioContext = new AudioContextClass();
      // A suspended graph would take over the media element and silence it.
      // Resume before creating a source; never capture a new element on load.
      if (audioContext.state !== 'running' && gesture) await audioContext.resume();
      // A media replacement can close this context while resume is pending.
      const player = activePlayer;
      if (audioContext !== context || player !== MaweCoreState.player || MaweState.projectLoadPending
          || !needsPreview(player)) return;
      if (audioContext.state !== 'running') throw new Error(MAWE_I18N.t('ui.click.play.or.the.gain.slider.to.enable.gain'));
      if (!activeRoute) {
        const gate = audioContext.createGain();
        gate.gain.value = gapPlaybackMuted ? 0 : 1;
        const gain = audioContext.createGain();
        gain.gain.value = 10 ** (settings().gain_db / 20);
        gain.connect(gate);
        gate.connect(audioContext.destination);
        let source;
        try { source = audioContext.createMediaElementSource(player); }
        catch (error) { gain.disconnect(); gate.disconnect(); throw error; }
        source.connect(gain);
        activeRoute = { source, gain, gate };
      }
      activeRoute.gain.gain.value = 10 ** (settings().gain_db / 20);
      previewError = '';
      MaweGapPlayback?.refresh(player);
    } catch (error) {
      if (audioContext !== context) return;
      previewError = `${MAWE_I18N.t('ui.gain.preview.is.not.active')}：${error?.message || error}`;
    }
    render();
  }
  function setGapPlaybackMuted(muted) {
    gapPlaybackMuted = muted === true;
    const parameter = activeRoute?.gate.gain;
    if (!parameter) return;
    parameter.cancelScheduledValues?.(context.currentTime);
    if (parameter.setValueAtTime) parameter.setValueAtTime(gapPlaybackMuted ? 0 : 1, context.currentTime);
    else parameter.value = gapPlaybackMuted ? 0 : 1;
  }
  function scheduleGapPlaybackMute(delaySeconds) {
    if (!activeRoute || activePlayer !== MaweCoreState.player || context?.state !== 'running') return false;
    const parameter = activeRoute.gate.gain;
    parameter.cancelScheduledValues(context.currentTime);
    parameter.setValueAtTime(1, context.currentTime);
    parameter.setValueAtTime(0, context.currentTime + Math.max(0, delaySeconds));
    return true;
  }
  function waitForGapPlaybackSilence() {
    const audioContext = context;
    if (!activeRoute || audioContext?.state !== 'running') return null;
    // Drain the old MediaElementSource queue while the element is paused and
    // the gate is closed. Waiting after resuming would trim retained speech.
    const until = audioContext.currentTime + Math.max(.02, Number(audioContext.baseLatency) || 0) + 256 / (Number(audioContext.sampleRate) || 48000);
    return /** @type {Promise<void>} */ (new Promise(resolve => {
      const check = () => {
        if (audioContext !== context || audioContext.state !== 'running' || audioContext.currentTime >= until) { resolve(); return; }
        global.setTimeout(check, Math.max(1, (until - audioContext.currentTime) * 1000));
      };
      check();
    }));
  }
  function bindPlayer(player) {
    if (activePlayer !== player) {
      const previousContext = context;
      context = null;
      activeRoute?.source.disconnect();
      activeRoute = null;
      activePlayer = player;
      // Disconnecting alone can leave the media element alive in Web Audio.
      // Close the old context without delaying preview for the new player.
      if (previousContext) void previousContext.close().catch(() => {});
      previewError = '';
      invalidateMeasurement();
    }
    if (!player || boundPlayers.has(player)) return;
    boundPlayers.add(player);
    player.addEventListener('play', () => {
      if (player === MaweCoreState.player) void applyPreview({ gesture: true });
    });
    player.addEventListener('loadstart', () => {
      if (player === MaweCoreState.player) invalidateMeasurement();
    });
    player.addEventListener('volumechange', () => {
      if (player === MaweCoreState.player) render();
    });
  }
  function commitGainGesture() {
    if (pendingGainUndo && JSON.stringify(pendingGainUndo) !== JSON.stringify(settings())) {
      MaweHistory?.commitRecord({ kind: 'audio_processing', label: MAWE_I18N.t('ui.project.volume'), audioProcessing: pendingGainUndo });
    }
    pendingGainUndo = null;
  }
  function change(next, { gesture = false, recordHistory = true } = {}) {
    const previous = settings(), value = normalize({ ...previous, ...next });
    if (JSON.stringify(previous) !== JSON.stringify(value)) {
      if (recordHistory) {
        commitGainGesture();
        MaweHistory?.commitRecord({ kind: 'audio_processing', label: MAWE_I18N.t('ui.project.volume'), audioProcessing: previous });
      }
      MaweBoot.DATA.audio_processing = value;
      MaweState.changes.audioProcessingDirty = true;
      MaweServerSave?.configureServerSaveControls();
      MaweServerSave?.scheduleAutoSave();
    }
    if (activeRoute && activePlayer === MaweCoreState.player) activeRoute.gain.gain.value = 10 ** (value.gain_db / 20);
    void applyPreview({ gesture });
    render();
  }
  function normalizationGain(result, target = settings().target_lufs) {
    if (result?.status !== 'measured' || !finite(result.integratedLufs) || !finite(result.truePeakDbtp)) return null;
    // Round down: a displayed decimal must not accidentally exceed the ceiling.
    return Math.floor(clamp(Math.min(target - result.integratedLufs, PEAK_CEILING - result.truePeakDbtp)) * 10) / 10;
  }
  function normalizeToTarget() {
    const gain = normalizationGain(measurement);
    if (gain !== null) change({ gain_db: gain }, { gesture: true });
  }
  function delay(signal) {
    return /** @type {Promise<void>} */ (new Promise((resolve, reject) => {
      const abort = () => { global.clearTimeout(timer); reject(new DOMException('Cancelled', 'AbortError')); };
      const timer = global.setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 500);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    }));
  }
  async function measure({ force = false } = {}) {
    if (!serverSource() || controller) { render(); return; }
    const request = new AbortController();
    controller = request;
    const captured = snapshot();
    measurement = null;
    measurementSnapshot = captured;
    measurementError = '';
    measurementState = 'measuring';
    render();
    try {
      let first = true;
      while (isCurrent(captured) && !request.signal.aborted) {
        const response = await MaweHost.server.fetch(captured.config.loudnessUrl || '/api/audio/loudness', {
          method: 'POST', signal: request.signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestToken: captured.requestToken, bindingGeneration: captured.bindingGeneration,
            sourceMediaId: captured.sourceMediaId, ...(force && first ? { force: true } : {}) }),
        });
        first = false;
        const result = await response.json();
        if (!isCurrent(captured) || request.signal.aborted) return;
        if (!response.ok || !result.ok) throw new Error(MAWE_I18N.feedback(result) || MAWE_I18N.t('ui.loudness.measurement.failed'));
        if (result.bindingGeneration !== captured.bindingGeneration || result.sourceMediaId !== captured.sourceMediaId) {
          throw new Error(MAWE_I18N.t('ui.the.media.binding.changed.please.measure.again'));
        }
        if (result.status === 'measuring') { await delay(request.signal); continue; }
        if (!['measured', 'silence', 'no_audio', 'error'].includes(result.status)) throw new Error(MAWE_I18N.t('ui.loudness.measurement.returned.an.invalid.result'));
        if (result.status === 'measured' && (!finite(result.integratedLufs) || !finite(result.truePeakDbtp))) {
          throw new Error(MAWE_I18N.t('ui.loudness.measurement.returned.an.invalid.result'));
        }
        measurement = result;
        measurementSnapshot = captured;
        measurementState = result.status;
        measurementError = result.status === 'error' ? MAWE_I18N.t('ui.loudness.measurement.failed.please.try.again') : '';
        return;
      }
    } catch (error) {
      if (!isCurrent(captured) || request.signal.aborted) return;
      measurementState = 'error';
      // Native FFmpeg errors may include local paths. Keep them off the page.
      measurementError = MAWE_I18N.t('ui.loudness.measurement.failed.please.try.again');
    } finally {
      if (controller === request) {
        controller = null;
        if (!isCurrent(captured)) invalidateMeasurement();
      }
      if (isCurrent(captured)) render();
    }
  }

  function render() {
    if (!initialized) return;
    if (measurementSnapshot && !isCurrent(measurementSnapshot)) { invalidateMeasurement(); return; }
    const current = settings(), measured = measurementState === 'measured';
    const outsideNormalRange = current.gain_db < NORMAL_MIN_GAIN || current.gain_db > NORMAL_MAX_GAIN;
    if (outsideNormalRange) expandedGain = true;
    /** @type {HTMLInputElement} */ (el('audio-gain')).min = String(expandedGain ? MIN_GAIN : NORMAL_MIN_GAIN);
    /** @type {HTMLInputElement} */ (el('audio-gain')).max = String(expandedGain ? MAX_GAIN : NORMAL_MAX_GAIN);
    /** @type {HTMLInputElement} */ (el('audio-gain')).value = String(current.gain_db);
    el('audio-gain-value').textContent = `${current.gain_db > 0 ? '+' : ''}${current.gain_db.toFixed(1)} dB`;
    /** @type {HTMLInputElement} */ (el('audio-gain-expanded')).checked = expandedGain;
    /** @type {HTMLInputElement} */ (el('audio-gain-expanded')).disabled = outsideNormalRange;
    el('audio-gain-range-note').hidden = !outsideNormalRange;
    const useCustomTarget = customTarget || !TARGET_PRESETS.includes(current.target_lufs);
    /** @type {HTMLSelectElement} */ (el('audio-target')).value = useCustomTarget ? 'custom' : String(current.target_lufs);
    el('audio-target-custom-control').hidden = !useCustomTarget;
    if (document.activeElement !== el('audio-target-custom')) /** @type {HTMLInputElement} */ (el('audio-target-custom')).value = String(current.target_lufs);
    const volume = MaweCoreState.player?.volume;
    el('audio-listening-volume-value').textContent = `${Math.round((finite(volume) ? volume : 1) * 100)}%`;
    let status = serverSource() ? MAWE_I18N.t('ui.not.measured') : MAWE_I18N.t('ui.open.a.media.bound.project.through.the.launcher.to');
    if (measurementState === 'measuring') status = MAWE_I18N.t('ui.measuring.the.whole.source');
    if (measurementState === 'silence') status = MAWE_I18N.t('ui.silent.source.integrated.loudness.is.unavailable');
    if (measurementState === 'no_audio') status = MAWE_I18N.t('ui.the.source.has.no.audio.track');
    if (measurementState === 'error') status = measurementError;
    el('audio-measurement-status').textContent = measured ? MAWE_I18N.t('ui.measurement.complete') : status;
    el('audio-measurement-status').classList.toggle('measuring', measurementState === 'measuring');
    el('audio-original-lufs').textContent = measured ? `${measurement.integratedLufs.toFixed(1)} LUFS` : '—';
    el('audio-adjusted-lufs').textContent = measured ? `${(measurement.integratedLufs + current.gain_db).toFixed(1)} LUFS` : '—';
    el('audio-target-difference').textContent = measured ? `${(measurement.integratedLufs + current.gain_db - current.target_lufs).toFixed(1)} LU` : '—';
    el('audio-true-peak').textContent = measured ? `${(measurement.truePeakDbtp + current.gain_db).toFixed(1)} dBTP` : '—';
    /** @type {HTMLButtonElement} */ (el('audio-normalize')).disabled = !measured;
    /** @type {HTMLButtonElement} */ (el('audio-measure')).disabled = !serverSource() || measurementState === 'measuring';
    let warning = '';
    if (measured && measurement.truePeakDbtp + current.gain_db > PEAK_CEILING + 0.01) {
      warning = MAWE_I18N.t('ui.estimated.peak.exceeds.1.dbtp.and.may.clip.reduce');
    }
    const previewStatus = previewError || (current.gain_db !== 0 && !activeRoute
      ? MAWE_I18N.t('ui.play.the.media.or.use.the.gain.slider.to') : '');
    el('audio-gain-warning').textContent = [warning, previewStatus].filter(Boolean).join(' ');
    el('audio-gain-warning').hidden = !warning && !previewStatus;
    el('audio-processing-toggle').title = `${MAWE_I18N.t('ui.project.volume')} · ${current.gain_db.toFixed(1)} dB`;
  }
  function init() {
    if (initialized || !el('audio-processing-panel')) return;
    initialized = true;
    MaweBoot.DATA.audio_processing = settings();
    customTarget = !TARGET_PRESETS.includes(settings().target_lufs);
    el('audio-gain').addEventListener('input', event => {
      if (!pendingGainUndo) pendingGainUndo = settings();
      change({ gain_db: Number(/** @type {HTMLInputElement} */ (event.target).value) }, { gesture: true, recordHistory: false });
    });
    el('audio-gain').addEventListener('change', commitGainGesture);
    el('audio-gain').addEventListener('blur', commitGainGesture);
    el('audio-gain-down').addEventListener('click', () => change({ gain_db: Math.max(expandedGain ? MIN_GAIN : NORMAL_MIN_GAIN, settings().gain_db - 1) }, { gesture: true }));
    el('audio-gain-up').addEventListener('click', () => change({ gain_db: Math.min(expandedGain ? MAX_GAIN : NORMAL_MAX_GAIN, settings().gain_db + 1) }, { gesture: true }));
    el('audio-gain-expanded').addEventListener('change', event => { expandedGain = /** @type {HTMLInputElement} */ (event.target).checked; render(); });
    el('audio-gain').addEventListener('pointerdown', () => { void applyPreview({ gesture: true }); });
    el('audio-target').addEventListener('change', event => {
      customTarget = /** @type {HTMLSelectElement} */ (event.target).value === 'custom';
      if (customTarget) {
        render();
        el('audio-target-custom').focus();
        /** @type {HTMLInputElement} */ (el('audio-target-custom')).select();
      } else change({ target_lufs: Number(/** @type {HTMLInputElement} */ (event.target).value) });
    });
    el('audio-target-custom').addEventListener('change', event => {
      const value = /** @type {HTMLInputElement} */ (event.target).valueAsNumber;
      if (finite(value) && value >= -70 && value <= 0) change({ target_lufs: value });
      /** @type {HTMLInputElement} */ (event.target).value = String(settings().target_lufs);
    });
    el('audio-normalize').addEventListener('click', normalizeToTarget);
    el('audio-gain-reset').addEventListener('click', () => change({ gain_db: 0 }, { gesture: true }));
    el('audio-measure').addEventListener('click', () => { void measure({ force: true }); });
    const floatingPanel = MaweFloatingPanel.createFloatingPanel({
      panel: el('audio-processing-panel'), dragHandle: el('audio-processing-drag-handle'),
      manageButton: el('audio-processing-toggle'), anchorButton: el('audio-processing-toggle'),
      positionKey: 'mawe.audioProcessingPanelPosition',
      onOpen: () => { render(); if (measurementState === 'idle') void measure(); },
      onClose: commitGainGesture,
    });
    el('audio-processing-close').addEventListener('click', floatingPanel.close);
    MaweState.observeProjectLoad(invalidateMeasurement);
    document.addEventListener('mawe:languagechange', render);
    bindPlayer(MaweCoreState.player);
    render();
  }
  MaweAudioProcessing = Object.freeze({ normalize, settings, loadProject, bindPlayer, change,
    normalizationGain, normalizeToTarget, measure, invalidateMeasurement, applyPreview, render, init,
    setGapPlaybackMuted, scheduleGapPlaybackMute, waitForGapPlaybackSilence,
    get measurement() { return measurement; }, get measurementState() { return measurementState; } });
}
