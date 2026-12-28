import { editorDialogs } from '../../shared/editor-dialogs.js';
// 工程保存：服务器、文件句柄、另存为路径与脏标记清理。
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { commitCuePanelEdit, getCurrentCuePanelTarget, captureCuePanelTextEditSnapshot } from '../cues/editor-cue-panel.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweWordTiming } from '../cues/editor-word-timing.js';
import { applyTimedTextEdit } from '../cues/editor-timed-text-edit.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { MaweAssCuePosition } from '../styles/editor-wiring-ass-cue-position.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweExportTimeline } from './editor-export-timeline.js';
import { MaweJsonRepair } from './editor-json-repair.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweServerSave } from './editor-server-save.js';
import { MaweProjectMediaInputs } from './editor-project-media-inputs.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export let MaweProjectSave;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
export function initMaweProjectSave() {
function inlineEditHasUncommittedText() {
if (MaweCoreState.waveformEditor?.hasUncommittedCueQuickEdit?.()) return true;
const state = MaweInlineEdit.editingState || MaweInlineEdit.extensionEditingState;
if (!state) return false;
const segment = MaweInlineEdit.editingState ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[state.idx]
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
if (!MaweDom.cuePanel?.contains(document.activeElement)) commitCuePanelEdit();
else {
// Live panel text is already in the project, but timed labels are deferred until
// commit. Sync them before replacing the snapshot, while keeping the caret intact.
const target = getCurrentCuePanelTarget();
const snapshot = MaweCuePanelState.cuePanelTextEditSnapshot;
if (target?.kind === 'main' && snapshot?.kind === target.kind
    && snapshot.index === target.index && snapshot.trackId === target.trackId
    && target.segment.text !== snapshot.text) {
MaweWordTiming.syncTextChange(target.segment, snapshot.text);
MaweViewUpdates.invalidate({ waveform: 'overlay', preview: 'update' });
}
// Finalize the current transaction; subsequent typing begins a new one.
MaweCuePanelState.resetCuePanelEditState();
captureCuePanelTextEditSnapshot();
}
return;
}
const extension = Boolean(MaweInlineEdit.extensionEditingState);
const index = extension ? state.index : state.idx;
const track = extension ? MaweMultiSubtitleCore.getExtensionTrack(state.trackId) : null;
const segment = extension ? track?.segments[index] : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index];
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

/** @param {{silent?: boolean, contentFingerprint?: string, epoch?: number}} [options] */
function markProjectSaved(filename, backupName, options = {}) {
const { silent = false, contentFingerprint, epoch = MaweState.projectEpoch } = options;
// A success acknowledges exactly the bytes sent, never later edits or another project.
if (epoch !== MaweState.projectEpoch) return false;
MaweState.noteSavedSegments(contentFingerprint);
MaweState.markSaved();
MaweBoot.PROJECT_NAME = filename.replace(/\.(json|mosp)$/i, '');
MaweBoot.FILENAME_BASE = MaweBoot.PROJECT_NAME;
const jsonEl = document.getElementById('json-name');
if (jsonEl) {
jsonEl.textContent = filename;
jsonEl.classList.remove('empty');
}
updateProjectDirtyIndicator();
if (!silent) MaweHint.flashHint('保存成功！', 'success');
return true;
}

// 工程「未保存」指示：右上角文件名前加琥珀色圆点（CSS ::before，不进 textContent，
// 不影响点击复制），title 提示有未保存的修改。#json-name 在 i18n 的属性跳过名单里，
// title 需在此处按当前语言手动翻译；调用方为 markProjectDirty 事件回调（即时）、
// 保存完成的直接刷新与 O(1) 轮询兜底（见文件底部），回调内部按当前工程状态整体重算。
function boundProjectPath() {
const config = MaweBoot.SERVER_CONFIG;
// 浏览器文件句柄会接管保存目标，但不会也不应暴露本地路径。
return config?.canSave && !MaweState.projectLoadPending && !MaweServerSave.projectFileHandle
  && typeof config.projectFilePath === 'string'
  ? config.projectFilePath : '';
}

function copyProjectName() {
const jsonEl = document.getElementById('json-name');
if (!jsonEl || jsonEl.classList.contains('empty')) return;
const filename = String(jsonEl.textContent || '');
if (!filename.trim()) return;
const path = boundProjectPath();
const hint = translatedEditorText(path ? '已复制工程完整路径' : '已复制工程文件名');
const copied = () => MaweHint.flashHint(hint, 'success');
const failed = () => MaweHint.flashHint(translatedEditorText('复制失败，请检查剪贴板权限。'), 'warning');
try {
  const writeText = navigator.clipboard?.writeText;
  if (typeof writeText !== 'function') {
    failed();
    return;
  }
  Promise.resolve(writeText.call(navigator.clipboard, path || filename)).then(copied, failed);
} catch (_) {
  failed();
}
}

// 完整媒体路径仅由受信任 localhost 启动页下发。浏览器工程内容、播放器
// URL 与 File 可能是过期值，或本就不应把本机路径重新暴露给页面。
function mediaCopyTarget() {
const mediaEl = document.getElementById('media-name');
const reference = String(MaweBoot.DATA?.media || '');
const config = MaweBoot.SERVER_CONFIG;
const path = boundProjectPath() && !MaweProjectMediaInputs?.currentMediaBlobUrl
  && typeof config?.autoLoadedMediaPath === 'string' ? config.autoLoadedMediaPath : '';
const filename = (path || reference).split(/[\\/]/u).at(-1) || '';
if (!filename) return null;
return { filename, path };
}

function copyMediaName() {
const target = mediaCopyTarget();
if (!target) return;
const failed = () => MaweHint.flashHint(translatedEditorText('复制失败，请检查剪贴板权限。'), 'warning');
try {
  const writeText = navigator.clipboard?.writeText;
  if (typeof writeText !== 'function') return failed();
  const label = target.path ? '已复制媒体完整路径' : '已复制媒体文件名';
  Promise.resolve(writeText.call(navigator.clipboard, target.path || target.filename)).then(
    () => MaweHint.flashHint(translatedEditorText(label), 'success'), failed,
  );
} catch (_) {
  failed();
}
}

function updateMediaCopyHint() {
const mediaEl = document.getElementById('media-name');
if (!mediaEl) return;
const target = mediaCopyTarget();
mediaEl.title = target ? translatedEditorText(target.path ? '点击复制媒体完整路径' : '点击复制媒体文件名') : '';
mediaEl.onclick = target ? copyMediaName : null;
}

/** @typedef {number | {trackId: string, index: number}} EditedCueHint */
/** @type {EditedCueHint | undefined} */
let cueHintForPoll;

/** @param {EditedCueHint} [editedCue] */
function updateProjectDirtyIndicator(editedCue, cachedOnly = false) {
const jsonEl = document.getElementById('json-name');
if (!jsonEl || jsonEl.classList.contains('empty')) {
  cueHintForPoll = undefined;
  return;
}
// A mismatch proves a change. All other cases still require the full persistence check.
const hasCueHint = editedCue !== undefined;
const changedText = hasCueHint && MaweState.savedCueTextDiffers(editedCue, { cachedOnly });
if (hasCueHint && !cachedOnly) cueHintForPoll = changedText ? editedCue : undefined;
const dirty = changedText || Boolean(MaweServerSave?.hasUnsavedProjectChanges?.());
if (!dirty) cueHintForPoll = undefined;
jsonEl.classList.toggle('dirty', dirty);
if (!String(jsonEl.textContent || '').trim()) return;
const action = boundProjectPath() ? '点击复制工程完整路径' : '点击复制工程文件名';
const text = dirty ? `有未保存的修改；${action}` : action;
jsonEl.title = MAWE_I18N?.translateText?.(text) || text;
jsonEl.onclick = copyProjectName;
}

// Other dirty-state subscribers still receive every notification.
let batchingDirtyIndicator = false;
/** @template T @param {() => T} edit @param {EditedCueHint} [editedCue] */
function batchDirtyIndicatorUpdates(edit, editedCue) {
  if (batchingDirtyIndicator) return edit();
  const before = MaweState.getProjectDirtyEpoch();
  batchingDirtyIndicator = true;
  try {
    return edit();
  } finally {
    batchingDirtyIndicator = false;
    if (MaweState.getProjectDirtyEpoch() !== before) {
      try { updateProjectDirtyIndicator(editedCue); } catch (error) {
        window.console?.error?.('editor-project-save: dirty indicator failed', error);
      }
    }
  }
}



  // v2 validation runs before any I/O. Surface its cue/word repair actions
  // without writing invalid bytes or acknowledging the dirty checkpoint.
  function buildProjectJsonForSave(options) {
    try {
      return MaweJsonRepair.buildJson(options);
    } catch (error) {
      MaweServerSave.showProjectSaveError(error?.message || error);
      return null;
    }
  }

  async function saveProjectToServer({ silent = false, backupOnly = false } = {}) {
    if (MaweBoot.SERVER_CONFIG?.sampleSession) {
      if (!silent && !backupOnly) MaweHint.flashHint('示例工程不会保存，请使用另存为保留修改', 'warning');
      return false;
    }
    if (MaweServerSave.requiresMigrationSaveAs) {
      if (silent || backupOnly) return false;
      return saveProjectAsToFile();
    }
    const bindingEpoch = MaweProjectLoad.projectBindingEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => bindingEpoch === MaweProjectLoad.projectBindingEpoch
      && contentEpoch === MaweState.projectEpoch && generation === MaweState.projectLoadGeneration;
    if (MaweState.projectLoadPending) return false;
    if (backupOnly && (MaweServerSave.projectFileHandle || !MaweSettings.EDITOR_SETTINGS.projectBackupEnabled)) return false;
    if (!MaweServerSave.serverProjectSavingEnabled()) {
      if (!silent) MaweHint.flashHint('当前服务器未绑定工程；请先导出 .mosp，再重新打开该文件', 'invalid');
      return false;
    }
if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
if (!prepareGesturesForSave(silent, backupOnly)) return false;
flushInlineEditsForSave();
const projectJson = buildProjectJsonForSave();
if (projectJson === null) return false;
const contentEpoch = MaweState.projectEpoch;
const contentFingerprint = MaweState.projectFingerprint(JSON.parse(projectJson));
MaweServerSave.projectSaveInFlight = true;
try {
const saveUrl = MaweBoot.SERVER_CONFIG.saveUrl;
      const sourceId = MaweBoot.SERVER_CONFIG.sourceMediaId;
      const response = await MaweHost.server.fetch(saveUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project: JSON.parse(projectJson), filename: null,
          bindingGeneration: MaweBoot.SERVER_CONFIG.bindingGeneration,
          sourceMediaId: MaweBoot.SERVER_CONFIG.sourceMediaId,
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
      if (Number.isInteger(result.bindingGeneration) && bindingEpoch === MaweProjectLoad.projectBindingEpoch
          && sourceId === MaweBoot.SERVER_CONFIG.sourceMediaId) {
        MaweServerSave.acceptSavedBinding(result);
      }
      if (!current() || MaweServerSave.projectFileHandle) return false;
      if (!backupOnly) markProjectSaved(result.filename, result.backup, { silent, contentFingerprint, epoch: contentEpoch });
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
          && editorDialogs.confirm('无法连接本地编辑器服务器。是否改为导出工程文件，以免丢失改动？')) {
        const saved = await exportProjectToFile();
        if (saved && current()) MaweHint.flashHint('服务器未连接；工程已导出为 .mosp，请重新打开该文件后继续', 'success');
      }
      return false;
    } finally {
      MaweServerSave.projectSaveInFlight = false;
    }
  }



  // 把当前工程写回页面持有的浏览器文件句柄（新建工程 / 另存为选定的目标）。
  async function saveProjectToHandle({ silent = false } = {}) {
    const bindingEpoch = MaweProjectLoad.projectBindingEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => bindingEpoch === MaweProjectLoad.projectBindingEpoch
      && contentEpoch === MaweState.projectEpoch && generation === MaweState.projectLoadGeneration;
    if (MaweState.projectLoadPending) return false;
    if (!MaweServerSave.projectFileHandle) return false;
if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
if (!prepareGesturesForSave(silent)) return false;
flushInlineEditsForSave();
const projectJson = buildProjectJsonForSave({ forFileExport: true });
if (projectJson === null) return false;
const contentEpoch = MaweState.projectEpoch;
// The export copy may use an absolute media reference for its new directory.
// Acknowledge the equivalent runtime snapshot, captured before the async write.
const contentFingerprint = MaweState.projectFingerprint();
MaweServerSave.projectSaveInFlight = true;
try {
const handle = MaweServerSave.projectFileHandle;
await MaweHost.files.writeBlob(handle, () => new Blob([projectJson], { type: 'application/json;charset=utf-8' }));
if (!current() || handle !== MaweServerSave.projectFileHandle) return false;
return markProjectSaved(handle.name, null, { silent, contentFingerprint, epoch: contentEpoch });
    } catch (error) {
      if (!current()) return false;
      MaweHint.flashHint(`保存失败：${error?.message || error}`, 'warning', { error });
      return false;
    } finally {
      MaweServerSave.projectSaveInFlight = false;
    }
  }



  // Both preview gestures mutate the live segment before creating their undo entry.
  // Background writers must leave them cancellable; explicit writes finish them
  // before flushing panel text or capturing the project fingerprint.
  function prepareGesturesForSave(silent, backupOnly = false) {
    const waveform = MaweCoreState.waveformEditor;
    const drag = waveform?.drag;
    if (!drag && !MaweAssCuePosition?.dragging) return true;
    if (silent || backupOnly) {
      if (drag && !backupOnly) MaweServerSave.scheduleAutoSaveFlush();
      return false;
    }
    if (MaweAssCuePosition?.dragging) MaweAssCuePosition.commitDrag();
    if (drag) waveform.endCueDrag({ type: drag.changed ? 'pointerup' : 'pointercancel', pointerId: drag.pointerId, ...drag.lastPointerPosition });
    return true;
  }

  // 统一保存入口：句柄目标优先（最近一次新建/另存为选定的文件），否则写回服务器绑定工程。
  async function saveCurrentProject({ silent = false, requireConfirmedWrite = false } = {}) {
    if (MaweState.projectLoadPending) return false;
    if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
    if (MaweServerSave.requiresMigrationSaveAs) {
      if (silent) return false;
      return saveProjectAsToFile({ requireConfirmedWrite });
    }
    if (MaweServerSave.projectFileHandle) return saveProjectToHandle({ silent });
    return saveProjectToServer({ silent });
  }



  async function prepareSampleMedia(current) {
    const config = MaweBoot.SERVER_CONFIG;
    if (!config?.sampleSession || MaweProjectMediaInputs.currentMediaBlobUrl) return;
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

  async function exportProjectToFile() {
    if (MaweState.projectLoadPending) return false;
    prepareGesturesForSave(false);
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    flushInlineEditsForSave();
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
        if (handle) {
          await MaweHost.files.writeBlob(handle, () => {
            if (!current()) throw new DOMException('工程已切换', 'AbortError');
            prepareGesturesForSave(false);
            flushInlineEditsForSave();
            return new Blob([MaweJsonRepair.buildJson({ forFileExport: true })], { type: 'application/json;charset=utf-8' });
          });
          return current();
        }
        flushInlineEditsForSave();
        const json = buildProjectJsonForSave({ forFileExport: true });
        if (json === null) return false;
        return await MaweExportTimeline.downloadFile(json, `${MaweBoot.FILENAME_BASE}.mosp`, 'application/json', {
          desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
        }, { usePicker: false });
      } catch (error) {
        if (current() && error?.name !== 'AbortError') MaweHint.flashHint(`保存失败：${error?.message || error}`, 'warning', { error });
        return false;
      }
    }
    return MaweExportTimeline.downloadFile(MaweJsonRepair.buildJson({ forFileExport: true }), `${MaweBoot.FILENAME_BASE}.mosp`, 'application/json', {
      desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
    });
  }

  // 另存为：打开系统文件浏览对话框把工程文件保存到用户选择的位置。
  // 与「导出工程」的区别：保存成功后当前工程名跟随新文件（标题、导出默认名随之更新），
  // 且后续 Ctrl(Cmd)+S / 自动保存都写回这个新选定的文件。
  async function saveProjectAsToFile({ requireConfirmedWrite = false } = {}) {
    if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
    const bindingEpoch = MaweProjectLoad.projectBindingEpoch;
    const contentEpoch = MaweState.projectEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => bindingEpoch === MaweProjectLoad.projectBindingEpoch
      && contentEpoch === MaweState.projectEpoch && generation === MaweState.projectLoadGeneration;
    if (MaweState.projectLoadPending) return false;
    prepareGesturesForSave(false);
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
    commitCuePanelEdit();
    // 波形快速编辑气泡的待提交文字先落盘提交（幂等）；原生保存路径的
    // 同样处理在 writeBlob 回调里的 flushInlineEditsForSave。
    MaweCoreState.waveformEditor?.commitCueQuickEdit?.();
    const suggested = `${MaweBoot.FILENAME_BASE}${MaweServerSave.requiresMigrationSaveAs ? '_v2' : ''}.mosp`;
    MaweServerSave.projectSaveInFlight = true;
    try {
      // 无原生保存对话框的浏览器：退化为普通下载（文件名不可考，标题保持不变）。
      if (!MaweHost.files.hasSavePicker()) {
        await prepareSampleMedia(current);
        const projectJson = buildProjectJsonForSave({ forFileExport: true });
        if (projectJson === null) return false;
        const dispatched = await MaweExportTimeline.downloadFile(projectJson, suggested, 'application/json', {
          desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
        }, { usePicker: false });
        return requireConfirmedWrite && dispatched ? undefined : dispatched;
      }
      const handle = await MaweHost.files.pickSaveFile({
        suggestedName: suggested,
        types: [{ description: 'MOSE 工程文件', accept: { 'application/json': ['.mosp', '.json'] } }],
      });
      if (!current()) return false;
      if (MaweServerSave.requiresMigrationSaveAs) {
        const existing = await handle.getFile();
        if (!current()) return false;
        if (existing.size > 0) {
          MaweHint.flashHint('格式升级需要保存到新文件，请选择一个尚不存在的文件名；原工程未修改。', 'warning');
          return false;
        }
      }
      await prepareSampleMedia(current);
      let contentFingerprint;
      await MaweHost.files.writeBlob(handle, () => {
        if (!current()) throw new DOMException('工程已切换', 'AbortError');
        // A new gesture can start while the picker or writable stream is pending.
        prepareGesturesForSave(false);
        flushInlineEditsForSave();
        const projectJson = MaweJsonRepair.buildJson({ forFileExport: true });
        contentFingerprint = MaweState.projectFingerprint();
        return new Blob([projectJson], { type: 'application/json;charset=utf-8' });
      });
      if (!current()) return false;
      MaweServerSave.projectFileHandle = handle;
      MaweServerSave.requiresMigrationSaveAs = false;
      markProjectSaved(handle.name, null, { contentFingerprint, epoch: contentEpoch });
      MaweServerSave.configureServerSaveControls();
      MaweServerSave.scheduleAutoSave();
      return true;
    } catch (error) {
      if (!current()) return false;
      if (error && error.name === 'AbortError') return false;  // 用户取消保存对话框
      MaweServerSave.showProjectSaveError(error?.message || error, error);
      return false;
    } finally {
      MaweServerSave.projectSaveInFlight = false;
    }
  }



  // Only the plain-text modal opts into apply-then-save. Application is synchronous;
  // after success the draft is gone, so failed/cancelled I/O never reapplies it.
  async function saveTimedTextEditFromShortcut({ saveAs = false } = {}) {
    if (MaweState.projectLoadPending || MaweServerSave.projectSaveInFlight
        || MaweServerSave.projectCheckpointInFlight) {
      MaweHint.flashHint('工程正在处理，草稿已保留，未应用或保存，请稍后重试', 'warning');
      return;
    }
    const outcome = applyTimedTextEdit({ allowUnchanged: true });
    if (!outcome) return;
    const epoch = MaweState.projectEpoch;
    let saved = false;
    try {
      const options = { requireConfirmedWrite: true };
      saved = await (saveAs ? saveProjectAsToFile(options) : saveCurrentProject(options));
    } catch (_) {
      // Preserve the applied transaction and dirty state even on an unexpected
      // host failure. The normal save paths already surface detailed errors.
    }
    if (epoch !== MaweState.projectEpoch || saved === true) return;
    const message = outcome === 'applied'
      ? (saved === undefined ? '编辑已应用，但无法确认工程是否保存，请检查下载结果' : '编辑已应用，但工程未保存')
      : (saved === undefined ? '无法确认工程是否保存，请检查下载结果' : '工程未保存');
    MaweHint.flashHint(message, 'warning');
  }


  const mediaNameEl = document.getElementById('media-name');



  const jsonNameEl = document.getElementById('json-name');



  function translatedEditorText(text) {
    return MAWE_I18N?.translateText?.(text) || text;
  }

  // 编辑后定时补查复用已建立的文字索引。索引失效或文字回改时检查整份工程。
  // 仅浏览器页面环境启动（vm 单测环境无定时器/document 事件全局，恢复/保存
  // 流程测试不依赖；编辑器页面常驻，无需清除）。
  if (typeof window !== 'undefined' && typeof MaweState?.onProjectDirtyChange === 'function') {
    MaweState.onProjectDirtyChange(() => {
      if (!batchingDirtyIndicator) updateProjectDirtyIndicator();
    });
  }
  if (typeof window !== 'undefined' && typeof window.setInterval === 'function'
      && typeof MaweState?.getProjectDirtyEpoch === 'function') {
    let lastSeenDirtyEpoch = MaweState.getProjectDirtyEpoch();
    window.setInterval(() => {
      const epoch = MaweState.getProjectDirtyEpoch();
      if (epoch === lastSeenDirtyEpoch) return;
      lastSeenDirtyEpoch = epoch;
      const editedCue = cueHintForPoll;
      cueHintForPoll = undefined;
      updateProjectDirtyIndicator(editedCue, true);
    }, 1000);
    document.addEventListener('mawe:languagechange', () => updateProjectDirtyIndicator());
    document.addEventListener('mawe:languagechange', updateMediaCopyHint);
  }

MaweProjectSave = Object.freeze({
markProjectSaved,
saveProjectToServer,
saveProjectToHandle,
saveCurrentProject,
saveProjectAsToFile,
saveTimedTextEditFromShortcut,
exportProjectToFile,
inlineEditHasUncommittedText,
updateProjectDirtyIndicator,
batchDirtyIndicatorUpdates,
copyProjectName,
copyMediaName,
updateMediaCopyHint,
mediaNameEl,
jsonNameEl,
translatedEditorText
});

  // 初始服务器页不会经过 applyCanonicalProject，仍需接管模板中的工程名点击。
  // 必须在 MaweProjectSave 门面发布后运行：脏态判定会通过该门面读取行内编辑状态。
  updateProjectDirtyIndicator();
  updateMediaCopyHint();
}

export function translatedEditorText(...args) { return MaweProjectSave.translatedEditorText(...args); }
export function saveCurrentProject(...args) { return MaweProjectSave.saveCurrentProject(...args); }
export function saveProjectAsToFile(...args) { return MaweProjectSave.saveProjectAsToFile(...args); }
export function updateProjectDirtyIndicator(...args) { return MaweProjectSave.updateProjectDirtyIndicator(...args); }
export function saveProjectToServer(...args) { return MaweProjectSave.saveProjectToServer(...args); }
export function inlineEditHasUncommittedText(...args) { return MaweProjectSave.inlineEditHasUncommittedText(...args); }
