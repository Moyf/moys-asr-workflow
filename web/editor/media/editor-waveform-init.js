import { countShiftedCues } from '../state/editor-scoped-undo.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweTextTiming } from './editor-text-timing.js';
import { MawePreviewAudio } from './editor-preview-audio.js';
import { AsrWaveform } from './waveform.js';
import { mergeAdjacentSubtitle } from '../cues/editor-merge-adjacent.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { addCueRangeFromWaveform } from '../cues/editor-add-cue.js';
import { selectCueByClick } from '../cues/editor-binding-align.js';
import { MaweBoundDrag } from '../cues/editor-bound-drag.js';
import { getConfiguredEnterAction } from '../cues/editor-cue-events.js';
import { MaweCueListAnchor } from '../cues/editor-cue-list-anchor.js';
import { setCurrentCuePanelIndex, setCurrentCuePanelExtensionIndex, setCuePanelTarget } from '../cues/editor-cue-panel.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { splitFromContextMenu } from '../cues/editor-split-context.js';
import { MaweSplitCore } from '../cues/editor-split-core.js';
import { MaweStickerPicker } from '../cues/editor-sticker-picker.js';
import { seekFromWaveform, syncTimelineGroupRanges } from '../cues/editor-text-cleanup.js';
import { MaweTimeline } from '../cues/editor-timeline.js';
import { MaweWordTiming } from '../cues/editor-word-timing.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { MaweContextMenus } from '../ui/editor-context-menus.js';
import { MaweDisplaySettings } from '../ui/editor-display-settings.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { MaweGapRemoveUi } from '../ui/editor-gap-remove-ui.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweJklPlayback } from './editor-jkl.js';
import { MaweMediaPlayback } from './editor-media-playback.js';
import { MawePlaybackLoop } from './editor-playback-loop.js';
import { openOverlaySplitModal } from '../cues/editor-split-core.js';
import { showOverlayContextMenu } from '../ui/editor-context-menus.js';
import { selectOverlayCueRow, selectOverlayRange, toggleOverlaySelection } from '../cues/editor-overlay-cue-selection.js';
import { isPlaybackActive } from './editor-media-playback.js';
import { getOverlayTrack, overlayTrackVisible, convertMainCueToOverlayForDrag, convertOverlayCueToMainForDrag } from '../cues/overlay-track.js';
import * as markerEditing from '../markers/editor-marker-editing.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// 波形初始化：WaveformEditor 装配与 reapeaks 懒加载。
const CUE_DRAG_OVERLAP_HINT_SEEN = 'maw.editor.cue-drag-overlap-hint-seen.v1';
  let cueDragOverlapHintShown = false;

  function showCueDragOverlapHint() {
    if (cueDragOverlapHintShown) return;
    cueDragOverlapHintShown = true;
    try {
      if (window.localStorage.getItem(CUE_DRAG_OVERLAP_HINT_SEEN)) return;
      window.localStorage.setItem(CUE_DRAG_OVERLAP_HINT_SEEN, '1');
    } catch (_) {
      // If persistent storage is unavailable, still show only once per page.
    }
    const message = MAWE_I18N.t('ui.drag.overlap.hint');
    MaweHint.flashHint(message, 'info', { dismissible: true });
  }

  function initWaveformEditor() {
  let timingCommand = null;
  let boundDrag = null;
  if (!AsrWaveform) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.waveform.module.could.not.load.subtitle.editing.is'), 'warning');
    return;
  }
  MaweCoreState.waveformEditor = AsrWaveform.create({
    // A failed/cancelled load intent must not invalidate edits in the project
    // that remains installed. projectEpoch advances on actual replacement.
    getProjectSession: () => MaweState.projectEpoch,
    wordTiming: MaweWordTiming,
    beginWordEdit: () => MaweCommands.begin('调整字词时间码', { captureView: true }),
    commitWordEdit: (command, segment) => {
      MaweMultiSubtitleCore.markMainSegmentsDirty([segment]);
      return command.commit({ cueList: true });
    },
    getSegments: (track = 'main') => track === 'extension'
      ? (MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || [])
      : track === 'overlay'
        ? (overlayTrackVisible() ? (getOverlayTrack()?.segments || []) : [])
        : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments,
    getExtensionSegments: (trackId = null) => MaweMultiSubtitleCore.getExtensionTrack(trackId)?.segments || [],
    getTimelineTimeMs: MaweMediaPlayback.timelineTimeMs,
    getActiveExtensionTrackId: () => MaweMultiSubtitleCore.getActiveExtensionTrack()?.id,
    getCrossTrackSnapTargets: (track = 'main', excludedSegments = new Set()) => {
      if (!MaweSettings.EDITOR_SETTINGS.crossTrackSnap) return [];
      const collectEdges = (segments) => (segments || [])
        .filter((segment) => !excludedSegments.has(segment))
        .flatMap((segment) => [segment?.start, segment?.end])
        .filter((timeMs) => Number.isFinite(Number(timeMs)))
        .map((timeMs) => Number(timeMs));
      // 叠加轨与主轨互为吸附参照；多重字幕开启时副轨边界同样参与。
      if (track === 'overlay') {
        const targets = collectEdges(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
        if (MaweMultiSubtitleCore.multiSubtitleVisible()) targets.push(...collectEdges(MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments));
        return targets;
      }
      if (!MaweMultiSubtitleCore.multiSubtitleVisible()) {
        return track === 'main' && overlayTrackVisible()
          ? collectEdges(getOverlayTrack()?.segments)
          : [];
      }
      const otherSegments = track === 'extension'
        ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments : (MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || []);
      const targets = collectEdges(otherSegments);
      if (track === 'main' && overlayTrackVisible()) targets.push(...collectEdges(getOverlayTrack()?.segments));
      return targets;
    },
    getSelection: (track = 'main') => track === 'extension' ? MaweSelection.selectedExtensionIdxs
      : track === 'overlay' ? MaweState.selection.indices('overlay') : MaweSelection.selectedIdxs,
    getExtensionSelection: () => MaweSelection.selectedExtensionIdxs,
    getOverlaySelection: () => MaweState.selection.indices('overlay'),
    getBindingMarkerTargets: MaweMultiSubtitleCore.getBindingMarkerTargets,
    multiSubtitleVisible: () => MaweMultiSubtitleCore.multiSubtitleVisible(),
    // 波形上已经选中的块不会再次调用 selectCue；单独提供激活回调，
    // 避免联动选中主副字幕后点击另一条字幕时编辑区不切换。
    isPassiveMain: (idx) => MaweState.selection.isPassiveMain(idx),
    activateCue: (idx) => {
      MaweState.selection.add('main', idx);
      setCurrentCuePanelIndex(idx);
      MaweSelection.lastClickedIdx = idx;
      MaweCoreState.waveformEditor?.updateSelection();
    },
    activateExtensionCue: (idx) => {
      MaweState.selection.add('extension', idx);
      setCurrentCuePanelExtensionIndex(idx, MaweMultiSubtitleCore.getActiveExtensionTrack());
      MaweSelection.lastClickedExtensionIdx = idx;
      MaweCoreState.waveformEditor?.updateSelection();
    },
    selectOverlayCue: (idx) => {
      selectOverlayCueRow(idx);
      MaweState.selection.overlayAnchor = idx;
    },
    toggleOverlaySelection: (idx) => toggleOverlaySelection(idx),
    selectOverlayRange: (idx) => {
      if (MaweState.selection.overlayAnchor >= 0) selectOverlayRange(MaweState.selection.overlayAnchor, idx);
      else selectOverlayCueRow(idx);
      MaweState.selection.overlayAnchor = idx;
    },
    activateOverlayCue: (idx) => {
      setCuePanelTarget('overlay', idx);
    },
    getQuickEditEnterAction: (event) => getConfiguredEnterAction(event),
    onCueQuickEditMerge: (kind, index, direction, finishEdit) => {
      const track = kind === 'extension' ? MaweMultiSubtitleCore.getActiveExtensionTrack() : null;
      mergeAdjacentSubtitle(direction, { kind, index, track }, finishEdit);
    },
    onCueQuickEditSplit: (track, index, offset, popupState) => {
      const waveform = MaweCoreState.waveformEditor;
      const projectEpoch = MaweState.projectEpoch;
      const loadGeneration = MaweState.projectLoadGeneration;
      const trackTree = MaweBoot.DATA.tracks;
      const current = () => waveform === MaweCoreState.waveformEditor
        && projectEpoch === MaweState.projectEpoch && loadGeneration === MaweState.projectLoadGeneration
        && trackTree === MaweBoot.DATA.tracks;
      if (popupState.isCurrent && !popupState.isCurrent()) return false;
      const segments = track === 'extension' ? MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments
        : track === 'overlay' ? getOverlayTrack()?.segments : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      const segment = segments?.[index];
      if (!segment || offset <= 0 || offset >= String(segment.text || '').length) {
        MaweHint.flashHint(MAWE_I18N.t('ui.place.the.cursor.between.words.to.split'), 'invalid');
        return false;
      }
      const reopen = (nextIndex) => {
        if (!current()) return;
        if (!MaweSettings.EDITOR_SETTINGS.quickEditSplitFocusNext) {
          MaweSelection.clearSelection();
          MaweSelection.lastClickedIdx = -1;
          MaweSelection.lastClickedExtensionIdx = -1;
          return;
        }
        requestAnimationFrame(() => {
          if (!current()) return;
          const next = segments?.[nextIndex];
          if (!next || !waveform) return;
          if (track === 'extension') MaweSelection.selectOnlyExtension(nextIndex);
          else if (track === 'overlay') selectOverlayCueRow(nextIndex);
          else MaweSelection.selectOnly(nextIndex);
          waveform.revealTime(Number(next.start), true);
          waveform.openCueQuickEditAtIndex(track, nextIndex);
        });
      };
      if (track === 'main') {
        const signature = `${offset}:${segment.text}`;
        const previous = MaweSplitCore.pendingLinkedSplit;
        const split = MaweSplitCore.splitAtCursor(null, {
          listFeedback: false,
          explicit: { idx: index, cursorOffset: offset, force: popupState.forceSplitSignature === signature,
            onForcedSplitArmed: () => { popupState.forceSplitSignature = signature; } },
        });
        if (split) { reopen(index + 1); return true; }
        if (MaweSplitCore.pendingLinkedSplit && MaweSplitCore.pendingLinkedSplit !== previous) {
          MaweSplitCore.pendingLinkedSplit.onQuickEditSplitComplete = reopen;
          return true;
        }
        return false;
      }
      const time = MaweSplitCore.splitTimeForTextOffset(segment, offset);
      const opened = track === 'extension'
        ? MaweSplitCore.openExtensionSplitModal(index, time, MaweMultiSubtitleCore.getActiveExtensionTrack(), { extensionOffset: offset, timeSource: 'text' })
        : openOverlaySplitModal(index, time, { extensionOffset: offset, timeSource: 'text' });
      if (opened && MaweSplitCore.pendingLinkedSplit) MaweSplitCore.pendingLinkedSplit.onQuickEditSplitComplete = reopen;
      return opened;
    },
    // 波形字幕块双击的快速编辑气泡提交入口：与字幕面板/行内编辑同一套
    // 命令事务（可撤销），文本变更走 cueList + 波形覆盖层 + 预览刷新。
    onCueQuickEditText: (track, index, text) => {
      const segments = track === 'extension'
        ? (MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || [])
        : track === 'overlay'
          ? (getOverlayTrack()?.segments || [])
          : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      const segment = segments[index];
      if (!segment || segment.text === text) return;
      const label = track === 'extension'
        ? '快速编辑副字幕'
        : track === 'overlay' ? '快速编辑叠加字幕' : '快速编辑字幕';
      MaweCommands.run(label, () => {
        const previousText = segment.text;
        segment.text = text;
        segment._dirty = true;
        if (track === 'main') {
          MaweWordTiming.syncTextChange(segment, previousText, { manual: true });
          MaweMultiSubtitleCore.syncBindingOffsets();
        }
        if (track === 'overlay') {
          const overlayTrack = getOverlayTrack();
          if (overlayTrack) overlayTrack._dirty = true;
        } else {
          MaweMultiSubtitleCore.markMultiSubtitleDirty();
        }
      }, { invalidate: { cueList: true, waveform: 'overlay', preview: 'update' } });
    },
    // 字词气泡提交：把句文本中该字词的字符区间替换为新文本，items 时间
    // 不动，文字经既有 syncTextChange 同步（等长替换必然成功；非等长但
    // 变更落在单字词区间内同样支持）。打开期间句文本变了则重新解析区间，
    // 解析失败提示改从字幕列表编辑。
    onWordQuickEditText: (segmentIndex, itemIndex, text) => {
      const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[segmentIndex];
      if (!segment) return;
      const previousText = String(segment.text ?? '');
      const ranges = AsrEditorUtils.wordCharRanges(previousText, segment.items || []);
      const range = ranges?.[itemIndex];
      if (!range) {
        MaweHint.flashHint(MAWE_I18N.t('ui.word.timing.and.sentence.text.do.not.match.edit'), 'warning');
        return;
      }
      const sourceChars = Array.from(previousText);
      const previousWord = sourceChars.slice(range.start, range.end).join('');
      if (text === previousWord) return;
      // 字词至少保留一个发音字符：清空/仅剩中性符号会让句↔字词映射失效。
      if (!Array.from(text).some((ch) => !AsrEditorUtils.isTimedTextNeutralToken(ch, true))) {
        MaweHint.flashHint(MAWE_I18N.t('ui.a.word.must.retain.at.least.one.pronounced.character'), 'warning');
        return;
      }
      MaweCommands.run('编辑字词', () => {
        segment.text = [...sourceChars.slice(0, range.start), ...Array.from(text), ...sourceChars.slice(range.end)].join('');
        segment._dirty = true;
        MaweWordTiming.syncTextChange(segment, previousText, { manual: true });
        MaweMultiSubtitleCore.syncBindingOffsets();
        MaweMultiSubtitleCore.markMultiSubtitleDirty();
      }, { invalidate: { cueList: true, waveform: 'overlay', preview: 'update' } });
    },
    // Shift+拖动逃逸：主轨邻居挡路时把被拖字幕迁入叠加轨，返回新下标。
    convertCueToOverlay: (idx, drag) => {
      if (drag.boundDragTimelineOriginals || MaweMultiSubtitleCore.bindingForMainIndex(idx)) {
        MaweBoundDrag.ensureBoundDragTimelineOriginals(drag);
        MaweBoundDrag.restoreBoundDragTimelineOriginals(drag);
      }
      return convertMainCueToOverlayForDrag(idx, removedBindings => {
        const impacts = drag.boundDragImpacts ??= new Map();
        impacts.clear();
        drag.boundOriginals?.clear();
        if (removedBindings.length) drag.shiftMainOriginal ??= drag.originals.get(idx);
        for (const { target } of removedBindings) {
          const track = MaweMultiSubtitleCore.getExtensionTrack(target?.track_id);
          const segment = MaweMultiSubtitleCore.extensionSegmentById(target?.segment_id, track);
          if (segment) impacts.set(segment, {
            segment, trackId: track.id, action: 'unbind', unbound: true,
            start: segment.start, end: segment.end,
          });
        }
      });
    },
    // Shift+拖动往返：叠加轨字幕拖回主轨空隙时移回主轨，返回新下标。
    convertOverlayCueToMainDrag: (idx, drag) => {
      const mainIndex = convertOverlayCueToMainForDrag(idx);
      if (mainIndex >= 0 && drag.shiftMainOriginal) {
        MaweBoundDrag.restoreBoundDragTimelineOriginals(drag);
        drag.boundDragImpacts?.clear();
      }
      return mainIndex;
    },
    showOverlayContextMenu: (x, y, idx) => showOverlayContextMenu(x, y, idx),
    captureBoundSelectionHint: (track, idx, event) => MaweSelection.captureBoundSelectionHint(track, idx, event),
    selectCue: (idx) => {
      selectCueByClick(idx);
      MaweSelection.lastClickedIdx = idx;
      const cue = MaweCoreState.container.querySelector(`.cue[data-idx="${idx}"]`);
      if (cue) MaweCueListAnchor.scrollCueIntoViewIfNeeded(cue);
    },
    clearSelection: () => MaweSelection.clearSelection(),
    toggleCueSelection: (idx) => {
      MaweSelection.toggleSel(idx);
      MaweSelection.lastClickedIdx = idx;
    },
    selectExtensionCue: (idx) => {
      MaweSelection.selectOnlyExtension(idx);
      MaweSelection.lastClickedExtensionIdx = idx;
    },
    toggleExtensionSelection: (idx) => {
      MaweSelection.toggleExtensionSelection(idx, MaweMultiSubtitleCore.getActiveExtensionTrack());
      MaweSelection.lastClickedExtensionIdx = idx;
    },
    selectExtensionRange: (idx) => MaweSelection.extendCueSelection('extension', idx),
    selectCueRange: (idx) => MaweSelection.extendCueSelection('main', idx),
    // 波形 Shift+框选：把命中的一批下标追加进当前多选（追加语义，不改 Shift 锚点）。
    // 批量入口只做一次列表类刷新/计数/面板切换，避免几千条框选逐条全表扫描。
    addCueSelection: (idxs) => {
      MaweSelection.addManyToSelection(idxs);
    },
    addExtensionSelection: (idxs) => {
      const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
      MaweSelection.addManyToExtensionSelection(idxs, track);
    },
    seek: (timeSec, options = {}) => {
      const mediaSeek = seekFromWaveform(timeSec, options);
      if (!options.dragPreview) MaweCueListAnchor.resumeCueListFollowing();
      return mediaSeek;
    },
    isPlaybackActive,
    isSubtitlePlaying: () => MaweMediaPlayback.isSubtitlePlaying,
    onPlayheadDragStateChange: (active) => {
      MawePlaybackLoop.waveformPlayheadDragging = active === true;
      if (!active) MaweCueListAnchor.resumeCueListFollowing();
    },
    togglePlayback: MaweMediaPlayback.togglePlayback,
    toggleDisabled: (idxs, track = 'main') => MaweStickerPicker.toggleDisabled(idxs, track),
    getHideDisabled: () => MaweDom.hideDisabled,
    getGapRemoveGaps: MaweGapRemoveData.getGapRemoveGaps,
    getRemovedGapRanges: MaweGapRemoveData.getRemovedGapRanges,
    getGapOperationMode: MaweGapRemoveUi.getGapRemoveOperationMode,
    toggleGapRemoved: MaweGapRemoveUi.toggleGapRemoved,
    applyGapRange: MaweGapRemoveUi.applyManualGapRange,
    resizeGapBoundary: MaweGapRemoveUi.resizeManualGapBoundary,
    moveGap: (index, deltaMs, linkedSnapshot) => MaweGapRemoveUi.translateManualGap(index, deltaMs, 'move', linkedSnapshot),
    copyGap: (index, deltaMs) => MaweGapRemoveUi.translateManualGap(index, deltaMs, 'copy'),
    // 通用 Marker / Region：数据读取与全部变更都收敛在 MaweMarkerEditing，
    // 波形模块只负责手势与预览。
    getMarkers: () => markerEditing.getMarkers(),
    getProjectEpoch: () => MaweState.projectEpoch,
    onMarkerAdd: (startMs) => markerEditing.addMarkerAt(startMs),
    onMarkerCreateRegion: (startMs, endMs) => markerEditing.createMarkerRegion(startMs, endMs),
    onMarkerMove: (markerId, deltaMs) => markerEditing.moveMarker(markerId, deltaMs),
    onMarkerResize: (markerId, edge, valueMs) => markerEditing.resizeMarker(markerId, edge, valueMs),
    // 双击浮层的字段编辑：统一走 MaweMarkerEditing.updateMarkerFields（撤销/标脏/刷新都在那一层）。
    onMarkerQuickEditFields: (markerId, fields) => markerEditing.updateMarkerFields(markerId, fields),
    onMarkerQuickEditDelete: (markerId) => markerEditing.deleteMarker(markerId),
    previewGapAt: MawePlaybackLoop.previewGapAt,
    showGapContextMenu: (x, y, index) => MaweContextMenus.showGapContextMenu(x, y, index),
    showContextMenu: (x, y, idx, timeMs, options) => MaweContextMenus.showContextMenu(x, y, idx, timeMs, options),
    showExtensionContextMenu: (x, y, idx, timeMs) => MaweContextMenus.showExtensionContextMenu(x, y, idx, timeMs),
    showBlankWaveformMenu: (timeMs, x, y, track, event) => MaweContextMenus.showWaveformBlankMenu(timeMs, x, y, track, event),
    getTextTimingEntry: () => MaweTextTiming?.current(),
    addCueRange: (startMs, endMs, x, y, track = 'main', options) => {
      const entry = options?.textTiming;
      if (entry) {
        const current = MaweTextTiming?.current();
        if (current?.session !== entry.session || current.index !== entry.index) return;
      }
      const created = addCueRangeFromWaveform(startMs, endMs, x, y, track, options);
      if (created && entry) MaweTextTiming.consume(entry);
      return created;
    },
    // 叠加轨启用（勾选「叠加字幕」）时，主轨占用位置按 Ctrl(Cmd)+拖动可
    // 直接创建叠加字幕；由波形侧改道创建轨道，这里只提供开关状态。
    getOverlayCreateEnabled: () => getOverlayTrack()?.enabled === true,
    onCueCreateRejected: (reason) => {
      if (reason === 'too-short') MaweHint.flashHint(MAWE_I18N.t('ui.the.blank.range.is.shorter.than.100.ms.cannot'), 'warning');
      if (reason === 'occupied') MaweHint.flashHint(getOverlayTrack()?.enabled === true
        ? MAWE_I18N.t('ui.a.subtitle.already.exists.at.this.position.cannot.create')
        : MAWE_I18N.t('ui.a.subtitle.already.exists.at.this.position.cannot.create.2'), 'warning');
    },
    // 字词时间码显示时双击波形主字幕块的拦截提示（列表行内编辑不受影响）。
    // 剃刀工具：在波形指针位置安全拆分字幕。复用右键菜单的波形时间拆分路径；
    // 有可靠主轨字词时间码时沿用字词锚点，否则在弹窗中保留指针的绝对切点。
    splitCueAtTime: (idx, timeMs) => splitFromContextMenu(idx, 0, 0, timeMs),
    splitOverlayCueAtTime: (idx, timeMs) => openOverlaySplitModal(
      idx, Number.isFinite(timeMs) ? MaweTimeline.timelineFrameAlignedMilliseconds(timeMs) : timeMs,
    ),
    getClickBehavior: () => MaweSettings.EDITOR_SETTINGS.clickBehavior,
    getClickTarget: () => MaweSettings.EDITOR_SETTINGS.clickTarget,
    getAutoSnapAdjacentCues: () => MaweSettings.EDITOR_SETTINGS.autoSnapAdjacentCues,
    getAllowCueDragOverlap: () => MaweSettings.EDITOR_SETTINGS.allowCueDragOverlap,
    onCueDragOverlapBlocked: showCueDragOverlapHint,
    getAdjacentBoundaryMode: () => MaweSettings.EDITOR_SETTINGS.adjacentBoundaryMode,
    getCueTiming: () => MaweTimeline.timelineTimingAdapter(),
    getSnapToFrame: () => MaweTimeline.timelineIsFrameMode() && MaweSettings.EDITOR_SETTINGS.timelineSnapToFrame,
    getWaveShapeSource: () => MaweSettings.EDITOR_SETTINGS.waveShapeSource,
    // JKL 倒放靠逐帧回退实现，媒体元素本身处于暂停态；倒放期间同样视为播放中。
    getHoverSeekPreview: () => MaweSettings.EDITOR_SETTINGS.hoverSeekPreview && !MaweJklPlayback.jklReversePlaying,
    showTrackBadges: () => MaweSettings.EDITOR_SETTINGS.multiSubtitleShowTrackBadges,
    onBeginEdit: (label) => {
      if (!timingCommand) {
        boundDrag = null;
        timingCommand = MaweCommands.begin(label, { captureView: true });
      }
    },
    onCancelEdit: () => {
      const command = timingCommand;
      timingCommand = null;
      boundDrag = null;
      command?.cancel();
    },
    syncBoundCueDrag: (drag) => {
      MaweBoundDrag.syncBoundCueDrag(drag);
      if (drag?.track === 'main') boundDrag = drag;
    },
    prepareBoundCueDrag: MaweBoundDrag.prepareBoundCueDrag,
    onLayoutUndo: (label, snapshot) => MaweHistory.pushLayoutUndo(label, snapshot),
    // 波形模块经依赖注入访问脏态事件；不直接引用 MaweState 全局。
    markProjectDirty: () => MaweState.markProjectDirty(),
    onCommitEdit: (idxs, kind, track = 'main', independent = false, details = null) => {
      const editedTracks = details?.moveTracks || [{ track, indices: idxs }];
      let linkedChanged = false;
      let syncImpact = boundDrag ? MaweBoundDrag.boundDragImpact(boundDrag) : null;
      boundDrag = null;
      if (kind === 'resize-boundary-pointer' && track === 'main' && !independent) {
        const targetIndex = Number.isInteger(details?.targetIndex) ? details.targetIndex : idxs[0];
        const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[targetIndex];
        const original = details?.original;
        if (main && original) {
          const patch = {
            oldStart: original.start,
            oldEnd: original.end,
            edge: details.edge,
            mode: 'range',
          };
          linkedChanged = MaweMultiSubtitleCore.syncBoundExtensionForMain(main, patch);
          syncImpact = { squeezedCount: patch.syncSqueezedCount, removedCount: patch.syncRemovedCount, unboundCount: patch.syncUnboundCount };
        }
      }
      syncTimelineGroupRanges();
      // 拖动预览期间保持下标稳定；提交时再整理副轨数组，避免冲突裁剪后
      // 原本位于目标前面的字幕保留右侧区间而落到目标之后，保存时违反顺序契约。
      if (MaweMultiSubtitleCore.multiSubtitleVisible() && editedTracks.some((entry) => entry.track !== 'overlay')) MaweMultiSubtitleCore.sortExtensionTrackSegments(MaweMultiSubtitleCore.getActiveExtensionTrack());
      MaweMultiSubtitleCore.syncBindingOffsets();
      const mainIndices = editedTracks.find((entry) => entry.track === 'main')?.indices || [];
      MaweMultiSubtitleCore.markMainSegmentsDirty(mainIndices.map((idx) => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx]).filter(Boolean));
      const overlayIndices = editedTracks.find((entry) => entry.track === 'overlay')?.indices;
      if (overlayIndices) {
        const overlay = getOverlayTrack();
        if (overlay) {
          overlay._dirty = true;
          overlayIndices.forEach((idx) => { if (overlay.segments[idx]) overlay.segments[idx]._dirty = true; });
          MaweState.markProjectDirty();
        }
      }
      if (linkedChanged || MaweMultiSubtitleCore.multiSubtitleVisible() || track === 'extension') MaweMultiSubtitleCore.markMultiSubtitleDirty();
      const command = timingCommand;
      timingCommand = null;
      // 长工程优化：多重字幕不可见时，主轨/叠加轨的时间类提交只补丁受影响行，
      // 不全量重建字幕列表（几千条时 renderAll 每次松手冻结数百毫秒，
      // 全选状态下秒级，见 docs/logs/unversioned/2026-10-07/PERF_CUE_DRAG_RESEARCH.md）。
      // 换轨拖动（Shift+拖动主↔叠加）改变行结构，必须回退全量重建。
      const cueListPatch = (track === 'main' || track === 'overlay')
        && !(details && details.trackChanged)
        && !details?.moveTracks
        && !MaweMultiSubtitleCore.multiSubtitleVisible()
        ? (track === 'main' ? { mainIndices: idxs } : { overlayIndices: idxs })
        : null;
      const listInvalidation = cueListPatch ? { cueListPatch } : { cueList: true };
      const impactMessages = () => {
        const impacts = details?.dragImpacts || [];
        const shortened = impacts.filter(({ action }) => action === 'shorten').length;
        const removed = impacts.filter(({ action }) => action === 'remove').length;
        const unbound = impacts.filter(({ unbound }) => unbound).length;
        return [
          shortened && MAWE_I18N.t('feedback.0.1.secondary.subtitle.2', MAWE_I18N.t('feedback.shortened'), shortened, MAWE_I18N.pluralSuffix(shortened)),
          removed && MAWE_I18N.t('feedback.0.1.secondary.subtitle.2', MAWE_I18N.t('feedback.removed'), removed, MAWE_I18N.pluralSuffix(removed)),
          unbound && MAWE_I18N.t('feedback.0.1.secondary.subtitle.2', MAWE_I18N.t('feedback.unbound'), unbound, MAWE_I18N.pluralSuffix(unbound)),
        ].filter(Boolean);
      };
      let showedMoveNotice = false;
      const moveNotice = kind === 'move' && !details?.transferred ? record => {
        const count = countShiftedCues(record?.segs, MaweBoot.DATA, { frameMode: MaweTimeline.timelineIsFrameMode() });
        if (count < 2) return null;
        showedMoveNotice = true;
        const impacts = impactMessages();
        const messages = [MAWE_I18N.t('feedback.moved.cues', count, MAWE_I18N.pluralSuffix(count)), ...impacts];
        const fallback = !impacts.length && MaweMultiSubtitleCore.boundSyncImpactText(syncImpact);
        if (fallback) messages.push(fallback);
        return {
          text: messages.join(' · '),
          type: messages.length > 1 ? 'warning' : 'success',
          undo: true,
        };
      } : null;
      if (command && !command.commit(listInvalidation, moveNotice)) return;
      if (!command) MaweViewUpdates.invalidate(listInvalidation);
      MaweViewUpdates.invalidate({ preview: 'update' });
      if (showedMoveNotice) return;
      if (details?.transferred) {
        MaweHint.flashHint(track === 'main' ? MAWE_I18N.t('ui.converted.to.main.subtitle')
          : details.dragImpacts?.some(({ unbound }) => unbound) ? MAWE_I18N.t('ui.converted.to.overlay.subtitle.and.unbound.secondary.subtitles') : MAWE_I18N.t('ui.converted.to.overlay.subtitle'));
        return;
      }
      if (details?.dragImpacts?.length) {
        MaweHint.flashHint(impactMessages().join(' · '), 'warning');
        return;
      }
      const impactText = MaweMultiSubtitleCore.boundSyncImpactText(syncImpact);
      const successText = kind === 'move'
        ? details?.moveTracks
          ? `已移动 ${editedTracks.reduce((total, entry) => total + entry.indices.length, 0)} 条字幕`
          : track === 'extension'
          ? `已移动 ${idxs.length} 条副字幕`
          : track === 'overlay'
            ? `已移动 ${idxs.length} 条叠加字幕`
            : `已${independent ? '独立' : '联动'}移动 ${idxs.length} 条字幕`
        : kind === 'resize-boundary-pointer'
          ? `已定位${track === 'extension' ? '副字幕' : track === 'overlay' ? '叠加字幕' : '字幕'}${details?.edge === 'start' ? '起点' : '终点'}`
        : kind === 'resize-boundary'
          ? `已${independent ? '独立' : '联动'}调整第 ${idxs[0] + 1} / ${idxs[1] + 1} 条边界`
          : kind === 'resize-boundary-independent'
            ? `已独立调整第 ${idxs[0] + 1} 条字幕边界`
            : `已调整${track === 'overlay' ? '叠加字幕' : '字幕'}时间`;
      MaweHint.flashHint(`${successText}${impactText ? `，${impactText}` : ''}`, impactText ? 'warning' : undefined);
    },
    onPayload: (payload) => {
      MaweBoot.DATA.waveform = payload;
    },
  });
  MaweCoreState.waveformEditor.attachPlayer(MaweCoreState.player);
  MaweCoreState.waveformEditor.setLayoutData(MaweBoot.DATA.workspace || null, { render: false });
  MaweDisplaySettings.applyEditorDisplaySettings(MaweBoot.DATA.workspace?.editorDisplay);
  MaweCoreState.waveformEditor.setSpectralPayload(MaweBoot.DATA.spectral || null, { render: false });
  MaweCoreState.waveformEditor.setPayload(MaweBoot.DATA.waveform || null, { render: false });
  MaweCoreState.waveformEditor.setReapeaksWaveform(MaweBoot.DATA.waveform_reapeaks || null, { render: false });
  // 振幅拟合要在 setLayoutData 之后：得先知道本工程是否已有手调决定。
  MaweCoreState.waveformEditor.setLoudnessStats(MaweBoot.DATA.loudness || null, { render: false });
}



  // 原地切换工程（打开本地 .mosp / 新建空白 / 导入）会让 DATA 换成一个新工程，
  // 但服务器的 /api/waveform 仍描述它自己绑定的旧工程。每次 applyCanonicalProject
  // 递增该纪元；在途的延迟加载响应据此作废并终止轮询，旧工程的
  // spectral / 波形 / 响度载荷绝不会套到新工程的波形上。
let deferredReapeaksEpoch = 0;
let manualReapeaksEpoch = -1;

function noteManualReapeaks() {
  manualReapeaksEpoch = deferredReapeaksEpoch;
}

  // 重试必须绑定发起时的工程纪元：排期期间原地切换了工程，这次重试就该取消。
  // 否则新纪元的调用会原样接受旧工程的服务器载荷。
function scheduleDeferredReapeaksRetry(delayMs, epoch) {
  window.setTimeout(() => {
    if (epoch === deferredReapeaksEpoch) void loadDeferredReapeaks();
  }, delayMs);
}

async function loadDeferredReapeaks() {
  const url = MaweBoot.SERVER_CONFIG?.waveformUrl;
  const editor = MaweCoreState.waveformEditor;
  if (!url || !editor) return;
  const epoch = deferredReapeaksEpoch;
  const binding = MaweBoot.SERVER_CONFIG?.bindingGeneration;
  try {
    const response = await fetch(url, { cache: 'no-store' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.ok !== true) throw new Error(MAWE_I18N.feedback(result) || `服务器返回 ${response.status}`);
    if (epoch !== deferredReapeaksEpoch || editor !== MaweCoreState.waveformEditor) return;
    const currentBinding = MaweBoot.SERVER_CONFIG?.bindingGeneration;
    if (result.bindingGeneration != null && result.bindingGeneration !== currentBinding) {
      if (binding !== currentBinding) scheduleDeferredReapeaksRetry(500, epoch);
      return;
    }
    if (result.status === 'loading' || result.status === 'pending') {
      scheduleDeferredReapeaksRetry(500, epoch);
      return;
    }
    if (result.status !== 'ready' || !(result.waveform || result.spectral || result.waveform_reapeaks || result.loudness)) return;
    if (result.waveform) {
      MaweBoot.DATA.waveform = result.waveform;
      if (!MawePreviewAudio?.active) {
        editor.setPayload(result.waveform, { render: false, preservePosition: true });
      }
    }
    if (manualReapeaksEpoch !== epoch) {
      MaweBoot.DATA.spectral = result.spectral || null;
      MaweBoot.DATA.waveform_reapeaks = result.waveform_reapeaks || null;
      MaweBoot.DATA.loudness = result.loudness || null;
      if (!MawePreviewAudio?.active) {
        editor.setSpectralPayload(MaweBoot.DATA.spectral, { render: false });
        editor.setReapeaksWaveform(MaweBoot.DATA.waveform_reapeaks, { render: false });
        editor.setLoudnessStats(MaweBoot.DATA.loudness, { render: false });
      }
    }
    editor.redrawWaveformCanvases();
  } catch (_error) {
    scheduleDeferredReapeaksRetry(1000, epoch);
  }
}

export const MaweWaveformInit = {
  initWaveformEditor,
  loadDeferredReapeaks,
  noteManualReapeaks,
  get deferredReapeaksEpoch() { return deferredReapeaksEpoch; },
  set deferredReapeaksEpoch(v) { deferredReapeaksEpoch = v; }
};
Object.freeze(MaweWaveformInit);
