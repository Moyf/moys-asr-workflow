import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweTextTiming } from '../media/editor-text-timing.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweProjectLoad } from '../io/editor-project-load.js';
import { MaweServerSave } from '../io/editor-server-save.js';
import { createScopedUndoNotice } from './editor-scoped-undo.js';
import { MaweColorFilter } from '../cues/editor-color-filter.js';
import { MaweCueListAnchor } from '../cues/editor-cue-list-anchor.js';
import { renderCurrentCuePanel, renderAll } from '../cues/editor-cue-panel.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { MaweWordTiming } from '../cues/editor-word-timing.js';
import { MaweAudioProcessing } from '../media/editor-audio-processing.js';
import { MaweGapPlayback } from '../media/editor-gap-playback.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MawePreviewGeometry } from '../media/editor-preview-geometry.js';
import { MaweAppearance } from '../styles/editor-appearance.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweAssCuePosition } from '../styles/editor-wiring-ass-cue-position.js';
import { MaweAssFrame } from '../styles/editor-wiring-ass-frame.js';
import { MaweAssManagerWiring } from '../styles/editor-wiring-ass-manager.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweGapRemoveUi } from '../ui/editor-gap-remove-ui.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweCoreState } from './editor-core-state.js';
import { MaweCuePanelState } from './editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from './editor-multi-subtitle-core.js';
import { syncControls } from './editor-project-settings.js';
import { MaweSettings } from './editor-settings.js';
import { MaweState } from './editor-state.js';
import { MaweViewUpdates } from './editor-view-updates.js';
import { getMaweDomPanels } from '../ui/editor-dom-panels.js';
export let MaweHistory;
import { getOverlayTrack } from '../cues/overlay-track.js';
import { isNewExtensionDraft, markNewExtensionDraft } from '../cues/editor-search.js';
import { afterExternalMarkersChange } from '../markers/editor-marker-editing.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { SPEAKER_PROJECT_FIELDS } from '../../shared/utils/speaker-identity.js';

export function initMaweHistory() {
  // 撤销/重做：历史栈、快照与各类型记录的入栈恢复。
  // 由 split-cluster codemod 自 editor.js 拆出。
  // === 统一撤销/重做 ===
  // 不同类型的记录共享一个历史栈：
  //   panelText  —— 单主轨面板改字与同步后的字词标签
  //   annotation —— 说话人及字幕归属，或普通颜色组及成员关系
  //   segments   —— 字幕增删改、拆分合并、表情包/颜色、批量替换等
  //   layout     —— 布局导入/重置/拖动停靠
  //   gap_remove —— 静音空隙扫描与人工修正
  //   preview    —— 字幕预览（overlay）开关
  // 栈深上限 100；新动作清空 redo；Ctrl(Cmd)+Z 撤销、Ctrl(Cmd)+Shift+Z 重做。
  // 编辑文本输入框或 modal 打开时让原生行为优先（见 keydown 守卫）。
  const UNDO_LIMIT = 100;


  const editorHistory = AsrEditorUtils.createHistoryStack(UNDO_LIMIT);
  let nextAiBatchId = 0;
  const aiBatchListeners = new Set();
  // IDs are local to this editor session; retain them across undo/redo mirrors.
  // Subscribers receive { id, state: 'applied' | 'undone' | 'redone' }.
  function onAiBatchHistory(listener) {
    if (typeof listener !== 'function') throw new TypeError('Expected a history listener');
    aiBatchListeners.add(listener);
    return () => aiBatchListeners.delete(listener);
  }
  function notifyAiBatch(record, state) {
    if (record.kind !== 'ai_batch' && !record.aiChangeId) return;
    for (const listener of aiBatchListeners) {
      try { listener({ id: record.aiChangeId ?? record.id, state }); } catch (error) { console.error('AI history listener failed', error); }
    }
  }
  const cloneValue = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));





  function snapshotSegments(onSerialized = undefined) {
  // 会话高亮可随快照保留，但不参与保存检查点；多字幕数据与主轨
  // 必须处于同一条记录中，绑定/成对删除/联动拆分才能原子撤销。
  return AsrEditorUtils.buildSegmentsHistorySnapshot(MaweBoot.DATA, onSerialized);
}


  function snapshotEditorSelection() {
  const kind = MaweCuePanelState.currentCuePanelKind;
  const track = kind === 'extension'
    ? MaweMultiSubtitleCore.getExtensionTrack(MaweCuePanelState.currentCuePanelTrackId)
    : kind === 'overlay' ? getOverlayTrack() : AsrEditorUtils.getMainTrack(MaweBoot.DATA);
  const segment = track?.segments?.[MaweCuePanelState.currentCuePanelIdx];
  return {
    selection: MaweState.selection.snapshot(),
    panel: segment ? { track_id: track.id, segment_id: segment.id } : null,
  };
}


  /** @param {string} label @param {{captureView?: boolean, textTiming?: import("../media/waveform/waveform-types.js").TextTimingEntry | null, onSerialized?: (json: string) => void}} [options] */
  function captureSegmentsRecord(label, { captureView = true, textTiming = null, onSerialized } = {}) {
    // snapshotSegments() 已是深克隆；让 buildHistoryRecord 跳过二次克隆，
    // 长工程下省掉一遍 O(工程体积) 的 JSON 序列化。
    const record = AsrEditorUtils.buildHistoryRecord(
      'segments', label, snapshotSegments(onSerialized), captureView ? snapshotEditorSelection() : null,
      { clone: false },
    );
    if (textTiming) record.textTiming = textTiming;
    record.projectChanges = { projectImportDirty: MaweState.changes.projectImportDirty };
    // 草稿身份只属于这份历史记录，不能进入工程快照或保存指纹。
    record.extensionDrafts = AsrEditorUtils.getTracksByRole(MaweBoot.DATA, 'secondary')
      .map(track => ({ trackId: track.id, ids: track.segments.filter(isNewExtensionDraft).map(segment => segment.id) }))
      .filter(entry => entry.ids.length);
    return record;
  }

  // These commands cannot edit timings, text, bindings or track structure.
  // A full snapshot would clone and compare every word on each number key.
  function annotationData(type) {
    const project = MaweBoot.DATA;
    const color = type === 'color';
    const fields = color ? { color: project.subtitle_groups.color, next_id: project.subtitle_groups.next_id }
      : Object.fromEntries(SPEAKER_PROJECT_FIELDS.map(key => [key, project[key]]));
    const tracks = project.tracks.map(track => ({
      id: track.id,
      cues: track.segments.map(cue => color
        ? { id: cue.id, color_group_id: cue.color_group_id, color_group_metadata: cue.color_group_metadata }
        : { id: cue.id, speaker: cue.speaker }),
    }));
    return { fields, tracks };
  }

  function captureAnnotationRecord(label, type, patch) {
    return { kind: 'annotation', label, type, patch, data: cloneValue(annotationData(type)),
      view: snapshotEditorSelection(), projectChanges: { projectImportDirty: MaweState.changes.projectImportDirty } };
  }

  function annotationRecordChanged(record) {
    return JSON.stringify(record.data) !== JSON.stringify(annotationData(record.type));
  }

  function annotationTargetsMatch(record) {
    const tracks = MaweBoot.DATA.tracks;
    return tracks.length === record.data.tracks.length && tracks.every((track, i) => {
      const saved = record.data.tracks[i];
      return saved.id === track.id && saved.cues.length === track.segments.length
        && track.segments.every((cue, j) => saved.cues[j].id === cue.id);
    });
  }

  function applyAnnotationRecord(record) {
    if (!annotationTargetsMatch(record)) return false;
    const project = MaweBoot.DATA;
    const color = record.type === 'color';
    function restoreFields(target, saved, keys) {
      for (const key of keys) {
        if (saved[key] === target[key]) continue;
        if (Object.hasOwn(saved, key)) target[key] = cloneValue(saved[key]);
        else delete target[key];
      }
    }
    restoreFields(color ? project.subtitle_groups : project, record.data.fields,
      color ? ['color', 'next_id'] : SPEAKER_PROJECT_FIELDS);
    const keys = color ? ['color_group_id', 'color_group_metadata'] : ['speaker'];
    project.tracks.forEach((track, i) => {
      const saved = record.data.tracks[i].cues;
      track.segments.forEach((cue, j) => restoreFields(cue, saved[j], keys));
    });
    MaweState.reconcileSegmentsDirty();
    MaweCoreState.waveformEditor?.discardCueQuickEdit?.();
    MaweCuePanelState.resetCuePanelEditState({ discard: true });
    if (JSON.stringify(snapshotEditorSelection()) !== JSON.stringify(record.view)) {
      MaweSelection.clearSelection({ silent: true });
      restoreEditorSelection(record.view);
    }
    if (color) MaweColorFilter.refreshColorAssignmentUi();
    MaweViewUpdates.invalidate(record.patch ? { cueListPatch: { speakers: record.patch }, preview: 'update' } : {});
    return true;
  }

  // Plain main-track typing owns text and its synchronized word labels.
  // Never replace unrelated cue properties on undo or redo.
  function panelFields(cue) {
    const fields = { text: cue.text, labels: cue.items?.map(item => item.text) };
    if (Object.hasOwn(cue, '_dirty')) fields._dirty = cue._dirty;
    return fields;
  }

  function panelRecord(label, index) {
    const project = MaweBoot.DATA;
    const track = project.tracks?.[0];
    const cue = track?.segments?.[index];
    if (project.tracks?.length !== 1 || track?.role !== 'main' || !track.id || !cue?.id
        || typeof cue.text !== 'string' || project.bindings?.length) return null;
    if (cue.items != null && (!Array.isArray(cue.items)
        || cue.items.some(item => typeof item?.text !== 'string'))) return null;
    return { kind: 'panelText', label, index, trackId: track.id, cueId: cue.id,
      fields: panelFields(cue), view: snapshotEditorSelection(),
      projectChanges: { projectImportDirty: MaweState.changes.projectImportDirty } };
  }

  function panelTarget(record) {
    const track = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    if (!track || track.id !== record.trackId) return null;
    const index = track.segments[record.index]?.id === record.cueId ? record.index
      : track.segments.findIndex(cue => cue.id === record.cueId);
    if (index < 0) return null;
    const cue = track.segments[index];
    if (record.fields.labels?.length !== cue.items?.length) return null;
    return { index, cue };
  }

  function applyPanelFields(cue, fields) {
    cue.text = fields.text;
    // FPS can change outside history. Never roll back the current frame projection.
    fields.labels?.forEach((text, i) => { cue.items[i].text = text; });
    if (Object.hasOwn(fields, '_dirty')) cue._dirty = fields._dirty;
    else delete cue._dirty;
  }

  function expandPanelRecord(record) {
    if (record.kind !== 'panelText') return;
    const target = panelTarget(record);
    if (!target) throw new Error('字幕已变更，无法恢复编辑前状态');
    const segs = snapshotSegments();
    const track = AsrEditorUtils.getMainTrack(segs);
    applyPanelFields(track.segments[target.index], record.fields);
    record.kind = 'segments';
    record.segs = segs;
    delete record.fields;
  }

  /** @param {string} label @param {{onSerialized?: (json: string) => void}} [options] */
  function captureAiBatchRecord(label, { onSerialized } = {}) {
    const record = captureSegmentsRecord(label, { captureView: true, onSerialized });
    record.kind = 'ai_batch';
    record.id = ++nextAiBatchId;
    record.markers = cloneValue(MaweBoot.DATA.markers);
    record.gapRemove = cloneValue(MaweBoot.DATA.gap_remove);
    record.hasMarkers = Object.hasOwn(MaweBoot.DATA, 'markers');
    record.hasGapRemove = Object.hasOwn(MaweBoot.DATA, 'gap_remove');
    record.projectChanges = { projectImportDirty: MaweState.changes.projectImportDirty,
      markersDirty: MaweState.changes.markersDirty, gapRemoveDirty: MaweState.changes.gapRemoveDirty };
    return record;
  }

  function refreshAiBatchViews() {
    const hadMarkers = Object.hasOwn(MaweBoot.DATA, 'markers');
    const markers = MaweBoot.DATA.markers;
    afterExternalMarkersChange();
    if (!Array.isArray(markers)) {
      if (hadMarkers) MaweBoot.DATA.markers = markers;
      else delete MaweBoot.DATA.markers;
    }
    MaweGapRemoveUi.updateGapRemoveUi();
    MaweGapPlayback?.refresh();
    MawePlaybackLoop.refreshSubtitlePreview();
  }

  function commitRecord(record) {
    editorHistory.push(record);
    // A UI or subscriber error must not turn a published record into a failed
    // transaction. History remains authoritative once pushed.
    try { updateUndoRedoButtons(); } catch (error) { console.error('History buttons failed', error); }
    notifyAiBatch(record, 'applied');
    return record;
  }

  function pushLayoutUndo(label, snapshot) {
    if (!snapshot) return;
    editorHistory.push(AsrEditorUtils.buildHistoryRecord('layout', label, snapshot));
    updateUndoRedoButtons();
  }


  function pushGapRemoveUndo(label) {
    editorHistory.push(AsrEditorUtils.buildHistoryRecord('gap_remove', label, {
      gapRemove: MaweBoot.DATA.gap_remove,
      gapRemoveDirty: MaweState.changes.gapRemoveDirty,
    }));
    updateUndoRedoButtons();
  }


  function pushMarkersUndo(label, markersSnapshot = null) {
    editorHistory.push(AsrEditorUtils.buildHistoryRecord(
      // 撤销栈存「变更前」快照：performUndo 会把当前状态推入 redo 栈并应用本记录。
      'markers', label, markersSnapshot ?? (MaweBoot.DATA.markers || []),
    ));
    updateUndoRedoButtons();
  }


  function buildPreviewRecord(label, preview) {
    const { htmlSubtitleStyle, ...presentation } = preview;
    const record = AsrEditorUtils.buildHistoryRecord('preview', label, presentation);
    // HTML style edits replace their snapshot. Share the immutable image string
    // across preview records instead of serializing the PNG at each adjustment.
    if (htmlSubtitleStyle !== undefined) record.preview.htmlSubtitleStyle = htmlSubtitleStyle;
    return record;
  }

  function pushPreviewUndo(label, preview) {
    editorHistory.push(buildPreviewRecord(label, preview));
    updateUndoRedoButtons();
  }


  function snapshotPreviewState() {
    return {
      assMode: MaweSettings.EDITOR_SETTINGS.assMode,
      htmlSubtitleStyle: MaweBoot.DATA.preview?.html_style || null,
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
    if (state.htmlSubtitleStyle !== undefined) {
      const preview = MaweBoot.DATA.preview ||= {};
      if (state.htmlSubtitleStyle) preview.html_style = state.htmlSubtitleStyle;
      else delete preview.html_style;
      MaweState.changes.previewGeometryDirty = true;
    }
    syncControls?.();
    MawePreviewGeometry.refreshPreviewGeometryEditable();
    MawePlaybackLoop.update();
  }


  // 按记录 kind 拍下当前状态，作为对端栈的镜像（label 沿用原记录）
  function snapshotCurrentForKind(kind, label, sourceRecord = null) {
    if (kind === 'annotation') {
      return annotationTargetsMatch(sourceRecord) ? captureAnnotationRecord(label, sourceRecord.type, sourceRecord.patch) : null;
    }
    if (kind === 'panelText') {
      const target = panelTarget(sourceRecord);
      return target && panelRecord(label, target.index);
    }
    if (kind === 'ai_batch') {
      const current = captureAiBatchRecord(label);
      current.id = sourceRecord.id;
      return current;
    }
    if (kind === 'audio_processing') {
      return { kind, label, audioProcessing: MaweAudioProcessing.settings() };
    }
    if (kind === 'layout') {
      return AsrEditorUtils.buildHistoryRecord(
        'layout', label, MaweCoreState.waveformEditor?.getLayoutHistorySnapshot?.() || null,
      );
    }
    if (kind === 'gap_remove') {
      return AsrEditorUtils.buildHistoryRecord('gap_remove', label, {
        gapRemove: MaweBoot.DATA.gap_remove,
        gapRemoveDirty: MaweState.changes.gapRemoveDirty,
      });
    }
    if (kind === 'markers') {
      return AsrEditorUtils.buildHistoryRecord(
        'markers', label, AsrEditorUtils.cloneMarkerValue(MaweBoot.DATA.markers || []),
      );
    }
    if (kind === 'preview') {
      return buildPreviewRecord(label, snapshotPreviewState());
    }
    const current = captureSegmentsRecord(label, { captureView: Boolean(sourceRecord?.view), textTiming: sourceRecord?.textTiming });
    if (sourceRecord?.aiChangeId) current.aiChangeId = sourceRecord.aiChangeId;
    if (sourceRecord?.fontPreview) current.fontPreview = snapshotPreviewState();
    return current;
  }


  function restoreEditorSelection(snapshot) {
  if (!snapshot) return;
  MaweState.selection.restore(snapshot.selection);
  const panelTrack = (MaweBoot.DATA.tracks || []).find(track => track.id === snapshot.panel?.track_id);
  const panelIndex = panelTrack?.segments?.findIndex(segment => segment.id === snapshot.panel?.segment_id) ?? -1;
  MaweCuePanelState.currentCuePanelKind = panelIndex < 0 ? 'main'
    : panelTrack.role === 'secondary' ? 'extension' : panelTrack.role;
  MaweCuePanelState.currentCuePanelTrackId = panelIndex >= 0 && panelTrack.role === 'secondary' ? panelTrack.id : null;
  MaweCuePanelState.currentCuePanelIdx = panelIndex;
  // Restore the fields before pruning. Retargeting commits the old panel and
  // must never write the empty pre-Undo inputs into a restored hidden cue.
  renderCurrentCuePanel();
  MaweSelection.pruneHiddenSelections();
}


  function applyHistoryRecord(record) {
  MaweWordTiming.clearSelection();
  if (record.kind === 'annotation') return applyAnnotationRecord(record);
  if (record.kind === 'ai_batch') {
    if (record.hasMarkers) MaweBoot.DATA.markers = cloneValue(record.markers);
    else delete MaweBoot.DATA.markers;
    if (record.hasGapRemove) MaweBoot.DATA.gap_remove = cloneValue(record.gapRemove);
    else delete MaweBoot.DATA.gap_remove;
    // Apply the segment snapshot through the same path as ordinary edits.
    applyHistoryRecord({ ...record, kind: 'segments' });
    refreshAiBatchViews();
    return true;
  }
  if (record.kind === 'audio_processing') {
    MaweAudioProcessing.change(record.audioProcessing, { recordHistory: false });
    return true;
  }
  if (record.kind === 'layout') {
    if (!MaweCoreState.waveformEditor?.restoreLayoutHistorySnapshot?.(record.layout)) {
      MaweHint.flashHint(MAWE_I18N.t('ui.could.not.restore.the.workspace.the.waveform.module.has'), 'warning');
      return false;
    }
    MaweBoot.DATA.workspace = MaweCoreState.waveformEditor.getLayoutData();
    return true;
  }
  if (record.kind === 'gap_remove') {
    MaweBoot.DATA.gap_remove = record.gapRemove;
    MaweState.changes.gapRemoveDirty = record.gapRemoveDirty;
    MaweGapRemoveUi.updateGapRemoveUi();
    MawePlaybackLoop.refreshSubtitlePreview();
    return true;
  }
  if (record.kind === 'markers') {
    MaweBoot.DATA.markers = AsrEditorUtils.normalizeMarkers(record.markers || []);
    afterExternalMarkersChange();
    return true;
  }
  if (record.kind === 'preview') {
    applyPreviewState(record.preview);
    return true;
  }
  if (record.kind === 'panelText') {
    const target = panelTarget(record);
    if (!target) return false;
    // Selection changes and active filters must take the normal restoration path.
    if (record.view.panel?.segment_id === record.cueId
        && record.view.panel.track_id === record.trackId
        && JSON.stringify(snapshotEditorSelection()) === JSON.stringify(record.view)
        && !MaweDom.searchEl.value && !MaweWordTiming.enabled && !MaweCoreState.waveformEditor?.drag
        && MaweBoot.DATA.tracks.length === 1) {
      const anchor = MaweCueListAnchor.captureCueListRenderAnchor();
      MaweCoreState.waveformEditor?.discardCueQuickEdit?.();
      const highlighted = target.cue._dirty;
      applyPanelFields(target.cue, record.fields);
      if (highlighted) target.cue._dirty = true;
      MaweCuePanelState.resetCuePanelEditState({ discard: true });
      MaweState.reconcileSegmentsDirty();
      MawePlaybackLoop.lastActive = -1;
      renderAll({ panelTextOnly: true, cueListAnchor: anchor });
      MaweViewUpdates.invalidate({ preview: 'update' });
      MaweAssManagerWiring?.syncAssStyleManager?.();
      return true;
    }
    expandPanelRecord(record);
  }
  const snapshot = record.segs;
  const cueListAnchor = MaweCueListAnchor.captureCueListRenderAnchor();
  const previousWaveformStructure = MaweMultiSubtitleCore.multiSubtitleWaveformStructureKey();
  MaweState.rememberSessionHighlights();
  // The restored cue can reuse an ID that an open popup still holds.
  MaweCoreState.waveformEditor?.discardCueQuickEdit?.();
  AsrEditorUtils.restoreSegmentsHistorySnapshot(MaweBoot.DATA, snapshot);
  if (record.fontPreview) applyPreviewState(record.fontPreview);
  MaweState.restoreSessionHighlights();
  if (record.projectChanges) Object.assign(MaweState.changes, record.projectChanges);
  MaweMultiSubtitleCore.normalizeMultiSubtitleState();
  for (const { trackId, ids } of record.extensionDrafts || []) {
    const drafts = new Set(ids);
    const track = MaweMultiSubtitleCore.getExtensionTrack(trackId);
    for (const segment of track?.segments || []) {
      if (drafts.has(segment.id)) markNewExtensionDraft(segment);
    }
  }
  MaweState.restoreSessionHighlights();
  MaweState.reconcileSegmentsDirty();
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
  renderAll({
    waveform: structureChanged ? 'full' : 'overlay',
    cueListAnchor,
  });
  // 暂停状态下撤销/重做不会触发播放器事件：与正向命令一致地刷新播放器
  // 字幕预览（SRT overlay），并通知 ASS 实际画面重查快照。
  MaweViewUpdates.invalidate({ preview: 'update' });
  MaweAssManagerWiring?.syncAssStyleManager?.();
  MaweAssFrame?.notifyProjectChanged?.();
  if (record.view) restoreEditorSelection(record.view);
  return true;
}


  // 活动预览尚未入历史栈。先取消整个手势并消费这次撤销/重做，
  // 避免恢复历史后旧拖动仍持有字幕对象，或把预览状态写入 redo。
  // 放在统一入口，同时覆盖快捷键、按钮和直接调用。
  function cancelActiveTimelineGesture() {
    if (MaweAssCuePosition?.cancelDrag()) return true;
    const waveform = MaweCoreState.waveformEditor;
    if (waveform?.wordDrag) {
      waveform.cancelWordDrag();
      return true;
    }
    return waveform?.cancelCueDrag?.() === true;
  }


  function toastUndoBlocked() {
    const waveform = MaweCoreState.waveformEditor;
    return historyGuarded() || MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight
      || MaweAssCuePosition?.dragging || Boolean(waveform?.drag || waveform?.wordDrag || waveform?.markerDrag
        || waveform?.createCueDrag || waveform?.markerCreateDrag || waveform?.cueQuickEdit)
      || Boolean(MaweInlineEdit.editingState || MaweInlineEdit.extensionEditingState
        || MaweCuePanelState.cuePanelUndoRecord || MaweCuePanelState.cuePanelUndoPushed);
  }

  function applyToastUndo(record) {
    const current = snapshotCurrentForKind(record.kind, record.label, record);
    if (!current) return false;
    const version = editorHistory.version();
    try {
      if (!applyHistoryRecord(record) || editorHistory.version() !== version) {
        throw new Error('Undo snapshot did not restore against its original history');
      }
    } catch (error) {
      if (editorHistory.version() === version) {
        try { applyHistoryRecord(current); } catch (rollbackError) { console.error('Undo rollback failed', rollbackError); }
      }
      updateUndoRedoButtons();
      MaweHint.flashHint(MAWE_I18N.t('ui.could.not.undo'), 'warning', { error });
      return false;
    }
    editorHistory.popUndo(current);
    MaweState.markProjectDirty();
    MaweViewUpdates.invalidate({ save: true });
    MaweHint.flashHint(`已撤销：${record.label}（剩 ${editorHistory.undoLength()} 步）`, 'success', { passive: true });
    updateUndoRedoButtons();
    return true;
  }

  const undoNotice = createScopedUndoNotice({
    top: editorHistory.peekUndo,
    revision: editorHistory.version,
    scope: () => MaweState.projectLoadPending ? null : [
      MaweState.projectEpoch, MaweState.projectLoadGeneration, MaweProjectLoad.projectBindingEpoch,
      MaweBoot.SERVER_CONFIG?.bindingGeneration, MaweBoot.SERVER_CONFIG?.sourceMediaId,
      MaweServerSave.projectFileHandle,
    ],
    fingerprint: MaweState.projectFingerprint,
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

  function notifyChange(record, { text, type = 'success', undo = false }) {
    const eligible = record?.kind === 'segments' || (record?.kind === 'annotation' && record.type === 'color');
    const undoAction = undo && eligible ? undoNotice.issue(record) : null;
    MaweHint.flashHint(text, type, undoAction ? { undoAction } : {});
  }

  function notifyDeleted(record, count, text) {
    notifyChange(record, { text, undo: count > 1 });
  }

  function performUndo() {
    if (cancelActiveTimelineGesture()) { updateUndoRedoButtons(); return; }
    const top = editorHistory.peekUndo();
    if (!top) { MaweHint.flashHint(MAWE_I18N.t('ui.there.is.nothing.to.undo'), 'invalid'); return; }
    if (top.kind === 'layout' && typeof MaweCoreState.waveformEditor?.restoreLayoutHistorySnapshot !== 'function') {
      MaweHint.flashHint(MAWE_I18N.t('ui.could.not.undo.the.workspace.change.the.waveform.module'), 'warning');
      return;
    }
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(false);  // 撤销前丢弃当前编辑（保持快照前后一致）
    const current = snapshotCurrentForKind(top.kind, top.label, top);
    if (!current && (top.kind === 'panelText' || top.kind === 'annotation')) { MaweHint.flashHint(MAWE_I18N.t('ui.history.undo.changed'), 'warning'); return; }
    const record = editorHistory.popUndo(current);
    if (!record) return;
    applyHistoryRecord(record);
    if (record.textTiming) MaweTextTiming?.restore(record.textTiming, 'undo');
    notifyAiBatch(record, 'undone');
    // 撤销可能变脏也可能变清洁，两种方向都立即刷新指示器（事件回调整体重算）。
    MaweState.markProjectDirty();
    MaweHint.flashHint(`已撤销：${record.label}（剩 ${editorHistory.undoLength()} 步）`, 'success', { passive: true });
    updateUndoRedoButtons();
  }


  function performRedo() {
    if (cancelActiveTimelineGesture()) { updateUndoRedoButtons(); return; }
    const top = editorHistory.peekRedo();
    if (!top) { MaweHint.flashHint(MAWE_I18N.t('ui.there.is.nothing.to.redo'), 'invalid'); return; }
    if (top.kind === 'layout' && typeof MaweCoreState.waveformEditor?.restoreLayoutHistorySnapshot !== 'function') {
      MaweHint.flashHint(MAWE_I18N.t('ui.could.not.redo.the.workspace.change.the.waveform.module'), 'warning');
      return;
    }
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(false);
    const current = snapshotCurrentForKind(top.kind, top.label, top);
    if (!current && (top.kind === 'panelText' || top.kind === 'annotation')) { MaweHint.flashHint(MAWE_I18N.t('ui.history.redo.changed'), 'warning'); return; }
    const record = editorHistory.popRedo(current);
    if (!record) return;
    applyHistoryRecord(record);
    if (record.textTiming) MaweTextTiming?.restore(record.textTiming, 'redo');
    notifyAiBatch(record, 'redone');
    // 与撤销一致：重做两个方向都立即刷新指示器。
    MaweState.markProjectDirty();
    MaweHint.flashHint(`已重做：${record.label}（剩 ${editorHistory.redoLength()} 步）`, 'success', { passive: true });
    updateUndoRedoButtons();
  }


  // modal 或文本输入聚焦时不触发全局撤销/重做（让浏览器/输入框自己处理）
  function historyGuarded() {
  const a = /** @type {HTMLElement} */ (document.activeElement);
  if (a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable)) {
    return true;
  }
  return MaweDom.textProcessModal.classList.contains('show')
      || document.getElementById('wrap-chars-modal')?.classList.contains('show')
      || MaweDom.multiSubtitleSplitModal?.classList.contains('show')
      || MaweDom.timedTextEditModal.classList.contains('show')
      || MaweDom.stickerModal.classList.contains('show')
      || MaweDom.stickerPreviewModal.classList.contains('show')
      || MaweDom.projectMediaModal.classList.contains('show')
      || getMaweDomPanels().assStyleWindow?.classList.contains('show');
}


  const undoBtn = /** @type {HTMLButtonElement} */ (document.getElementById('undo-btn'));


  const redoBtn = /** @type {HTMLButtonElement} */ (document.getElementById('redo-btn'));


  function updateUndoRedoButtons() {
    undoNotice.refresh();
    if (undoBtn) undoBtn.disabled = !editorHistory.canUndo();
    if (redoBtn) redoBtn.disabled = !editorHistory.canRedo();
  }

  MaweHistory = Object.freeze({
    UNDO_LIMIT,
    editorHistory,
    get gapRemoveDirty() { return MaweState.changes.gapRemoveDirty; },
    set gapRemoveDirty(v) { MaweState.changes.gapRemoveDirty = v; },
    panelRecord, panelTarget, expandPanelRecord, snapshotSegments,
    captureAnnotationRecord, annotationRecordChanged,
    snapshotEditorSelection,
    captureSegmentsRecord,
    captureAiBatchRecord,
    refreshAiBatchViews,
    onAiBatchHistory,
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
    createMergeSeparatorUndo: (record, apply) => (
      record?.kind === 'segments' && typeof apply === 'function' ? undoNotice.issue(record, apply) : null
    ),
    notifyChange,
    notifyDeleted,
    issueToastUndo: undoNotice.issue,
    historyGuarded,
    undoBtn,
    redoBtn,
    updateUndoRedoButtons
  });
}

export function captureSegmentsRecord(...args) { return MaweHistory.captureSegmentsRecord(...args); }
export function commitRecord(...args) { return MaweHistory.commitRecord(...args); }
export function applyHistoryRecord(...args) { return MaweHistory.applyHistoryRecord(...args); }
export function snapshotEditorSelection(...args) { return MaweHistory.snapshotEditorSelection(...args); }
export function snapshotPreviewState(...args) { return MaweHistory.snapshotPreviewState(...args); }
export function pushPreviewUndo(...args) { return MaweHistory.pushPreviewUndo(...args); }
export function pushGapRemoveUndo(...args) { return MaweHistory.pushGapRemoveUndo(...args); }
export function pushLayoutUndo(...args) { return MaweHistory.pushLayoutUndo(...args); }
export function pushMarkersUndo(...args) { return MaweHistory.pushMarkersUndo(...args); }
export function performUndo(...args) { return MaweHistory.performUndo(...args); }
export function performRedo(...args) { return MaweHistory.performRedo(...args); }
export function updateUndoRedoButtons(...args) { return MaweHistory.updateUndoRedoButtons(...args); }
