import { needsMp3Conversion, persistMp3 } from './mp3-m4a.js';
import { MawePreviewAudio } from './editor-preview-audio.js';
import { AsrWaveform } from './waveform.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweNavPreview } from '../cues/editor-nav-preview.js';
import { MaweTimeline } from '../cues/editor-timeline.js';
import { MaweExportTimeline } from '../io/editor-export-timeline.js';
import { MaweLoadingProgress } from '../io/editor-loading-progress.js';
import { MaweProjectLoad } from '../io/editor-project-load.js';
import { MaweProjectMediaInputs } from '../io/editor-project-media-inputs.js';
import { MaweProjectSave } from '../io/editor-project-save.js';
import { MaweServerSave } from '../io/editor-server-save.js';
import { MaweBurnVideoExport } from '../io/editor-wiring-burn-video.js';
import { MaweGapRemovedMediaExport } from '../io/editor-wiring-export-actions.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweState } from '../state/editor-state.js';
import { htmlSubtitleEnabled, refreshHtmlSubtitlePreview } from '../styles/editor-html-subtitles.js';
import { MaweGapRemoveUi } from '../ui/editor-gap-remove-ui.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweJklPlayback } from './editor-jkl.js';
import { MaweMediaPlayback } from './editor-media-playback.js';
import { MawePlaybackLoop } from './editor-playback-loop.js';
import { MaweWaveformInit } from './editor-waveform-init.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
// 媒体加载：媒体与 reapeaks 文件加载、元数据等待。
let mediaLoadGeneration = 0;
let waveformLoadGeneration = 0;
let mediaRequest = null;
let reapeaksRequest = null;
function beginImportRequest() {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  return { signal: controller.signal, cancel, finish: MaweState.observeProjectLoad(cancel) };
}

function whileCurrent(promise, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(new DOMException('媒体加载已取消', 'AbortError'));
    signal.addEventListener('abort', cancel, { once: true });
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    if (signal.aborted) cancel();
  });
}
// Match maw/media_identity.py without allocating a second copy of a movie.
// The outer digest covers the byte count and every ordered block digest.
async function sourceFingerprint(file, signal) {
  if (!file.size || !globalThis.crypto?.subtle) return null;
  const block = 4 * 1024 * 1024;
  const parts = new Uint8Array(8 + 32 * Math.ceil(file.size / block));
  new DataView(parts.buffer).setBigUint64(0, BigInt(file.size));
  for (let offset = 0; offset < file.size; offset += block) {
    if (signal.aborted) return null;
    const percent = Math.floor(100 * offset / file.size);
    const tip = MaweProjectSave.translatedEditorText('正在核对原片内容');
    MaweLoadingProgress.updateEditorLoading(50 + Math.floor(percent * 0.45), tip + ' ' + percent + '%');
    const chunk = await file.slice(offset, offset + block).arrayBuffer();
    if (signal.aborted || chunk.byteLength !== Math.min(file.size - offset, block)) return null;
    const hash = await crypto.subtle.digest('SHA-256', chunk);
    parts.set(new Uint8Array(hash), 8 + 32 * (offset / block));
  }
  const hash = await crypto.subtle.digest('SHA-256', parts);
  return 'content-v1:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function loadMediaFile(file) {
  if (!file || MaweState.projectLoadPending) return false;
  const generation = ++mediaLoadGeneration;
  mediaRequest?.cancel();
  const request = mediaRequest = beginImportRequest();
  const epoch = MaweProjectLoad.projectBindingEpoch;
  const projectLoad = MaweState.projectLoadGeneration;
  const isCurrent = () => !request.signal.aborted && generation === mediaLoadGeneration && epoch === MaweProjectLoad.projectBindingEpoch
    && projectLoad === MaweState.projectLoadGeneration;
  const finishLoading = MaweLoadingProgress.beginEditorLoading(`正在导入媒体 ${file.name}…`, 5);
  let mp3 = false;
  let checkTarget;
  let importedPath;
  let url = URL.createObjectURL(file);
  let committed = false;
  let candidatePlayer;
  const originalPlayer = MaweCoreState.player;
  const endImport = MawePreviewAudio?.beginMediaImport();
  try {
  const isVideo = file.type.startsWith('video/') ||
    /\.(mp4|mkv|avi|mov|wmv|flv|webm|ts|m4v)$/i.test(file.name);
  // Decode a private candidate. Pending imports must never mutate the player
  // belonging to the current project, or become another import's rollback.
  candidatePlayer = document.createElement(isVideo ? 'video' : 'audio');
  candidatePlayer.id = 'player';
  candidatePlayer.preload = 'metadata';
    if (isVideo) {
      candidatePlayer.style.cssText = 'width:100%;background:#000;display:block;';
    } else {
      candidatePlayer.style.cssText = 'width:100%;display:block;';
    }
    const source = document.createElement('source');
    source.src = url;
  candidatePlayer.appendChild(source);
  candidatePlayer.load();

  try {
    MaweLoadingProgress.updateEditorLoading(45, `正在读取媒体信息 ${file.name}…`);
    await waitForMediaMetadata(candidatePlayer, file, request.signal);
    mp3 = await needsMp3Conversion(file);
    if (mp3 && isCurrent()) {
      const sourceId = MaweBoot.SERVER_CONFIG?.sourceMediaId;
      const handle = MaweServerSave.projectFileHandle;
      checkTarget = () => {
        if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight || sourceId !== MaweBoot.SERVER_CONFIG?.sourceMediaId
            || handle !== MaweServerSave.projectFileHandle) {
          throw new Error(MaweProjectSave.translatedEditorText('工程正在保存或已切换，请在保存完成后重新导入。'));
        }
      };
      checkTarget();
      MaweLoadingProgress.updateEditorLoading(55, MaweProjectSave.translatedEditorText('正在将 MP3 转为 M4A…'));
      ({ file, path: importedPath } = await persistMp3(file, request.signal));
      if (!isCurrent()) return false;
      URL.revokeObjectURL(url);
      url = URL.createObjectURL(file);
      source.src = url;
      candidatePlayer.load();
      await waitForMediaMetadata(candidatePlayer, file, request.signal);
      checkTarget();
    }
  } catch (error) {
    if (!isCurrent()) return false;
    if (mp3 && error.name === 'AbortError') return false;
    MaweHint.flashHint(mp3 ? `${MaweProjectSave.translatedEditorText('MP3 导入失败')}：${error.message || error}` : error.message || String(error), 'warning', { error });
    return false;
  }

  if (!isCurrent()) return false;

  let mediaTimeReference = null;
  try {
    mediaTimeReference = await whileCurrent(AsrEditorUtils.readBwfTimeReferenceFromFile(file), request.signal);
  } catch (_) {
    // BWF metadata is optional; an unreadable header must not block playback.
  }

  if (!isCurrent()) return false;
  const [fingerprint, nativePath] = await Promise.all([
    whileCurrent(sourceFingerprint(file, request.signal), request.signal).catch(() => null),
    whileCurrent(MaweProjectMediaInputs.requestNativeMediaPath(file, request.signal), request.signal).catch(() => ''),
  ]);
  if (!isCurrent()) return false;
  // Fingerprinting can outlast a save or a file picker opened during the MP3 conversion.
  if (checkTarget) {
    try { checkTarget(); } catch (error) {
      MaweHint.flashHint(error.message, 'warning', { error });
      return false;
    }
  }
  // Re-read the current DOM after every asynchronous preparation step. The
  // commit below is synchronous and must never target a detached player.
  const oldPlayer = document.getElementById('player');
  if (!oldPlayer?.isConnected || oldPlayer !== originalPlayer || oldPlayer !== MaweCoreState.player) return false;
  const wasAuditioning = MawePreviewAudio?.active;
  let preserveProjectWaveform = MaweCoreState.waveformLoadedFromProject
    && Boolean(MaweCoreState.waveformEditor?.getPayload?.());
  // A converted M4A is the new single-track project source, not an audition proxy.
  const metadata = mp3 ? { selected_audio_track: 0 } : { ...MaweBoot.DATA.media_metadata };
  const replaced = !fingerprint || metadata.source_fingerprint !== fingerprint
    || Object.hasOwn(MaweBoot.DATA, 'browser_media_reference');
  if (fingerprint) delete metadata.source_confirmation_required;
  else metadata.source_confirmation_required = true;
  if (replaced) {
    metadata.cache_policy = 'content-v1';
    preserveProjectWaveform = false;
    for (const key of ['video_width', 'video_height', 'video_fps', 'video_fps_ratio', 'audio_tracks']) delete metadata[key];
  }
  if (fingerprint) metadata.source_fingerprint = fingerprint;
  else delete metadata.source_fingerprint;
  const subtitleCursorMs = MaweMediaPlayback.hasLoadedMedia() ? null : MaweMediaPlayback.timelineTimeMs();
  candidatePlayer.volume = oldPlayer.volume;
  candidatePlayer.muted = oldPlayer.muted;
  candidatePlayer.playbackRate = oldPlayer.playbackRate;
  const canSeek = subtitleCursorMs > 0 && Number.isFinite(candidatePlayer.duration);
  if (canSeek) candidatePlayer.currentTime = Math.min(subtitleCursorMs / 1000, candidatePlayer.duration);

  oldPlayer.parentNode.replaceChild(candidatePlayer, oldPlayer);
  MaweCoreState.player = candidatePlayer;
  oldPlayer.pause();
  MaweJklPlayback.stopJklReversePlayback({ render: false });
  MaweMediaPlayback.setTimelineCursor(
    canSeek && subtitleCursorMs > Math.round(candidatePlayer.duration * 1000) ? subtitleCursorMs : null,
  );
  const waveformGeneration = ++waveformLoadGeneration;
  reapeaksRequest?.cancel();
  MaweWaveformInit.deferredReapeaksEpoch += 1;
  if (replaced) {
    MaweBoot.DATA.waveform = null;
    MaweBoot.DATA.spectral = null;
    MaweBoot.DATA.waveform_reapeaks = null;
    MaweBoot.DATA.loudness = null;
  } else if (wasAuditioning) {
    MawePreviewAudio.restoreProjectWaveform();
    preserveProjectWaveform = Boolean(MaweBoot.DATA.waveform || MaweBoot.DATA.waveform_reapeaks);
  }
  MaweMediaPlayback.bindPlayerEvents(candidatePlayer);
  MaweNavPreview.seekWarned = false;
  MaweNavPreview.pendingMediaSeekTimeSec = null;
  // Only the successful switch supersedes a legacy browser-only association.
  delete MaweBoot.DATA.browser_media_reference;
  if (Object.keys(metadata).length) MaweBoot.DATA.media_metadata = metadata;
  else delete MaweBoot.DATA.media_metadata;
  if (isVideo) MaweTimeline.captureProjectVideoDimensions(candidatePlayer);
  else MaweTimeline.clearProjectVideoDimensions();

  if (MaweBoot.SERVER_CONFIG) MaweBoot.SERVER_CONFIG.thumbnailBinding = '';
  MaweCoreState.waveformEditor?.setThumbnailBinding('');

  // A server-bound video export can only use the server's original media.
  // Once the user replaces it with a browser-local file, invalidate that
  // capability so later exports cannot silently use stale source footage.
  if (MaweBoot.SERVER_CONFIG) {
    MaweBoot.SERVER_CONFIG.canGapRemovedMediaExport = false;
    MaweBoot.SERVER_CONFIG.gapRemovedMediaKind = null;
    MaweBoot.SERVER_CONFIG.gapRemovedMediaAudioTrack = null;
    MaweBoot.SERVER_CONFIG.gapRemovedMediaSourceName = null;
    MaweBoot.SERVER_CONFIG.gapRemovedMediaOutputExtension = null;
    MaweBoot.SERVER_CONFIG.gapRemovedMediaOutputMime = null;
    MaweBoot.SERVER_CONFIG.canGapRemovedVideoExport = false;
    MaweBoot.SERVER_CONFIG.gapRemovedVideoSourceName = null;
  }

  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.attachPlayer(MaweCoreState.player);
  MaweMediaPlayback.syncPlayerPlaceholder();
  // 部分浏览器会在 load() 完成前暂时不给 currentSrc；文件既已由用户选定，立即恢复彩色波形。
  MaweCoreState.waveformEditor?.setMediaAvailable(true);

  // 释放旧 blob URL（不会影响 file:// 加载的原始媒体——那不是 blob URL）
  if (MaweProjectMediaInputs.currentMediaBlobUrl) URL.revokeObjectURL(MaweProjectMediaInputs.currentMediaBlobUrl);
  MaweProjectMediaInputs.commitMedia(url, nativePath);
  committed = true;
  if (importedPath) {
    MaweBoot.SERVER_CONFIG.importedMediaUrl = url;
    MaweBoot.SERVER_CONFIG.autoLoadedMediaPath = importedPath;
  }

  // 更新标题区媒体名 + FILENAME_BASE（用文件名去扩展名作为导出基名）
  const stem = file.name.replace(/\.[^.]+$/, '');
  MaweBoot.FILENAME_BASE = stem;
  MaweBoot.DATA.media = nativePath || file.name;
  MaweBurnVideoExport?.invalidateBinding();
  MaweGapRemovedMediaExport?.updateButton();
  MaweBoot.DATA.media_time_reference = mediaTimeReference;
  // The media is now project truth; waveform generation is optional and may
  // be superseded by a separate cache import before this function returns.
  MaweServerSave.projectImportDirty = true;
  MaweServerSave.configureServerSaveControls();
  MaweServerSave.scheduleAutoSave();
  const mnEl = document.getElementById('media-name');
  if (mnEl) {
    mnEl.textContent = file.name;
    mnEl.classList.remove('empty');
    MaweProjectSave.updateMediaCopyHint();
  }

  MawePlaybackLoop.lastActive = -1;
  if (subtitleCursorMs !== null) MawePlaybackLoop.updateWithoutCueListAutoScroll();
  else if (htmlSubtitleEnabled()) {
    // Metadata was loaded before binding player events, and a paused new
    // source may not emit a playback update after it is committed.
    refreshHtmlSubtitlePreview(MaweMediaPlayback.timelineTimeMs());
  }
  MaweHint.flashMediaSuccessHint(mp3 ? MaweProjectSave.translatedEditorText('MP3 已转为 M4A 并保存。')
    : MaweProjectSave.translatedEditorText(`已导入媒体：${file.name}`));
  const editor = MaweCoreState.waveformEditor;
  if (editor && !preserveProjectWaveform && (replaced || !editor.hasPayloadForFile(file))) {
    const currentWaveform = () => waveformGeneration === waveformLoadGeneration
      && MaweCoreState.player === candidatePlayer && MaweCoreState.waveformEditor === editor;
    MaweBoot.DATA.spectral = null;
    MaweBoot.DATA.waveform_reapeaks = null;
    MaweBoot.DATA.loudness = null;
    // A browser waveform also has a weaker name/size/mtime cache. Do not
    // let it resurrect a different recording after a proven replacement.
    if (replaced) editor.setPayload(null, { render: false });
    editor.setSpectralPayload(null, { render: false });
    editor.setReapeaksWaveform(null, { render: false });
    editor.setLoudnessStats(null, { render: false });
    void editor.processFile(file, { isCurrent: currentWaveform }).then(() => {
      if (currentWaveform()) MaweGapRemoveUi.updateGapRemoveUi();
    }).catch(error => {
      if (currentWaveform()) MaweHint.flashHint(error.message || String(error), 'warning', { error });
    });
  }
  MaweGapRemoveUi.updateGapRemoveUi();
  return true;
  } finally {
    request.finish();
    if (mediaRequest === request) mediaRequest = null;
    endImport?.();
    if (!committed) {
      candidatePlayer?.pause();
      candidatePlayer?.removeAttribute('src');
      candidatePlayer?.querySelector('source')?.removeAttribute('src');
      candidatePlayer?.load();
      URL.revokeObjectURL(url);
    }
    finishLoading();
  }
}



async function loadReapeaksFile(file) {
  if (!file || MaweState.projectLoadPending || !MaweCoreState.isReapeaksFile(file) || !MaweCoreState.waveformEditor) return false;
  reapeaksRequest?.cancel();
  const request = reapeaksRequest = beginImportRequest();
  const epoch = MaweProjectLoad.projectBindingEpoch;
  const projectLoad = MaweState.projectLoadGeneration;
  const current = () => !request.signal.aborted && epoch === MaweProjectLoad.projectBindingEpoch
    && projectLoad === MaweState.projectLoadGeneration;
  try {
    const bytes = await whileCurrent(file.arrayBuffer(), request.signal);
    if (!current()) return false;
    const parsed = AsrWaveform.testing.decodeReapeaksFile(
      bytes,
      { name: file.name, size: file.size, modified_ms: file.lastModified },
    );
    if (!parsed?.waveform) throw new Error('无法解析 .ReaPeaks 文件或文件不包含 wave 层');
    waveformLoadGeneration += 1;
    MaweWaveformInit.noteManualReapeaks();
    MaweBoot.DATA.waveform_reapeaks = parsed.waveform;
    MaweBoot.DATA.spectral = parsed.spectral;
    MaweBoot.DATA.loudness = null;
    if (!MawePreviewAudio?.active) {
      MaweCoreState.waveformEditor.setSpectralPayload(parsed.spectral, { render: false });
      MaweCoreState.waveformEditor.setLoudnessStats(null, { render: false });
      MaweCoreState.waveformEditor.setReapeaksWaveform(parsed.waveform);
    }
    MaweGapRemoveUi.updateGapRemoveUi();
    MaweHint.flashHint(`已加载 reapeaks 缓存：${file.name}`, 'success');
    return true;
  } catch (error) {
    if (!current()) return false;
    MaweHint.flashHint(`加载 reapeaks 失败：${error.message || error}`, 'warning', { error });
    return false;
  } finally {
    request.finish();
    if (reapeaksRequest === request) reapeaksRequest = null;
  }
}



function waitForMediaMetadata(mediaElement, file, signal = null) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timeout = window.setTimeout(() => finish(new Error(mediaLoadErrorMessage(file))), 8000);
    const cleanup = () => {
      window.clearTimeout(timeout);
      mediaElement.removeEventListener('loadedmetadata', onLoaded);
      mediaElement.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error); else resolve();
    };
    const onLoaded = () => finish();
    const onError = () => finish(new Error(mediaLoadErrorMessage(file)));
    const onAbort = () => finish(new DOMException('媒体加载已取消', 'AbortError'));
    mediaElement.addEventListener('loadedmetadata', onLoaded, { once: true });
    mediaElement.addEventListener('error', onError, { once: true });
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    if (mediaElement.readyState >= 1) queueMicrotask(onLoaded);
  });
}



function mediaLoadErrorMessage(file) {
  const name = String(file?.name || '媒体文件');
  if (/\.flv$/i.test(name)) {
    return `无法播放 ${name}：当前浏览器未能解码 FLV，请先用 FFmpeg 转成 MP4。`;
  }
  return `无法播放 ${name}：浏览器不支持该媒体格式或编码。`;
}

export const MaweMediaLoad = Object.freeze({
  get mediaLoadGeneration() { return mediaLoadGeneration; },
  loadMediaFile,
  loadReapeaksFile,
  waitForMediaMetadata,
  mediaLoadErrorMessage
});
