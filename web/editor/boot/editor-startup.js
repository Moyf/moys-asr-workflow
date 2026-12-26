import { MaweCueListAnchor } from '../cues/editor-cue-list-anchor.js';
import { renderAll } from '../cues/editor-cue-panel.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { MaweJsonRepair } from '../io/editor-json-repair.js';
import { MaweProjectSave } from '../io/editor-project-save.js';
import { MaweServerConnection } from '../io/editor-server-connection.js';
import { MaweServerSave } from '../io/editor-server-save.js';
import { MaweWaveformInit } from '../media/editor-waveform-init.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweProjectFontCheck } from '../styles/editor-project-font-check.js';
import { MaweDisplaySettings } from '../ui/editor-display-settings.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweGapRemoveUi } from '../ui/editor-gap-remove-ui.js';
import { MaweHelpPanel } from '../ui/editor-help-panel.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweSettingsPanels } from '../ui/editor-settings-panels.js';
import { MaweWorkspaces } from '../ui/editor-workspaces.js';
import { MaweBoot } from './editor-boot.js';
import { setOnboardingEditor } from './editor-boot.js';
import { updateSelectionCountText } from '../cues/editor-overlay-cue-selection.js';
import { applySearch } from '../cues/editor-search.js';
import { clearTemporaryVisibleSplitCues } from '../cues/editor-cue-elements.js';
import { captureCueListRenderAnchor, restoreCueListRenderAnchor } from '../cues/editor-cue-list-anchor.js';
import { syncTimelineGroupRanges } from '../cues/editor-text-cleanup.js';
import { syncProjectTimebaseAndBindingOffsets } from '../cues/editor-timeline.js';
import { enableForProjectMarkers } from '../markers/editor-marker-editing.js';
import { hasUnsavedProjectChanges } from '../io/editor-server-save.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweAssStorageWiring } from '../styles/editor-wiring-ass-storage.js';
import { MaweAssCuePosition } from '../styles/editor-wiring-ass-cue-position.js';
import { timedTextEditHasUnappliedChanges } from '../cues/editor-timed-text-edit.js';

export let MAWE_EDITOR_BRIDGE;

// Only the desktop host consumes this decision. Browser beforeunload remains unchanged.
let windowCloseOperation = null;
const cancelledWindowCloseIds = new Set();
const WINDOW_CLOSE_INTERNAL_TIMEOUT_MS = 15000;

function releaseWindowClose(operation) {
  if (windowCloseOperation !== operation) return;
  windowCloseOperation = null;
  document.body.inert = false;
  MaweServerSave.windowClosePending = false;
  MaweServerSave.scheduleAutoSaveFlush();
}

function cancelWindowClose(id) {
  cancelledWindowCloseIds.add(id);
  const operation = windowCloseOperation;
  if (!operation || operation.id !== id) return;
  operation.cancelled = true;
  operation.cancelWait?.();
  if (operation.dialog?.open) operation.dialog.close();
  releaseWindowClose(operation);
}

async function waitForCloseUser(operation, action) {
  if (operation.cancelled) return null;
  operation.waitingForUser = true;
  operation.pauseTimeout?.();
  try {
    return await action();
  } finally {
    operation.waitingForUser = false;
    operation.resumeTimeout?.();
  }
}

async function waitForCloseInternal(operation, action, en) {
  let timer = null;
  let finish;
  const interrupted = new Promise(resolve => { finish = resolve; });
  const pause = () => { if (timer !== null) clearTimeout(timer); timer = null; };
  const resume = () => {
    pause();
    if (!operation.cancelled && !operation.waitingForUser) {
      timer = setTimeout(() => finish({ timedOut: true }), WINDOW_CLOSE_INTERNAL_TIMEOUT_MS);
    }
  };
  operation.cancelWait = () => finish({ cancelled: true });
  operation.pauseTimeout = pause;
  operation.resumeTimeout = resume;
  resume();
  try {
    const result = await Promise.race([
      Promise.resolve().then(() => operation.cancelled ? undefined : action()).then(value => ({ value })), interrupted,
    ]);
    if (result.timedOut && !operation.cancelled) {
      cancelWindowClose(operation.id);
      MaweHint.flashHint(en ? 'Closing timed out. Your edits are still here; please retry.' : '关闭等待超时，编辑仍保留，请重试。', 'warning');
    }
    return result.value;
  } finally {
    pause();
    operation.cancelWait = null;
    operation.pauseTimeout = null;
    operation.resumeTimeout = null;
  }
}

async function promptWindowCloseFilename(operation, message, suggested, en) {
  if (operation.cancelled) return null;
  const dialog = document.createElement('dialog');
  operation.dialog = dialog;
  dialog.id = 'editor-window-close-save-as';
  dialog.className = 'modal';
  const label = document.createElement('label');
  label.textContent = message;
  label.style.display = 'block';
  const input = document.createElement('input');
  input.value = suggested;
  input.autofocus = true;
  input.style.display = 'block';
  input.style.marginTop = '8px';
  label.append(input);
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.style.gap = '8px';
  actions.style.marginTop = '12px';
  const cancel = document.createElement('button');
  cancel.textContent = en ? 'Cancel' : '取消';
  cancel.addEventListener('click', () => dialog.close('cancel'));
  const save = document.createElement('button');
  save.textContent = en ? 'Save' : '保存';
  save.addEventListener('click', () => dialog.close('save'));
  actions.append(cancel, save);
  dialog.append(label, actions);
  document.body.append(dialog);
  const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
  try {
    dialog.showModal();
    await closed;
    return !operation.cancelled && dialog.returnValue === 'save' ? input.value : null;
  } finally {
    dialog.remove();
    if (operation.dialog === dialog) operation.dialog = null;
  }
}

async function requestWindowClose(id = Symbol('local close')) {
  if (cancelledWindowCloseIds.has(id)) return false;
  const en = MAWE_I18N?.language === 'en';
  const busy = () => MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight
    || MaweState.projectLoadPending || MaweCoreState.waveformEditor?.drag
    || MaweAssCuePosition?.dragging;
  if (MaweServerSave.windowClosePending) return false;
  if (busy()) {
    MaweHint.flashHint(en ? 'Finish the current operation before closing.' : '请等当前操作结束后再关闭窗口。', 'warning');
    return false;
  }
  MaweServerSave.windowClosePending = true;
  const operation = { id, cancelled: false, accepted: false, dialog: null };
  windowCloseOperation = operation;
  let accepted = false;
  let dialog;
  try {
    MaweCoreState.waveformEditor?.commitCueQuickEdit?.();
    MaweCoreState.waveformEditor?.markerQuickEdit?.commitName?.();
    if (timedTextEditHasUnappliedChanges()) {
      MaweHint.flashHint(en ? 'Apply or discard the text editing draft first.' : '请先应用或放弃纯文本编辑草稿。', 'warning');
      return false;
    }
    if (!await waitForCloseInternal(operation, () => MaweAssStorageWiring.flushBeforeWindowClose(), en)) {
      if (operation.cancelled) return false;
      MaweHint.flashHint(en ? 'Save or resolve changes to the style library first.' : '请先保存样式库或处理样式冲突。', 'warning');
      return false;
    }
    if (operation.cancelled || busy()) return false;
    if (MaweServerSave.hasUnsavedProjectChanges()) {
      dialog = document.createElement('dialog');
      operation.dialog = dialog;
      dialog.id = 'editor-window-close';
      dialog.className = 'modal';
      dialog.setAttribute('aria-labelledby', 'editor-window-close-title');
      const title = document.createElement('h3');
      title.id = 'editor-window-close-title';
      title.textContent = en ? 'Save changes before closing?' : '关闭前保存工程修改？';
      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.style.gap = '8px';
      for (const [choice, label, style] of [
        ['discard', en ? 'Discard' : '不保存', 'danger'],
        ['cancel', en ? 'Cancel' : '取消', 'cancel'],
        ['save', en ? 'Save and close' : '保存并关闭', 'primary'],
      ]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.autofocus = choice === 'cancel';
        button.className = style;
        button.textContent = label;
        button.addEventListener('click', () => dialog.close(choice));
        actions.append(button);
      }
      dialog.append(title, actions);
      document.body.append(dialog);
      const closed = new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
      dialog.showModal();
      await closed;
      const choice = dialog.returnValue;
      dialog.remove();
      operation.dialog = null;
      dialog = null;
      if (operation.cancelled || busy()) return false;
      if (choice === 'save') {
        if (await waitForCloseInternal(operation, () => MaweProjectSave.saveCurrentProject({ requireConfirmedWrite: true,
          closing: true,
          shouldContinue: () => !operation.cancelled,
          waitForUser: action => waitForCloseUser(operation, action),
          promptForFilename: (message, suggested) => waitForCloseUser(operation,
            () => promptWindowCloseFilename(operation, message, suggested, en)) }), en) !== true
            || operation.cancelled
            || MaweServerSave.hasUnsavedProjectChanges()) return false;
      } else if (choice !== 'discard') return false;
    }
    if (operation.cancelled || busy()) return false;
    document.body.inert = true;
    accepted = true;
    operation.accepted = true;
    return true;
  } catch (error) {
    console.error('Editor close decision failed', error);
    if (!operation.cancelled) MaweHint.flashHint(en ? 'Could not finish closing. Your edits are still here; please retry.' : '关闭未完成，编辑仍保留，请重试。', 'warning');
    return false;
  } finally {
    dialog?.remove();
    if (!accepted) {
      releaseWindowClose(operation);
    }
  }
}

export function initMaweStartup() {
// === 启动 ===
MaweState.beginProjectSession();
MaweState.setSnapshotReader(MaweJsonRepair.currentProjectContent);
const timingBeforeStartup = MaweJsonRepair.projectTimingSignature(MaweBoot.DATA);
// 兜底：工程可能带有上游写入的 0 长/倒挂段、词时间码（旧版工具或异常识别结果），
// 加载时统一拉齐到至少 100ms，避免拆分后看不见字幕块、工程无法保存。
syncProjectTimebaseAndBindingOffsets(MaweBoot.DATA, { preferFrames: MaweBoot.DATA.timebase?.unit === 'frames' });
const repairedGroupReferenceCount = AsrEditorUtils.repairGroupReferenceIndices(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
const timingReport = {};
const repairedTimingCount = MaweJsonRepair.normalizeProjectTimings(MaweBoot.DATA, { preserveValid: true, report: timingReport });
// 服务器注入的工程里 markers 是 MOSP 包装对象（{schema, items}）；编辑器内部
// 统一用数组，写出文件时再经 markersToProjectField 包回。不在这里换掉的话，
// 轨道不渲染，且首次 markerList() 会把包装对象整个清掉。
MaweJsonRepair.setMarkerContainer(MaweBoot.DATA.markers);
MaweBoot.DATA.markers = AsrEditorUtils.normalizeMarkers(MaweBoot.DATA.markers);
// 带 markers 的工程（如 AI 整理产物）默认启用标记轨道，方便直接复核待确认项。
enableForProjectMarkers(MaweBoot.DATA.markers);
syncProjectTimebaseAndBindingOffsets(MaweBoot.DATA, { preferFrames: false });
// Server/portable startup injects DATA directly instead of applyCanonicalProject.
// Repair legacy group ranges before the first render and saved fingerprint.
syncTimelineGroupRanges();
MaweBoot.maweDebug('boot:begin', {
  server: Boolean(MaweBoot.SERVER_CONFIG),
  segments: Array.isArray(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments) ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length : null,
  media: MaweBoot.DATA.media || '',
  recentProjects: MaweBoot.SERVER_CONFIG?.recentProjects?.length || 0,
});
MaweServerSave.configureServerSaveControls();
MaweServerSave.configureServerAutoSave();
MaweServerSave.configureRecentProjects();
MaweServerSave.configureServerProjectSettings();
MaweWaveformInit.initWaveformEditor();
MaweWorkspaces.configureServerWorkspaceLibrary();
MaweWorkspaces.configureWorkspaceTransfer();
MaweDom.totalCountEl.textContent = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length;
// 新手引导通过这个窄桥接访问编辑器核心状态；引导本身在 editor-onboarding.js 中按需初始化。
MAWE_EDITOR_BRIDGE = Object.freeze({
  get data() { return MaweBoot.DATA; },
  get selectedIdxs() { return MaweSelection.selectedIdxs; },
  get currentCuePanelIdx() { return MaweCuePanelState.currentCuePanelIdx; },
  get container() { return MaweCoreState.container; },
  get projectMediaModal() { return MaweDom.projectMediaModal; },
  selectOnly: MaweSelection.selectOnly,
  performUndo: MaweHistory.performUndo,
  flashHint: MaweHint.flashHint,
  scrollCueToCenter: MaweCueListAnchor.scrollCueToCenter,
  setEditorSettingsPanelOpen: MaweSettingsPanels.setEditorSettingsPanelOpen,
  modKeyLabel: AsrEditorUtils.modKeyLabel,
  splitKeyLabel: MaweDisplaySettings.splitKeyLabel,
  openHelp: () => MaweHelpPanel.helpFloatingPanel.open(),
  openHelpAtTab: MaweHelpPanel.openHelpAtTab,
  closeHelp: () => MaweHelpPanel.helpFloatingPanel.close(),
});
setOnboardingEditor(MAWE_EDITOR_BRIDGE);
if (new URLSearchParams(window.location.search).get('maw-webview') === '1') {
  const syncNativeTitle = async () => {
    try {
      await window.pywebview?.api?.editor_title_locale?.(document.documentElement.lang);
    } catch (_) { /* Keep the initial title if the window is closing. */ }
  };
  window.addEventListener('pywebviewready', syncNativeTitle);
  document.addEventListener('mawe:languagechange', syncNativeTitle);
  void syncNativeTitle();
  const enableNativeClose = async () => {
    try {
      if (await window.pywebview?.api?.editor_close_available?.() !== true) return;
      window.MAWE_WINDOW_CLOSE = Object.freeze({
        request: requestWindowClose,
        cancel: cancelWindowClose,
        ping: id => windowCloseOperation?.id === id && !windowCloseOperation.cancelled,
      });
    } catch (_) { /* Unsupported or untrusted native hosts retain their own confirmation. */ }
  };
  window.addEventListener('pywebviewready', enableNativeClose);
  void enableNativeClose();
}
renderAll({ waveform: 'full' });
const importedProjectChanges = MaweBoot.SERVER_CONFIG?.projectImportChanges || [];
MaweJsonRepair.noteImportReport(importedProjectChanges);
const startupContentRepaired = repairedTimingCount > 0 || repairedGroupReferenceCount > 0
  || timingBeforeStartup !== MaweJsonRepair.projectTimingSignature(MaweBoot.DATA)
  || MaweJsonRepair.importRequiresSave(importedProjectChanges);
MaweState.establishProjectCheckpoint({ repaired: startupContentRepaired });
if (MaweJsonRepair.importRequiresSave(importedProjectChanges)) {
  MaweServerSave.projectImportDirty = true;
  MaweHint.flashHint(`导入修复了 ${importedProjectChanges.length} 处工程字段；请检查后保存`, 'warning');
}
MaweProjectFontCheck?.schedule();
MaweBoot.maweDebug('boot:complete', {
  renderedSegments: MaweCoreState.container?.querySelectorAll?.('.cue-row')?.length || 0,
  recentProjectsVisible: MaweDom.recentProjectsEl ? !MaweDom.recentProjectsEl.hidden : false,
  mediaName: MaweProjectSave.mediaNameEl?.textContent || '',
  placeholderVisible: MaweDom.playerEmpty ? !MaweDom.playerEmpty.hidden : null,
});
MaweGapRemoveUi.updateGapRemoveUi();
if (!MaweJsonRepair.showTimingRepairs(repairedTimingCount, timingReport)) {
  if (repairedGroupReferenceCount > 0) {
    MaweHint.flashHint(`已自动修复 ${repairedGroupReferenceCount} 处分组引用`, 'warning');
  } else if (startupContentRepaired && repairedTimingCount === 0) {
    MaweHint.flashHint('已修复工程数据，请保存修复结果', 'warning');
  }
}
void MaweServerConnection.loadServerStartup();
MaweProjectSave.warnWebviewMigration();
MaweServerConnection.startServerConnectionMonitor();
if (MaweBoot.SERVER_CONFIG?.startupStatus !== 'loading') void MaweWaveformInit.loadDeferredReapeaks();

document.getElementById('filter-over')?.addEventListener('click', (e) => {
  e.currentTarget.classList.toggle('active');
  e.currentTarget.setAttribute('aria-pressed', String(e.currentTarget.classList.contains('active')));
  if (!e.currentTarget.classList.contains('active')) {
    clearTemporaryVisibleSplitCues();
  }
  applySearch(MaweDom.searchEl.value);
});

// 「隐藏禁用项」开关：开启后禁用项 display:none，并从选中集移除
MaweDom.hideDisabledToggle?.addEventListener('change', () => {
  const cueListAnchor = captureCueListRenderAnchor();
  MaweDom.hideDisabled = MaweDom.hideDisabledToggle.checked;
  MaweSettings.updateEditorSettings({ cueListHideDisabled: MaweDom.hideDisabled });
  MaweCoreState.container.classList.toggle('hide-disabled', MaweDom.hideDisabled);
  if (MaweDom.hideDisabled) {
    // 清理选中集中的禁用项（隐藏了但还留在选中集会造成状态不一致）
    [...MaweSelection.selectedIdxs].forEach(i => {
      if (AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[i]?.disabled) {
        MaweState.selection.remove('main', i);
        const el = MaweCoreState.container.querySelector(`.cue[data-idx="${i}"]`);
        if (el) el.classList.remove('selected');
      }
    });
    const extensionTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
    [...MaweSelection.selectedExtensionIdxs].forEach((index) => {
      if (extensionTrack?.segments[index]?.disabled) MaweState.selection.remove('extension', index);
    });
    MaweSelection.updateMultiSelectionClasses();
    updateSelectionCountText();
    if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  }
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateDisabledVisibility();
  restoreCueListRenderAnchor(cueListAnchor);
});

// 离开提示
window.addEventListener('beforeunload', (e) => {
  if (hasUnsavedProjectChanges()) { e.preventDefault(); e.returnValue = ''; }
});
}
