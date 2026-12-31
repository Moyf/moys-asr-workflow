
// === 启动 ===
// 兜底：工程可能带有上游写入的 0 长/倒挂段、词时间码（旧版工具或异常识别结果），
// 加载时统一拉齐到至少 100ms，避免拆分后看不见字幕块、工程无法保存。
MaweTimeline.syncProjectTimebaseAndBindingOffsets(MaweBoot.DATA, { preferFrames: MaweBoot.DATA.timebase?.unit === 'frames' });
const repairedGroupReferenceCount = window.AsrEditorUtils.repairGroupReferenceIndices(MaweBoot.DATA.segments);
const timingReport = {};
const repairedTimingCount = MaweJsonRepair.normalizeProjectTimings(MaweBoot.DATA, { report: timingReport });
// 服务器注入的工程里 markers 是 MOSP 包装对象（{schema, items}）；编辑器内部
// 统一用数组，写出文件时再经 markersToProjectField 包回。不在这里换掉的话，
// 轨道不渲染，且首次 markerList() 会把包装对象整个清掉。
MaweBoot.DATA.markers = window.AsrEditorUtils.normalizeMarkers(MaweBoot.DATA.markers);
// 带 markers 的工程（如 AI 整理产物）默认启用标记轨道，方便直接复核待确认项。
window.MaweMarkerEditing?.enableForProjectMarkers?.(MaweBoot.DATA.markers);
MaweTimeline.syncProjectTimebaseAndBindingOffsets(MaweBoot.DATA, { preferFrames: false });
// Server/portable startup injects DATA directly instead of applyCanonicalProject.
// Repair legacy group ranges before the first render and saved fingerprint.
MaweTextCleanup.syncTimelineGroupRanges();
MaweBoot.maweDebug('boot:begin', {
  server: Boolean(MaweBoot.SERVER_CONFIG),
  segments: Array.isArray(MaweBoot.DATA.segments) ? MaweBoot.DATA.segments.length : null,
  media: MaweBoot.DATA.media || '',
  recentProjects: MaweBoot.SERVER_CONFIG?.recentProjects?.length || 0,
});
// Opening a project must not rewrite its text, including legacy projects without
// preserve_punctuation. Punctuation cleanup remains an explicit editor action.
MaweServerSave.configureServerSaveControls();
MaweServerSave.configureServerAutoSave();
MaweServerSave.configureRecentProjects();
MaweServerSave.configureServerProjectSettings();
MaweWaveformInit.initWaveformEditor();
MaweWorkspaces.configureServerWorkspaceLibrary();
MaweWorkspaces.configureWorkspaceTransfer();
MaweDom.totalCountEl.textContent = MaweBoot.DATA.segments.length;
// 新手引导通过这个窄桥接访问编辑器核心状态；引导本身在 editor-onboarding.js 中按需初始化。
window.MAWE_EDITOR_BRIDGE = Object.freeze({
  ...(new URLSearchParams(window.location.search).get('maw-window') === '1' ? {
    requestWindowClose,
    async windowReady() { return Boolean(await launcherSessionConnection); },
  } : {}),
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
  modKeyLabel: window.AsrEditorUtils.modKeyLabel,
  splitKeyLabel: MaweDisplaySettings.splitKeyLabel,
  openHelp: () => MaweHelpPanel.helpFloatingPanel.open(),
  openHelpAtTab: MaweHelpPanel.openHelpAtTab,
  closeHelp: () => MaweHelpPanel.helpFloatingPanel.close(),
});
window.MAWE?.register('editor-bridge', () => window.MAWE_EDITOR_BRIDGE);
MaweCuePanel.renderAll({ waveform: 'full' });
MaweState.noteSavedSegments();
MaweBoot.maweDebug('boot:complete', {
  renderedSegments: MaweCoreState.container?.querySelectorAll?.('.cue-row')?.length || 0,
  recentProjectsVisible: MaweDom.recentProjectsEl ? !MaweDom.recentProjectsEl.hidden : false,
  mediaName: MaweProjectSave.mediaNameEl?.textContent || '',
  placeholderVisible: MaweDom.playerEmpty ? !MaweDom.playerEmpty.hidden : null,
});
MaweGapRemoveUi.updateGapRemoveUi();
if (!MaweJsonRepair.showTimingRepairs(repairedTimingCount, timingReport) && repairedGroupReferenceCount > 0) {
  MaweHint.flashHint(`已自动修复 ${repairedGroupReferenceCount} 处分组引用`, 'warning');
}
void MaweServerConnection.loadServerStartup();
MaweServerConnection.startServerConnectionMonitor();
if (MaweBoot.SERVER_CONFIG?.startupStatus !== 'loading') void MaweWaveformInit.loadDeferredReapeaks();

document.getElementById('filter-over')?.addEventListener('click', (e) => {
  e.currentTarget.classList.toggle('active');
  e.currentTarget.setAttribute('aria-pressed', String(e.currentTarget.classList.contains('active')));
  if (!e.currentTarget.classList.contains('active')) {
    MaweCueElements.clearTemporaryVisibleSplitCues();
  }
  MaweSearch.applySearch(MaweDom.searchEl.value);
});

// 「隐藏禁用项」开关：开启后禁用项 display:none，并从选中集移除
MaweDom.hideDisabledToggle?.addEventListener('change', () => {
  const cueListAnchor = MaweCueListAnchor.captureCueListRenderAnchor();
  MaweDom.hideDisabled = MaweDom.hideDisabledToggle.checked;
  MaweSettings.updateEditorSettings({ cueListHideDisabled: MaweDom.hideDisabled });
  MaweCoreState.container.classList.toggle('hide-disabled', MaweDom.hideDisabled);
  if (MaweDom.hideDisabled) {
    // 清理选中集中的禁用项（隐藏了但还留在选中集会造成状态不一致）
    [...MaweSelection.selectedIdxs].forEach(i => {
      if (MaweBoot.DATA.segments[i]?.disabled) {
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
    window.MaweCuePanelWiring.updateSelectionCountText();
    if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  }
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateDisabledVisibility();
  MaweCueListAnchor.restoreCueListRenderAnchor(cueListAnchor);
});

// Native FormClosing does not reliably trigger beforeunload. This function
// grants no native capability: only the window's own close request consumes it.
let windowCloseApproval = null;
async function requestWindowClose() {
  const en = window.MAWE_I18N?.language === 'en';
  const saving = () => MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight
    || MaweProjectSave.saveAsInFlight || MaweState.projectLoadPending
    || MaweServerSave.nativeProjectOpening || MaweServerSave.nativeProjectReload
    || MaweCoreState.waveformEditor?.drag || window.MaweAssCuePosition?.dragging;
  const busy = () => {
    MaweHint.flashHint(en ? 'Finish the current operation before closing.' : '请等当前操作结束后再关闭窗口。', 'warning');
    return false;
  };
  if (saving()) return busy();
  if (MaweServerSave.windowClosePending) {
    if (!windowCloseApproval) return busy();
    // The native bridge may have lost the callback after the user made a
    // decision. The page stays inert and autosaves stay paused. Only replay a
    // completed decision if the exact project/dirty generation is unchanged.
    if (document.body.inert
        && windowCloseApproval.projectGeneration === MaweState.projectLoadGeneration
        && windowCloseApproval.dirtyEpoch === MaweState.getProjectDirtyEpoch()) return true;
    document.body.inert = windowCloseApproval.wasInert;
    windowCloseApproval = null;
    // Keep the autosave suspension while obtaining a fresh decision.
  }
  // showModal() blurs the edited cue. Suspend its pending debounce, interval
  // and scheduled backups *before* any blur or await, not just after the click.
  MaweServerSave.windowClosePending = true;
  let confirmed = false;
  try {
    MaweCoreState.waveformEditor?.commitCueQuickEdit?.();
    confirmed = await confirmWindowClose(en, saving, busy);
    if (confirmed) {
      windowCloseApproval = {
        projectGeneration: MaweState.projectLoadGeneration,
        dirtyEpoch: MaweState.getProjectDirtyEpoch(),
        wasInert: document.body.inert,
      };
      // Do not accept another keystroke between the decision and native teardown.
      document.body.inert = true;
    }
    return confirmed;
  } finally {
    if (!confirmed) MaweServerSave.windowClosePending = false;
  }
}

async function confirmWindowClose(en, saving, busy) {
  if (!await window.MaweAssStorageWiring.flushBeforeProjectSwitch()) {
    MaweHint.flashHint(en ? 'Save or resolve changes to the style library first.' : '请先保存样式库或处理样式冲突。', 'warning');
    return false;
  }
  if (MaweServerSave.hasUnsavedProjectChanges()) {
    const dialog = document.createElement('dialog');
    dialog.id = 'editor-window-close';
    dialog.className = 'modal';
    dialog.setAttribute('aria-labelledby', 'editor-window-close-title');
    const title = document.createElement('h3');
    title.id = 'editor-window-close-title';
    title.textContent = en ? 'Save changes before closing?' : '关闭前保存工程修改？';
    const actions = document.createElement('div');
    actions.className = 'actions';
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
    dialog.remove();
    if (saving()) return busy();
    if (dialog.returnValue === 'save') {
      if (!await MaweProjectSave.saveCurrentProject({ closing: true }) || MaweServerSave.hasUnsavedProjectChanges()) return false;
    } else if (dialog.returnValue !== 'discard') return false;
  }
  if (saving()) return busy();
  return true;
}

// 离开提示
window.addEventListener('beforeunload', (e) => {
  if (!MaweServerSave.nativeProjectReload && MaweServerSave.hasUnsavedProjectChanges()) {
    e.preventDefault();
    e.returnValue = '';
  }
});
