import { MaweServerSave } from '../io/editor-server-save.js';
import { MawePreviewAudio } from './editor-preview-audio.js';
import { bindProjectPlaybackPosition, syncProjectPlaybackPrivacy } from './editor-project-playhead.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCueListAnchor } from '../cues/editor-cue-list-anchor.js';
import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { flushPendingMediaSeek } from '../cues/editor-text-cleanup.js';
import { MaweProjectSave } from '../io/editor-project-save.js';
import { MaweTimeline } from '../cues/editor-timeline.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweAssFrame } from '../styles/editor-wiring-ass-frame.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweAudioProcessing } from './editor-audio-processing.js';
import { MaweGapPlayback } from './editor-gap-playback.js';
import { MaweJklPlayback } from './editor-jkl.js';
import { MawePlaybackLoop } from './editor-playback-loop.js';
import { observeAssSubtitlePreviewPlayer, scheduleAssSubtitlePreviewRefresh } from './editor-ass-preview-refresh.js';
import { observeSafeAreaGuidesPlayer } from './editor-safe-area-guides.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { beginEditorSpan, endEditorSpan } from '../ui/editor-performance-diagnostics.js';
import { MaweState } from '../state/editor-state.js';

export function isPlaybackActive() {
  const player = MaweCoreState.player;
  return Boolean(subtitleClockAt !== null || MaweJklPlayback.jklReversePlaying
    || (player && !player.paused) || MaweGapPlayback?.pendingPlayback);
}

export function pausePlaybackAfterMouseClick() {
  if (!MaweSettings.EDITOR_SETTINGS.pauseOnMouseClick || !isPlaybackActive()) return;
  stopSubtitlePlayback();
  if (MaweJklPlayback.jklReversePlaying) MaweJklPlayback.stopJklReversePlayback({ render: false });
  MaweGapPlayback?.cancelPendingPlayback();
  MaweCoreState.player?.pause();
  MaweMediaPlayback.syncMediaControls();
}

// 媒体播放：播放器事件、占位符、速率与 seek 控制。
let timelineCursorMs = null;
// The empty media element remains a DOM binding; only the timeline cursor advances.
let subtitleClockAt = null;
let scrub = null;

function isSubtitleOnlyProject() {
  const project = MaweBoot.DATA;
  return !hasLoadedMedia() && !String(project.media ?? '').trim()
    && project.tracks?.some(track => track.segments.length > 0);
}

function subtitleDurationMs() {
  return isSubtitleOnlyProject() ? MaweCoreState.waveformEditor?.durationMs ?? 0 : 0;
}

function transportDuration() {
  if (!hasLoadedMedia()) return subtitleDurationMs() / 1000;
  const duration = MaweCoreState.player.duration;
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

function stopSubtitlePlayback() {
  if (subtitleClockAt === null) return;
  subtitleClockAt = null;
  stopPlaybackRefresh();
}

function applyMediaSeekInput(seconds) {
  const timing = beginEditorSpan();
  writeTransportTime(seconds);
  MawePlaybackLoop.updateWithoutCueListAutoScroll();
  MaweCoreState.waveformEditor?.updatePlayback();
  syncMediaControls();
  if (timing !== undefined) endEditorSpan('seek-update', timing);
}

function followMediaSeek() {
  MaweCueListAnchor.resumeCueListFollowing();
  MaweCueListAnchor.cueListScroll.playbackKey = MaweCueListAnchor.playbackCueListKey();
}

function cancelMediaScrub() {
  if (!scrub) return;
  cancelAnimationFrame(scrub.frame);
  // Hold gesture ownership until release, but do not seek a replacement project.
  scrub.player = null;
  if (scrub.released) scrub = null;
}

function finishMediaScrub() {
  const gesture = scrub;
  if (!gesture) return;
  cancelAnimationFrame(gesture.frame);
  if (gesture.player === MaweCoreState.player && gesture.target !== null && transportDuration()) {
    const current = hasLoadedMedia() ? gesture.player.currentTime : timelineTimeMs() / 1000;
    if (gesture.applied !== gesture.target || current !== gesture.target) {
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
  const stopForProjectChange = () => {
    cancelMediaScrub();
    if (subtitleClockAt === null) return;
    stopSubtitlePlayback();
    syncMediaControls();
  };
  MaweState.observeProjectLoad(stopForProjectChange);
  window.addEventListener('pagehide', stopForProjectChange);
  slider.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || !transportDuration()) return;
    cancelMediaScrub();
    scrub = { pointerId: event.pointerId, player: MaweCoreState.player, target: null, applied: null, frame: 0, released: false };
  });
  slider.addEventListener('input', () => {
    if (!transportDuration()) return;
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
      if (scrub !== gesture || gesture.player !== MaweCoreState.player || !transportDuration()) return;
      applyMediaSeekInput(gesture.target);
      gesture.applied = gesture.target;
    });
  });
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

function timelineTimeMs() {
  if (timelineCursorMs !== null) {
    return Math.min(timelineCursorMs, MaweCoreState.waveformEditor?.durationMs ?? 0);
  }
  return (MaweCoreState.player?.currentTime || 0) * 1000;
}

function setTimelineCursor(timeMs) {
  timelineCursorMs = timeMs;
  if (subtitleClockAt !== null) subtitleClockAt = performance.now();
}

function syncPlayerPlaceholder() {
  if (!MaweDom.playerEmpty) return;
  const source = MaweCoreState.player?.currentSrc
    || MaweCoreState.player?.getAttribute('src')
    || MaweCoreState.player?.querySelector('source')?.getAttribute('src')
    || '';
  const hasMedia = Boolean(String(source).trim());
  MaweDom.playerEmpty.classList.toggle('hidden', hasMedia || isSubtitleOnlyProject());
  MaweDom.playerWrap?.classList.toggle('empty-state', !hasMedia);
  MaweCoreState.waveformEditor?.setMediaAvailable(hasMedia);
  if (!hasMedia) syncMediaControls();
}



function togglePlayback() {
  if (!hasLoadedMedia()) {
    const endMs = subtitleDurationMs();
    if (endMs > 0 && !MaweState.projectLoadPending) {
      if (subtitleClockAt !== null) {
        stopSubtitlePlayback();
      } else {
        setTimelineCursor(timelineTimeMs() >= endMs ? 0 : timelineTimeMs());
        if (MaweCueListAnchor.cueListScroll.following) MaweCueListAnchor.cueListScroll.playbackKey = null;
        subtitleClockAt = performance.now();
        startPlaybackRefresh(MaweCoreState.player);
        MawePlaybackLoop.updatePlaybackFrame();
      }
      syncMediaControls();
      return;
    }
    MaweHint.flashHint('请先导入媒体，然后才能预览', 'invalid');
    return;
  }
  if (MaweGapPlayback?.cancelPendingPlayback()) {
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
    MaweGapPlayback?.beforePlay(MaweCoreState.player);
    void MaweAudioProcessing?.applyPreview({ gesture: true });
    if (MaweJklPlayback.isJklDirectionMode()) MaweCoreState.player.playbackRate = Math.max(0.0625, Math.abs(MaweJklPlayback.jklPlaybackRate));
    const promise = MaweCoreState.player.play();
    if (promise && promise.catch) promise.catch(() => {});
  } else {
    MaweCoreState.player.pause();
  }
  syncMediaControls();
}



function hasLoadedMedia() {
  const player = MaweCoreState.player;
  return Boolean(
    player?.currentSrc || player?.getAttribute('src') || player?.querySelector('source')?.getAttribute('src'),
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
  const language = MAWE_I18N?.language === 'en' ? 'en' : 'zh';
  const backLabel = language === 'en' ? `Back ${value}${unit}` : (MAWE_I18N?.formatText?.('后退 {0}{1}', [value, unit]) ?? `后退 ${value}${unit}`);
  const forwardLabel = language === 'en' ? `Forward ${value}${unit}` : (MAWE_I18N?.formatText?.('前进 {0}{1}', [value, unit]) ?? `前进 ${value}${unit}`);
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



function syncTransportPosition(duration, current) {
  const timeLabel = formatMediaTime(current);
  const durationLabel = formatMediaTime(duration);
  if (MaweDom.mediaCurrentTime.textContent !== timeLabel) MaweDom.mediaCurrentTime.textContent = timeLabel;
  if (MaweDom.mediaDuration.textContent !== durationLabel) MaweDom.mediaDuration.textContent = durationLabel;
  const max = String(duration);
  if (MaweDom.mediaSeek.max !== max) MaweDom.mediaSeek.max = max;
  if (scrub?.player !== MaweCoreState.player) {
    MaweDom.mediaSeek.value = String(duration ? Math.min(duration, current) : 0);
  }
}

function syncMediaControls() {
  MaweAudioProcessing?.render();
  MawePreviewAudio?.sync();
  const fullscreenPreview = Boolean(MaweDom.playerWrap && document.fullscreenElement === MaweDom.playerWrap);
  const wasFullscreenPreview = MaweDom.playerWrap?.classList.contains('fullscreen-preview') === true;
  MaweDom.playerWrap?.classList.toggle('fullscreen-preview', fullscreenPreview);
  if (fullscreenPreview !== wasFullscreenPreview) scheduleAssSubtitlePreviewRefresh();
  refreshMediaSeekControlLabels();
  if (!MaweDom.mediaPlayToggle || !MaweCoreState.player) return;
  const hasMedia = hasLoadedMedia();
  const duration = transportDuration();
  const canPlay = hasMedia || duration > 0;
  if (!canPlay) stopSubtitlePlayback();
  const active = canPlay && isPlaybackActive();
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
  const current = hasMedia ? MaweCoreState.player.currentTime : timelineTimeMs() / 1000;
  syncTransportPosition(duration, Number.isFinite(current) ? Math.max(0, current) : 0);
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



function stopPlaybackRefresh(mediaElement = null) {
  if (mediaElement && MaweCoreState.playbackFramePlayer && MaweCoreState.playbackFramePlayer !== mediaElement) return;
  if (MaweCoreState.playbackFrameId) cancelAnimationFrame(MaweCoreState.playbackFrameId);
  MaweCoreState.playbackFrameId = 0;
  MaweCoreState.playbackFramePlayer = null;
}



function startPlaybackRefresh(mediaElement) {
  const isPlaying = () => subtitleClockAt !== null || (!mediaElement.paused && !mediaElement.ended);
  if (!mediaElement || mediaElement !== MaweCoreState.player || !isPlaying()) return;
  if (MaweCoreState.playbackFramePlayer !== mediaElement) {
    stopPlaybackRefresh();
    MaweCoreState.playbackFramePlayer = mediaElement;
  }
  if (MaweCoreState.playbackFrameId) return;
  const refresh = () => {
    MaweCoreState.playbackFrameId = 0;
    if (MaweCoreState.playbackFramePlayer !== mediaElement || MaweCoreState.player !== mediaElement || !isPlaying()) {
      if (MaweCoreState.playbackFramePlayer === mediaElement) MaweCoreState.playbackFramePlayer = null;
      if (MaweCoreState.player === mediaElement) {
        MawePlaybackLoop.update();
        MaweCoreState.waveformEditor?.updatePlayback();
      }
      return;
    }
    const subtitlePlaying = subtitleClockAt !== null;
    const endMs = subtitlePlaying ? subtitleDurationMs() : 0;
    if (subtitlePlaying) {
      const now = performance.now();
      timelineCursorMs = Math.min(endMs, timelineCursorMs + (now - subtitleClockAt));
      subtitleClockAt = now;
    }
    // 播放中只更新当前字幕/预览和波形播放头；不重绘波形画布、不重建字幕列表。
    MawePlaybackLoop.updatePlaybackFrame();
    if (subtitlePlaying) {
      if (timelineCursorMs >= endMs) {
        stopSubtitlePlayback();
        syncMediaControls();
        return;
      }
      syncTransportPosition(endMs / 1000, timelineCursorMs / 1000);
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
  if (MaweCoreState.playbackFramePlayer !== mediaElement) stopSubtitlePlayback();
  if (scrub?.player !== mediaElement) cancelMediaScrub();
  MaweAudioProcessing?.bindPlayer(mediaElement);
  MaweGapPlayback?.bindPlayer(mediaElement);
  MaweAssFrame?.bindPlayer(mediaElement);
  observeAssSubtitlePreviewPlayer(mediaElement);
  observeSafeAreaGuidesPlayer(mediaElement);
  const config = MaweBoot.SERVER_CONFIG;
  const projectPath = config?.projectFilePath;
  const mediaPath = config?.autoLoadedMediaPath;
  // Uploads, preview-only files and browser project imports must not share a local project's position.
  if (config) syncProjectPlaybackPrivacy(() => window.localStorage, config.workbenchHistoryEnabled, config.workbenchHistoryRevision);
  if (config?.workbenchResumeKey && projectPath && mediaPath && mediaElement.querySelector('source')?.getAttribute('src') === '/media') {
    bindProjectPlaybackPosition(mediaElement, config.workbenchResumeKey,
      () => MaweCoreState.player === mediaElement && config.projectFilePath === projectPath
        && config.autoLoadedMediaPath === mediaPath
        && !MaweState.projectLoadPending && !mediaElement.hasAttribute('src'),
      (seconds) => setPlayerCurrentTime(seconds), () => window.localStorage);
  }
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
    flushPendingMediaSeek(mediaElement);
  });
  mediaElement.addEventListener('canplay', () => flushPendingMediaSeek(mediaElement));
  mediaElement.addEventListener('progress', () => flushPendingMediaSeek(mediaElement));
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
      flushPendingMediaSeek(mediaElement);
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
  MaweGapPlayback?.retargetPendingSeek(player);
}

function writeTransportTime(seconds, preserveAudition = false) {
  if (hasLoadedMedia()) {
    writePlayerCurrentTime(seconds, preserveAudition);
    return;
  }
  const endMs = subtitleDurationMs();
  if (endMs <= 0) return;
  setTimelineCursor(Math.max(0, Math.min(endMs, seconds * 1000)));
  if (timelineCursorMs === endMs) stopSubtitlePlayback();
}

function seekMediaBy(deltaSeconds) {
  if (!hasLoadedMedia()) {
    seekMediaTo(timelineTimeMs() / 1000 + deltaSeconds);
    return;
  }
  const duration = Number.isFinite(MaweCoreState.player.duration) ? MaweCoreState.player.duration : Infinity;
  setPlayerCurrentTime(Math.max(0, Math.min(duration, MaweCoreState.player.currentTime + deltaSeconds)));
  MawePlaybackLoop.update();
  syncMediaControls();
}



function seekMediaTo(timeSeconds, { preserveAudition = false } = {}) {
  const duration = transportDuration();
  if (!duration) return false;
  if (hasLoadedMedia()) MaweJklPlayback.stopJklReversePlayback({ render: false });
  const targetSeconds = Math.max(0, Math.min(duration, Number(timeSeconds) || 0));
  cancelMediaScrub();
  writeTransportTime(targetSeconds, preserveAudition);
  MawePlaybackLoop.update();
  MaweCueListAnchor.resumeCueListFollowing();
  MaweCoreState.waveformEditor?.revealTime(targetSeconds * 1000, true);
  MaweCoreState.waveformEditor?.updatePlayback();
  syncMediaControls();
  return true;
}

  // 试听：从 startMs 播放到 endMs 自动暂停一次；任何手动 seek/暂停都会取消。
  // timeupdate 最长 ~250ms 才触发一次，只做兜底；边界主要靠精确定时暂停。
let auditionResume = null;
let auditionStopSeconds = null;
let auditionSeekPending = false;
let auditionStopTimer = 0;
function clearAuditionStopTimer() {
  if (auditionStopTimer) { clearTimeout(auditionStopTimer); auditionStopTimer = 0; }
}
function stopAtAuditionBoundary(mediaElement, cancelled = false) {
  const tail = auditionResume;
  auditionResume = null;
  if (tail && !cancelled && mediaElement === MaweCoreState.player && auditionRange(tail.start, tail.end)) return;
  auditionStopSeconds = null;
  clearAuditionStopTimer();
  if (!mediaElement.paused) mediaElement.pause();
}
function auditionRange(startMs, endMs, skip = null) {
  auditionResume = null;
  if (skip && skip.end > startMs && skip.start < endMs && skip.end > skip.start) {
    if (skip.start <= startMs) startMs = skip.end;
    else {
      if (skip.end < endMs) auditionResume = { start: skip.end, end: endMs };
      endMs = skip.start;
    }
  }
  if (!hasLoadedMedia()) {
    MaweHint.flashHint('请先导入媒体，然后才能试听', 'invalid');
    return false;
  }
  const start = Math.max(0, (Number(startMs) || 0) / 1000);
  const stop = (Number(endMs) || 0) / 1000;
  if (!(stop > start)) return false;
  MaweGapPlayback?.cancelPendingPlayback();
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

export const MaweMediaPlayback = Object.freeze({
  syncPlayerPlaceholder,
  togglePlayback,
  hasLoadedMedia,
  transportDuration,
  formatMediaTime,
  mediaSeekStepLabel,
  refreshMediaSeekStepHelp,
  refreshMediaSeekControlLabels,
  syncPlaybackRateOption,
  syncMediaControls,
  stopPlaybackRefresh,
  startPlaybackRefresh,
  bindPlayerEvents,
  bindAutoLoadedMediaReady,
  bindMediaSeek,
  get isMediaScrubbing() { return scrub?.player === MaweCoreState.player; },
  get isSubtitlePlaying() { return subtitleClockAt !== null; },
  setPlayerCurrentTime,
  timelineTimeMs,
  setTimelineCursor,
  seekMediaBy,
  seekMediaTo,
  get isAuditioning() { return auditionStopSeconds !== null; },
  auditionRange,
  stopAudition() {
    if (auditionStopSeconds === null) return;
    auditionSeekPending = false;
    MaweGapPlayback?.cancelPendingPlayback();
    stopAtAuditionBoundary(MaweCoreState.player, true);
  },
});
