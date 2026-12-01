import { getOverlayTrack } from './overlay-track.js';

export function initMaweTextCleanup() {
'use strict';

// 文本清理与 seek：标点规整、分组时间同步、媒体 seek 助手。
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweTextCleanup 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
(function initMaweTextCleanup(global) {
  'use strict';



  // === cleanPunctuation ===
  function cleanPunctuation() {
    if (MaweBoot.DATA.preserve_punctuation === true) return;
    const PUNCT_REPL = '  ';
    const REPLACE_INSIDE = /[，。]/g;
    for (const seg of MaweBoot.DATA.segments) {
      if (!seg.text) continue;
      // This built-in normalization changes source text/items together. Migrate
      // only previously exact local scopes; ordinary user edits remain invalid.
      const aiRanges = MaweBoot.DATA.gap_remove?.provenance?.sources?.ai_cleanup;
      const validScopes = (Array.isArray(aiRanges) ? aiRanges : [])
        .filter((range) => window.AsrGapRemoveCore.getCleanupScopeItems(seg, range).length);
      let t = seg.text;
      while (t.length && (t.endsWith('，') || t.endsWith('。'))) t = t.slice(0, -1);
      seg.text = t.replace(REPLACE_INSIDE, PUNCT_REPL).replace(/[ \t]+$/, '');
      if (seg.items) {
        const total = seg.items.length;
        for (let i = 0; i < total; i++) {
          let it = seg.items[i].text;
          if (i === total - 1) {
            while (it.length && (it.endsWith('，') || it.endsWith('。'))) it = it.slice(0, -1);
          }
          it = it.replace(REPLACE_INSIDE, PUNCT_REPL);
          seg.items[i].text = it;
        }
      }
      for (const range of validScopes) {
        const scope = range.cleanup_scope;
        scope.text = seg.items.slice(scope.item_start, scope.item_end).map((item) => item.text).join('');
      }
    }
  }



  function syncTimelineGroupRanges() {
  function sync(segments, headField, refField) {
    segments.forEach((segment, headIdx) => {
      const head = segment[headField];
      if (!head) return;
      let end = segment.end;
      segments.forEach((candidate) => {
        if (candidate[refField]?.headIdx === headIdx) end = Math.max(end, candidate.end);
      });
      head.start = segment.start;
      head.end = end;
    });
  }
  sync(MaweBoot.DATA.segments, 'sticker', 'sticker_ref');
  sync(MaweBoot.DATA.segments, 'color', 'color_ref');
  // 叠加轨自持 head 的范围随段拖动自动归位：换轨瞬间物化的颜色快照
  // 记录的是当时的位置，以 onCommitEdit 的这次同步为准。
  const overlay = getOverlayTrack();
  if (overlay?.segments?.length) {
    sync(overlay.segments, 'sticker', 'sticker_ref');
    sync(overlay.segments, 'color', 'color_ref');
  }
  // 副轨段同样可带颜色组（JSON_SCHEMA §1.6）：主副合并/删除联动副轨后，
  // head 的时间范围需要按幸存成员归位。
  const extensionTrack = MaweMultiSubtitleCore.getActiveExtensionTrack?.();
  if (extensionTrack?.segments?.length) {
    sync(extensionTrack.segments, 'color', 'color_ref');
  }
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
    if (!dragPreview) MawePlaybackLoop.update();
    waveform.updatePlayback();
    return false;
  }
  const seekableEnd = MaweCoreState.player.seekable.length ? MaweCoreState.player.seekable.end(MaweCoreState.player.seekable.length - 1) : 0;
  if (seekableEnd <= 0 && !MaweNavPreview.seekWarned) {
    if (MaweCoreState.player.readyState < 1 || MaweCoreState.player.networkState === HTMLMediaElement.NETWORK_LOADING) {
      MaweNavPreview.pendingMediaSeekTimeSec = timeSec;
      return true;
    }
    MaweNavPreview.seekWarned = true;
    MaweHint.flashHint('媒体尚不可 seek；请等待加载完成或用 file:// 直接打开 HTML', 'warning');
  }
  try {
    MaweMediaPlayback.setPlayerCurrentTime(Math.max(0, timeSec));
    if (mouseClick) window.MaweKeyboardGuards.pausePlaybackAfterMouseClick();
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



  function notifyAutoLoadedMediaReady(mediaElement) {
    if (mediaElement !== MaweCoreState.player || MaweNavPreview.autoLoadedMediaReadyNotified || !MaweBoot.SERVER_CONFIG?.autoLoadedMediaName) return;
    MaweNavPreview.autoLoadedMediaReadyNotified = true;
    MaweHint.flashHint(MaweProjectSave.translatedEditorText(`已加载媒体：${MaweBoot.SERVER_CONFIG.autoLoadedMediaName}`), 'success');
  }



  function flushPendingMediaSeek(mediaElement) {
    if (mediaElement !== MaweCoreState.player || MaweNavPreview.pendingMediaSeekTimeSec === null) return;
    const timeSec = MaweNavPreview.pendingMediaSeekTimeSec;
    MaweNavPreview.pendingMediaSeekTimeSec = null;
    seekFromWaveform(timeSec);
  }

  global.MaweTextCleanup = Object.freeze({
    cleanPunctuation,
    syncTimelineGroupRanges,
    seekFromWaveform,
    notifyAutoLoadedMediaReady,
    flushPendingMediaSeek
  });
})(typeof window !== 'undefined' ? window : globalThis);
}

export function cleanPunctuation(...args) { return window.MaweTextCleanup.cleanPunctuation(...args); }
export function syncTimelineGroupRanges(...args) { return window.MaweTextCleanup.syncTimelineGroupRanges(...args); }
export function seekFromWaveform(...args) { return window.MaweTextCleanup.seekFromWaveform(...args); }
export function notifyAutoLoadedMediaReady(...args) { return window.MaweTextCleanup.notifyAutoLoadedMediaReady(...args); }
export function flushPendingMediaSeek(...args) { return window.MaweTextCleanup.flushPendingMediaSeek(...args); }
