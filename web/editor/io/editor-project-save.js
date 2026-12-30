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
import { MawePreviewAudio } from '../media/editor-preview-audio.js';
import { initRecoveryDrafts } from './editor-recovery-drafts.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
// Save As for a server-bound project only accepts a sibling filename.
export async function promptProjectFilename(message, suggested, operation = null) {
  if (operation?.cancelled || document.querySelector('.project-filename-dialog[open]')) return null;
  const dialog = document.createElement('dialog');
  if (operation) operation.dialog = dialog;
  dialog.id = operation ? 'editor-window-close-save-as' : 'editor-project-save-as';
  dialog.className = 'modal project-filename-dialog';
  dialog.setAttribute('aria-labelledby', 'project-filename-title');
  dialog.innerHTML = `
    <form method="dialog">
      <h3 id="project-filename-title"></h3>
      <label for="project-filename"></label>
      <input id="project-filename" type="text" autocomplete="off" spellcheck="false"
        aria-describedby="project-filename-hint" required autofocus>
      <p class="modal-hint" id="project-filename-hint"></p>
      <div class="actions">
        <button type="button" class="cancel"></button>
        <button type="submit" class="primary" value="save"></button>
      </div>
    </form>`;
  dialog.querySelector('h3').textContent = MAWE_I18N.t('ui.save.new.project.title');
  dialog.querySelector('label').textContent = MAWE_I18N.t('ui.save.new.project.filename');
  dialog.querySelector('p').textContent = message;
  const input = dialog.querySelector('input');
  input.value = suggested;
  const cancel = dialog.querySelector('button.cancel');
  cancel.textContent = MAWE_I18N.t('ui.cancel');
  cancel.addEventListener('click', () => dialog.close('cancel'));
  const save = /** @type {HTMLButtonElement} */ (dialog.querySelector('button.primary'));
  save.textContent = MAWE_I18N.t('ui.save');
  input.addEventListener('input', () => { save.disabled = !input.value.trim(); });
  document.body.append(dialog);
  const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
  try {
    dialog.showModal();
    input.setSelectionRange(0, suggested.replace(/\.mosp$/i, '').length);
    await closed;
    return !operation?.cancelled && dialog.returnValue === 'save' ? input.value : null;
  } finally {
    dialog.remove();
    if (operation?.dialog === dialog) operation.dialog = null;
  }
}

export function initMaweProjectSave() {
let recoveryDrafts;
function inlineEditHasUncommittedText() {
if (MaweCoreState.waveformEditor?.markerQuickEdit?.hasPendingName?.()) return true;
if (MaweCoreState.waveformEditor?.hasUncommittedCueQuickEdit?.()) return true;
const state = MaweInlineEdit.editingState || MaweInlineEdit.extensionEditingState;
if (!state) return false;
const segment = MaweInlineEdit.editingState ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[state.idx]
: MaweMultiSubtitleCore.getExtensionTrack(state.trackId)?.segments[state.index];
return Boolean(segment && state.textEl.innerText.replace(/\r\n?/g, '\n').trimEnd() !== segment.text);
}

// 保存正在输入的文字，但不结束行内编辑、不替换节点、不移动光标。
function flushInlineEditsForSave() {
MaweCoreState.waveformEditor?.markerQuickEdit?.commitName?.();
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
if (!silent) MaweHint.flashHint(MAWE_I18N.t('ui.saved'), 'success');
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
const hint = (path ? MAWE_I18N.t('ui.full.project.path.copied') : MAWE_I18N.t('ui.project.file.name.copied'));
const copied = () => MaweHint.flashHint(hint, 'success');
const failed = () => MaweHint.flashHint(MAWE_I18N.t('ui.could.not.copy.check.clipboard.permission'), 'warning');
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

// 完整路径只认受信任的启动页或 WebView2 为当前媒体返回的路径。
function mediaCopyTarget() {
const reference = String(MaweBoot.DATA?.media || '');
const config = MaweBoot.SERVER_CONFIG;
const path = MaweProjectMediaInputs?.currentMediaBlobUrl
  ? MaweProjectMediaInputs.nativeMediaPath || ''
  : boundProjectPath() && typeof config?.autoLoadedMediaPath === 'string' ? config.autoLoadedMediaPath : '';
const filename = (path || reference).split(/[\\/]/u).at(-1) || '';
if (!filename) return null;
return { filename, path };
}

function copyMediaName() {
const target = mediaCopyTarget();
if (!target) return;
const failed = () => MaweHint.flashHint(MAWE_I18N.t('ui.could.not.copy.check.clipboard.permission'), 'warning');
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
mediaEl.title = target ? (target.path ? MAWE_I18N.t('ui.click.to.copy.the.full.media.path') : MAWE_I18N.t('ui.click.to.copy.the.media.file.name')) : '';
mediaEl.onclick = target ? copyMediaName : null;
}

let mainCueIndexForPoll;

/** @param {number} [editedMainCueIndex] */
function updateProjectDirtyIndicator(editedMainCueIndex, cachedOnly = false) {
recoveryDrafts?.refresh();
if (blockedSave) saveBlocked(); // Retire actions belonging to a replaced project.
const jsonEl = document.getElementById('json-name');
if (!jsonEl || jsonEl.classList.contains('empty')) {
  mainCueIndexForPoll = undefined;
  return;
}
// A known mismatch proves the project is dirty. Never infer a clean project
// from equality or a stale index. Recheck the current row and checkpoint.
const index = editedMainCueIndex ?? mainCueIndexForPoll;
const changedText = index !== undefined && MaweState.savedMainCueTextDiffers(index, {
  cachedOnly: cachedOnly || editedMainCueIndex === undefined,
});
mainCueIndexForPoll = changedText ? index : undefined;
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

  let blockedSave = null;
  let saveSequence = 0;

  function clearSaveBlock() {
    if (blockedSave?.card) MaweHint.dismissHintCard(blockedSave.card, { animate: false });
    blockedSave = null;
  }

  function saveBlocked(silent = true) {
    if (!blockedSave) return false;
    if (blockedSave.session !== MaweState.projectEpoch || blockedSave.binding !== MaweProjectLoad.projectBindingEpoch
        || blockedSave.handle !== MaweServerSave.projectFileHandle) {
      clearSaveBlock();
      return false;
    }
    if (!silent && !blockedSave.card?.isConnected) showSaveBlock(blockedSave.title);
    return true;
  }

  function showSaveBlock(title) {
    clearSaveBlock();
    const block = { title, session: MaweState.projectEpoch, binding: MaweProjectLoad.projectBindingEpoch,
      handle: MaweServerSave.projectFileHandle, card: null };
    blockedSave = block;
    block.card = MaweHint.flashHint(translatedEditorText(title), 'warning', {
      durationMs: 0,
      contentBuilder(card) {
        card.classList.add('hint-project-error', 'hint-save-conflict');
        const header = document.createElement('div');
        header.className = 'hint-project-header';
        const label = document.createElement('strong');
        label.textContent = translatedEditorText(title);
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'hint-close';
        close.setAttribute('aria-label', MAWE_I18N.t('ui.dismiss.notification'));
        close.textContent = '×';
        close.addEventListener('click', () => MaweHint.dismissHintCard(card));
        header.append(label, close);
        const detail = document.createElement('div');
        detail.textContent = MAWE_I18N.t('ui.your.edits.are.still.here.saving.to.the.original.is');
        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'hint-project-action';
        action.textContent = MAWE_I18N.t('ui.save.a.copy');
        action.addEventListener('click', async () => {
          if (blockedSave !== block || !saveBlocked()) return;
          action.disabled = true;
          try { await saveProjectAsToFile(); } finally { action.disabled = false; }
        });
        card.append(header, detail, action);
      },
    });
  }

  function matchesReceipt(result, request) {
    const previous = result?.previousBinding;
    const sameBinding = !request.createNew && !previous && result?.bindingGeneration === request.bindingGeneration
      && result?.sourceMediaId === request.sourceMediaId;
    const rebound = previous && !request.backupOnly && request.saveRequestId
      && (request.createNew ? result.createdNew === true && result.filename === request.filename : !result.createdNew)
      && previous.bindingGeneration === request.bindingGeneration && previous.sourceMediaId === request.sourceMediaId
      && previous.contentRevision === request.contentRevision && result.bindingGeneration === request.bindingGeneration + 1
      && typeof result.sourceMediaId === 'string' && result.sourceMediaId && result.sourceMediaId !== request.sourceMediaId;
    return result?.ok === true && typeof result.filename === 'string'
      && result.saveRequestId === request.saveRequestId
      && (sameBinding || rebound)
      && result.committed === !request.backupOnly && typeof result.contentRevision === 'string'
      && result.contentRevision.length > 0 && (result.contentRevision === request.contentRevision) === request.backupOnly;
  }

  async function requestServerSave(request, current) {
    const config = MaweBoot.SERVER_CONFIG;
    const post = (url, body) => MaweHost.server.fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    try {
      const response = await post(config.saveUrl, request);
      const result = await response.json();
      if ((!response.ok && result?.ok === false) || (response.ok && matchesReceipt(result, request))) return result;
      throw new Error('无法确认保存结果');
    } catch (error) {
      // A connection loss after replace() is not a failed write. Ask once
      // about these exact bytes; never resend them or adopt a newer binding.
      if (!current() || request.backupOnly || !request.saveRequestId) throw error;
      const { saveRequestId, contentRevision, bindingGeneration, sourceMediaId } = request;
      try {
        const status = await post('/api/project/save-status', {
          saveRequestId, contentRevision, bindingGeneration, sourceMediaId, requestToken: config.requestToken,
        });
        const receipt = await status.json();
        if (status.ok && matchesReceipt(receipt, request)) return receipt;
      } catch { /* No trustworthy acknowledgement; keep the draft. */ }
      if (current()) showSaveBlock('无法确认保存结果');
      throw error;
    }
  }

  async function saveProjectToServer({ silent = false, backupOnly = false, filename = null, closing = false, draft = null } = {}) {
    if (MaweBoot.SERVER_CONFIG?.sampleSession) {
      if (!silent && !backupOnly) MaweHint.flashHint(MAWE_I18N.t('ui.the.sample.project.is.temporary.use.save.as.to.keep'), 'warning');
      return false;
    }
    if (filename === null && saveBlocked(silent || backupOnly)) return false;
    if (MaweServerSave.requiresMigrationSaveAs && filename === null) {
      if (silent || backupOnly) return false;
      return saveProjectAsToFile();
    }
    const bindingEpoch = MaweProjectLoad.projectBindingEpoch;
    const generation = MaweState.projectLoadGeneration;
    const sameProject = () => bindingEpoch === MaweProjectLoad.projectBindingEpoch && contentEpoch === MaweState.projectEpoch;
    const current = () => sameProject() && generation === MaweState.projectLoadGeneration;
    if (MaweState.projectLoadPending) return false;
    if (backupOnly && (MaweServerSave.projectFileHandle || !MaweSettings.EDITOR_SETTINGS.projectBackupEnabled)) return false;
    if (!draft && !MaweServerSave.serverProjectSavingEnabled()) {
      if (!silent) MaweHint.flashHint(MAWE_I18N.t('ui.the.current.server.has.no.bound.project.export.a'), 'invalid');
      return false;
    }
if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
if (!prepareGesturesForSave(silent, backupOnly)) return false;
flushInlineEditsForSave();
let project;
try {
  project = MaweJsonRepair.buildServerProject();
} catch (error) {
  MaweServerSave.showProjectSaveError(error?.message || error);
  return false;
}
const contentEpoch = MaweState.projectEpoch;
const contentFingerprint = backupOnly ? undefined : MaweState.projectCheckpoint(project);
MaweServerSave.projectSaveInFlight = true;
try {
      const config = MaweBoot.SERVER_CONFIG;
      const request = {
        project, filename, createNew: Boolean(filename),
        preserveAbsoluteMedia: !!MaweProjectMediaInputs.nativeMediaPath && project.media === MaweProjectMediaInputs.nativeMediaPath,
        bindingGeneration: config.bindingGeneration, sourceMediaId: config.sourceMediaId,
        contentRevision: config.contentRevision,
        saveRequestId: config.projectSwitchPageId && !backupOnly ? config.projectSwitchPageId + ':' + (++saveSequence) : undefined,
        backupOnly,
        backupLimit: !filename && MaweSettings.EDITOR_SETTINGS.projectBackupEnabled && (backupOnly || !silent)
          ? MaweSettings.EDITOR_SETTINGS.projectBackupLimit : null,
      };
      const result = draft
        ? await MaweServerSave.queueDraftSave({ ...request, contentRevision: null,
          draftSaveTicket: draft.ticket, requestToken: config.requestToken }, current, requestServerSave)
        : await requestServerSave(request, current);
      if (!result || !sameProject()) return false;
      // A failed open also advances the load generation. Keep an acknowledged
      // in-place write's revision and media binding, without clearing newer edits.
      if (!current() && (!result.ok || filename || backupOnly || MaweServerSave.projectFileHandle
          || config.contentRevision !== request.contentRevision || config.bindingGeneration !== request.bindingGeneration
          || config.sourceMediaId !== request.sourceMediaId)) return false;
      if (result.code === 'revision_conflict') {
        showSaveBlock('工程文件已更改');
        // Another tab may have advanced even the server binding. A local download
        // still preserves the edit, without acknowledging a write to either file.
        if (filename && !closing && editorDialogs.confirm(MAWE_I18N?.language === 'en'
          ? 'The server project has changed. Download your edits as a separate copy?'
          : '服务器工程已变化。要将本页修改下载为独立副本吗？')) {
          prepareGesturesForSave(false);
          flushInlineEditsForSave();
          const copy = buildProjectJsonForSave({ forFileExport: true });
          if (copy !== null) await MaweExportTimeline.downloadFile(copy, projectCopyName(), 'application/json', null, { usePicker: false });
        }
        return false;
      }
      if (!result.ok) {
        throw new Error(translatedEditorText(result.error || '写入失败，工程未保存。'));
      }
      if (!backupOnly) {
        if (result.previousBinding) {
          if (draft) {
            // Only the native dialog can supply this path. The old server project
            // may be unrelated to the draft and must not donate media permissions.
            Object.assign(config, { canSave: true, projectFilePath: draft.path,
              bindingGeneration: result.bindingGeneration, sourceMediaId: result.sourceMediaId,
              thumbnailBinding: '', thumbnailBaseReady: false, thumbnailAutoPending: false });
            MaweServerSave.projectCheckpointed = true;
          } else if (result.sourceDetached === false) {
            MaweServerSave.adoptServerProjectBinding(result);
            Object.assign(config, { bindingGeneration: result.bindingGeneration, sourceMediaId: result.sourceMediaId,
              thumbnailBinding: result.thumbnailBinding, thumbnailBaseReady: result.thumbnailBaseReady,
              thumbnailAutoPending: result.thumbnailAutoPending });
            MawePreviewAudio?.rebindAfterSave?.(result.previousBinding);
          } else if (!MaweServerSave.acceptSavedMediaDetach(result)) return false;
          MaweCoreState.waveformEditor?.setThumbnailBinding?.(config.thumbnailBinding);
        }
        if (result.createdNew) {
          clearSaveBlock();
          if (config.projectFilePath) {
            const path = config.projectFilePath.replace(/[^\\/]+$/, () => result.filename);
            config.projectFilePath = path;
            // The trusted picker or existing sibling directory owns the path.
            if (Array.isArray(config.recentProjects) && !result.warnings?.includes('recent_projects_failed')) {
              const others = config.recentProjects.filter(project => project.path !== path);
              config.recentProjects = [{ name: result.filename, path }, ...others].slice(0, config.recentProjectsLimit);
              MaweServerSave.configureRecentProjects();
            }
          }
          config.requiresMigrationSaveAs = MaweServerSave.requiresMigrationSaveAs = false;
          MaweServerSave.configureServerSaveControls();
          MaweServerSave.scheduleAutoSave();
        }
        config.contentRevision = result.contentRevision;
        if (result.previousBinding) document.dispatchEvent?.(new Event('mawe:projectbindingchange'));
        if (!current()) return false;
        const warnings = result.warnings || [];
        markProjectSaved(result.filename, result.backup, { silent: silent || warnings.length > 0, contentFingerprint, epoch: contentEpoch });
        if (warnings.includes('backup_failed')) MaweHint.flashHint(MAWE_I18N.t('ui.project.saved.but.the.version.backup.did.not.finish'), 'warning', { durationMs: 8000 });
        if (warnings.includes('recent_projects_failed')) MaweHint.flashHint(MAWE_I18N.t('ui.project.saved.but.recent.projects.could.not.be.updated'), 'warning', { durationMs: 8000 });
      }
      return true;
    } catch (error) {
      if (!current()) return false;
      const detail = error?.message || error;
      if (!saveBlocked()) MaweServerSave.showProjectSaveError(detail);
      // A stale browser tab can outlive the localhost process (the browser reports
      // ERR_CONNECTION_REFUSED). Offer a real file save so Ctrl+S never strands
      // completed edits. A download cannot acknowledge or overwrite the original.
      if (!filename && !silent && !closing && error instanceof TypeError
          && editorDialogs.confirm(MAWE_I18N.t('feedback.the.local.editor.server.is.unavailable.export.the.project'))) {
        prepareGesturesForSave(false);
        flushInlineEditsForSave();
        const saved = await MaweExportTimeline.downloadFile(MaweJsonRepair.buildJson({ forFileExport: true }), projectCopyName(), 'application/json', {
          desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
        }, { usePicker: false });
        if (saved && current()) MaweHint.flashHint(MAWE_I18N.t('ui.project.copy.download.started.please.check.your.downloads'), 'info');
      }
      return false;
    } finally {
      MaweServerSave.projectSaveInFlight = false;
    }
  }



  // 把当前工程写回页面持有的浏览器文件句柄（新建工程 / 另存为选定的目标）。
  async function saveProjectToHandle({ silent = false } = {}) {
    if (saveBlocked(silent)) return false;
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
const contentFingerprint = MaweState.projectCheckpoint();
MaweServerSave.projectSaveInFlight = true;
try {
const handle = MaweServerSave.projectFileHandle;
await MaweHost.files.writeBlob(handle, () => new Blob([projectJson], { type: 'application/json;charset=utf-8' }), { projectMode: 'bound' });
if (!current() || handle !== MaweServerSave.projectFileHandle) return false;
return markProjectSaved(handle.name, null, { silent, contentFingerprint, epoch: contentEpoch });
    } catch (error) {
      if (!current()) return false;
      if (error?.name === 'ProjectRevisionConflict' || error?.name === 'NotFoundError') {
        showSaveBlock('工程文件已更改');
        return false;
      }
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
  async function saveCurrentProject({ silent = false, requireConfirmedWrite = false, promptForFilename = null,
    closing = false, shouldContinue = () => true, waitForUser = action => action() } = {}) {
    if (!shouldContinue()) return false;
    if (MaweState.projectLoadPending) return false;
    if (MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return false;
    if (recoveryDrafts && !MaweServerSave.projectFileHandle && !MaweServerSave.serverProjectSavingEnabled()
        && (!MaweServerSave.requiresMigrationSaveAs || useRecoveryCopy())) {
      if (silent) return false;
      if (MaweServerSave.canPickDraftFile()) {
        return saveProjectAsToFile({ requireConfirmedWrite, promptForFilename, closing, shouldContinue, waitForUser });
      }
      await recoveryDrafts.capture({ flush: true });
      return false;
    }
    if (MaweServerSave.requiresMigrationSaveAs) {
      if (silent) return false;
      return saveProjectAsToFile({ requireConfirmedWrite, promptForFilename, closing, shouldContinue, waitForUser });
    }
    if (MaweServerSave.projectFileHandle) return saveProjectToHandle({ silent });
    return saveProjectToServer({ silent, closing });
  }

  function isDesktopWebview() {
    const search = typeof window !== 'undefined' && window.location?.search;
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

  function useRecoveryCopy() {
    return Boolean(recoveryDrafts && !MaweServerSave.projectFileHandle && !MaweBoot.SERVER_CONFIG?.sampleSession
      && (isDesktopWebview() || !MaweHost.files.hasSavePicker()));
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

  function projectCopyName() {
    return `${MaweBoot.FILENAME_BASE}${MaweServerSave.requiresMigrationSaveAs ? '_v2' : saveBlocked() ? '_copy' : ''}.mosp`;
  }

  async function exportProjectToFile() {
    if (MaweState.projectLoadPending) return false;
    if (!recoveryDrafts && isDesktopWebview() && MaweServerSave.requiresMigrationSaveAs && !MaweHost.files.hasSavePicker()) {
      warnWebviewMigration();
      return false;
    }
    if (useRecoveryCopy() && !MaweServerSave.serverProjectSavingEnabled()) return downloadProjectCopy();
    if (useRecoveryCopy() && MaweServerSave.requiresMigrationSaveAs) {
      if (isDesktopWebview()) return saveProjectAsToFile();
    }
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
          }, { projectMode: 'new' });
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
    return MaweExportTimeline.downloadFile(MaweJsonRepair.buildJson({ forFileExport: true }), projectCopyName(), 'application/json', {
      desc: 'MOSE 工程文件', types: { 'application/json': ['.mosp', '.json'] }
    }, { projectCopy: true });
  }

  async function downloadProjectCopy({ requireConfirmedWrite = false } = {}) {
    if (MaweState.projectLoadPending || MaweServerSave.projectCheckpointInFlight
        || MaweServerSave.projectSaveInFlight) return false;
    prepareGesturesForSave(false);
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
    if (!recoveryDrafts && isDesktopWebview() && MaweServerSave.requiresMigrationSaveAs && !MaweHost.files.hasSavePicker()) {
      warnWebviewMigration();
      return false;
    }
    if (useRecoveryCopy() && !MaweServerSave.serverProjectSavingEnabled()) {
      if (!MaweServerSave.canPickDraftFile()) return downloadProjectCopy({ requireConfirmedWrite });
      MaweServerSave.projectSaveInFlight = true;
      let draft;
      try {
        draft = await waitForUser(() => window.pywebview.api.editor_pick_draft_save(projectCopyName()));
        if (!draft || !current()) return false;
        if ('error' in draft || !draft.ticket || !draft.name || !draft.path) throw new Error('请选择新的 .mosp 工程文件');
      } catch (error) {
        if (current()) MaweServerSave.showProjectSaveError(MAWE_I18N.t('ui.write.failed.the.project.was.not.saved'), error);
        return false;
      } finally {
        MaweServerSave.projectSaveInFlight = false;
      }
      return saveProjectToServer({ filename: draft.name, draft, closing });
    }
    if (useRecoveryCopy()) {
      const message = MAWE_I18N.t('ui.save.new.project.folder');
      const suffix = MaweServerSave.requiresMigrationSaveAs ? '_v2' : '_copy';
      const suggested = `${MaweBoot.FILENAME_BASE}${suffix}.mosp`;
      let filename;
      MaweServerSave.projectSaveInFlight = true;
      try {
        filename = (await (promptForFilename || promptProjectFilename)(message, suggested))?.trim();
      } finally {
        MaweServerSave.projectSaveInFlight = false;
      }
      if (!filename || !current()) return false;
      return saveProjectToServer({ filename, closing });
    }
    prepareGesturesForSave(false);
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
    commitCuePanelEdit();
    // 波形快速编辑气泡的待提交文字先落盘提交（幂等）；原生保存路径的
    // 同样处理在 writeBlob 回调里的 flushInlineEditsForSave。
    MaweCoreState.waveformEditor?.commitCueQuickEdit?.();
    const suggested = projectCopyName();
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
      const handle = await waitForUser(() => MaweHost.files.pickSaveFile({
        suggestedName: suggested,
        types: [{ description: 'MOSE 工程文件', accept: { 'application/json': ['.mosp', '.json'] } }],
      }));
      if (!current()) return false;
      if (MaweServerSave.requiresMigrationSaveAs) {
        const existing = await handle.getFile();
        if (!current()) return false;
        if (existing.size > 0) {
          MaweHint.flashHint(MAWE_I18N.t('ui.upgrading.requires.a.new.file.choose.a.filename.that'), 'warning');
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
        contentFingerprint = MaweState.projectCheckpoint();
        return new Blob([projectJson], { type: 'application/json;charset=utf-8' });
      }, { projectMode: 'new' });
      if (!current()) return false;
      clearSaveBlock();
      MaweServerSave.projectFileHandle = handle;
      MaweServerSave.projectCheckpointed = true;
      MaweServerSave.requiresMigrationSaveAs = false;
      markProjectSaved(handle.name, null, { contentFingerprint, epoch: contentEpoch });
      MaweServerSave.configureServerSaveControls();
      MaweServerSave.scheduleAutoSave();
      return true;
    } catch (error) {
      if (!current()) return false;
      if (error && error.name === 'AbortError') return false;  // 用户取消保存对话框
      MaweServerSave.showProjectSaveError(translatedEditorText(error?.message || error), error);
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
      MaweHint.flashHint(MAWE_I18N.t('ui.the.project.is.busy.the.draft.was.not.applied'), 'warning');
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
    if (epoch !== MaweState.projectEpoch || saved === true || saveBlocked()) return;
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
      updateProjectDirtyIndicator(mainCueIndexForPoll, true);
    }, 1000);
    document.addEventListener('mawe:languagechange', () => updateProjectDirtyIndicator());
    document.addEventListener('mawe:languagechange', updateMediaCopyHint);
  }

  if (MaweBoot.SERVER_CONFIG?.recoveryDraftUrl) {
    recoveryDrafts = initRecoveryDrafts((flush) => {
      if (MaweAssCuePosition?.dragging) {
        if (!flush) return null;
        MaweAssCuePosition.commitDrag();
      }
      if (MaweCoreState.waveformEditor?.drag && !flush) return null;
      if (!flush) return MaweJsonRepair.projectSnapshot();
      prepareGesturesForSave(false);
      flushInlineEditsForSave();
      const project = buildProjectJsonForSave({ forFileExport: true });
      return project === null ? null : JSON.parse(project);
    }, () => inlineEditHasUncommittedText() || Boolean(MaweCoreState.waveformEditor?.drag || MaweAssCuePosition?.dragging));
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
