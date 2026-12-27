import { getMaweDomPanels } from '../ui/editor-dom-panels.js';
import { getOverlayTrack } from '../cues/overlay-track.js';
import { isNewExtensionDraft, markNewExtensionDraft } from '../cues/editor-search.js';
import { createScopedUndoNotice } from './editor-scoped-undo.js';

export function initMaweHistory() {
'use strict';

// 撤销/重做：历史栈、快照与各类型记录的入栈恢复。
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweHistory 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
(function initMaweHistory(global) {
  'use strict';



  // === 统一撤销/重做 ===
  // 四种记录 kind 共享一个历史栈：
  //   segments   —— 字幕增删改、拆分合并、表情包/颜色、批量替换等
  //   layout     —— 布局导入/重置/拖动停靠
  //   gap_remove —— 静音空隙扫描与人工修正
  //   preview    —— 字幕预览（overlay）开关
  // 栈深上限 100；新动作清空 redo；Ctrl(Cmd)+Z 撤销、Ctrl(Cmd)+Shift+Z 重做。
  // 编辑文本输入框或 modal 打开时让原生行为优先（见 keydown 守卫）。
  const UNDO_LIMIT = 100;


  const editorHistory = window.AsrEditorUtils.createHistoryStack(UNDO_LIMIT);





  function snapshotSegments() {
  // _dirty 也保留，恢复后能再次导出"工程文件"时正确标记；多字幕数据与主轨
  // 必须处于同一条记录中，绑定/成对删除/联动拆分才能原子撤销。
  return window.AsrEditorUtils.buildSegmentsHistorySnapshot(
    MaweBoot.DATA.segments,
    MaweMultiSubtitleCore.getMultiSubtitleState(),
    getOverlayTrack(),
  );
}


  function snapshotEditorSelection() {
  const extensionTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
  const panelTrack = MaweCuePanelState.currentCuePanelKind === 'extension'
    ? MaweMultiSubtitleCore.getExtensionTrack(MaweCuePanelState.currentCuePanelTrackId) : null;
  return {
    mainIds: [...MaweSelection.selectedIdxs]
      .map((index) => MaweBoot.DATA.segments[index]?.id)
      .filter(Boolean),
    passiveMainIds: [...MaweSelection.selectedIdxs]
      .filter(index => MaweState.selection.isPassiveMain(index))
      .map(index => MaweBoot.DATA.segments[index]?.id)
      .filter(Boolean),
    extensionTrackId: extensionTrack?.id || null,
    passiveExtensionIds: extensionTrack
      ? [...MaweSelection.selectedExtensionIdxs].filter(index => MaweState.selection.isPassiveExtension(index))
        .map(index => extensionTrack.segments[index]?.id).filter(Boolean)
      : [],
    extensionIds: extensionTrack
      ? [...MaweSelection.selectedExtensionIdxs].map((index) => extensionTrack.segments[index]?.id).filter(Boolean)
      : [],
    overlayIds: [...MaweState.selection.indices('overlay')]
      .map((index) => getOverlayTrack()?.segments?.[index]?.id)
      .filter(Boolean),
    panelKind: MaweCuePanelState.currentCuePanelKind,
    panelTrackId: panelTrack?.id || MaweCuePanelState.currentCuePanelTrackId || null,
    panelId: MaweCuePanelState.currentCuePanelKind === 'extension'
      ? panelTrack?.segments?.[MaweCuePanelState.currentCuePanelIdx]?.id || null
      : MaweCuePanelState.currentCuePanelKind === 'overlay'
      ? getOverlayTrack()?.segments?.[MaweCuePanelState.currentCuePanelIdx]?.id || null
      : MaweBoot.DATA.segments[MaweCuePanelState.currentCuePanelIdx]?.id || null,
    lastMainId: MaweBoot.DATA.segments[MaweSelection.lastClickedIdx]?.id || null,
    lastExtensionId: extensionTrack?.segments?.[MaweSelection.lastClickedExtensionIdx]?.id || null,
    lastOverlayId: getOverlayTrack()?.segments?.[MaweState.selection.overlayAnchor]?.id || null,
  };
}


  function captureSegmentsRecord(label, { captureView = false, textTiming = null } = {}) {
    // snapshotSegments() 已是深克隆；让 buildHistoryRecord 跳过二次克隆，
    // 长工程下省掉一遍 O(工程体积) 的 JSON 序列化。
    const record = window.AsrEditorUtils.buildHistoryRecord(
      'segments', label, snapshotSegments(), captureView ? snapshotEditorSelection() : null,
      { clone: false },
    );
    record.projectChanges = { projectImportDirty: MaweState.changes.projectImportDirty };
    // 草稿身份只属于这份历史记录，不能进入工程快照或保存指纹。
    record.extensionDrafts = MaweMultiSubtitleCore.getMultiSubtitleState().tracks
      .map(track => ({ trackId: track.id, ids: track.segments.filter(isNewExtensionDraft).map(segment => segment.id) }))
      .filter(entry => entry.ids.length);
    if (textTiming) record.textTiming = textTiming;
    return record;
  }

  function commitRecord(record) {
    editorHistory.push(record);
    updateUndoRedoButtons();
    return record;
  }

  function pushLayoutUndo(label, snapshot) {
    if (!snapshot) return;
    editorHistory.push(window.AsrEditorUtils.buildHistoryRecord('layout', label, snapshot));
    updateUndoRedoButtons();
  }


  function pushGapRemoveUndo(label) {
    editorHistory.push(window.AsrEditorUtils.buildHistoryRecord('gap_remove', label, {
      gapRemove: MaweBoot.DATA.gap_remove,
      gapRemoveDirty: MaweState.changes.gapRemoveDirty,
    }));
    updateUndoRedoButtons();
  }


  function pushMarkersUndo(label, markersSnapshot = null) {
    editorHistory.push(window.AsrEditorUtils.buildHistoryRecord(
      // 撤销栈存「变更前」快照：performUndo 会把当前状态推入 redo 栈并应用本记录。
      'markers', label, markersSnapshot ?? (MaweBoot.DATA.markers || []),
    ));
    updateUndoRedoButtons();
  }


  function pushPreviewUndo(label, preview) {
    editorHistory.push(window.AsrEditorUtils.buildHistoryRecord('preview', label, preview));
    updateUndoRedoButtons();
  }


  function snapshotPreviewState() {
    return {
      assMode: MaweSettings.EDITOR_SETTINGS.assMode,
      overlay: !!MaweDom.overlayToggle.checked,
      subtitle: { ...MaweAppearance.getPreviewGeometry(), ...MaweAppearance.getSubtitleAppearance() },
      speakerLabels: MaweSpeakerLabels.getSpeakerLabelSettings(),
      extensionOverlay: !!MaweDom.extensionOverlayToggle?.checked,
      extensionSubtitle: { ...MaweAppearance.getStoredExtensionSubtitleAppearance() },
      sticker: { ...MawePreviewGeometry.getStickerGeometry() },
    };
  }


  function applyPreviewState(state) {
    if (!state || typeof state.overlay !== 'boolean') return;
    MaweDom.overlayToggle.checked = state.overlay;
    MaweSettings.updateEditorSettings({ overlayEnabled: state.overlay });
    if (typeof state.extensionOverlay === 'boolean' && MaweDom.extensionOverlayToggle) {
      MaweDom.extensionOverlayToggle.checked = state.extensionOverlay && MaweMultiSubtitleCore.multiSubtitleVisible();
      MaweSettings.updateEditorSettings({ extensionOverlayEnabled: state.extensionOverlay });
    }
    if (state.subtitle) MawePreviewGeometry.setPreviewGeometry(state.subtitle, { markDirty: true, replaceAppearance: true });
    if (state.speakerLabels) MaweSpeakerLabels.setSpeakerLabelSettings(state.speakerLabels, { markDirty: true });
    if (state.extensionSubtitle) MaweAppearance.restoreExtensionSubtitleAppearance(state.extensionSubtitle, { markDirty: true });
    if (state.sticker) MawePreviewGeometry.setStickerGeometry(state.sticker, { markDirty: true });
    if (typeof state.assMode === 'boolean') MaweSettings.updateEditorSettings({ assMode: state.assMode });
    window.MaweProjectSettings?.syncControls();
    MawePreviewGeometry.refreshPreviewGeometryEditable();
    MawePlaybackLoop.update();
  }


  // 按记录 kind 拍下当前状态，作为对端栈的镜像（label 沿用原记录）
  function snapshotCurrentForKind(kind, label, sourceRecord = null) {
    if (kind === 'audio_processing') {
      return { kind, label, audioProcessing: window.MaweAudioProcessing.settings() };
    }
    if (kind === 'layout') {
      return window.AsrEditorUtils.buildHistoryRecord(
        'layout', label, MaweCoreState.waveformEditor?.getLayoutHistorySnapshot?.() || null,
      );
    }
    if (kind === 'gap_remove') {
      return window.AsrEditorUtils.buildHistoryRecord('gap_remove', label, {
        gapRemove: MaweBoot.DATA.gap_remove,
        gapRemoveDirty: MaweState.changes.gapRemoveDirty,
      });
    }
    if (kind === 'markers') {
      return window.AsrEditorUtils.buildHistoryRecord(
        'markers', label, window.AsrEditorUtils.cloneMarkerValue(MaweBoot.DATA.markers || []),
      );
    }
    if (kind === 'preview') {
      return window.AsrEditorUtils.buildHistoryRecord('preview', label, snapshotPreviewState());
    }
    return captureSegmentsRecord(label, { captureView: Boolean(sourceRecord?.view), textTiming: sourceRecord?.textTiming });
  }


  function restoreEditorSelection(snapshot) {
  if (!snapshot) return;
  MaweState.selection.clear('main');
  MaweState.selection.clear('extension');
  MaweState.selection.clear('overlay');
  const mainIds = new Set(snapshot.mainIds || []);
  const passiveMainIds = new Set(snapshot.passiveMainIds || []);
  MaweBoot.DATA.segments.forEach((segment, index) => {
    if (mainIds.has(segment?.id)) MaweState.selection.add('main', index, passiveMainIds.has(segment.id));
  });
  const extensionTrack = MaweMultiSubtitleCore.getExtensionTrack(snapshot.extensionTrackId) || MaweMultiSubtitleCore.getActiveExtensionTrack();
  const extensionIds = new Set(snapshot.extensionIds || []);
  if (extensionTrack) {
    const passiveExtensionIds = new Set(snapshot.passiveExtensionIds || []);
    extensionTrack.segments.forEach((segment, index) => {
      if (extensionIds.has(segment?.id)) MaweState.selection.add('extension', index, passiveExtensionIds.has(segment.id));
    });
  }
  const overlayIds = new Set(snapshot.overlayIds || []);
  (getOverlayTrack()?.segments || []).forEach((segment, index) => {
    if (overlayIds.has(segment?.id)) MaweState.selection.add('overlay', index);
  });
  MaweSelection.lastClickedIdx = snapshot.lastMainId
    ? MaweBoot.DATA.segments.findIndex((segment) => segment?.id === snapshot.lastMainId) : -1;
  MaweSelection.lastClickedExtensionIdx = extensionTrack && snapshot.lastExtensionId
    ? extensionTrack.segments.findIndex((segment) => segment?.id === snapshot.lastExtensionId) : -1;
  MaweState.selection.overlayAnchor = snapshot.lastOverlayId != null
    ? (getOverlayTrack()?.segments || []).findIndex((segment) => segment?.id === snapshot.lastOverlayId) : -1;
  const panelTrack = snapshot.panelTrackId ? MaweMultiSubtitleCore.getExtensionTrack(snapshot.panelTrackId) : null;
  if (snapshot.panelKind === 'extension' && panelTrack && snapshot.panelId) {
    MaweCuePanelState.currentCuePanelKind = 'extension';
    MaweCuePanelState.currentCuePanelTrackId = panelTrack.id;
    MaweCuePanelState.currentCuePanelIdx = panelTrack.segments.findIndex((segment) => segment?.id === snapshot.panelId);
    if (MaweCuePanelState.currentCuePanelIdx < 0) {
      MaweCuePanelState.currentCuePanelKind = 'main';
      MaweCuePanelState.currentCuePanelTrackId = null;
    }
  } else if (snapshot.panelKind === 'overlay' && snapshot.panelId) {
    MaweCuePanelState.currentCuePanelKind = 'overlay';
    MaweCuePanelState.currentCuePanelTrackId = null;
    MaweCuePanelState.currentCuePanelIdx = (getOverlayTrack()?.segments || [])
      .findIndex((segment) => segment?.id === snapshot.panelId);
    if (MaweCuePanelState.currentCuePanelIdx < 0) {
      MaweCuePanelState.currentCuePanelKind = 'main';
    }
  } else if (snapshot.panelKind === 'main' && snapshot.panelId) {
    MaweCuePanelState.currentCuePanelKind = 'main';
    MaweCuePanelState.currentCuePanelTrackId = null;
    MaweCuePanelState.currentCuePanelIdx = MaweBoot.DATA.segments.findIndex((segment) => segment?.id === snapshot.panelId);
  }
  if (MaweCuePanelState.currentCuePanelIdx < 0) {
    MaweCuePanelState.currentCuePanelKind = 'main';
    MaweCuePanelState.currentCuePanelTrackId = null;
  }
  // 隐藏禁用项是视图设置，不随项目内容撤销，不能带回已隐藏的目标。
  MaweSelection.pruneHiddenSelections();
  MaweDom.selCountEl.textContent = String(
    MaweSelection.selectedIdxs.size + MaweSelection.selectedExtensionIdxs.size + MaweState.selection.indices('overlay').size,
  );
  MaweSelection.selectedIdxs.forEach((index) => {
    MaweCoreState.container.querySelector(`.cue[data-idx="${index}"]`)?.classList.add('selected');
  });
  MaweState.selection.indices('overlay').forEach((index) => {
    MaweCoreState.container.querySelector(`.cue[data-overlay-idx="${index}"]`)?.classList.add('selected');
  });
  MaweSelection.updateMultiSelectionClasses();
  MaweCoreState.waveformEditor?.updateSelection();
  MaweCuePanel.renderCurrentCuePanel();
}


  function applyHistoryRecord(record) {
  MaweWordTiming.clearSelection();
  if (record.kind === 'audio_processing') {
    window.MaweAudioProcessing.change(record.audioProcessing, { recordHistory: false });
    return true;
  }
  if (record.kind === 'layout') {
    if (!MaweCoreState.waveformEditor?.restoreLayoutHistorySnapshot?.(record.layout)) {
      MaweHint.flashHint('工作区恢复失败：波形模块尚未加载', 'warning');
      return false;
    }
    MaweBoot.DATA.workspace = MaweCoreState.waveformEditor.getLayoutData();
    return true;
  }
  if (record.kind === 'gap_remove') {
    MaweBoot.DATA.gap_remove = record.gapRemove;
    MaweState.changes.gapRemoveDirty = record.gapRemoveDirty;
    MaweGapRemoveUi.updateGapRemoveUi();
    return true;
  }
  if (record.kind === 'markers') {
    MaweBoot.DATA.markers = window.AsrEditorUtils.normalizeMarkers(record.markers || []);
    MaweMarkerEditing.afterExternalMarkersChange();
    return true;
  }
  if (record.kind === 'preview') {
    applyPreviewState(record.preview);
    return true;
  }
  const snapshot = record.segs && Array.isArray(record.segs.segments)
    ? record.segs
    : {
      segments: record.segs,
      multi_subtitle: MaweBoot.DATA.multi_subtitle,
      overlay_track: MaweBoot.DATA.overlay_track,
    };
  // 视口属于本次撤销动作，不随历史快照恢复。
  const cueListAnchor = MaweCueListAnchor.captureCueListRenderAnchor();
  const previousWaveformStructure = MaweMultiSubtitleCore.multiSubtitleWaveformStructureKey();
  MaweBoot.DATA.segments.length = 0;
  (snapshot.segments || []).forEach(s => MaweBoot.DATA.segments.push(s));
  MaweBoot.DATA.multi_subtitle = snapshot.multi_subtitle || {
    schema: 'moy.asr.multi_subtitle.v1', enabled: false, display_mode: 'both', tracks: [], bindings: [],
  };
  MaweBoot.DATA.overlay_track = window.AsrEditorUtils.normalizeOverlayTrack(snapshot.overlay_track);
  if (record.projectChanges) Object.assign(MaweState.changes, record.projectChanges);
  MaweMultiSubtitleCore.normalizeMultiSubtitleState();
  for (const { trackId, ids } of record.extensionDrafts || []) {
    const drafts = new Set(ids);
    const track = MaweMultiSubtitleCore.getExtensionTrack(trackId);
    for (const segment of track?.segments || []) {
      if (drafts.has(segment.id)) markNewExtensionDraft(segment);
    }
  }
  MaweState.reconcileSegmentsDirty();
  // 样式库跟随：已跟随过的句子被历史恢复成旧快照后，重新对齐到库的当前版本
  //（打开工程时就是旧版本的句子不在跟随记录里，不会被动到）。必须在 renderAll 之前。
  window.MaweAssCueStyleSync?.reapply?.();
  // 历史恢复会改变下标身份；丢弃旧面板绑定，避免 clearSelection() 把旧面板
  // 内容提交到恢复后占据同一下标的另一条字幕，并因此生成新历史、清空 redo。
  MaweCuePanelState.currentCuePanelIdx = -1;
  MaweCuePanelState.currentCuePanelKind = 'main';
  MaweCuePanelState.currentCuePanelTrackId = null;
  MaweCuePanelState.resetCuePanelEditState({ discard: true });
  MaweSelection.clearSelection();
  MawePlaybackLoop.lastActive = -1;
  const structureChanged = previousWaveformStructure
    !== MaweMultiSubtitleCore.multiSubtitleWaveformStructureKey();
  MaweCuePanel.renderAll({
    waveform: structureChanged ? 'full' : 'overlay',
    cueListAnchor,
  });
  // 撤销/重做可以收缩仅字幕时间轴，刷新定位与字幕预览而不滚动列表。
  MaweViewUpdates.invalidate({ preview: 'update' });
  window.MaweAssFrame?.notifyProjectChanged?.();
  if (record.view) restoreEditorSelection(record.view);
  return true;
}


  // 活动预览尚未入历史栈。先取消整个手势并消费这次撤销/重做，
  // 避免恢复历史后旧拖动仍持有字幕对象，或把预览状态写入 redo。
  // 放在统一入口，同时覆盖快捷键、按钮和直接调用。
  function cancelActiveTimelineGesture() {
    if (global.MaweAssCuePosition?.cancelDrag()) return true;
    const waveform = MaweCoreState.waveformEditor;
    if (waveform?.wordDrag) {
      waveform.cancelWordDrag();
      return true;
    }
    return waveform?.cancelCueDrag?.() === true;
  }


  function toastUndoBlocked() {
    const waveform = MaweCoreState.waveformEditor;
    return historyGuarded() || global.MaweAssCuePosition?.dragging
      || Boolean(waveform?.drag || waveform?.wordDrag || waveform?.markerDrag
        || waveform?.createCueDrag || waveform?.markerCreateDrag
        || waveform?.cueQuickEdit)
      || Boolean(MaweInlineEdit.editingState || MaweInlineEdit.extensionEditingState
        || MaweCuePanelState.cuePanelUndoRecord || MaweCuePanelState.cuePanelUndoPushed);
  }

  function applyToastUndo(record) {
    if (record.kind !== 'segments' || editorHistory.peekUndo() !== record || toastUndoBlocked()) return false;
    const current = snapshotCurrentForKind(record.kind, record.label, record);
    const version = editorHistory.version();
    try {
      // Restore as a single three-track snapshot before moving the stack pointer.
      // A failed restore must not consume this or a newer history entry.
      if (!applyHistoryRecord(record) || editorHistory.version() !== version) {
        throw new Error('Undo snapshot did not restore against its original history');
      }
      global.MaweTextTiming?.restore(record.textTiming, 'undo');
    } catch (error) {
      if (editorHistory.version() === version) {
        try { applyHistoryRecord(current); } catch (rollbackError) { console.error('Undo rollback failed', rollbackError); }
      }
      updateUndoRedoButtons();
      MaweHint.flashHint('撤销失败', 'warning', { error });
      return false;
    }
    editorHistory.popUndo(current);
    // The old saved baseline may already have been overwritten on disk while
    // its response is pending. Warn on close until that write is reconciled.
    if (MaweServerSave.projectSaveInFlight) MaweState.changes.projectImportDirty = true;
    MaweState.markProjectDirty();
    MaweViewUpdates.invalidate({ save: true });
    MaweHint.flashHint(`已撤销：${record.label}（剩 ${editorHistory.undoLength()} 步）`, 'success');
    updateUndoRedoButtons();
    return true;
  }

  const undoNotice = createScopedUndoNotice({
    top: editorHistory.peekUndo,
    revision: editorHistory.version,
    scope: () => MaweState.projectLoadPending ? null : [
      MaweState.project,
      MaweState.projectLoadGeneration,
      global.MaweProjectLoad?.projectBindingEpoch,
      MaweBoot.SERVER_CONFIG?.bindingGeneration,
      MaweBoot.SERVER_CONFIG?.sourceMediaId,
      MaweBoot.SERVER_CONFIG?.requestToken,
      global.MaweServerSave?.projectFileHandle,
    ],
    fingerprint: MaweState.segmentsFingerprint,
    blocked: toastUndoBlocked,
    apply: applyToastUndo,
  });

  let noticeRefreshQueued = false;
  MaweState.onProjectDirtyChange(() => {
    if (noticeRefreshQueued) return;
    noticeRefreshQueued = true;
    queueMicrotask(() => {
      noticeRefreshQueued = false;
      undoNotice.refresh(true);
    });
  });
  MaweState.observeProjectLoad(() => undoNotice.refresh());

  function performUndo() {
    if (cancelActiveTimelineGesture()) { updateUndoRedoButtons(); return; }
    const top = editorHistory.peekUndo();
    if (!top) { MaweHint.flashHint('没有可撤销的操作', 'invalid'); return; }
    if (top.kind === 'layout' && typeof MaweCoreState.waveformEditor?.restoreLayoutHistorySnapshot !== 'function') {
      MaweHint.flashHint('工作区撤销失败：波形模块尚未加载', 'warning');
      return;
    }
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(false);  // 撤销前丢弃当前编辑（保持快照前后一致）
    const current = snapshotCurrentForKind(top.kind, top.label, top);
    const record = editorHistory.popUndo(current);
    if (!record) return;
    applyHistoryRecord(record);
    global.MaweTextTiming?.restore(record.textTiming, 'undo');
    // 撤销可能变脏也可能变清洁，两种方向都立即刷新指示器（事件回调整体重算）。
    MaweState.markProjectDirty();
    MaweHint.flashHint(`已撤销：${record.label}（剩 ${editorHistory.undoLength()} 步）`, 'success');
    updateUndoRedoButtons();
  }


  function performRedo() {
    if (cancelActiveTimelineGesture()) { updateUndoRedoButtons(); return; }
    const top = editorHistory.peekRedo();
    if (!top) { MaweHint.flashHint('没有可重做的操作', 'invalid'); return; }
    if (top.kind === 'layout' && typeof MaweCoreState.waveformEditor?.restoreLayoutHistorySnapshot !== 'function') {
      MaweHint.flashHint('工作区重做失败：波形模块尚未加载', 'warning');
      return;
    }
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(false);
    const current = snapshotCurrentForKind(top.kind, top.label, top);
    const record = editorHistory.popRedo(current);
    if (!record) return;
    applyHistoryRecord(record);
    global.MaweTextTiming?.restore(record.textTiming, 'redo');
    // 与撤销一致：重做两个方向都立即刷新指示器。
    MaweState.markProjectDirty();
    MaweHint.flashHint(`已重做：${record.label}（剩 ${editorHistory.redoLength()} 步）`, 'success');
    updateUndoRedoButtons();
  }


  // modal 或文本输入聚焦时不触发全局撤销/重做（让浏览器/输入框自己处理）
  function historyGuarded() {
  const a = document.activeElement;
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) {
    return true;
  }
  return MaweDom.textProcessModal.classList.contains('show')
      || document.getElementById('wrap-chars-modal')?.classList.contains('show')
      || MaweDom.timedTextEditModal.classList.contains('show')
      || MaweDom.stickerModal.classList.contains('show')
      || MaweDom.stickerPreviewModal.classList.contains('show')
      || MaweDom.projectMediaModal.classList.contains('show')
      || getMaweDomPanels().assStyleWindow?.classList.contains('show');
}


  const undoBtn = document.getElementById('undo-btn');


  const redoBtn = document.getElementById('redo-btn');


  function updateUndoRedoButtons() {
    undoNotice.refresh();
    if (undoBtn) undoBtn.disabled = !editorHistory.canUndo();
    if (redoBtn) redoBtn.disabled = !editorHistory.canRedo();
  }

  global.MaweHistory = Object.freeze({
    UNDO_LIMIT,
    editorHistory,
    get gapRemoveDirty() { return MaweState.changes.gapRemoveDirty; },
    set gapRemoveDirty(v) { MaweState.changes.gapRemoveDirty = v; },
    snapshotSegments,
    snapshotEditorSelection,
    captureSegmentsRecord,
    commitRecord,
    pushLayoutUndo,
    pushGapRemoveUndo,
    pushPreviewUndo,
    snapshotPreviewState,
    applyPreviewState,
    pushMarkersUndo,
    snapshotCurrentForKind,
    restoreEditorSelection,
    applyHistoryRecord,
    performUndo,
    performRedo,
    createToastUndo: (record) => undoNotice.issue(record),
    createMergeSeparatorUndo: (record, apply) => (
      record?.kind === 'segments' && typeof apply === 'function' ? undoNotice.issue(record, apply) : null
    ),
    historyGuarded,
    undoBtn,
    redoBtn,
    updateUndoRedoButtons
  });
})(typeof window !== 'undefined' ? window : globalThis);
}

// 以下函数可供其他模块导入；调用时通过 window.MaweHistory 找到原有实现。
// 旧代码仍使用该对象，计划在 G16 退役。
export function captureSegmentsRecord(...args) { return window.MaweHistory.captureSegmentsRecord(...args); }
export function commitRecord(...args) { return window.MaweHistory.commitRecord(...args); }
export function applyHistoryRecord(...args) { return window.MaweHistory.applyHistoryRecord(...args); }
export function snapshotEditorSelection(...args) { return window.MaweHistory.snapshotEditorSelection(...args); }
export function snapshotPreviewState(...args) { return window.MaweHistory.snapshotPreviewState(...args); }
export function pushPreviewUndo(...args) { return window.MaweHistory.pushPreviewUndo(...args); }
export function pushGapRemoveUndo(...args) { return window.MaweHistory.pushGapRemoveUndo(...args); }
export function pushLayoutUndo(...args) { return window.MaweHistory.pushLayoutUndo(...args); }
export function pushMarkersUndo(...args) { return window.MaweHistory.pushMarkersUndo(...args); }
export function performUndo(...args) { return window.MaweHistory.performUndo(...args); }
export function performRedo(...args) { return window.MaweHistory.performRedo(...args); }
export function updateUndoRedoButtons(...args) { return window.MaweHistory.updateUndoRedoButtons(...args); }
