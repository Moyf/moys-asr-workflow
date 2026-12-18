// 工程保存：服务器、文件句柄、另存为路径与脏标记清理。
// 注意：修改本文件会触发 CI 的 scoped 阻塞准入——真实浏览器恢复旅程
// （tests/e2e/editor-save-recovery.spec.mjs）会在合并前强制运行并通过
// Change acceptance 验收（见 scripts/ci_impact.py 的 RECOVERY_E2E_SOURCES）。
// ESM init 模块：initMaweProjectSave 在原清单位次执行原 IIFE 体（挂
// window.MaweProjectSave 冻结门面——classic 侧出接口）；底部具名导出经门面
// 在调用时转发，兄弟模块可静态 import。
export function initMaweProjectSave() {
(function initMaweProjectSave(global) {
  'use strict';



  function projectSaveFingerprint() {
    return JSON.stringify([MaweBoot.DATA.media, MaweBoot.DATA.segments, MaweBoot.DATA.multi_subtitle, MaweBoot.DATA.overlay_track, MaweBoot.DATA.gap_remove,
      MaweBoot.DATA.markers, MaweBoot.DATA.timed_text_edit_view === 'single' ? 'single' : 'rows',
      MaweBoot.DATA.browser_media_reference, MaweBoot.DATA.preview, MaweBoot.DATA.processing_overrides, MaweBoot.DATA.media_metadata, MaweBoot.DATA.audio_processing, MaweHistory.gapRemoveDirty, MaweAppearance.previewGeometryDirty, MaweServerSave.projectImportDirty]);
  }

function inlineEditHasUncommittedText() {
const state = MaweInlineEdit.editingState || MaweInlineEdit.extensionEditingState;
if (!state) return false;
const segment = MaweInlineEdit.editingState ? MaweBoot.DATA.segments[state.idx]
: MaweMultiSubtitleCore.getExtensionTrack(state.trackId)?.segments[state.index];
return Boolean(segment && state.textEl.innerText.replace(/\r\n?/g, '\n').trimEnd() !== segment.text);
}

// 保存正在输入的文字，但不结束行内编辑、不替换节点、不移动光标。
function flushInlineEditsForSave() {
// 波形快速编辑气泡的待提交文字先落盘提交（幂等：内容没变不进命令层），
// 否则气泡内输入后直接 Ctrl+S 会把旧文本写进文件。气泡保持打开。
MaweCoreState.waveformEditor?.commitCueQuickEdit?.();
const state = MaweInlineEdit.editingState || MaweInlineEdit.extensionEditingState;
if (!state) {
if (!MaweDom.cuePanel?.contains(document.activeElement)) MaweCuePanel.commitCuePanelEdit();
else {
// Live panel text is already in the project, but timed labels are deferred until
// commit. Sync them before replacing the snapshot, while keeping the caret intact.
const target = MaweCuePanel.getCurrentCuePanelTarget();
const snapshot = MaweCuePanelState.cuePanelTextEditSnapshot;
if (target?.kind === 'main' && snapshot?.kind === target.kind
    && snapshot.index === target.index && snapshot.trackId === target.trackId
    && target.segment.text !== snapshot.text) {
MaweWordTiming.syncTextChange(target.segment, snapshot.text);
MaweViewUpdates.invalidate({ waveform: 'overlay', preview: 'update' });
}
// Finalize the current transaction; subsequent typing begins a new one.
MaweCuePanelState.resetCuePanelEditState();
MaweCuePanel.captureCuePanelTextEditSnapshot();
}
return;
}
const extension = Boolean(MaweInlineEdit.extensionEditingState);
const index = extension ? state.index : state.idx;
const track = extension ? MaweMultiSubtitleCore.getExtensionTrack(state.trackId) : null;
const segment = extension ? track?.segments[index] : MaweBoot.DATA.segments[index];
const text = state.textEl.innerText.replace(/\r\n?/g, '\n').trimEnd();
if (!segment || text === segment.text) return;
return MaweCommands.run(extension ? '编辑副字幕' : '编辑文本', () => {
  segment.text = text;
  segment._dirty = true;
  state.original = text;
  state.el.classList.add('dirty');
  if (extension) {
  MaweMultiSubtitleCore.markMultiSubtitleDirty();
  MaweCoreState.waveformEditor?.refreshExtensionCueLabel(index, state.trackId);
  } else MaweCoreState.waveformEditor?.refreshCueLabel(index);
  MaweInlineEdit.syncCuePanelAfterInlineEdit(extension ? 'extension' : 'main', index, state.trackId);
});
}

// Only a successful write can promote a located path to a saved binding.
let writtenMedia = null;

function markProjectSaved(filename, backupName, { silent = false, fingerprint = null, contentFingerprint } = {}) {
// 请求在途时的新编辑继续保持脏状态，失败请求从不进入这里。
const unchanged = !inlineEditHasUncommittedText()
&& (fingerprint === null || fingerprint === projectSaveFingerprint());
MaweState.noteSavedSegments(contentFingerprint);
if (unchanged) {
MaweState.markSaved();
const inputs = global.MaweProjectMediaInputs;
if (inputs?.currentMediaBlobUrl && inputs.nativeMediaReference) {
  writtenMedia = { url: inputs.currentMediaBlobUrl, path: inputs.nativeMediaReference,
    epoch: MaweProjectLoad.projectBindingEpoch, handle: MaweServerSave.projectFileHandle };
}
MaweCoreState.container.querySelectorAll('.dirty').forEach(element => element.classList.remove('dirty'));
} else if (contentFingerprint != null && contentFingerprint !== MaweState.segmentsFingerprint()) {
  // Undo may have returned to the *previous* saved state while this write was
  // pending. The successful write changes that baseline; retain all other dirty
  // flags and mark just the subtitles that now differ from what was written.
  MaweState.changes.projectImportDirty = true;
}
MaweBoot.PROJECT_NAME = filename.replace(/\.(json|mosp)$/i, '');
MaweBoot.FILENAME_BASE = MaweBoot.PROJECT_NAME;
const jsonEl = document.getElementById('json-name');
 if (jsonEl) {
 jsonEl.textContent = filename;
 jsonEl.classList.remove('empty');
}
updateProjectDirtyIndicator();
 updateMediaBindingHint();
 if (!silent) MaweHint.flashHint('保存成功！', 'success');
 }

 function boundProjectPath() {
   const config = MaweBoot.SERVER_CONFIG;
   // Browser file handles supersede the server binding, but expose no path.
   return config?.canSave && !MaweServerSave.projectFileHandle && typeof config.projectFilePath === 'string'
     ? config.projectFilePath : '';
 }

// 工程「未保存」指示：右上角文件名前加琥珀色圆点（CSS ::before，不进 textContent，
// 不影响点击复制），title 提示有未保存的修改。#json-name 在 i18n 的属性跳过名单里，
// title 需在此处按当前语言手动翻译；调用方为 markProjectDirty 事件回调（即时）、
// 保存完成的直接刷新与 O(1) 轮询兜底（见文件底部），回调内部按当前工程状态整体重算。
function updateProjectDirtyIndicator() {
 const jsonEl = document.getElementById('json-name');
 if (!jsonEl) return;
 jsonEl.disabled = jsonEl.classList.contains('empty') || !jsonEl.textContent.trim();
 const dirty = Boolean(MaweServerSave?.hasUnsavedProjectChanges?.());
 const status = document.getElementById('project-write-state');
 if (status) {
   const writable = Boolean(MaweServerSave.projectFileHandle || (MaweBoot.SERVER_CONFIG?.canSave && MaweBoot.SERVER_CONFIG.saveUrl));
   const label = writable ? (dirty ? '字幕有未保存修改' : '字幕已保存')
     : MaweHost.files?.hasSavePicker?.() ? (dirty ? '字幕未写回 · 可另存为' : '字幕无改动 · 可另存为')
     : dirty ? '字幕未写回 · 请导出副本' : '字幕无改动 · 仅可导出副本';
   status.textContent = translatedEditorText(label);
   status.hidden = jsonEl.disabled && !dirty && !writable;
 }
 if (jsonEl.disabled) return;
jsonEl.classList.toggle('dirty', dirty);
 if (!jsonEl.textContent.trim()) return;
  const action = boundProjectPath() ? '点击复制工程完整路径' : '点击复制工程文件名';
 const text = dirty ? `有未保存的修改；${action}` : action;
jsonEl.title = window.MAWE_I18N?.translateText?.(text) || text;
}



  // Waveform gestures update the preview model before finalizing track order
  // and bindings. Only a completed gesture is safe to serialize.
  function prepareWaveformDragForSave(silent, backupOnly = false) {
    const waveform = MaweCoreState.waveformEditor;
    const drag = waveform?.drag;
    if (!drag) return true;
    if (silent || backupOnly) {
      if (!backupOnly) MaweServerSave.scheduleAutoSaveFlush();
      return false;
    }
    waveform.endCueDrag({
      type: drag.changed ? 'pointerup' : 'pointercancel',
      pointerId: drag.pointerId,
      ...drag.lastPointerPosition,
    });
    return true;
  }

  async function saveProjectToServer({ silent = false, backupOnly = false } = {}) {
    if (MaweBoot.SERVER_CONFIG?.sampleSession) {
      if (!silent && !backupOnly) MaweHint.flashHint('示例工程不会保存，请使用另存为保留修改', 'warning');
      return false;
    }
    const epoch = MaweProjectLoad.projectBindingEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => epoch === MaweProjectLoad.projectBindingEpoch && generation === MaweState.projectLoadGeneration;
    if (MaweState.projectLoadPending) return false;
    if (backupOnly && (MaweServerSave.projectFileHandle || !MaweSettings.EDITOR_SETTINGS.projectBackupEnabled)) return false;
    if (!MaweServerSave.serverProjectSavingEnabled()) {
      if (!silent) MaweHint.flashHint('当前服务器未绑定工程；请先导出 .mosp，再重新打开该文件', 'invalid');
      return false;
    }
if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
if (!prepareWaveformDragForSave(silent, backupOnly)) return false;
flushInlineEditsForSave();
const projectJson = MaweJsonRepair.buildJson();
const fingerprint = projectSaveFingerprint();
const contentFingerprint = MaweState.segmentsFingerprint();
MaweServerSave.projectSaveInFlight = true;
try {
const saveUrl = MaweBoot.SERVER_CONFIG.saveUrl;
      const sentBinding = { bindingGeneration: MaweBoot.SERVER_CONFIG.bindingGeneration, sourceMediaId: MaweBoot.SERVER_CONFIG.sourceMediaId };
      // A server-converted M4A plays from a blob too, but already has a native path.
      const mediaUrl = global.MaweProjectMediaInputs?.currentMediaBlobUrl;
      const browserLocalMedia = Boolean(mediaUrl && mediaUrl !== MaweBoot.SERVER_CONFIG.importedMediaUrl);
      const response = await MaweHost.server.fetch(saveUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: JSON.parse(projectJson), filename: null,
          ...sentBinding, ...(browserLocalMedia ? { browserLocalMedia: true } : {}),
          backupOnly,
          backupLimit: MaweSettings.EDITOR_SETTINGS.projectBackupEnabled && (backupOnly || !silent)
            ? MaweSettings.EDITOR_SETTINGS.projectBackupLimit : null,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) {
        throw new Error(result.error || `服务器返回 ${response.status}`);
      }
      // Even an invalid open increments projectLoadGeneration. Keep the new
      // credentials if the original binding survived, without clearing edits.
      if (epoch === MaweProjectLoad.projectBindingEpoch
          && sentBinding.bindingGeneration === MaweBoot.SERVER_CONFIG.bindingGeneration
          && sentBinding.sourceMediaId === MaweBoot.SERVER_CONFIG.sourceMediaId) {
        MaweServerSave.acceptSavedBinding(result, { detached: !backupOnly && browserLocalMedia });
      }
      if (!current() || MaweServerSave.projectFileHandle) return false;
      if (!backupOnly) markProjectSaved(result.filename, result.backup, { silent, fingerprint, contentFingerprint });
      for (const warning of result.saveWarnings || []) MaweHint.flashHint(translatedEditorText(warning), 'warning');
      return true;
    } catch (error) {
      if (!current()) return false;
      const detail = error?.message || error;
      MaweServerSave.showProjectSaveError(detail);
      // A stale browser tab can outlive the localhost process (the browser reports
      // ERR_CONNECTION_REFUSED). Offer a real file save so Ctrl+S never strands
      // completed edits, while making clear that the bound JSON was not overwritten.
      if (!silent && error instanceof TypeError
          && confirm('无法连接本地编辑器服务器。是否改为导出工程文件，以免丢失改动？')) {
        const saved = await MaweExportTimeline.downloadFile(MaweJsonRepair.buildJson({ forFileExport: true }), `${MaweBoot.FILENAME_BASE}.mosp`, 'application/json', {
          desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
        });
        if (saved && current()) MaweHint.flashHint('服务器未连接；工程已导出为 .mosp，请重新打开该文件后继续', 'success');
      }
      return false;
    } finally {
      MaweServerSave.projectSaveInFlight = false;
    }
  }



  // 把当前工程写回页面持有的浏览器文件句柄（新建工程 / 另存为选定的目标）。
  async function saveProjectToHandle({ silent = false } = {}) {
    const epoch = MaweProjectLoad.projectBindingEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => epoch === MaweProjectLoad.projectBindingEpoch && generation === MaweState.projectLoadGeneration;
    if (MaweState.projectLoadPending) return false;
    if (!MaweServerSave.projectFileHandle) return false;
if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
if (!prepareWaveformDragForSave(silent)) return false;
flushInlineEditsForSave();
const projectJson = MaweJsonRepair.buildJson({ forFileExport: true });
const fingerprint = projectSaveFingerprint();
const contentFingerprint = MaweState.segmentsFingerprint();
MaweServerSave.projectSaveInFlight = true;
try {
const handle = MaweServerSave.projectFileHandle;
await MaweHost.files.writeBlob(handle, () => new Blob([projectJson], { type: 'application/json;charset=utf-8' }));
if (!current() || handle !== MaweServerSave.projectFileHandle) return false;
markProjectSaved(handle.name, null, { silent, fingerprint, contentFingerprint });
      return true;
    } catch (error) {
      if (!current()) return false;
      MaweHint.flashHint(`保存失败：${error?.message || error}`, 'warning', { error });
      return false;
    } finally {
      MaweServerSave.projectSaveInFlight = false;
    }
  }



  // 统一保存入口：句柄目标优先（最近一次新建/另存为选定的文件），否则写回服务器绑定工程。
  async function saveCurrentProject({ silent = false } = {}) {
    if (MaweState.projectLoadPending) return false;
    // A pointer preview is not committed subtitle truth. Timed autosave waits;
    // an explicit save first finishes this one history transaction.
    if (global.MaweAssCuePosition?.dragging) {
      if (silent) return false;
      global.MaweAssCuePosition.commitDrag();
    }
    if (MaweServerSave.projectFileHandle) return saveProjectToHandle({ silent });
    return saveProjectToServer({ silent });
  }



  async function prepareSampleMedia(current) {
    const config = MaweBoot.SERVER_CONFIG;
    if (!config?.sampleSession || (MaweProjectMediaInputs.currentMediaBlobUrl
        && MaweProjectMediaInputs.currentMediaBlobUrl !== config.importedMediaUrl)) return;
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error('准备示例媒体超时，请重试'));
        controller.abort();
      }, 15000);
    });
    try {
      const operation = (async () => {
        const response = await MaweHost.server.fetch('/api/project/sample-media', {
          method: 'POST', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', 'X-MAW-Request-Token': config.requestToken },
          body: JSON.stringify({ bindingGeneration: config.bindingGeneration, sourceMediaId: config.sourceMediaId }),
        });
        const result = await response.json();
        if (!response.ok || !result.ok || typeof result.mediaPath !== 'string') throw new Error(result.error || '示例媒体保存失败');
        return result.mediaPath;
      })();
      const path = await Promise.race([operation, timeout]);
      if (!current() || controller.signal.aborted) throw new DOMException('工程已切换', 'AbortError');
      config.sampleExportMedia = path;
    } finally {
      clearTimeout(timer);
    }
  }

  async function downloadProjectCopy() {
    if (MaweBoot.SERVER_CONFIG?.sampleSession) {
      const epoch = MaweProjectLoad.projectBindingEpoch;
      const generation = MaweState.projectLoadGeneration;
      const current = () => epoch === MaweProjectLoad.projectBindingEpoch && generation === MaweState.projectLoadGeneration;
      try {
        let handle = null;
        if (MaweHost.files.hasSavePicker()) {
          try {
            handle = await MaweHost.files.pickSaveFile({
              suggestedName: `${MaweBoot.FILENAME_BASE}.mosp`,
              types: [{ description: 'MOSE 工程文件', accept: { 'application/json': ['.mosp', '.json'] } }],
            });
          } catch (error) {
            if (error?.name === 'AbortError') return false;
            // Only picker failures fall back. Once writing starts its outcome
            // may be ambiguous, so never dispatch a second copy on write error.
          }
        }
        if (!current()) return false;
        await prepareSampleMedia(current);
        const json = MaweJsonRepair.buildJson({ forFileExport: true });
        if (handle) {
          await MaweHost.files.writeBlob(handle, () => {
            if (!current()) throw new DOMException('工程已切换', 'AbortError');
            return new Blob([json], { type: 'application/json;charset=utf-8' });
          });
          return current();
        }
        return await MaweExportTimeline.downloadFile(json, `${MaweBoot.FILENAME_BASE}.mosp`, 'application/json', {
          desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
        }, { usePicker: false });
      } catch (error) {
        if (current() && error?.name !== 'AbortError') MaweHint.flashHint(`保存失败：${error?.message || error}`, 'warning', { error });
        return false;
      }
    }
    const epoch = MaweProjectLoad.projectBindingEpoch;
    const generation = MaweState.projectLoadGeneration;
    const result = await MaweExportTimeline.downloadFile(MaweJsonRepair.buildJson({ forFileExport: true }), `${MaweBoot.FILENAME_BASE}.mosp`, 'application/json', {
      desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
    });
    if (result && epoch === MaweProjectLoad.projectBindingEpoch && generation === MaweState.projectLoadGeneration) {
      MaweHint.flashHint(translatedEditorText('已请求导出副本，当前工程未切换。'), 'success');
    }
    return result;
  }

  async function exportProjectToFile() {
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    return downloadProjectCopy();
  }

  // 另存为：打开系统文件浏览对话框把工程文件保存到用户选择的位置。
  // 与「导出工程」的区别：保存成功后当前工程名跟随新文件（标题、导出默认名随之更新），
  // 且后续 Ctrl(Cmd)+S / 自动保存都写回这个新选定的文件。
  async function saveProjectAsToFile() {
    const epoch = MaweProjectLoad.projectBindingEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => epoch === MaweProjectLoad.projectBindingEpoch && generation === MaweState.projectLoadGeneration;
    if (MaweState.projectLoadPending) return false;
    prepareWaveformDragForSave(false);
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
    MaweCuePanel.commitCuePanelEdit();
    // 波形快速编辑气泡的待提交文字先落盘提交（幂等）；原生保存路径的
    // 同样处理在 writeBlob 回调里的 flushInlineEditsForSave。
    MaweCoreState.waveformEditor?.commitCueQuickEdit?.();
    const suggested = `${MaweBoot.FILENAME_BASE}.mosp`;
    try {
      // 无原生保存对话框的浏览器：退化为普通下载（文件名不可考，标题保持不变）。
      if (!MaweHost.files.hasSavePicker()) {
        return downloadProjectCopy();
      }
      const handle = await MaweHost.files.pickSaveFile({
        suggestedName: suggested,
        types: [{ description: 'MOSE 工程文件', accept: { 'application/json': ['.mosp', '.json'] } }],
      });
      if (!current()) return false;
      await prepareSampleMedia(current);
      let fingerprint, contentFingerprint;
      await MaweHost.files.writeBlob(handle, () => {
        if (!current()) throw new DOMException('工程已切换', 'AbortError');
        // A new drag can start while the picker or writable stream is pending.
        prepareWaveformDragForSave(false);
        flushInlineEditsForSave();
        const projectJson = MaweJsonRepair.buildJson({ forFileExport: true });
        fingerprint = projectSaveFingerprint();
        contentFingerprint = MaweState.segmentsFingerprint();
        return new Blob([projectJson], { type: 'application/json;charset=utf-8' });
      });
      if (!current()) return false;
      MaweServerSave.projectFileHandle = handle;
      markProjectSaved(handle.name, null, { fingerprint, contentFingerprint });
      MaweServerSave.configureServerSaveControls();
      MaweServerSave.scheduleAutoSave();
      return true;
    } catch (error) {
      if (!current()) return false;
      if (error && error.name === 'AbortError') return false;  // 用户取消保存对话框
      MaweHint.flashHint(`保存失败：${error?.message || error}`, 'warning', { error });
      return false;
    }
  }



  const mediaNameEl = document.getElementById('media-name');
  function mediaCopyTarget() {
    const reference = String(MaweBoot.DATA.media || '');
    const filename = mediaNameEl?.classList.contains('empty')
      ? reference.split(/[\\/]/).at(-1) || ''
      : mediaNameEl?.textContent || '';
    if (!filename.trim()) return null;
    // A browser-local replacement cannot reuse the old server media path.
    if (window.MaweProjectMediaInputs?.currentMediaBlobUrl) return { filename, path: window.MaweProjectMediaInputs.nativeMediaReference || '' };
    const path = MaweBoot.SERVER_CONFIG?.autoLoadedMediaPath
      || (/^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(reference) ? reference : '');
    return { filename, path };
  }

  const mediaPathHelp = '浏览器不提供拖入文件的目录。若媒体不在工程旁，请在 Launcher 中选择该媒体并勾选「记住关联，更新工程文件」。';
  let nativeMediaSession = null;
  let selectingReplacement = false;
  function connectMediaPicker(session) {
    nativeMediaSession = session;
    updateMediaCopyHint();
  }
  function updateMediaBindingHint() {
    const state = document.getElementById('media-link-state');
    const action = document.getElementById('media-link-action');
    if (!state || !action) return;
    const blob = Boolean(window.MaweProjectMediaInputs?.currentMediaBlobUrl);
    const located = blob && Boolean(window.MaweProjectMediaInputs?.nativeMediaReference);
    const missing = !blob && Boolean(MaweBoot.DATA.media) && mediaNameEl?.classList.contains('empty');
    const persisted = located && writtenMedia?.url === global.MaweProjectMediaInputs.currentMediaBlobUrl
      && writtenMedia.path === global.MaweProjectMediaInputs.nativeMediaReference
      && writtenMedia.epoch === MaweProjectLoad.projectBindingEpoch && writtenMedia.handle === MaweServerSave.projectFileHandle;
    const serverMedia = !blob && !missing && Boolean(MaweBoot.SERVER_CONFIG?.autoLoadedMediaPath);
    const label = persisted ? '媒体路径已写入工程' : located ? '媒体已定位 · 路径未保存' : blob ? '媒体仅本次预览'
      : missing ? '媒体未连接' : serverMedia ? '已连接本地媒体' : mediaNameEl?.classList.contains('empty') ? '未载入媒体' : '媒体已加载';
    const detail = located && !persisted ? '请保存工程以记录定位的媒体路径。' : persisted ? '完整路径已选定；重新打开工程后可使用服务器媒体工具。'
      : blob ? mediaPathHelp
      : missing ? '可以继续编辑字幕，也可以重新选择原始音视频。' : '';
    state.hidden = !label;
    state.textContent = translatedEditorText(label);
    state.title = translatedEditorText(detail);
    action.hidden = selectingReplacement || !(blob && !located || missing);
    action.textContent = translatedEditorText(missing ? '选择媒体' : !nativeMediaSession ? '如何保留路径'
      : MaweServerSave.projectSaveTargetEnabled() ? '定位并绑定原文件' : '定位原文件');
    action.title = translatedEditorText(detail);
    window.MaweBurnVideoExport?.syncButton?.();
  }

  // Explicit relink only: verify every byte without loading the whole media into RAM.
  // Protocol: SHA-256(previous 32-byte digest || each successive 4 MiB block).
  async function mediaContentProof(file, current) {
    const blockSize = 4 * 1024 * 1024;
    const input = new Uint8Array(32 + blockSize);
    let digest = new Uint8Array(32);
    for (let offset = 0; offset < file.size; offset += blockSize) {
      if (!current()) throw new DOMException('工程已切换', 'AbortError');
      const block = new Uint8Array(await file.slice(offset, offset + blockSize).arrayBuffer());
      input.set(digest);
      input.set(block, 32);
      digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input.subarray(0, 32 + block.length)));
    }
    return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  }

  document.getElementById('media-link-action')?.addEventListener('click', async () => {
    const inputs = window.MaweProjectMediaInputs;
    if (!inputs?.currentMediaBlobUrl) { inputs?.loadMediaFileInput?.click(); return; }
    if (selectingReplacement) return;
    if (!nativeMediaSession) {
      MaweHint.flashHint(translatedEditorText(mediaPathHelp), 'warning', { durationMs: 12000 });
      return;
    }
    const url = inputs.currentMediaBlobUrl;
    const epoch = MaweProjectLoad.projectBindingEpoch;
    const current = () => url === inputs.currentMediaBlobUrl && epoch === MaweProjectLoad.projectBindingEpoch;
    selectingReplacement = true;
    updateMediaBindingHint();
    try {
      for (let remaining = 100; MaweServerSave.projectSaveInFlight && remaining > 0; remaining--) {
        await new Promise(resolve => setTimeout(resolve, 50));
        if (!current()) return;
      }
      if (MaweServerSave.projectSaveInFlight) throw new Error('工程正在保存，请稍后重试');
      if (MaweServerSave.serverProjectSavingEnabled() && MaweBoot.SERVER_CONFIG.autoLoadedMediaPath) {
        if (!await saveCurrentProject({ silent: true }) || !current()) return;
      }
      const reference = MaweBoot.DATA.browser_media_reference;
      const file = inputs.localMediaFile;
      const contentProof = file?.size > 64 * 1024 && reference?.sample_sha256 ? await mediaContentProof(file, current) : undefined;
      if (!current()) return;
      const result = await MaweHint.withLauncherPickerHint('请在 Launcher 中选择刚导入的同一份音视频文件。', async () => {
        const response = await MaweHost.server.fetch('/api/project/native-media-reference', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken, nativeSession: nativeMediaSession,
            ...MaweServerSave.currentServerBinding, language: window.MAWE_I18N?.language === 'en' ? 'en' : 'zh',
            name: inputs.localMediaName, size: inputs.localMediaSize,
            modified_ms: reference?.modified_ms,
            sample_sha256: reference?.sample_sha256, content_blocks_sha256: contentProof }),
        });
        const data = await response.json();
        if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
        return data;
      });
      if (!current() || result.cancelled || !result.path) return;
      inputs.nativeMediaReference = result.path;
      delete MaweBoot.DATA.browser_media_reference;
      MaweBoot.DATA.media = result.path;
      MaweServerSave.projectImportDirty = true;
      MaweServerSave.configureServerSaveControls();
      updateProjectDirtyIndicator();
      updateMediaBindingHint();
      const saved = MaweServerSave.projectSaveTargetEnabled() && await saveCurrentProject({ silent: true });
      if (current()) {
        if (!saved) MaweServerSave.scheduleAutoSave();
        MaweHint.flashHint(translatedEditorText(saved ? '工程已保存，媒体路径已记录。' : '媒体已定位；请保存工程以记录新路径。'), 'success');
      }
    } catch (error) {
      if (current()) MaweHint.flashHint(translatedEditorText(error.message), 'warning');
    } finally {
      selectingReplacement = false;
      updateMediaCopyHint();
    }
  });

  function updateMediaCopyHint() {
    updateMediaBindingHint();
    if (!mediaNameEl) return;
    const target = mediaCopyTarget();
    mediaNameEl.disabled = !target;
    mediaNameEl.title = target
      ? translatedEditorText(target.path ? '点击复制媒体完整路径' : '点击复制媒体文件名')
      : '';
  }

  mediaNameEl?.addEventListener('click', () => {
    const target = mediaCopyTarget();
    if (!target) return;
    MaweExportTimeline.copyText(target.path || target.filename,
      translatedEditorText(target.path ? '已复制媒体完整路径' : '已复制媒体文件名'));
  });



  const jsonNameEl = document.getElementById('json-name');
  jsonNameEl?.addEventListener('click', () => {
    if (jsonNameEl.classList.contains('empty')) return;
    const filename = jsonNameEl.textContent;
    if (!filename.trim()) return;
    const path = boundProjectPath();
    MaweExportTimeline.copyText(path || filename,
      translatedEditorText(path ? '已复制工程完整路径' : '已复制工程文件名'));
  });



  function translatedEditorText(text) {
    return window.MAWE_I18N?.translateText?.(text) || text;
  }

  // 脏态指示：事件驱动 + O(1) 轮询兜底 + 语言切换重译标题。dirty 事件由
  // editor-state 的 markProjectDirty() 触发（changes 标志与各编辑路径收口），
  // 保存完成走 markProjectSaved 的直接刷新（清洁态即时）。轮询只比较
  // projectDirtyEpoch（O(1) 自愈），绝不在此做 hasProjectChanges 的 O(N) 扫描；
  // 指纹等重判定只允许出现在事件回调驱动的 updateProjectDirtyIndicator 里。
  // 仅浏览器页面环境启动（vm 单测环境无定时器/document 事件全局，恢复/保存
  // 流程测试不依赖；编辑器页面常驻，无需清除）。
  if (typeof window !== 'undefined' && typeof MaweState?.onProjectDirtyChange === 'function') {
    MaweState.onProjectDirtyChange(() => updateProjectDirtyIndicator());
  }
  if (typeof window !== 'undefined' && typeof window.setInterval === 'function'
      && typeof MaweState?.getProjectDirtyEpoch === 'function') {
    let lastSeenDirtyEpoch = MaweState.getProjectDirtyEpoch();
    window.setInterval(() => {
      const epoch = MaweState.getProjectDirtyEpoch();
      if (epoch === lastSeenDirtyEpoch) return;
      lastSeenDirtyEpoch = epoch;
      updateProjectDirtyIndicator();
    }, 1000);
    document.addEventListener('mawe:languagechange', updateProjectDirtyIndicator);
    document.addEventListener('mawe:languagechange', updateMediaCopyHint);
  }

global.MaweProjectSave = Object.freeze({
markProjectSaved,
saveProjectToServer,
saveProjectToHandle,
saveCurrentProject,
saveProjectAsToFile,
exportProjectToFile,
inlineEditHasUncommittedText,
 updateProjectDirtyIndicator,
 updateMediaCopyHint, connectMediaPicker,
 get canLocateBurnSource() { return Boolean(nativeMediaSession) && !selectingReplacement; },
mediaNameEl,
jsonNameEl,
translatedEditorText
});
})(typeof window !== 'undefined' ? window : globalThis);
}

export function translatedEditorText(...args) { return window.MaweProjectSave.translatedEditorText(...args); }
export function saveCurrentProject(...args) { return window.MaweProjectSave.saveCurrentProject(...args); }
export function saveProjectAsToFile(...args) { return window.MaweProjectSave.saveProjectAsToFile(...args); }
export function updateProjectDirtyIndicator(...args) { return window.MaweProjectSave.updateProjectDirtyIndicator(...args); }
export function saveProjectToServer(...args) { return window.MaweProjectSave.saveProjectToServer(...args); }
export function inlineEditHasUncommittedText(...args) { return window.MaweProjectSave.inlineEditHasUncommittedText(...args); }
