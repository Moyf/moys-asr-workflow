import { needsMp3Conversion, persistMp3 } from './mp3-m4a.js';

export function initMediaLoadModule() {
// 媒体加载：媒体与 reapeaks 文件加载、元数据等待。
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweMediaLoad 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
(function initMaweMediaLoad(global) {
  'use strict';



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

  async function prepareMediaWaveform(file, isCurrent) {
    const editor = MaweCoreState.waveformEditor;
    MaweBoot.DATA.spectral = null;
    MaweBoot.DATA.waveform_reapeaks = null;
    MaweBoot.DATA.loudness = null;
    editor.setSpectralPayload(null, { render: false });
    editor.setReapeaksWaveform(null, { render: false });
    editor.setLoudnessStats(null, { render: false });
    try {
      await editor.processFile(file, { isCurrent });
    } catch (error) {
      if (isCurrent()) MaweHint.flashHint(error.message || String(error), 'warning', { error });
    }
    if (isCurrent()) MaweGapRemoveUi.updateGapRemoveUi();
  }

  // Bounded identity check for a filename-only browser drop. No directory access,
  // modelled disk scan, or whole-file read; a failed check requires explicit relinking.
  async function browserFileReference(file, previous) {
    const name = file.name;
    const record = { name, size: file.size, modified_ms: file.lastModified };
    if (previous && previous.replaceAll('\\', '/').split('/').pop()?.toLowerCase() === name.toLowerCase()) {
      record.needs_relink = true; // Never auto-bind a same-name replacement, even with a fingerprint.
    }
    try {
      const block = 32 * 1024;
      const sample = file.size <= 2 * block ? file : new Blob([file.slice(0, block), file.slice(-block)]);
      const digest = await crypto.subtle.digest('SHA-256', await sample.arrayBuffer());
      return { ...record, sample_sha256: Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('') };
    } catch { return { ...record, needs_relink: true }; }
  }

  function sourceChanged(next) {
    // A name, path or timestamp change alone must not discard a relocated source's selected stream.
    const config = MaweBoot.SERVER_CONFIG;
    const previous = MaweProjectMediaInputs.currentMediaBlobUrl ? MaweProjectMediaInputs.localMediaSample
      : config?.autoLoadedMediaPath ? config.autoLoadedMediaSample : MaweBoot.DATA.browser_media_reference;
    return Boolean(next && previous && Number.isSafeInteger(previous.size) && previous.size >= 0
      && (previous.size !== next.size || (next.sample_sha256 && /^[a-f0-9]{64}$/.test(previous.sample_sha256)
        && previous.sample_sha256 !== next.sample_sha256)));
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
    let importedPath;
    let url = URL.createObjectURL(file);
    let committed = false;
    let candidatePlayer;
    try {
    MaweJklPlayback.stopJklReversePlayback({ render: false });
    const isVideo = file.type.startsWith('video/') ||
      /\.(mp4|mkv|avi|mov|wmv|flv|webm|ts|m4v)$/i.test(file.name);
    const oldPlayer = document.getElementById('player');
    // Decode a private candidate. Pending imports must never mutate the player
    // belonging to the current project, or become another import's rollback.
    candidatePlayer = document.createElement(isVideo ? 'video' : 'audio');
    candidatePlayer.id = 'player';
    candidatePlayer.preload = 'metadata';
    candidatePlayer.volume = oldPlayer.volume;
    candidatePlayer.muted = oldPlayer.muted;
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
        const checkTarget = () => {
          if (MaweServerSave.projectSaveInFlight || sourceId !== MaweBoot.SERVER_CONFIG?.sourceMediaId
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
      mediaTimeReference = await whileCurrent(window.AsrEditorUtils.readBwfTimeReferenceFromFile(file), request.signal);
    } catch (_) {
      // BWF metadata is optional; an unreadable header must not block playback.
    }

    if (!isCurrent()) return false;
    const browserReference = importedPath ? null : await browserFileReference(file, MaweBoot.DATA.media);
    if (!isCurrent()) return false;
    const resetSourceMetadata = mp3 || sourceChanged(browserReference);
    // A candidate only supersedes the previous source when it can take over playback.
    const waveformGeneration = ++waveformLoadGeneration;
    reapeaksRequest?.cancel();
    const subtitleCursorMs = MaweMediaPlayback.hasLoadedMedia() ? null : MaweMediaPlayback.timelineTimeMs();
    candidatePlayer.playbackRate = oldPlayer.playbackRate;
    MaweMediaPlayback.setTimelineCursor(null);
    if (subtitleCursorMs > 0 && Number.isFinite(candidatePlayer.duration)) {
      const mediaEndMs = Math.round(candidatePlayer.duration * 1000);
      candidatePlayer.currentTime = Math.min(subtitleCursorMs / 1000, candidatePlayer.duration);
      if (subtitleCursorMs > mediaEndMs) MaweMediaPlayback.setTimelineCursor(subtitleCursorMs);
    }
    oldPlayer.pause();
    oldPlayer.parentNode.replaceChild(candidatePlayer, oldPlayer);
    MaweCoreState.player = candidatePlayer;
    MaweMediaPlayback.bindPlayerEvents(candidatePlayer);
    MaweNavPreview.seekWarned = false;
    MaweNavPreview.pendingMediaSeekTimeSec = null;
    // Deferred server peaks still belong to the server's old media binding.
    MaweWaveformInit.deferredReapeaksEpoch += 1;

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
    MaweProjectMediaInputs.currentMediaBlobUrl = url;
    MaweProjectMediaInputs.recordLocalFile(file, browserReference);
    // Save As can run before autosave returns. Associate the native path
    // with this candidate only after it becomes the active media.
    if (importedPath) {
      MaweProjectMediaInputs.nativeMediaReference = importedPath;
      MaweBoot.SERVER_CONFIG.importedMediaUrl = url;
      MaweBoot.SERVER_CONFIG.autoLoadedMediaPath = importedPath;
    }
    committed = true;

    // 更新标题区媒体名 + FILENAME_BASE（用文件名去扩展名作为导出基名）
    const stem = file.name.replace(/\.[^.]+$/, '');
    MaweBoot.FILENAME_BASE = stem;
    MaweBoot.DATA.media = file.name;
    if (resetSourceMetadata) MaweBoot.DATA.media_metadata = null;
    if (isVideo) MaweTimeline.captureProjectVideoDimensions(candidatePlayer);
    else MaweTimeline.clearProjectVideoDimensions();
    if (browserReference) MaweBoot.DATA.browser_media_reference = browserReference;
    else delete MaweBoot.DATA.browser_media_reference;
    window.MaweBurnVideoExport?.invalidateBinding();
    window.MaweGapRemovedMediaExport?.updateButton();
    MaweBoot.DATA.media_time_reference = mediaTimeReference;
    // The media binding is complete. Optional decoding can outlive this import.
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
    MaweHint.flashMediaSuccessHint(mp3 ? MaweProjectSave.translatedEditorText('MP3 已转为 M4A 并保存。')
      : MaweProjectSave.translatedEditorText(`已导入媒体：${file.name}`));
    // The waveform status handles optional decoding progress once playback is ready.
    finishLoading();
    if (MaweCoreState.waveformEditor && !MaweCoreState.waveformEditor.hasPayloadForFile(file)) {
      // A project open can fail before it replaces the player. Keep decoding
      // for the committed player unless it is replaced or a new cache wins.
      const isCurrentWaveform = () => waveformGeneration === waveformLoadGeneration
        && MaweCoreState.player === candidatePlayer;
      void prepareMediaWaveform(file, isCurrentWaveform);
    }
    MaweGapRemoveUi.updateGapRemoveUi();
    return true;
    } finally {
      request.finish();
      if (mediaRequest === request) mediaRequest = null;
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
      const parsed = window.AsrWaveform.testing.decodeReapeaksFile(
        bytes,
        { name: file.name, size: file.size, modified_ms: file.lastModified },
      );
      if (!parsed?.waveform) throw new Error('无法解析 .ReaPeaks 文件或文件不包含 wave 层');
      waveformLoadGeneration += 1;
      MaweWaveformInit.noteManualReapeaks();
      MaweBoot.DATA.waveform_reapeaks = parsed.waveform;
      MaweBoot.DATA.spectral = parsed.spectral;
      MaweBoot.DATA.loudness = null;
      if (!window.MawePreviewAudio?.active) {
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

  global.MaweMediaLoad = Object.freeze({
    get mediaLoadGeneration() { return mediaLoadGeneration; },
    loadMediaFile,
    loadReapeaksFile,
    waitForMediaMetadata,
    mediaLoadErrorMessage
  });
})(typeof window !== 'undefined' ? window : globalThis);
}
