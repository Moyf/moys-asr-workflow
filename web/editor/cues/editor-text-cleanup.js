import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrGapRemoveCore } from '../../shared/gap-remove-core.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweJklPlayback } from '../media/editor-jkl.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweNavPreview } from './editor-nav-preview.js';
import { pausePlaybackAfterMouseClick } from '../media/editor-media-playback.js';
let MaweTextCleanup;
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export function initMaweTextCleanup() {
  // 文本清理与 seek：分组时间同步、媒体 seek 助手。
  // 由 split-cluster codemod 自 editor.js 拆出。
  // Explicit normalization remains available to callers; opening a project
  // keeps the original text and does not invoke this operation.
  function cleanPunctuation() {
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    if (main.preserve_punctuation === true) return;
    const PUNCT_REPL = '  ';
    const REPLACE_INSIDE = /[，。]/g;
    for (const seg of main.segments) {
      if (!seg.text) continue;
      const aiRanges = MaweBoot.DATA.gap_remove?.provenance?.sources?.ai_cleanup;
      const validScopes = (Array.isArray(aiRanges) ? aiRanges : [])
        .filter((range) => AsrGapRemoveCore.getCleanupScopeItems(seg, range).length);
      let text = seg.text;
      while (text.length && (text.endsWith('，') || text.endsWith('。'))) text = text.slice(0, -1);
      seg.text = text.replace(REPLACE_INSIDE, PUNCT_REPL).replace(/[ \t]+$/, '');
      if (seg.items) {
        const total = seg.items.length;
        for (let index = 0; index < total; index++) {
          let itemText = seg.items[index].text;
          if (index === total - 1) {
            while (itemText.length && (itemText.endsWith('，') || itemText.endsWith('。'))) itemText = itemText.slice(0, -1);
          }
          seg.items[index].text = itemText.replace(REPLACE_INSIDE, PUNCT_REPL);
        }
      }
      for (const range of validScopes) {
        const scope = range.cleanup_scope;
        scope.text = seg.items.slice(scope.item_start, scope.item_end).map((item) => item.text).join('');
      }
    }
  }



  function syncTimelineGroupRanges() {
    // Ranges are derived from all canonical track members, not cached on
    // legacy color/sticker heads. This also covers the active secondary track.
    AsrEditorUtils.refreshSubtitleGroupViews(MaweBoot.DATA);
  }

  function seekFromWaveform(timeSec, { dragPreview = false, mouseClick = false } = {}) {
  const waveform = MaweCoreState.waveformEditor;
  const timeMs = Math.max(0, timeSec * 1000);
  const duration = MaweCoreState.player.duration;
  const hasMedia = MaweMediaPlayback.hasLoadedMedia();
  if (!hasMedia || (duration > 0 && timeSec > duration && waveform?.durationMs > duration * 1000)) {
    if (!waveform?.durationMs || !Number.isFinite(timeMs)) return false;
    if (hasMedia) {
      MaweJklPlayback.stopJklReversePlayback({ render: false });
      MaweCoreState.player.pause();
      MaweMediaPlayback.setPlayerCurrentTime(duration);
    }
    MaweMediaPlayback.setTimelineCursor(Math.min(timeMs, waveform.durationMs));
    if (!hasMedia) {
      if (mouseClick) pausePlaybackAfterMouseClick();
      MaweMediaPlayback.syncMediaControls();
    }
    if (!dragPreview) MawePlaybackLoop.update();
    waveform.updatePlayback();
    // A timeline-only seek can start preview if this project intentionally has no source.
    return !hasMedia && MaweMediaPlayback.transportDuration() > 0;
  }
  const seekableEnd = MaweCoreState.player.seekable.length ? MaweCoreState.player.seekable.end(MaweCoreState.player.seekable.length - 1) : 0;
  if (seekableEnd <= 0 && !MaweNavPreview.seekWarned) {
    if (MaweCoreState.player.readyState < 1 || MaweCoreState.player.networkState === HTMLMediaElement.NETWORK_LOADING) {
      MaweNavPreview.pendingMediaSeekTimeSec = timeSec;
      return true;
    }
    MaweNavPreview.seekWarned = true;
    MaweHint.flashHint(MAWE_I18N.t('ui.media.is.not.seekable.yet.wait.until.it.loads'), 'warning');
  }
  try {
    MaweMediaPlayback.setPlayerCurrentTime(Math.max(0, timeSec));
    if (mouseClick) pausePlaybackAfterMouseClick();
    if (!dragPreview) {
      MawePlaybackLoop.update();
      // currentTime 的 seeked/timeupdate 事件是异步触发的；先同步刷新波形，
      // 避免字幕已选中但红色播放头要等下一拍才移动。
      MaweCoreState.waveformEditor?.updatePlayback();
    }
    return true;
  } catch (error) {
    MaweHint.flashHint(`跳转失败：${error.message}`, 'warning', { error });
    return false;
  }
}






  function flushPendingMediaSeek(mediaElement) {
    if (mediaElement !== MaweCoreState.player || MaweNavPreview.pendingMediaSeekTimeSec === null) return;
    const timeSec = MaweNavPreview.pendingMediaSeekTimeSec;
    MaweNavPreview.pendingMediaSeekTimeSec = null;
    seekFromWaveform(timeSec);
  }

  MaweTextCleanup = Object.freeze({
    syncTimelineGroupRanges,
    seekFromWaveform,
    flushPendingMediaSeek
  });
}

export function syncTimelineGroupRanges(...args) { return MaweTextCleanup.syncTimelineGroupRanges(...args); }
export function seekFromWaveform(...args) { return MaweTextCleanup.seekFromWaveform(...args); }
export function flushPendingMediaSeek(...args) { return MaweTextCleanup.flushPendingMediaSeek(...args); }
