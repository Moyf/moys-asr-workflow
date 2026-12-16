import { observeAssSubtitlePreviewPlayer, scheduleAssSubtitlePreviewRefresh } from './editor-ass-preview-refresh.js';
import { observeSafeAreaGuidesPlayer } from './editor-safe-area-guides.js';
import { beginEditorSpan, endEditorSpan } from '../ui/editor-performance-diagnostics.js';
import { getOverlayTrack, overlayTrackVisible } from '../cues/overlay-track.js';

export function initMediaPlaybackModule() {
// 媒体播放：播放器事件、占位符、速率与 seek 控制。
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweMediaPlayback 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
(function initMaweMediaPlayback(global) {
  'use strict';

  let scrub = null;

  function applyMediaSeekInput(seconds) {
    const timing = beginEditorSpan();
    writePreviewSeek(seconds);
    MawePlaybackLoop.updateWithoutCueListAutoScroll();
    MaweCoreState.waveformEditor?.updatePlayback();
    syncMediaControls();
    if (timing !== undefined) endEditorSpan('seek-update', timing);
  }

  function followMediaSeek() {
    MaweCueListAnchor.resumeCueListFollowing();
    // A visible cue may not have needed scrolling; avoid following it again on the next playback frame.
    MaweCueListAnchor.cueListScroll.playbackKey = MaweCueListAnchor.playbackCueListKey();
  }

  function cancelMediaScrub() {
    if (!scrub) return;
    cancelAnimationFrame(scrub.frame);
    // Keep ownership until release so leftover native input cannot seek a new project.
    scrub.player = null;
    if (scrub.released) scrub = null;
  }

  function finishMediaScrub() {
    const gesture = scrub;
    if (!gesture) return;
    cancelAnimationFrame(gesture.frame);
    if (gesture.player === MaweCoreState.player && gesture.target !== null && previewDuration()) {
      // Commit the thumb's target even if playback moved after the last preview.
      if (gesture.applied !== gesture.target || previewTime() !== gesture.target) {
        applyMediaSeekInput(gesture.target);
      }
      followMediaSeek();
    }
    scrub = null;
    syncMediaControls();
  }

  function bindMediaSeek() {
    const slider = MaweDom.mediaSeek;
    if (!slider) return;
    MaweState.observeProjectLoad(() => {
      cancelMediaScrub();
      pauseSubtitlePreview();
    });
    window.addEventListener('pagehide', pauseSubtitlePreview);
    slider.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || !previewDuration()) return;
      cancelMediaScrub();
      scrub = { pointerId: event.pointerId, player: MaweCoreState.player, target: null, applied: null, frame: 0, released: false };
    });
    slider.addEventListener('input', () => {
      if (!previewDuration()) return;
      const target = Number(slider.value) || 0;
      if (!scrub) {
        applyMediaSeekInput(target);
        followMediaSeek();
        return;
      }
      if (scrub.player !== MaweCoreState.player) return;
      if (scrub.target === null) MaweCueListAnchor.invalidateCueListVisualAnchorRestore();
      scrub.target = target;
      if (scrub.frame) return;
      const gesture = scrub;
      gesture.frame = requestAnimationFrame(() => {
        gesture.frame = 0;
        if (scrub !== gesture || gesture.player !== MaweCoreState.player || !previewDuration()) return;
        applyMediaSeekInput(gesture.target);
        gesture.applied = gesture.target;
      });
    });
    // Native range change normally commits on release; pointerup also handles
    // a drag back to the original value or a release outside the slider.
    slider.addEventListener('change', () => {
      if (scrub?.released) finishMediaScrub();
    });
    window.addEventListener('pointerup', event => {
      if (scrub?.pointerId !== event.pointerId) return;
      scrub.released = true;
      cancelAnimationFrame(scrub.frame);
      scrub.frame = requestAnimationFrame(finishMediaScrub);
    }, true);
    window.addEventListener('pointercancel', event => {
      if (scrub?.pointerId !== event.pointerId) return;
      cancelMediaScrub();
      scrub = null;
      syncMediaControls();
    }, true);
    window.addEventListener('blur', () => {
      if (!scrub) return;
      cancelMediaScrub();
      scrub = null;
      syncMediaControls();
    });
  }

  // The editor can seek without a playable source, or past the end of a
  // shorter source. The media element always keeps its own real playback time.
  let timelineCursorMs = null;
  let subtitleFrameTime = null;

  function timelineTimeMs() {
    if (timelineCursorMs !== null) {
      return Math.min(timelineCursorMs, MaweCoreState.waveformEditor?.durationMs ?? 0);
    }
    return (MaweCoreState.player?.currentTime || 0) * 1000;
  }

  function setTimelineCursor(timeMs) {
    timelineCursorMs = timeMs;
    if (subtitleFrameTime !== null) subtitleFrameTime = performance.now();
  }

  function isSubtitleOnly() {
    return !hasLoadedMedia() && !String(MaweBoot.DATA.media || '').trim()
      && (MaweBoot.DATA.segments.length > 0
        || (overlayTrackVisible() && Boolean(getOverlayTrack()?.segments.length))
        || (MaweMultiSubtitleCore.multiSubtitleVisible()
          && Boolean(MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments.length)));
  }

  function subtitleDurationMs() {
    return isSubtitleOnly() ? MaweCoreState.waveformEditor?.durationMs || 0 : 0;
  }

  function previewDuration() {
    if (!hasLoadedMedia()) return subtitleDurationMs() / 1000;
    const duration = MaweCoreState.player.duration;
    return Number.isFinite(duration) && duration > 0 ? duration : 0;
  }

  function previewTime() {
    return isSubtitleOnly() ? timelineTimeMs() / 1000 : Math.max(0, MaweCoreState.player.currentTime || 0);
  }

  function syncPlayerPlaceholder() {
    if (!MaweDom.playerEmpty) return;
    const hasMedia = hasLoadedMedia();
    MaweDom.playerEmpty.classList.toggle('hidden', hasMedia || isSubtitleOnly());
    MaweDom.playerWrap?.classList.toggle('empty-state', !hasMedia);
    MaweCoreState.waveformEditor?.setMediaAvailable(hasMedia);
    if (!hasMedia) {
      if (!subtitleDurationMs()) pauseSubtitlePreview();
      syncMediaControls();
    }
  }

  function pauseSubtitlePreview() {
    if (subtitleFrameTime === null) return;
    stopPlaybackRefresh();
    if (MaweCueListAnchor.cueListScroll.owner === 'follow') MaweCueListAnchor.invalidateCueListVisualAnchorRestore();
    syncMediaControls();
  }

  function togglePlayback() {
    if (!hasLoadedMedia()) {
      const durationMs = subtitleDurationMs();
      if (!durationMs) {
        MaweHint.flashHint('请先导入媒体，然后才能预览', 'invalid');
        return;
      }
      if (subtitleFrameTime !== null) {
        pauseSubtitlePreview();
        return;
      }
      const currentMs = timelineTimeMs();
      setTimelineCursor(currentMs >= durationMs ? 0 : currentMs);
      MaweCueListAnchor.cueListScroll.playbackKey = null;
      startPlaybackRefresh(MaweCoreState.player, { subtitleOnly: true });
      MawePlaybackLoop.updatePlaybackFrame(timelineTimeMs());
      syncMediaControls();
      return;
    }
    if (window.MaweGapPlayback?.cancelPendingPlayback()) {
      syncMediaControls();
      return;
    }
    if (MaweJklPlayback.jklReversePlaying) {
      MaweJklPlayback.stopJklReversePlayback();
      return;
    }
    if (MaweJklPlayback.isJklDirectionMode() && MaweJklPlayback.jklPlaybackRate < 0) {
      MaweJklPlayback.startJklReversePlayback();
      return;
    }
    if (MaweCoreState.player.paused) {
      window.MaweGapPlayback?.beforePlay(MaweCoreState.player);
      void window.MaweAudioProcessing?.applyPreview({ gesture: true });
      if (MaweJklPlayback.isJklDirectionMode()) MaweCoreState.player.playbackRate = Math.max(0.0625, Math.abs(MaweJklPlayback.jklPlaybackRate));
      const promise = MaweCoreState.player.play();
      if (promise && promise.catch) promise.catch(() => {});
    } else {
      MaweCoreState.player.pause();
    }
    syncMediaControls();
  }



  function hasLoadedMedia() {
    return Boolean(
      MaweCoreState.player?.currentSrc
      || MaweCoreState.player?.getAttribute('src')
      || MaweCoreState.player?.querySelector('source')?.getAttribute('src'),
    );
  }



  function formatMediaTime(seconds) {
    if (MaweTimeline.timelineIsFrameMode()) {
      return MaweTimeline.formatTimelineTimecode(
        (Number(seconds) || 0) * 1000,
        MaweTimeline.projectTimebase().fps,
        MaweSettings.EDITOR_SETTINGS.timelineTimecodeSeparator,
      );
    }
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const remaining = total % 60;
    const pad = (value) => String(value).padStart(2, '0');
    return hours ? `${hours}:${pad(minutes)}:${pad(remaining)}` : `${pad(minutes)}:${pad(remaining)}`;
  }



  function mediaSeekStepLabel(value = MaweTimeline.timelineMediaSeekStepValue()) {
    return MaweTimeline.timelineIsFrameMode() ? `${value}F` : `${value}ms`;
  }



  function refreshMediaSeekStepHelp() {
    if (MaweDom.helpMediaSeekStep) MaweDom.helpMediaSeekStep.textContent = mediaSeekStepLabel();
  }



  function refreshMediaSeekControlLabels() {
    const value = MaweTimeline.timelineMediaSeekStepValue();
    const unit = MaweTimeline.timelineIsFrameMode() ? 'F' : 'ms';
    const language = window.MAWE_I18N?.language === 'en' ? 'en' : 'zh';
    const backLabel = language === 'en' ? `Back ${value}${unit}` : `后退 ${value}${unit}`;
    const forwardLabel = language === 'en' ? `Forward ${value}${unit}` : `前进 ${value}${unit}`;
    if (MaweDom.mediaStepBack) {
      MaweDom.mediaStepBack.setAttribute('aria-label', backLabel);
      MaweDom.mediaStepBack.title = backLabel;
    }
    if (MaweDom.mediaStepForward) {
      MaweDom.mediaStepForward.setAttribute('aria-label', forwardLabel);
      MaweDom.mediaStepForward.title = forwardLabel;
    }
  }



  function syncPlaybackRateOption(rate) {
    if (!MaweDom.mediaPlaybackRate || !Number.isFinite(rate)) return;
    MaweDom.mediaPlaybackRate.querySelectorAll('option[data-generated="true"]').forEach((option) => option.remove());
    const value = String(rate);
    let option = Array.from(MaweDom.mediaPlaybackRate.options).find((item) => item.value === value);
    if (!option) {
      option = document.createElement('option');
      option.value = value;
      option.textContent = MaweShortcuts.fmtRate(rate);
      option.dataset.generated = 'true';
      MaweDom.mediaPlaybackRate.append(option);
    }
    MaweDom.mediaPlaybackRate.value = value;
  }



  function syncMediaControls() {
  window.MaweAudioProcessing?.render();
  window.MawePreviewAudio?.sync();
  const fullscreenPreview = Boolean(MaweDom.playerWrap && document.fullscreenElement === MaweDom.playerWrap);
  const wasFullscreenPreview = MaweDom.playerWrap?.classList.contains('fullscreen-preview') === true;
  MaweDom.playerWrap?.classList.toggle('fullscreen-preview', fullscreenPreview);
  if (fullscreenPreview !== wasFullscreenPreview) scheduleAssSubtitlePreviewRefresh();
  refreshMediaSeekControlLabels();
  if (!MaweDom.mediaPlayToggle || !MaweCoreState.player) return;
  const hasMedia = hasLoadedMedia();
  const duration = previewDuration();
  const canPlay = hasMedia || duration > 0;
  const active = subtitleFrameTime !== null || (hasMedia && (MaweJklPlayback.jklReversePlaying
    || !MaweCoreState.player.paused || window.MaweGapPlayback?.pendingPlayback));
  MaweDom.mediaPlayToggle.disabled = !canPlay;
  MaweDom.mediaStepBack.disabled = !canPlay;
  MaweDom.mediaStepForward.disabled = !canPlay;
  MaweDom.mediaSeek.disabled = !duration;
  MaweDom.mediaVolume.disabled = !hasMedia;
  MaweDom.mediaPlaybackRate.disabled = !hasMedia;
  MaweDom.mediaFullscreen.disabled = !hasMedia || typeof MaweDom.playerWrap?.requestFullscreen !== 'function';
  MaweDom.mediaPlayToggle.textContent = active ? '⏸' : '▶';
  const playbackLabel = active ? '暂停' : '播放';
  MaweDom.mediaPlayToggle.setAttribute('aria-label', playbackLabel);
  MaweDom.mediaPlayToggle.title = playbackLabel;
  syncPreviewPosition(previewTime(), duration);
  if (Number.isFinite(MaweCoreState.player.volume)) MaweDom.mediaVolume.value = String(MaweCoreState.player.volume);
  if (Number.isFinite(MaweCoreState.player.playbackRate)) {
    const displayedRate = MaweJklPlayback.isJklDirectionMode() && MaweJklPlayback.jklPlaybackRate < 0
      ? MaweJklPlayback.jklPlaybackRate
      : MaweCoreState.player.playbackRate;
    syncPlaybackRateOption(displayedRate);
  }
  const fullscreenLabel = document.fullscreenElement ? '退出全屏' : '全屏';
  MaweDom.mediaFullscreen.setAttribute('aria-label', fullscreenLabel);
  MaweDom.mediaFullscreen.title = fullscreenLabel;
}

  function syncPreviewPosition(current, duration) {
    const currentLabel = formatMediaTime(current);
    const durationLabel = formatMediaTime(duration);
    if (MaweDom.mediaCurrentTime.textContent !== currentLabel) MaweDom.mediaCurrentTime.textContent = currentLabel;
    if (MaweDom.mediaDuration.textContent !== durationLabel) MaweDom.mediaDuration.textContent = durationLabel;
    if (MaweDom.mediaSeek.max !== String(duration)) MaweDom.mediaSeek.max = String(duration);
    if (scrub?.player !== MaweCoreState.player) {
      MaweDom.mediaSeek.value = String(duration ? Math.min(duration, current) : 0);
    }
  }

  function syncSubtitlePreviewPosition() {
    const durationMs = subtitleDurationMs();
    if (durationMs) syncPreviewPosition(timelineTimeMs() / 1000, durationMs / 1000);
  }


  function stopPlaybackRefresh(mediaElement = null) {
    if (mediaElement && MaweCoreState.playbackFramePlayer && MaweCoreState.playbackFramePlayer !== mediaElement) return;
    if (MaweCoreState.playbackFrameId) cancelAnimationFrame(MaweCoreState.playbackFrameId);
    MaweCoreState.playbackFrameId = 0;
    MaweCoreState.playbackFramePlayer = null;
    subtitleFrameTime = null;
  }



  function startPlaybackRefresh(mediaElement, { subtitleOnly = false } = {}) {
    if (!mediaElement || mediaElement !== MaweCoreState.player
        || (!subtitleOnly && (mediaElement.paused || mediaElement.ended))) return;
    if (MaweCoreState.playbackFramePlayer !== mediaElement) {
      stopPlaybackRefresh();
      MaweCoreState.playbackFramePlayer = mediaElement;
    }
    if (MaweCoreState.playbackFrameId) return;
    if (subtitleOnly) subtitleFrameTime = performance.now();
    const refresh = (frameTime) => {
      MaweCoreState.playbackFrameId = 0;
      if (MaweCoreState.playbackFramePlayer !== mediaElement || MaweCoreState.player !== mediaElement) return;
      if (subtitleOnly) {
        const durationMs = subtitleDurationMs();
        if (!durationMs) {
          pauseSubtitlePreview();
          return;
        }
        timelineCursorMs = Math.min(durationMs, timelineCursorMs + Math.max(0, frameTime - subtitleFrameTime));
        subtitleFrameTime = frameTime;
        MawePlaybackLoop.updatePlaybackFrame(timelineCursorMs);
        if (timelineCursorMs >= durationMs) {
          pauseSubtitlePreview();
          return;
        }
        syncPreviewPosition(timelineCursorMs / 1000, durationMs / 1000);
      } else if (mediaElement.paused || mediaElement.ended) {
        MaweCoreState.playbackFramePlayer = null;
        MawePlaybackLoop.update();
        MaweCoreState.waveformEditor?.updatePlayback();
        return;
      } else {
        // 播放中只更新当前字幕/预览和波形播放头；不重绘波形画布、不重建字幕列表。
        MawePlaybackLoop.updatePlaybackFrame();
      }
      MaweCoreState.playbackFrameId = requestAnimationFrame(refresh);
    };
    MaweCoreState.playbackFrameId = requestAnimationFrame(refresh);
  }



  function bindAutoLoadedMediaReady(mediaElement, mediaName) {
    if (!mediaElement || !mediaName) return;
    const notify = () => {
      if (mediaElement !== MaweCoreState.player) return;
      const conversion = MaweBoot.SERVER_CONFIG?.mp3Conversion;
      if (conversion === 'failed') {
        MaweHint.flashHint(MaweProjectSave.translatedEditorText('MP3 转 M4A 失败，仍使用原音频，跳转可能不准。请检查 FFmpeg 和磁盘空间。'), 'warning');
      } else if (conversion === 'converted') {
        MaweServerSave.projectImportDirty = true;
        MaweHint.flashMediaSuccessHint(MaweProjectSave.translatedEditorText('MP3 已转为 M4A，保存工程后将使用 M4A。'));
      } else {
        MaweHint.flashMediaSuccessHint(MaweProjectSave.translatedEditorText(`已加载媒体：${mediaName}`));
      }
    };
    if (mediaElement.readyState >= 1) queueMicrotask(notify);
    else mediaElement.addEventListener('loadedmetadata', notify, { once: true });
  }

  function bindPlayerEvents(mediaElement) {
    if (!mediaElement) return;
    pauseSubtitlePreview();
    if (scrub?.player !== mediaElement) cancelMediaScrub();
    window.MaweAudioProcessing?.bindPlayer(mediaElement);
    window.MaweGapPlayback?.bindPlayer(mediaElement);
    window.MaweAssFrame?.bindPlayer(mediaElement);
    observeAssSubtitlePreviewPlayer(mediaElement);
    observeSafeAreaGuidesPlayer(mediaElement);
    mediaElement.addEventListener('timeupdate', MawePlaybackLoop.update);
    mediaElement.addEventListener('timeupdate', () => watchAuditionBoundary(mediaElement));
    mediaElement.addEventListener('seeking', () => {
      // 试听自己的起点 seek 不取消；之后的任何 seek（含手动定位）都取消边界。
      if (auditionSeekPending) { auditionSeekPending = false; return; }
      auditionStopSeconds = null;
      clearAuditionStopTimer();
    });
    ['pause', 'ended', 'emptied'].forEach((name) => mediaElement.addEventListener(name, () => {
      auditionSeekPending = false;
      auditionStopSeconds = null;
      clearAuditionStopTimer();
    }));
    mediaElement.addEventListener('seeked', () => { auditionSeekPending = false; });
    mediaElement.addEventListener('ratechange', () => scheduleAuditionStop(mediaElement));
    mediaElement.addEventListener('seeked', MawePlaybackLoop.update);
    mediaElement.addEventListener('loadedmetadata', () => {
      MaweTimeline.captureProjectVideoDimensions(mediaElement);
      scheduleAssSubtitlePreviewRefresh();
      MaweTextCleanup.flushPendingMediaSeek(mediaElement);
    });
    mediaElement.addEventListener('canplay', () => MaweTextCleanup.flushPendingMediaSeek(mediaElement));
    mediaElement.addEventListener('progress', () => MaweTextCleanup.flushPendingMediaSeek(mediaElement));
mediaElement.addEventListener('play', () => {
  if (MaweCoreState.player === mediaElement) setTimelineCursor(null);
  // 开始播放可驱动已启用的跟随，但不会恢复被用户关闭的跟随状态。
  if (MaweCoreState.player === mediaElement && MaweCueListAnchor.cueListScroll.following) MaweCueListAnchor.cueListScroll.playbackKey = null;
  startPlaybackRefresh(mediaElement);
});
mediaElement.addEventListener('playing', () => startPlaybackRefresh(mediaElement));
mediaElement.addEventListener('pause', () => {
stopPlaybackRefresh(mediaElement);
if (MaweCoreState.player !== mediaElement) return;
if (MaweCueListAnchor.cueListScroll.owner === 'follow') MaweCueListAnchor.invalidateCueListVisualAnchorRestore();
MawePlaybackLoop.update();
      MaweCoreState.waveformEditor?.updatePlayback();
    });
    mediaElement.addEventListener('ended', () => {
      stopPlaybackRefresh(mediaElement);
      if (MaweCoreState.player !== mediaElement) return;
      MawePlaybackLoop.update();
      MaweCoreState.waveformEditor?.updatePlayback();
    });
    mediaElement.addEventListener('emptied', () => {
      if (scrub?.player === mediaElement) cancelMediaScrub();
      stopPlaybackRefresh(mediaElement);
    });
    if (mediaElement.tagName === 'VIDEO') {
      mediaElement.addEventListener('click', (event) => {
        if (event.defaultPrevented) return;
        togglePlayback();
      });
    }
    ['timeupdate', 'loadedmetadata', 'durationchange', 'play', 'playing', 'pause', 'ended', 'volumechange', 'ratechange', 'emptied']
      .forEach((eventName) => mediaElement.addEventListener(eventName, syncMediaControls));
    if (mediaElement.readyState >= 1) {
      queueMicrotask(() => {
        MaweTimeline.captureProjectVideoDimensions(mediaElement);
        MaweTextCleanup.flushPendingMediaSeek(mediaElement);
      });
    }
    syncMediaControls();
  }



  function setPlayerCurrentTime(seconds, { preserveAudition = false } = {}) {
    cancelMediaScrub();
    writePlayerCurrentTime(seconds, preserveAudition);
  }

  function writePlayerCurrentTime(seconds, preserveAudition = false) {
    setTimelineCursor(null);
    // Cancel synchronously: a queued timeupdate can arrive before seeking and
    // otherwise apply the old audition boundary to the user's new position.
    if (!preserveAudition) {
      auditionSeekPending = false;
      auditionStopSeconds = null;
      clearAuditionStopTimer();
    }
    const player = MaweCoreState.player;
    player.currentTime = seconds;
    window.MaweGapPlayback?.retargetPendingSeek(player);
  }

  function writePreviewSeek(seconds, preserveAudition = false) {
    const durationMs = subtitleDurationMs();
    if (durationMs) setTimelineCursor(Math.max(0, Math.min(durationMs, seconds * 1000)));
    else writePlayerCurrentTime(seconds, preserveAudition);
  }

  function seekMediaBy(deltaSeconds) {
    const duration = hasLoadedMedia() && !Number.isFinite(MaweCoreState.player.duration) ? Infinity : previewDuration();
    if (!duration) return;
    cancelMediaScrub();
    writePreviewSeek(Math.max(0, Math.min(duration, previewTime() + deltaSeconds)));
    MawePlaybackLoop.update();
    if (!hasLoadedMedia()) MaweCoreState.waveformEditor?.updatePlayback();
    syncMediaControls();
  }



  function seekMediaTo(timeSeconds, { preserveAudition = false } = {}) {
    const duration = previewDuration();
    if (!duration) return false;
    MaweJklPlayback.stopJklReversePlayback({ render: false });
    const targetSeconds = Math.max(0, Math.min(duration, Number(timeSeconds) || 0));
cancelMediaScrub();
writePreviewSeek(targetSeconds, preserveAudition);
MawePlaybackLoop.update();
MaweCueListAnchor.resumeCueListFollowing();
MaweCoreState.waveformEditor?.revealTime(targetSeconds * 1000, true);
    MaweCoreState.waveformEditor?.updatePlayback();
    syncMediaControls();
    return true;
  }

  // 试听：从 startMs 播放到 endMs 自动暂停一次；任何手动 seek/暂停都会取消。
  // timeupdate 最长 ~250ms 才触发一次，只做兜底；边界主要靠精确定时暂停。
  let auditionStopSeconds = null;
  let auditionSeekPending = false;
  let auditionStopTimer = 0;
  function clearAuditionStopTimer() {
    if (auditionStopTimer) { clearTimeout(auditionStopTimer); auditionStopTimer = 0; }
  }
  function stopAtAuditionBoundary(mediaElement) {
    auditionStopSeconds = null;
    clearAuditionStopTimer();
    if (!mediaElement.paused) mediaElement.pause();
  }
  function auditionRange(startMs, endMs) {
    if (!hasLoadedMedia()) {
      MaweHint.flashHint('请先导入媒体，然后才能试听', 'invalid');
      return false;
    }
    const start = Math.max(0, (Number(startMs) || 0) / 1000);
    const stop = (Number(endMs) || 0) / 1000;
    if (!(stop > start)) return false;
    window.MaweGapPlayback?.cancelPendingPlayback();
    // seekMediaTo 会同步刷新播放状态；必须先进入试听，避免落入空隙后立即被跳过。
    auditionStopSeconds = stop;
    auditionSeekPending = true;
    if (!seekMediaTo(start, { preserveAudition: true })) {
      auditionSeekPending = false;
      auditionStopSeconds = null;
      clearAuditionStopTimer();
      return false;
    }
    scheduleAuditionStop(MaweCoreState.player);
    if (MaweCoreState.player.paused) togglePlayback();
    return true;
  }
  function scheduleAuditionStop(mediaElement) {
    if (auditionStopSeconds === null || MaweCoreState.player !== mediaElement) return;
    const rate = Number(mediaElement.playbackRate) || 1;
    const delayMs = Math.max(0, (auditionStopSeconds - mediaElement.currentTime) * 1000 / rate);
    clearAuditionStopTimer();
    auditionStopTimer = setTimeout(() => {
      auditionStopTimer = 0;
      if (auditionStopSeconds === null || MaweCoreState.player !== mediaElement) return;
      if (mediaElement.paused) { auditionStopSeconds = null; return; }
      if (mediaElement.currentTime >= auditionStopSeconds) stopAtAuditionBoundary(mediaElement);
      else scheduleAuditionStop(mediaElement);
    }, delayMs + 1);
  }
  function watchAuditionBoundary(mediaElement) {
    if (auditionStopSeconds === null) return;
    if (MaweCoreState.player !== mediaElement || mediaElement.paused) { auditionStopSeconds = null; clearAuditionStopTimer(); return; }
    if (mediaElement.currentTime >= auditionStopSeconds) stopAtAuditionBoundary(mediaElement);
  }

  global.MaweMediaPlayback = Object.freeze({
    syncPlayerPlaceholder,
    togglePlayback,
    hasLoadedMedia,
    formatMediaTime,
    mediaSeekStepLabel,
    refreshMediaSeekStepHelp,
    refreshMediaSeekControlLabels,
    syncPlaybackRateOption,
    syncMediaControls,
    stopPlaybackRefresh,
    startPlaybackRefresh,
    bindAutoLoadedMediaReady,
    bindPlayerEvents,
    bindMediaSeek,
    get isMediaScrubbing() { return scrub?.player === MaweCoreState.player; },
    setPlayerCurrentTime,
    seekMediaBy,
    seekMediaTo,
    previewDuration,
    pauseSubtitlePreview,
    get isSubtitlePreviewPlaying() { return subtitleFrameTime !== null; },
    get isPreviewPlaying() { return subtitleFrameTime !== null || !MaweCoreState.player.paused; },
    syncSubtitlePreviewPosition,
    timelineTimeMs,
    setTimelineCursor,
    get isAuditioning() { return auditionStopSeconds !== null; },
    auditionRange
  });
})(typeof window !== 'undefined' ? window : globalThis);
}
