// Preview derivatives never change the project's source, audio-track selection
// or saved waveform. Keep the old player live until the new variant can play.
(() => {
  'use strict';
  const menu = document.getElementById('media-preview-audio-track');
  const control = document.getElementById('media-preview-audio-control');
  const label = document.getElementById('media-preview-audio-label');
  const status = document.getElementById('media-preview-audio-status');
  if (!menu || !control || !label || !status) return;
  const tr = (value) => window.MAWE_I18N?.translateText?.(value) || value;
  let binding = null;

  function boundSource(player) {
    const source = player?.currentSrc || player?.getAttribute('src')
      || player?.querySelector('source')?.getAttribute('src');
    if (!source) return null;
    const url = new URL(source, location.href);
    return url.origin === location.origin && url.pathname === '/media' ? url.href : null;
  }

  function ownsBinding(state) {
    const config = MaweBoot.SERVER_CONFIG;
    return Boolean(state && state === binding
      && state.config === config && state.generation === config.bindingGeneration
      && state.sourceId === config.sourceMediaId && state.epoch === MaweProjectLoad.projectBindingEpoch
      && state.player === MaweCoreState.player);
  }

  const live = (state) => !MaweState.projectLoadPending && ownsBinding(state);
  const headers = (state) => ({ 'X-MAW-Request-Token': state.config.requestToken });
  function previewError(reason) {
    // Only the local preview service's expected short messages reach the UI.
    const detail = typeof reason === 'string' && reason.length < 100 && !/[\/\\\n]/.test(reason) ? reason : '';
    return Object.assign(new Error('Preview audio request failed'), { detail });
  }

  async function json(url, options) {
    const response = await MaweHost.server.fetch(url, { cache: 'no-store', ...options });
    const data = await response.json();
    if (!response.ok || data.ok !== true) throw previewError(data.error);
    return data;
  }

  async function listTracks(state) {
    const url = new URL(state.config.previewAudioUrl, location.href);
    url.searchParams.set('bindingGeneration', state.generation);
    url.searchParams.set('sourceMediaId', state.sourceId);
    try {
      const { tracks, defaultTrack } = await json(url, { headers: headers(state), signal: state.list.signal });
      if (!ownsBinding(state) || !Array.isArray(tracks) || tracks.length < 2) return;
      const options = tracks.map(({ index, title, language }) => {
        const name = `${tr('音轨')} ${index + 1}`;
        const description = [title, language && language !== 'und' ? language : ''].filter(Boolean).join(' · ');
        const option = new Option(description ? `${name} · ${description}` : name, String(index));
        option.title = option.text;
        return option;
      });
      state.active = options.some((option) => option.value === String(defaultTrack))
        ? String(defaultTrack) : options[0].value;
      const projectTrack = MaweBoot.DATA.media_metadata?.selected_audio_track
        ?? MaweBoot.DATA.waveform?.audio_track ?? Number(state.active);
      const hasDifferentProjectTrack = projectTrack !== Number(state.active);
      if (hasDifferentProjectTrack) {
        options.unshift(new Option(tr('原始试听'), ''));
        state.active = '';
      }
      state.originalChoice = state.active;
      menu.replaceChildren(...options);
      menu.value = state.active;
      label.textContent = hasDifferentProjectTrack ? tr('原始试听') : `${tr('音轨')} ${Number(state.active) + 1}`;
      control.hidden = false;
    } catch (_) {
      // The original playback path must work even if probing isn't available.
    }
  }

  function sync() {
    if (MaweState.projectLoadPending || live(binding)) return;
    const config = MaweBoot.SERVER_CONFIG;
    const player = MaweCoreState.player;
    const originalSource = boundSource(player);
    const available = config?.previewAudioUrl && config.requestToken && config.sourceMediaId
      && Number.isSafeInteger(config.bindingGeneration) && originalSource
      && MaweBoot.DATA.media_metadata?.audio_tracks?.length > 1;
    if (!binding && !available) return;
    binding?.list.abort();
    binding?.request?.abort();
    binding = null;
    control.hidden = true;
    menu.removeAttribute('aria-busy');
    menu.title = tr('预览音轨');
    status.textContent = '';
    if (!available) return;
    binding = { config, player, generation: config.bindingGeneration, sourceId: config.sourceMediaId,
      epoch: MaweProjectLoad.projectBindingEpoch, list: new AbortController(), request: null,
      originalSource, originalDurationMs: 0, overridden: false };
    void listTracks(binding);
  }

  function delay(signal) {
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const timer = setTimeout(finish, 350);
      if (signal.aborted) finish();
      else signal.addEventListener('abort', finish, { once: true });
    });
  }

  function loadPlayer(player, signal) {
    return new Promise((resolve, reject) => {
      const finish = (error) => {
        clearTimeout(timer);
        player.removeEventListener('loadeddata', ready);
        player.removeEventListener('error', failed);
        signal.removeEventListener('abort', failed);
        if (error) reject(error);
        else resolve();
      };
      const ready = () => Number.isFinite(player.duration) && player.duration > 0 ? finish() : failed();
      const failed = () => finish(new Error('Could not load preview audio'));
      const timer = setTimeout(failed, 12000);
      player.addEventListener('loadeddata', ready);
      player.addEventListener('error', failed);
      signal.addEventListener('abort', failed, { once: true });
      if (signal.aborted) failed();
      else player.load();
    });
  }

  function showWaveform(track, waveform, restoringOriginal) {
    const editor = MaweCoreState.waveformEditor;
    if (!editor) return;
    const data = MaweBoot.DATA;
    // Restore the project payloads, including any deferred waveform which
    // arrived while the alternate audio was being previewed.
    const usable = (payload) => payload && (restoringOriginal || (payload.audio_track ?? 0) === track);
    const stored = usable(data.waveform) ? data.waveform : null;
    const peaks = usable(data.waveform_reapeaks) ? data.waveform_reapeaks : null;
    editor.setPayload(waveform || stored, { render: false, preservePosition: true });
    editor.setReapeaksWaveform(peaks, { render: false });
    editor.setSpectralPayload(restoringOriginal || peaks ? data.spectral : null, { render: false });
    editor.setLoudnessStats(restoringOriginal || peaks ? data.loudness : null, { render: false });
    editor.redrawWaveformCanvases();
  }

  async function select() {
    const state = binding;
    if (!live(state)) return;
    state.request?.abort();
    const choice = menu.value;
    if (choice === state.active) {
      state.request = null;
      menu.removeAttribute('aria-busy');
      menu.title = tr('预览音轨');
      status.textContent = '';
      return;
    }
    const request = state.request = new AbortController();
    const { signal } = request;
    const current = () => !signal.aborted && live(state) && state.request === request;
    const restoringOriginal = choice === state.originalChoice;
    const track = restoringOriginal ? null : Number(choice);
    const options = { headers: headers(state), signal };
    const timeout = setTimeout(() => {
      if (!current()) return;
      request.abort();
      state.request = null;
      menu.value = state.active;
      menu.removeAttribute('aria-busy');
      menu.title = tr('预览音轨');
      status.textContent = '';
      MaweHint.flashHint(tr('无法切换预览音轨，已保留当前音轨'), 'warning');
    }, 21 * 60 * 1000);
    let candidate;
    let committed = false;
    menu.setAttribute('aria-busy', 'true');
    menu.title = status.textContent = tr('正在准备预览音轨…');
    try {
      // The original /media binding is always available independently of the
      // preview cache, even when it is too full to generate another variant.
      let source = state.originalSource;
      let waveformUrl;
      if (!restoringOriginal) {
        const endpoint = state.config.previewAudioUrl;
        let result = await json(endpoint, { ...options, method: 'POST',
          headers: { ...options.headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ bindingGeneration: state.generation, sourceMediaId: state.sourceId, audioTrack: track }) });
        let lastPercent = -1;
        while (current() && result.status === 'pending') {
          const percent = Number.isFinite(result.progress) ? Math.max(0, Math.min(99, Math.floor(result.progress * 100))) : 0;
          if (Math.floor(percent / 10) > Math.floor(lastPercent / 10)) {
            menu.title = status.textContent = `${tr('正在准备预览音轨…')} ${percent}%`;
            lastPercent = percent;
          }
          await delay(signal);
          if (!current()) return;
          result = await json(`${endpoint}/${encodeURIComponent(result.jobId)}`, options);
        }
        if (!current()) return;
        if (result.status !== 'ready' || !result.mediaUrl || !result.waveformUrl) throw previewError(result.error);
        source = result.mediaUrl;
        waveformUrl = result.waveformUrl;
      }
      const mediaUrl = new URL(source, location.href);
      if (mediaUrl.origin !== location.origin || mediaUrl.pathname !== '/media') throw new Error('Invalid preview URL');
      if (restoringOriginal) {
        mediaUrl.search = '';
        mediaUrl.searchParams.set('bindingGeneration', state.generation);
        mediaUrl.searchParams.set('sourceMediaId', state.sourceId);
      }
      const oldPlayer = state.player;
      candidate = document.createElement(oldPlayer.tagName.toLowerCase());
      candidate.id = oldPlayer.id;
      candidate.style.cssText = oldPlayer.style.cssText;
      candidate.preload = 'auto';
      candidate.playsInline = true;
      candidate.src = mediaUrl.href;
      const [peaks] = await Promise.all([waveformUrl ? json(waveformUrl, options) : null, loadPlayer(candidate, signal)]);
      if (!current() || !oldPlayer.parentNode) return;
      const waveform = peaks?.waveform;
      if (waveform && (waveform.audio_track ?? 0) !== track) throw new Error('Preview waveform track mismatch');

      const shouldPlay = (!oldPlayer.paused && !oldPlayer.ended) || window.MaweGapPlayback?.pendingPlayback;
      const wasReverse = MaweJklPlayback.jklReversePlaying;
      const timelineMs = MaweMediaPlayback.timelineTimeMs();
      if (!state.overridden) state.originalDurationMs = MaweCoreState.waveformEditor?.sourceDurationMs
        || Math.round(oldPlayer.duration * 1000) || 0;
      candidate.volume = oldPlayer.volume;
      candidate.muted = oldPlayer.muted;
      candidate.playbackRate = oldPlayer.playbackRate;
      candidate.currentTime = Math.min(oldPlayer.currentTime, candidate.duration);
      MaweJklPlayback.stopJklReversePlayback({ render: false });
      oldPlayer.pause();
      oldPlayer.parentNode.replaceChild(candidate, oldPlayer);
      MaweCoreState.player = state.player = candidate;
      state.active = choice;
      label.textContent = choice === '' ? tr('原始试听') : `${tr('音轨')} ${Number(choice) + 1}`;
      state.overridden = !restoringOriginal;
      committed = true;
      showWaveform(track, waveform, restoringOriginal);
      MaweCoreState.waveformEditor?.attachPlayer(candidate);
      MaweMediaPlayback.bindPlayerEvents(candidate);
      MaweMediaPlayback.setTimelineCursor(timelineMs > candidate.duration * 1000 ? timelineMs : null);
      MaweMediaPlayback.syncPlayerPlaceholder();
      MawePlaybackLoop.updateWithoutCueListAutoScroll();
      MaweGapRemoveUi.updateGapRemoveUi();
      if (shouldPlay || wasReverse) MaweMediaPlayback.togglePlayback();
    } catch (error) {
      if (current()) {
        const fallback = tr('无法切换预览音轨，已保留当前音轨');
        MaweHint.flashHint(error.detail ? `${fallback} · ${tr(error.detail)}` : fallback, 'warning');
      }
    } finally {
      clearTimeout(timeout);
      if (!committed && candidate) {
        candidate.removeAttribute('src');
        candidate.load();
      }
      if (ownsBinding(state) && state.request === request) {
        state.request = null;
        menu.value = state.active;
        menu.removeAttribute('aria-busy');
        menu.title = tr('预览音轨');
        status.textContent = '';
      }
    }
  }

  menu.addEventListener('change', () => void select());
  window.MawePreviewAudio = Object.freeze({
    sync,
    get active() { return ownsBinding(binding) && binding.overridden; },
    get originalDurationMs() { return this.active ? binding.originalDurationMs : 0; },
  });
})();
