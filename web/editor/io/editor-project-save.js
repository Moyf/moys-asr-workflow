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
import { initRecoveryDrafts } from './editor-recovery-drafts.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export let MaweProjectSave;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
export function initMaweProjectSave() {
let recoveryDrafts;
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

let mainCueIndexForPoll;

/** @param {number} [editedMainCueIndex] */
function updateProjectDirtyIndicator(editedMainCueIndex, cachedOnly = false) {
 recoveryDrafts?.refresh();
const jsonEl = document.getElementById('json-name');
if (!jsonEl || jsonEl.classList.contains('empty')) {
  mainCueIndexForPoll = undefined;
  return;
}
const hasCueHint = editedMainCueIndex !== undefined;
const changedText = hasCueHint && MaweState.savedMainCueTextDiffers(editedMainCueIndex, { cachedOnly });
if (hasCueHint && !cachedOnly) mainCueIndexForPoll = changedText ? editedMainCueIndex : undefined;
const dirty = changedText || Boolean(MaweServerSave?.hasUnsavedProjectChanges?.());
if (!dirty) mainCueIndexForPoll = undefined;
jsonEl.classList.toggle('dirty', dirty);
if (!String(jsonEl.textContent || '').trim()) return;
const action = boundProjectPath() ? '点击复制工程完整路径' : '点击复制工程文件名';
const text = dirty ? `有未保存的修改；${action}` : action;
jsonEl.title = MAWE_I18N?.translateText?.(text) || text;
jsonEl.onclick = copyProjectName;
}

// Other dirty-state subscribers still receive every notification.
let batchingDirtyIndicator = false;
/** @template T @param {() => T} edit @param {number} [editedMainCueIndex] */
function batchDirtyIndicatorUpdates(edit, editedMainCueIndex) {
  if (batchingDirtyIndicator) return edit();
  const before = MaweState.getProjectDirtyEpoch();
  batchingDirtyIndicator = true;
  try {
    return edit();
  } finally {
    batchingDirtyIndicator = false;
    if (MaweState.getProjectDirtyEpoch() !== before) {
      try { updateProjectDirtyIndicator(editedMainCueIndex); } catch (error) {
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

  async function saveProjectToServer({ silent = false, backupOnly = false, filename = null, closing = false } = {}) {
    if (MaweServerSave.requiresMigrationSaveAs && filename === null) {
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
if (!prepareWaveformDragForSave(silent, backupOnly)) return false;
flushInlineEditsForSave();
const projectJson = buildProjectJsonForSave();
if (projectJson === null) return false;
const contentEpoch = MaweState.projectEpoch;
const contentFingerprint = MaweState.projectFingerprint(JSON.parse(projectJson));
MaweServerSave.projectSaveInFlight = true;
try {
const saveUrl = MaweBoot.SERVER_CONFIG.saveUrl;
      const response = await MaweHost.server.fetch(saveUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
           project: JSON.parse(projectJson), filename,
           createNew: Boolean(filename),
          bindingGeneration: MaweBoot.SERVER_CONFIG.bindingGeneration,
          sourceMediaId: MaweBoot.SERVER_CONFIG.sourceMediaId,
          backupOnly,
           backupLimit: !filename && MaweSettings.EDITOR_SETTINGS.projectBackupEnabled && (backupOnly || !silent)
            ? MaweSettings.EDITOR_SETTINGS.projectBackupLimit : null,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.ok) {
        throw new Error(result.error || `服务器返回 ${response.status}`);
       }
       if (!current()) return false;
       if (filename !== null) {
         MaweServerSave.adoptServerProjectBinding(result);
         const config = MaweBoot.SERVER_CONFIG;
         config.bindingGeneration = result.bindingGeneration;
         config.sourceMediaId = result.sourceMediaId;
         config.thumbnailBinding = result.thumbnailBinding;
         MaweCoreState.waveformEditor?.setThumbnailBinding(result.thumbnailBinding);
         if (config.projectFilePath) {
           config.projectFilePath = config.projectFilePath.replace(/[^\\/]+$/, () => result.filename);
         }
         MaweServerSave.requiresMigrationSaveAs = false;
         MaweServerSave.configureServerSaveControls();
         MaweServerSave.scheduleAutoSave();
       }
       if (!backupOnly) markProjectSaved(result.filename, result.backup, { silent, contentFingerprint, epoch: contentEpoch });
      return true;
    } catch (error) {
      if (!current()) return false;
      const detail = error?.message || error;
      MaweServerSave.showProjectSaveError(detail);
      // A stale browser tab can outlive the localhost process (the browser reports
      // ERR_CONNECTION_REFUSED). Offer a real file save so Ctrl+S never strands
      // completed edits, while making clear that the bound JSON was not overwritten.
       if (filename === null && !silent && !closing && error instanceof TypeError
           && editorDialogs.confirm('无法连接本地编辑器服务器。是否改为导出工程文件，以免丢失改动？')) {
         if (recoveryDrafts) {
           await downloadProjectCopy({ failedSave: true });
           return false;
         }
        prepareWaveformDragForSave(false);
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
    if (recoveryDrafts || MaweBoot.SERVER_CONFIG?.recoveryDraftUrl) {
      if (!silent) MaweHint.flashHint('浏览器文件句柄不能安全保存到本机工程。请从 Launcher 按路径打开工程后保存；当前修改仍在编辑器中。', 'warning');
      return false;
    }
    const bindingEpoch = MaweProjectLoad.projectBindingEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => bindingEpoch === MaweProjectLoad.projectBindingEpoch
      && contentEpoch === MaweState.projectEpoch && generation === MaweState.projectLoadGeneration;
    if (MaweState.projectLoadPending) return false;
    if (!MaweServerSave.projectFileHandle) return false;
if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
if (!prepareWaveformDragForSave(silent)) return false;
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



  // The cue panel can still contain the pre-drag time while the waveform
  // previews new values. Never flush it or serialize that unfinished gesture.
  function prepareWaveformDragForSave(silent, backupOnly = false) {
    const waveform = MaweCoreState.waveformEditor;
    const drag = waveform?.drag;
    if (!drag) return true;
    if (silent || backupOnly) {
      if (!backupOnly) MaweServerSave.scheduleAutoSaveFlush();
      return false;
    }
    waveform.endCueDrag({ type: drag.changed ? 'pointerup' : 'pointercancel', pointerId: drag.pointerId, ...drag.lastPointerPosition });
    return true;
  }

  // 统一保存入口：句柄目标优先（最近一次新建/另存为选定的文件），否则写回服务器绑定工程。
  async function saveCurrentProject({ silent = false, requireConfirmedWrite = false, promptForFilename = null,
    closing = false, shouldContinue = () => true, waitForUser = action => action() } = {}) {
    if (!shouldContinue()) return false;
    if (MaweState.projectLoadPending) return false;
    if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
    if (recoveryDrafts && !MaweServerSave.serverProjectSavingEnabled()) {
      if (!silent) await recoveryDrafts.capture({ flush: true });
      return false;
    }
    if (MaweServerSave.requiresMigrationSaveAs) {
      if (silent) return false;
      return saveProjectAsToFile({ requireConfirmedWrite, promptForFilename, closing, shouldContinue, waitForUser });
    }
    if (!MaweServerSave.projectFileHandle && !MaweServerSave.serverProjectSavingEnabled()) {
      return saveProjectToServer({ silent, closing });
    }
    // ASS positioning has its own preview and history transaction. The selected
    // writer handles any held waveform gesture before flushing inline edits.
    if (MaweAssCuePosition?.dragging) {
      if (silent) return false;
      MaweAssCuePosition.commitDrag();
    }
    if (!recoveryDrafts && MaweServerSave.projectFileHandle) return saveProjectToHandle({ silent });
    return saveProjectToServer({ silent, closing });
  }



  function isDesktopWebview() {
    const search = window.location?.search;
    return Boolean(search && new URLSearchParams(search).get('maw-webview') === '1');
  }

  function warnWebviewMigration() {
    if (!MaweServerSave.requiresMigrationSaveAs || !isDesktopWebview() || MaweHost.files.hasSavePicker()) return;
    const bound = MaweServerSave.serverProjectSavingEnabled();
    if (!bound && recoveryDrafts) return;
    const english = MAWE_I18N?.language === 'en';
    const message = bound
      ? (english
        ? 'This legacy project requires a new v2 file. Save As will create it next to the original.'
        : '旧工程需要另存为新的 v2 文件。「另存为」将在原工程旁创建新文件。')
      : (english
        ? 'This WebView cannot safely save a legacy project as v2 without its original path. Open it in the browser editor before making changes.'
        : '当前 WebView 缺少原工程路径，无法安全地另存为 v2。请先用浏览器编辑器打开，再进行修改。');
    MaweHint.flashHint(message, 'warning');
  }

  async function exportProjectToFile() {
    if (recoveryDrafts && isDesktopWebview()
        && MaweServerSave.requiresMigrationSaveAs && MaweServerSave.serverProjectSavingEnabled()) {
      return saveProjectAsToFile();
    }
    if (recoveryDrafts) return downloadProjectCopy();
    if (MaweServerSave.requiresMigrationSaveAs && isDesktopWebview()) {
      return saveProjectAsToFile();
    }
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    return MaweExportTimeline.downloadFile(MaweJsonRepair.buildJson({ forFileExport: true }), `${MaweBoot.FILENAME_BASE}.mosp`, 'application/json', {
      desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
    });
  }

  async function downloadProjectCopy({ requireConfirmedWrite = false, failedSave = false } = {}) {
    if (MaweState.projectLoadPending || MaweServerSave.projectCheckpointInFlight
        || (MaweServerSave.projectSaveInFlight && !failedSave)) return false;
    if (MaweAssCuePosition?.dragging) MaweAssCuePosition.commitDrag();
    prepareWaveformDragForSave(false);
    flushInlineEditsForSave();
    const project = buildProjectJsonForSave({ forFileExport: true });
    if (project === null) return false;
    if (MaweServerSave.requiresMigrationSaveAs && !MaweServerSave.serverProjectSavingEnabled()) {
      if (!recoveryDrafts) return false;
      MaweServerSave.projectSaveInFlight = true;
      try {
        return await recoveryDrafts.exportCopy(JSON.parse(project));
      } finally {
        MaweServerSave.projectSaveInFlight = false;
      }
    }
    const filename = `${MaweBoot.FILENAME_BASE || 'untitled'}_copy.mosp`;
    try {
      const dispatched = await MaweExportTimeline.downloadFile(project, filename, 'application/json', null, { usePicker: false });
      return requireConfirmedWrite && dispatched ? undefined : dispatched;
    } catch (error) {
      MaweServerSave.showProjectSaveError(error?.message || error);
      return false;
    }
  }

  // 另存为：打开系统文件浏览对话框把工程文件保存到用户选择的位置。
  // 与「导出工程」的区别：保存成功后当前工程名跟随新文件（标题、导出默认名随之更新），
  // 且后续 Ctrl(Cmd)+S / 自动保存都写回这个新选定的文件。
  async function saveProjectAsToFile({ requireConfirmedWrite = false, promptForFilename = null,
    closing = false, shouldContinue = () => true, waitForUser = action => action() } = {}) {
    if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
    const bindingEpoch = MaweProjectLoad.projectBindingEpoch;
    const contentEpoch = MaweState.projectEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => shouldContinue() && bindingEpoch === MaweProjectLoad.projectBindingEpoch
      && contentEpoch === MaweState.projectEpoch && generation === MaweState.projectLoadGeneration;
    if (MaweState.projectLoadPending) return false;
    if (recoveryDrafts && !MaweServerSave.serverProjectSavingEnabled()) return downloadProjectCopy({ requireConfirmedWrite });
    if (recoveryDrafts || (MaweServerSave.requiresMigrationSaveAs && isDesktopWebview() && !MaweHost.files.hasSavePicker())) {
      if (!MaweServerSave.serverProjectSavingEnabled()) {
        warnWebviewMigration();
        return false;
      }
      const message = MAWE_I18N?.language === 'en'
        ? 'Create a new project next to the original. Enter an unused .mosp filename:'
        : '在原工程旁创建新工程。请输入未使用的 .mosp 文件名：';
      const suffix = MaweServerSave.requiresMigrationSaveAs ? '_v2' : '_copy';
      const suggested = `${MaweBoot.FILENAME_BASE}${suffix}.mosp`;
      const filename = (promptForFilename ? await promptForFilename(message, suggested) : editorDialogs.prompt(message, suggested))?.trim();
      if (!filename || !current()) return false;
      if (MaweAssCuePosition?.dragging) MaweAssCuePosition.commitDrag();
      return saveProjectToServer({ filename, closing });
    }
    prepareWaveformDragForSave(false);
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
        const projectJson = buildProjectJsonForSave({ forFileExport: true });
        if (projectJson === null) return false;
        const dispatched = await MaweExportTimeline.downloadFile(projectJson, suggested, 'application/json', {
          desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
        }, { usePicker: false });
        return requireConfirmedWrite && dispatched ? undefined : dispatched;
      }
      const handle = await waitForUser(() => MaweHost.files.pickSaveFile({
        suggestedName: suggested,
        types: [{ description: 'MOSE 工程文件', accept: { 'application/json': ['.mosp', '.json'] } }],
      }));
      if (!current()) return false;
      if (MaweServerSave.requiresMigrationSaveAs) {
        const existing = await handle.getFile();
        if (!current()) return false;
        if (existing.size > 0) {
          MaweHint.flashHint('格式升级需要保存到新文件，请选择一个尚不存在的文件名；原工程未修改。', 'warning');
          return false;
        }
      }
      let contentFingerprint;
      await MaweHost.files.writeBlob(handle, () => {
        if (!current()) throw new DOMException('工程已切换', 'AbortError');
        // A new gesture can start while the picker or writable stream is pending.
        prepareWaveformDragForSave(false);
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

  if (MaweBoot.SERVER_CONFIG?.recoveryDraftUrl) {
    recoveryDrafts = initRecoveryDrafts((flush) => {
      if (MaweAssCuePosition?.dragging) {
        if (!flush) return null;
        MaweAssCuePosition.commitDrag();
      }
      if (MaweCoreState.waveformEditor?.drag && !flush) return null;
      if (!flush) return MaweJsonRepair.projectSnapshot();
      prepareWaveformDragForSave(false);
      flushInlineEditsForSave();
      const project = buildProjectJsonForSave({ forFileExport: true });
      return project === null ? null : JSON.parse(project);
    }, () => inlineEditHasUncommittedText() || Boolean(MaweCoreState.waveformEditor?.drag || MaweAssCuePosition?.dragging));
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
      const editedMainCueIndex = mainCueIndexForPoll;
      mainCueIndexForPoll = undefined;
      updateProjectDirtyIndicator(editedMainCueIndex, true);
    }, 1000);
    document.addEventListener('mawe:languagechange', () => updateProjectDirtyIndicator());
    document.addEventListener('mawe:languagechange', updateMediaCopyHint);
  }

MaweProjectSave = Object.freeze({
  warnWebviewMigration,
  refreshRecoveryStatus: () => recoveryDrafts?.refresh(),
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
