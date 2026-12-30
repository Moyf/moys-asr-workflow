import { cueStyleWriter } from '../../shared/utils/cue-styles.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweExportSrt } from '../io/editor-export-srt.js';
import { MaweProjectSave } from '../io/editor-project-save.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweStickerOverlay } from '../media/editor-sticker-overlay.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweAssCuePosition } from '../styles/editor-wiring-ass-cue-position.js';
import { MaweAssStorageWiring } from '../styles/editor-wiring-ass-storage.js';
import { MaweDisplaySettings } from '../ui/editor-display-settings.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweGapRemoveUi } from '../ui/editor-gap-remove-ui.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweCueListAnchor } from './editor-cue-list-anchor.js';
import { MaweInlineEdit } from './editor-inline-edit.js';
import { MaweSelection } from './editor-selection.js';
import { scheduleOnboarding } from '../boot/editor-onboarding.js';
let MaweCuePanel;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { buildOverlayCueEl } from './editor-overlay-cue-rows.js';
import { applyCharCount, bindBatchedDualCueEvents, buildBoundExtensionIds, buildCueEl, buildDualCueEl, buildExtensionCueEl, fmtShort, refreshCueSpeakerPresentation, setTextHtml, speakerName } from './editor-cue-elements.js';
import { captureCueListRenderAnchor, invalidateCueListVisualAnchorRestore, restoreCueListRenderAnchor, scrollCueToCenter } from './editor-cue-list-anchor.js';
import { startEdit } from './editor-inline-edit.js';
import { openExtensionSplitModal, openOverlaySplitModal, splitAtCursor, splitTimeForTextOffset } from './editor-split-core.js';
import { refreshTimedTextEditButton } from './editor-timed-text-edit.js';
import { formatTimelineTimecode, millisecondsFromFrameNumber, parseFrameTimecode, projectTimebase, syncProjectTimebaseAndBindingOffsets, timelineIsFrameMode, timelineMinimumDurationMs, timelineTimingAdapter } from './editor-timeline.js';
import { MaweWordTiming, syncTextChange } from './editor-word-timing.js';
import { MaweColorFilter, refreshColorFilterUi, syncColorFilterControls } from './editor-color-filter.js';
import { applySearch } from './editor-search.js';
import { selectOnly, selectOnlyExtension, stickerUrl, updateMultiSelectionClasses } from './editor-selection.js';
import { getOverlayTrack, overlayTrackVisible } from './overlay-track.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

export function initMaweCuePanel() {
  // 当前字幕面板：renderAll 协调、目标切换与时间/items 重映射。
  // 由 split-cluster codemod 自 editor.js 拆出。
  // === 渲染 ===
  function rebuildCueList() {
  // cues-container 同时是字幕列表和停靠模块；重绘列表时不要把布局编辑模式
  // 下的顶部拖拽栏一起清掉。
  const dockHandle = MaweCoreState.container.querySelector(':scope > .dock-handle');
  const cueListToolbar = MaweCoreState.container.querySelector(':scope > .cue-list-toolbar');
  const emptyState = MaweDom.cuesEmpty;
  MaweCoreState.container.replaceChildren();
  if (dockHandle) MaweCoreState.container.appendChild(dockHandle);
  if (cueListToolbar) MaweCoreState.container.appendChild(cueListToolbar);
  if (emptyState) {
    emptyState.classList.toggle('hidden', AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length > 0);
    MaweCoreState.container.appendChild(emptyState);
  }
  const cueFragment = document.createDocumentFragment();
  const multiVisible = MaweMultiSubtitleCore.multiSubtitleVisible();
  const overlayVisible = overlayTrackVisible();
  const displayMode = MaweBoot.DATA.bilingual.display_mode || 'both';
  // 叠加行在单轨和多重字幕的所有显示模式下都要渲染：按 start 归并插入，
  // 同 start 时主/副行在前、叠加行在后（与 mergeMainAndOverlaySegments 一致）。
  const overlaySegments = overlayVisible ? getOverlayTrack().segments : [];
  const rows = [];
  const batchSize = 64;
  let batchedTrack = null;
  if (!multiVisible || displayMode === 'main') {
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.forEach((seg, i) => rows.push({ start: seg.start, order: 0, el: buildCueEl(seg, i) }));
  } else if (displayMode === 'extension') {
    const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
    track.segments.forEach((seg, i) => rows.push({ start: seg.start, order: 0, el: buildExtensionCueEl(seg, i, track) }));
  } else {
    const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
    const bindings = MaweMultiSubtitleCore.getMultiSubtitleState().bindings;
    const boundExtensionIds = buildBoundExtensionIds(bindings, track.id);
    const displayRows = AsrEditorUtils.buildMultiDisplayRows(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, track.segments, bindings);
    if (displayRows.length + overlaySegments.length > batchSize) batchedTrack = track;
    displayRows.forEach((row) => {
      const mainSeg = row.mainIndex == null ? null : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[row.mainIndex];
      const extensionSeg = row.extensionIndex == null ? null : track.segments[row.extensionIndex];
      rows.push({
        start: mainSeg ? mainSeg.start : (extensionSeg ? extensionSeg.start : 0),
        order: 0,
        el: buildDualCueEl(row.mainIndex, row.extensionIndex, track, boundExtensionIds, Boolean(batchedTrack)),
      });
    });
  }
  overlaySegments.forEach((seg, i) => rows.push({ start: seg.start, order: 1, el: buildOverlayCueEl(seg, i) }));
  rows.sort((a, b) => a.start - b.start || a.order - b.order);
  // Group long single-column lists too. A visibility boundary per cue makes
  // opening a modal and changing speaker colors relayout thousands of rows.
  // Short lists can keep the existing per-row layout and scroll anchors.
  if (batchedTrack || rows.length > batchSize * 2) {
    for (let start = 0; start < rows.length; start += batchSize) {
      const batch = document.createElement('div');
      batch.className = 'cue-list-batch';
      if (batchedTrack) bindBatchedDualCueEvents(batch, batchedTrack);
      else batch.classList.add('cue-list-batch-single');
      const end = Math.min(start + batchSize, rows.length);
      batch.style.setProperty('--cue-batch-rows', String(end - start));
      for (let i = start; i < end; i++) batch.appendChild(rows[i].el);
      cueFragment.appendChild(batch);
    }
  } else {
    rows.forEach((row) => cueFragment.appendChild(row.el));
  }
  MaweCoreState.container.appendChild(cueFragment);
  MaweDom.totalCountEl.textContent = rows.length;
}

  /** @param {Pick<ViewInvalidation, 'waveform' | 'preserveCueListScroll' | 'cueListAnchor'> & { panelTextOnly?: boolean }} [options] */
  function renderAll({ waveform = 'overlay', preserveCueListScroll = true, cueListAnchor, panelTextOnly = false } = {}) {
  MaweMultiSubtitleCore.invalidateSegmentPresentation?.();
  // Empty or filtered rows need the normal visibility/count pass.
  const target = panelTextOnly && getCurrentCuePanelTarget();
  if (target && target.kind === 'main' && MaweBoot.DATA.tracks.length === 1
      && target.segment.text && !MaweDom.searchEl.value && !MaweWordTiming.enabled
      && !document.getElementById('filter-over')?.classList.contains('active')
      && waveform === 'overlay' && patchPanelTextRow(target, { visibleOnly: true })) {
    const anchor = preserveCueListScroll
      ? cueListAnchor || MaweCueListAnchor.cueListScroll.mutationAnchor || captureCueListRenderAnchor() : null;
    invalidateCueListVisualAnchorRestore();
    MaweCoreState.waveformEditor?.refreshCueLabel(target.index);
    renderCurrentCuePanel();
    MaweDisplaySettings.updateMultiSubtitleUi({ textOnly: true });
    refreshTimedTextEditButton();
    restoreCueListRenderAnchor(anchor);
    return;
  }
  // 其它编辑入口仍以毫秒修改工程对象；在重绘前把它们投影回当前时间基准，
  // 保证帧模式下保存的数据和下一次帧操作保持一致。
  syncProjectTimebaseAndBindingOffsets(MaweBoot.DATA, { preferFrames: false });
  cueListAnchor = preserveCueListScroll
    ? cueListAnchor || MaweCueListAnchor.cueListScroll.mutationAnchor || captureCueListRenderAnchor() : null;
  invalidateCueListVisualAnchorRestore();
  MaweStickerOverlay.stickerOverlayDataVersion += 1;
  const patchedText = panelTextOnly && patchPanelTextRow(getCurrentCuePanelTarget());
  if (!patchedText) rebuildCueList();
  MaweDisplaySettings.applyCueListDisplaySettings({ preserveCueListScroll: false, renderingCues: true });
  refreshColorFilterUi();
  // 文字节点已按搜索词更新；这里只重算隐藏状态及数量。
  applySearch(MaweDom.searchEl.value, { refreshText: false, preserveCueListScroll: false });
  // 重新应用选中样式（idx 不变时还有效；如果有 splice 改了顺序就先 clearSelection）。
  // 长工程下逐选中项 querySelector 是 O(选中数 × 行数)，全选几千条会冻结
  // 数秒；这里单次扫描列表行，用选中集合判断。
  if (MaweSelection.selectedIdxs.size) {
    const selected = MaweSelection.selectedIdxs;
    MaweCoreState.container.querySelectorAll('.cue').forEach((el) => {
      const idx = el.dataset.idx != null ? Number(el.dataset.idx) : NaN;
      if (selected.has(idx)) el.classList.add('selected');
    });
  }
  // 字幕结构变化只需更新波形上的字幕块覆盖层；媒体峰值和行 Canvas
  // 没有变化，避免 B/C/删除等操作重新绘制整组波形。
  updateMultiSelectionClasses();
  if (MaweCoreState.waveformEditor) {
    if (waveform === 'full') MaweCoreState.waveformEditor.renderSegments();
    else if (waveform !== 'none') {
      // 字幕块变化不需要重新创建行和 Canvas；兼容旧版波形对象时才回退到
      // 原来的完整刷新路径。
      if (typeof MaweCoreState.waveformEditor.refreshCueOverlay === 'function') MaweCoreState.waveformEditor.refreshCueOverlay();
      else MaweCoreState.waveformEditor.renderSegments();
    }
  }
  renderCurrentCuePanel();
  MaweMediaPlayback.syncPlayerPlaceholder();
  MaweDisplaySettings.updateMultiSubtitleUi({ textOnly: patchedText });
  MaweExportSrt.updateSubtitleExportUi();
  refreshTimedTextEditButton();
  MaweGapRemoveUi.updateGapRemoveDisableHint();
  scheduleOnboarding();
  restoreCueListRenderAnchor(cueListAnchor);
}



  function parsePanelTime(value, fallback) {
    const raw = String(value || '').trim();
    if (!raw) return fallback;
    const timebase = projectTimebase();
    if (timebase.unit === 'frames') {
      const timecodeFrames = parseFrameTimecode(
        raw,
        timebase.fps,
        MaweSettings.EDITOR_SETTINGS.timelineTimecodeSeparator,
      );
      if (timecodeFrames !== null) return millisecondsFromFrameNumber(timecodeFrames, timebase.fps);
      if (/^\d+(?:\.\d+)?\s*F?$/iu.test(raw)) {
        return millisecondsFromFrameNumber(Number.parseFloat(raw), timebase.fps);
      }
      return fallback;
    }
  const parts = raw.split(':').map(Number);
  if (parts.some((part) => !Number.isFinite(part))) return fallback;
  if (parts.length > 3 || (parts.length === 1 && !/^\d+(?:\.\d+)?$/.test(raw))) return fallback;
  const timeMs = Math.round(parts.reduce((seconds, part) => seconds * 60 + part, 0) * 1000);
  return Number.isSafeInteger(timeMs) ? timeMs : fallback;
  }



  function remapPanelItems(items, oldStart, oldEnd, newStart, newEnd) {
    if (!Array.isArray(items) || !items.length) return items;
    const oldDuration = Math.max(1, oldEnd - oldStart);
    const newDuration = Math.max(1, newEnd - newStart);
    return items.map((item) => {
      // 等比缩放后钳回段内，并保证 end > start（防止取整后出现 0 长词块）。
      const mappedStart = Math.round(newStart + ((item.start - oldStart) / oldDuration) * newDuration);
      const mappedEnd = Math.round(newStart + ((item.end - oldStart) / oldDuration) * newDuration);
      let start = Math.min(Math.max(mappedStart, newStart), newEnd);
      const end = Math.min(Math.max(mappedEnd, start + 1), newEnd);
      if (end <= start) start = Math.max(newStart, end - 1);
      return { ...item, start, end };
    });
  }



  function getCurrentCuePanelTarget() {
  const index = MaweCuePanelState.currentCuePanelIdx;
  if (!Number.isInteger(index) || index < 0) return null;
  if (MaweCuePanelState.currentCuePanelKind === 'extension') {
    const track = MaweMultiSubtitleCore.getExtensionTrack(MaweCuePanelState.currentCuePanelTrackId);
    const segment = track?.segments?.[index];
    return segment
      ? { kind: 'extension', index, trackId: track.id, track, segment }
      : null;
  }
  if (MaweCuePanelState.currentCuePanelKind === 'overlay') {
    const track = getOverlayTrack();
    const segment = track?.segments?.[index];
    return segment ? { kind: 'overlay', index, trackId: null, track, segment } : null;
  }
  const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index];
  return segment ? { kind: 'main', index, trackId: null, track: null, segment } : null;
}



  function getCuePanelTextElement(target) {
  if (!target) return null;
  if (target.kind === 'extension') {
    return MaweCoreState.container.querySelector(
      `.multi-dual-cue[data-ext-idx="${target.index}"] .multi-cue-column.extension .text, `
        + `.multi-extension-cue[data-ext-idx="${target.index}"] > .text`,
    );
  }
  if (target.kind === 'overlay') {
    return MaweCoreState.container.querySelector(`.overlay-track-cue[data-overlay-idx="${target.index}"] > .text`);
  }
  return MaweCoreState.container.querySelector(
    `.multi-dual-cue[data-main-idx="${target.index}"] .multi-cue-column.main .text, `
      + `.cue[data-idx="${target.index}"] > .text`,
  );
}

  function patchPanelTextRow(target, { visibleOnly = false } = {}) {
    if (!target) return false;
    const textEl = getCuePanelTextElement(target);
    const row = textEl?.closest('.cue');
    if (!row || (visibleOnly && row.classList.contains('hidden')) || !MaweCoreState.container.contains(row)
        || !(textEl instanceof HTMLElement) || textEl.isContentEditable
        || MaweCoreState.waveformEditor?.drag) return false;

    const { segment, kind } = target;
    const extension = kind === 'extension';
    // 下标相同的行可能来自另一条副轨或已被替换的字幕。
    const renderedId = extension ? row.dataset.extId : row.dataset.mainId;
    if (renderedId !== segment.id || (extension && row.dataset.trackId !== target.trackId)) return false;

    const splitMode = extension ? MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(target.track, segment)
      : MaweMultiSubtitleCore.getMainSubtitleSplitMode(segment);
    setTextHtml(textEl, segment.text, MaweDom.searchEl.value.trim());
    applyCharCount(row.querySelector('.charcount'), segment.text, splitMode);
    textEl.closest('.multi-cue-column, .cue')?.classList.toggle('dirty', Boolean(segment._dirty));

    // 主／副字幕提交仍将整组副字幕标为已修改。
    if (kind !== 'overlay' && MaweBoot.DATA.tracks.length > 1) {
      MaweCoreState.container.querySelectorAll(
        ':scope > .multi-extension-cue:not(.dirty), :scope .multi-dual-cue > .extension[data-ext-idx]:not(.dirty)',
      ).forEach(element => element.classList.add('dirty'));
    }
    return true;
  }



  function setCuePanelTarget(kind, index, trackId = null) {
  const nextKind = kind === 'extension' || kind === 'overlay' ? kind : 'main';
  let nextIndex = Number.isInteger(index) ? index : -1;
  let nextTrackId = nextKind === 'extension' ? trackId : null;
  if (nextKind === 'extension') {
    const track = MaweMultiSubtitleCore.getExtensionTrack(nextTrackId);
    if (!track?.segments?.[nextIndex]) {
      nextIndex = -1;
      nextTrackId = null;
    } else {
      nextTrackId = track.id;
    }
  } else if (nextKind === 'overlay') {
    if (!getOverlayTrack()?.segments?.[nextIndex]) nextIndex = -1;
  } else if (!AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[nextIndex]) {
    nextIndex = -1;
  }
  const activateSelectedTarget = () => {
    const track = nextKind === 'extension' ? MaweMultiSubtitleCore.getExtensionTrack(nextTrackId)
      : nextKind === 'overlay' ? getOverlayTrack() : AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const segment = track?.segments?.[nextIndex];
    if (segment) MaweState.selection.activateRef({ track_id: track.id, segment_id: segment.id });
  };
  if (
    MaweCuePanelState.currentCuePanelKind === nextKind
    && MaweCuePanelState.currentCuePanelIdx === nextIndex
    && MaweCuePanelState.currentCuePanelTrackId === nextTrackId
  ) {
    activateSelectedTarget();
    renderCurrentCuePanel();
    return;
  }
  commitCuePanelEdit();
  activateSelectedTarget();
  MaweCuePanelState.currentCuePanelKind = nextKind;
  MaweCuePanelState.currentCuePanelIdx = nextIndex;
  MaweCuePanelState.currentCuePanelTrackId = nextTrackId;
  MaweCuePanelState.resetCuePanelEditState();
  renderCurrentCuePanel();
}



  function setCurrentCuePanelIndex(index) {
    setCuePanelTarget('main', index);
  }



  function setCurrentCuePanelExtensionIndex(index, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
    setCuePanelTarget('extension', index, track?.id || null);
  }



  function ensureCuePanelUndo(label = null, fromTextInput = false) {
    if (!MaweCuePanelState.cuePanelUndoPushed) {
      const target = getCurrentCuePanelTarget();
      MaweCuePanelState.cuePanelUndoRecord = MaweCommands.begin(
        label || (target?.kind === 'extension' ? '编辑副字幕' : '编辑当前字幕'),
        fromTextInput && target?.kind === 'main' ? { panelTextIndex: target.index } : {},
      );
      MaweCuePanelState.cuePanelUndoPushed = true;
      return true;
    }
    return false;
  }



  function commitCuePanelEdit() {
    return MaweProjectSave.batchDirtyIndicatorUpdates(applyCuePanelEdit);
  }

  function applyCuePanelEdit() {
  // During a held waveform gesture the panel still has pre-drag timing.
  if (MaweCoreState.waveformEditor?.drag) return false;
  const target = getCurrentCuePanelTarget();
  const seg = target?.segment;
  if (!target || !seg) { MaweCuePanelState.resetCuePanelEditState(); return false; }
  const segments = target.kind === 'main' ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments : target.track.segments;
  const idx = target.index;
  const nextText = MaweDom.cuePanelText.value.replace(/\r\n?/g, '\n');
  const textSnapshot = MaweCuePanelState.cuePanelTextEditSnapshot;
  const hasMatchingTextSnapshot = textSnapshot
    && textSnapshot.kind === target.kind
    && textSnapshot.index === target.index
    && textSnapshot.trackId === target.trackId;
  const previousText = hasMatchingTextSnapshot ? textSnapshot.text : seg.text;
  const oldStart = seg.start;
  const oldEnd = seg.end;
  const minimumDurationMs = timelineMinimumDurationMs();
  const requestedStart = parsePanelTime(MaweDom.cuePanelStart.value, oldStart);
  const requestedDuration = parsePanelTime(MaweDom.cuePanelDuration.value, oldEnd - oldStart);
  const timing = timelineTimingAdapter();
  const timingRequested = timing.fromMs(requestedStart) !== timing.getStart(seg)
    || timing.fromMs(requestedDuration) !== timing.getEnd(seg) - timing.getStart(seg);
  let newStart = oldStart;
  let newEnd = oldEnd;
  // 文字提交不调整合法短字幕的范围；帧时长也按帧比较，避免整数毫秒投影
  // 产生 1ms 差异，把未修改的时长误当成时间编辑。
  if (timingRequested) {
    const previousEnd = idx > 0 ? segments[idx - 1].end : 0;
    const nextStart = idx + 1 < segments.length
      ? segments[idx + 1].start
      : Math.min(MaweCoreState.waveformEditor?.cueEditLimitMs() ?? oldEnd, Number.MAX_SAFE_INTEGER);
    if (nextStart - previousEnd < minimumDurationMs) {
      MaweHint.flashHint(MAWE_I18N.t('ui.there.is.less.than.100.ms.between.adjacent.subtitles'), 'warning');
      renderCurrentCuePanel();
      MaweCuePanelState.resetCuePanelEditState();
      return false;
    }
    newStart = Math.max(previousEnd, Math.min(requestedStart, nextStart - minimumDurationMs));
    newEnd = Math.min(nextStart, newStart + Math.max(minimumDurationMs, requestedDuration));
    if (newEnd - newStart < minimumDurationMs) {
      MaweHint.flashHint(MAWE_I18N.t('ui.a.subtitle.must.be.at.least.100.ms.long'), 'warning');
      renderCurrentCuePanel();
      MaweCuePanelState.resetCuePanelEditState();
      return false;
    }
  }
  const changed = nextText !== previousText || newStart !== oldStart || newEnd !== oldEnd;
  if (!changed) {
    MaweCuePanelState.resetCuePanelEditState();
    if (document.activeElement === MaweDom.cuePanelText) captureCuePanelTextEditSnapshot();
    return false;
  }
  // Once timing can change, retain the original text in a complete record
  // before mutating bounds, linked items or bindings.
  if (timingRequested) MaweCuePanelState.cuePanelUndoRecord?.expandPanelText?.();
  ensureCuePanelUndo();
  seg.text = nextText;
  seg.start = newStart;
  seg.end = newEnd;
  const timingChanged = seg.start !== oldStart || seg.end !== oldEnd;
  if (target.kind === 'main') {
    if (timingChanged) seg.items = remapPanelItems(seg.items, oldStart, oldEnd, seg.start, seg.end);
    syncTextChange(seg, previousText, { manual: true });
  }
  seg._dirty = true;
  if (target.kind === 'main') {
    if (timingChanged) {
      const syncPatch = { oldStart, oldEnd, mode: 'range' };
      MaweMultiSubtitleCore.syncBoundExtensionForMain(seg, syncPatch);
      if (syncPatch.syncConflict) {
        const details = [];
        if (syncPatch.syncSqueezedCount) details.push(`挤压 ${syncPatch.syncSqueezedCount} 条副字幕`);
        if (syncPatch.syncRemovedCount) {
          details.push(`删除 ${syncPatch.syncRemovedCount} 条副字幕`);
        }
        MaweHint.flashHint(
          details.length
            ? `副字幕已联动调整，${details.join('，')}${syncPatch.syncUnboundCount ? '并解除绑定' : ''}`
            : '副字幕已随主字幕联动调整',
          details.length ? 'warning' : 'success',
        );
      }
    }
  } else if (target.kind === 'extension') {
    if (timingChanged) {
      const blocked = MaweMultiSubtitleCore.constrainBoundExtensionPanelEdit(seg, target.track, oldStart, oldEnd);
      if (blocked) MaweHint.flashHint(MAWE_I18N.t('ui.the.main.track.has.no.free.space.the.secondary'), 'warning');
    }
  }
  if (target.kind === 'overlay') {
    target.track._dirty = true;
  } else {
    MaweMultiSubtitleCore.syncBindingOffsets();
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
  }
  MaweState.markProjectDirty();
  MaweViewUpdates.invalidate({ save: true });
  MaweCuePanelState.resetCuePanelEditState();
  if (document.activeElement === MaweDom.cuePanelText) captureCuePanelTextEditSnapshot();
  const cueList = hasMatchingTextSnapshot && !timingRequested ? 'panelText' : true;
  MaweViewUpdates.invalidate({ cueList, preview: 'update' });
  return true;
}



  // Selection can also contain a linked track. The panel edits its own
  // track only; linked highlights must never acquire a style as a side effect.
  function assCueScope() {
    const target = getCurrentCuePanelTarget();
    if (!target) return { target, segments: [], batch: false, skipped: 0 };
    const { kind, index, segment, track } = target;
    const indices = MaweState.selection.indices(kind);
    if (indices.size < 2 || !indices.has(index)
      || (kind === 'extension' && track !== MaweMultiSubtitleCore.getActiveExtensionTrack())) {
      return { target, segments: [segment], batch: false, skipped: 0 };
    }
    const source = track ? track.segments : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    const segments = [];
    for (const i of indices) {
      if (!source[i] || source[i].disabled || (kind === 'main' && MaweState.selection.isPassiveMain(i))
        || (kind === 'extension' && MaweState.selection.isPassiveExtension(i))) continue;
      segments.push(source[i]);
    }
    return { target, segments, batch: true, skipped: indices.size - segments.length };
  }

  function editAssCues(label, property, mutate, invalidate, scope) {
    const { target, segments, batch, skipped } = scope;
    if (!segments.length) return;
    MaweCommands.run(batch ? `批量修改 ASS ${property}` : label, command => {
      let count = 0;
      for (const segment of segments) {
        if (!mutate(segment)) continue;
        segment._dirty = true;
        count++;
      }
      if (!count) return;
      if (target.kind === 'overlay') target.track._dirty = true;
      if (target.kind === 'extension') MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
      const text = `已修改 ${count} 条字幕的 ASS ${property}` + (skipped ? `，跳过 ${skipped} 条` : '');
      command.commit(invalidate, batch ? { text, undo: true } : null);
    });
    syncCueAssStyle();
  }

  function syncCueAssStyle() {
    const { segments, batch, skipped } = assCueScope();
    const segment = segments[0];
    const select = /** @type {HTMLSelectElement} */ (document.getElementById('cue-ass-style'));
    if (!select) return;
    const builtinNames = { default: 'SRT 渲染样式', ass: 'ASS 默认样式', 'ass-extension': 'ASS 副字幕样式' };
    const builtinLabels = { default: () => MAWE_I18N.t('ui.srt.render.style'), ass: () => MAWE_I18N.t('ui.ass.default.style'), 'ass-extension': () => MAWE_I18N.t('ui.ass.extension.subtitle.style') };
    const styleLabel = (style) => {
      const name = style.name || 'ASS';
      return builtinNames[style.id] === name ? builtinLabels[style.id]() : name;
    };
    const addOption = (value, label) => {
      const option = new Option(label, value);
      // User-defined names are content, even when they match an interface label.
      option.dataset.markerProjectContent = '';
      select.add(option);
    };
    const styles = MaweAssStorageWiring?.styles() || [];
    const entry = MaweBoot.DATA.cue_styles?.find(item => item.id === segment?.cue_style_id);
    const linked = entry && styles.find(style => style.id === entry.library_id);
    const snapshotKey = AsrEditorUtils.assStyleSnapshotKey;
    const current = linked && snapshotKey(linked) === snapshotKey(entry.style);

    const mixed = segments.some(item => item.cue_style_id !== segment.cue_style_id);
    const label = batch ? MAWE_I18N.t('feedback.ass.batch.label', segments.length, skipped ? MAWE_I18N.t('feedback.ass.batch.skip', skipped) : '') : MAWE_I18N.t('ui.cue.ass.style');
    document.getElementById('cue-ass-style-label').textContent = label;
    select.setAttribute('aria-label', label);
    select.disabled = !segment;
    select.replaceChildren();
    addOption('', MAWE_I18N.t('ui.inherit.track.style'));
    if (mixed) {
      addOption('__mixed', MAWE_I18N.t('ui.ass.styles.mixed'));
      select.options[select.options.length - 1].disabled = true;
    } else if (entry && !current) {
      addOption(':saved', styleLabel(entry.style) + (entry.library_id ? MAWE_I18N.t('ui.linked.using.project.copy') : MAWE_I18N.t('ui.pinned')));
    }
    styles.forEach(style => addOption(style.id, styleLabel(style) + MAWE_I18N.t('ui.linked')));
    if (!mixed && !batch && entry?.library_id) addOption(':pin', MAWE_I18N.t('ui.pin.current.style.for.this.cue'));
    select.value = mixed ? '__mixed' : current ? linked.id : entry ? ':saved' : '';
  }

  document.addEventListener('mawe:languagechange', syncCueAssStyle);
  document.getElementById('cue-ass-style')?.addEventListener('focus', syncCueAssStyle);
  document.getElementById('cue-ass-style')?.addEventListener('change', (event) => {
    const value = /** @type {HTMLSelectElement} */ (event.target).value;
    if (value === ':saved' || value === '__mixed') return;
    commitCuePanelEdit();
    const scope = assCueScope();
    const style = (MaweAssStorageWiring?.styles() || []).find(item => item.id === value);
    const pin = value === ':pin' && !scope.batch
      && MaweBoot.DATA.cue_styles?.find(item => item.id === scope.segments[0]?.cue_style_id && item.library_id);
    if (value && !style && !pin) { syncCueAssStyle(); return; }
    const store = cueStyleWriter(MaweBoot.DATA);
    editAssCues('修改单句 ASS 样式', '样式', segment => {
      const next = pin ? store({ style: pin.style }) : style ? store({ style, library_id: style.id }) : undefined;
      if (segment.cue_style_id === next) return false;
      if (next) segment.cue_style_id = next;
      else delete segment.cue_style_id;
      return true;
    }, { cueList: true, waveform: 'overlay', preview: 'update' }, scope);
  });

  let speakerOptionsKey;
  function syncCuePanelSpeakerField(target) {
  if (!MaweDom.cuePanel) return;
  let speakerField = MaweDom.cuePanel.querySelector('.cue-panel-speaker');
  if (!speakerField) {
    speakerField = document.createElement('label');
    speakerField.className = 'cue-panel-speaker';
    const text = document.createElement('span');
    text.textContent = MAWE_I18N.t('ui.speaker');
    const select = document.createElement('select');
    select.setAttribute('aria-label', MAWE_I18N.t('ui.speaker'));
    select.addEventListener('change', () => {
      const current = getCurrentCuePanelTarget();
      if (!current) return;
      const track = current.track || AsrEditorUtils.getMainTrack(MaweBoot.DATA);
      const identity = select.value || null;
      MaweCuePanel.commitCuePanelEdit();
      MaweSpeakerLabels.assignIdentity([{ track_id: track.id, segment_id: current.segment.id }], identity);
    });
    const dot = document.createElement('i');
    dot.className = 'cue-speaker-dot';
    speakerField.append(text, dot, select);
    MaweDom.cuePanelTarget.insertAdjacentElement('afterend', speakerField);
    speakerOptionsKey = undefined;
  }
  const speakerSelect = speakerField.querySelector('select');
  const people = MaweBoot.DATA.speakers || [];
  const key = JSON.stringify([MAWE_I18N?.language, people.map(person => [person.id, person.name])]);
  if (key !== speakerOptionsKey) {
    speakerSelect.replaceChildren(...[null, ...people].map(speaker => {
      const option = document.createElement('option');
      option.value = speaker?.id || '';
      option.dataset.speakerProjectContent = '';
      option.textContent = speaker ? `${speakerName(speaker)}（${speaker.id}）` : speakerName(null);
      return option;
    }));
    speakerOptionsKey = key;
  }
  speakerSelect.value = target?.segment?.speaker || '';
  speakerSelect.disabled = !target;
  speakerField.hidden = !MaweBoot.DATA.speakers?.length && MaweBoot.DATA.annotation_mode !== 'speaker';
  const speaker = MaweBoot.DATA.speakers?.find(person => person.id === speakerSelect.value);
  speakerField.querySelector('.cue-speaker-dot').style.backgroundColor = speaker?.color || 'transparent';
  }

  document.addEventListener('mawe:languagechange', () => syncCuePanelSpeakerField(getCurrentCuePanelTarget()));

  function updateCuePanelMetrics(target) {
    const seg = target.segment;
    const splitMode = target.kind === 'extension'
      ? MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(target.track, seg)
      : MaweMultiSubtitleCore.getMainSubtitleSplitMode(seg);
    const metrics = AsrEditorUtils.cueMetrics(
      seg.text || '', seg.start, seg.end, splitMode,
    );
    MaweDom.cuePanelTotalLength.textContent = String(metrics.totalLength);
    MaweDom.cuePanelCharsPerSecond.textContent = metrics.charsPerSecond.toFixed(2);
  }

  function syncAssInspector() {
    MaweAssCuePosition?.sync();
    syncCueAssStyle();
  }

  function renderCurrentCuePanel() {
  if (!MaweDom.cuePanel) return;
  const target = getCurrentCuePanelTarget();
  syncAssInspector();
  const idx = target?.index ?? -1;
  const seg = target?.segment || null;
  const empty = !target;
  syncCuePanelSpeakerField(target);
  MaweDom.cuePanel.classList.toggle('empty', empty);
  MaweDom.cuePanel.classList.toggle('extension-target', !empty && target.kind === 'extension');
  MaweDom.cuePanel.classList.toggle('overlay-target', !empty && target.kind === 'overlay');
  if (MaweDom.cuePanelTarget) {
    const label = empty ? MAWE_I18N.t('ui.not.selected') : target.kind === 'extension'
      ? MAWE_I18N.t('editor.wave.secondary') : target.kind === 'overlay' ? MAWE_I18N.t('editor.wave.overlay') : MAWE_I18N.t('editor.tracks.primary');
    MaweDom.cuePanelTarget.textContent = label;
    MaweDom.cuePanelTarget.classList.toggle('extension', !empty && target.kind === 'extension');
  }
  [MaweDom.cuePanelPrev, MaweDom.cuePanelNext, MaweDom.cuePanelStart, MaweDom.cuePanelDuration, MaweDom.cuePanelText, MaweDom.cuePanelAddSticker, MaweDom.cuePanelSplit]
    .forEach((element) => { if (element) element.disabled = empty; });
  const stickersEnabled = !empty && target.kind === 'main';
  if (MaweDom.cuePanelAddSticker) MaweDom.cuePanelAddSticker.disabled = !stickersEnabled;
  if (MaweDom.cuePanelSticker) {
    MaweDom.cuePanelSticker.classList.toggle('disabled', !stickersEnabled);
    MaweDom.cuePanelSticker.setAttribute('aria-disabled', stickersEnabled ? 'false' : 'true');
  }
  if (empty) {
    MaweDom.cuePanelText.value = '';
    MaweDom.cuePanelStart.value = '';
    MaweDom.cuePanelDuration.value = '';
    MaweDom.cuePanelTotalLength.textContent = '0';
    MaweDom.cuePanelCharsPerSecond.textContent = '0.00';
    MaweDom.cuePanelSticker.replaceChildren();
    MaweDom.cuePanelSticker.textContent = MAWE_I18N.t('ui.not.selected');
    return;
  }
  if (document.activeElement !== MaweDom.cuePanelText || !MaweCuePanelState.cuePanelUndoPushed) MaweDom.cuePanelText.value = seg.text || '';
  MaweDom.cuePanelStart.value = fmtShort(seg.start);
  MaweDom.cuePanelDuration.value = timelineIsFrameMode()
    ? formatTimelineTimecode(
      seg.end - seg.start,
      projectTimebase().fps,
      MaweSettings.EDITOR_SETTINGS.timelineTimecodeSeparator,
    )
    : ((seg.end - seg.start) / 1000).toFixed(3);
  updateCuePanelMetrics(target);
  MaweDom.cuePanelSticker.replaceChildren();
  const stickerView = MaweMultiSubtitleCore.segmentPresentation(seg);
  if (stickerView.sticker) {
    const image = document.createElement('img');
    image.src = stickerUrl(stickerView.sticker);
    image.alt = stickerView.sticker.name || '表情包';
    MaweDom.cuePanelSticker.title = MAWE_I18N.t('ui.sticker.replace.right');
    MaweDom.cuePanelSticker.appendChild(image);
  } else if (stickerView.sticker_ref) {
    const ref = document.createElement('span');
    ref.className = 'ref';
    ref.textContent = `↑ ${stickerView.sticker_ref.name || '表情包'}`;
    MaweDom.cuePanelSticker.title = MAWE_I18N.t('ui.sticker.choose.remove.reference');
    MaweDom.cuePanelSticker.appendChild(ref);
  } else {
    MaweDom.cuePanelSticker.textContent = MAWE_I18N.t('ui.no.stickers.yet');
    MaweDom.cuePanelSticker.title = MAWE_I18N.t('ui.click.to.add.a.sticker');
  }
  const segments = target.kind === 'main' ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments : target.track.segments;
  const previous = AsrEditorUtils.findAdjacentCueIndex(segments, idx, -1, MaweDom.hideDisabled);
  const next = AsrEditorUtils.findAdjacentCueIndex(segments, idx, 1, MaweDom.hideDisabled);
  MaweDom.cuePanelPrev.disabled = previous < 0;
  MaweDom.cuePanelNext.disabled = next < 0;
}



  function focusCuePanelText(idx = MaweCuePanelState.currentCuePanelIdx, kind = MaweCuePanelState.currentCuePanelKind) {
    const target = getCurrentCuePanelTarget();
    if (!MaweDom.cuePanelText || !target || target.index !== idx || target.kind !== kind) return false;
    MaweDom.cuePanelText.focus();
    const end = MaweDom.cuePanelText.value.length;
    MaweDom.cuePanelText.setSelectionRange(end, end);
    return true;
  }



  function dirtyFlagSnapshot(value) {
    return value && Object.prototype.hasOwnProperty.call(value, '_dirty') ? value._dirty : null;
  }



  function restoreDirtyFlag(target, value) {
    if (!target) return;
    if (value === null) delete target._dirty;
    else target._dirty = value;
  }



  function captureCuePanelTextEditSnapshot() {
    const target = getCurrentCuePanelTarget();
    if (!target || !MaweDom.cuePanelText) {
      MaweCuePanelState.cuePanelTextEditSnapshot = null;
      return;
    }
    const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
    MaweCuePanelState.cuePanelTextEditSnapshot = {
      kind: target.kind,
      index: target.index,
      trackId: target.trackId,
      text: target.segment.text || '',
      // Esc 还原时字词时间码要与文字一起回到本次会话开始的状态；输入过程只
      // 更新字幕文字，字词时间码在提交时才同步。
      items: target.kind === 'main' && Array.isArray(target.segment.items)
        ? JSON.parse(JSON.stringify(target.segment.items)) : null,
      dirty: dirtyFlagSnapshot(target.segment),
      multiDirty: target.kind === 'extension' ? {
        state: dirtyFlagSnapshot(multi),
        tracks: (multi.tracks || []).map((track) => ({
          state: dirtyFlagSnapshot(track),
          segments: (track.segments || []).map((segment) => dirtyFlagSnapshot(segment)),
        })),
      } : null,
    };
  }



  function restoreCuePanelTextEditSnapshot() {
    const snapshot = MaweCuePanelState.cuePanelTextEditSnapshot;
    const target = getCurrentCuePanelTarget();
    if (!snapshot || !target
        || snapshot.kind !== target.kind
        || snapshot.index !== target.index
        || snapshot.trackId !== target.trackId) return false;
    target.segment.text = snapshot.text;
    if (Array.isArray(snapshot.items)) target.segment.items = JSON.parse(JSON.stringify(snapshot.items));
    restoreDirtyFlag(target.segment, snapshot.dirty);
    if (snapshot.multiDirty) {
      const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
      restoreDirtyFlag(multi, snapshot.multiDirty.state);
      snapshot.multiDirty.tracks.forEach((trackSnapshot, trackIndex) => {
        const track = multi.tracks?.[trackIndex];
        if (!track) return;
        restoreDirtyFlag(track, trackSnapshot.state);
        trackSnapshot.segments.forEach((dirty, segmentIndex) => {
          restoreDirtyFlag(track.segments?.[segmentIndex], dirty);
        });
      });
    }
    // Esc 还原把脏标志拨回快照状态（可能变清洁）；事件让指示器按当前状态重算。
    MaweState.markProjectDirty();
    return true;
  }



  function discardPendingCuePanelUndo() {
    MaweCuePanelState.resetCuePanelEditState({ discard: true });
  }



  function cancelCuePanelTextEdit() {
    const restored = restoreCuePanelTextEditSnapshot();
    discardPendingCuePanelUndo();
    if (restored) {
      MaweViewUpdates.invalidate({ cueList: true, preview: 'update' });
    }
    if (document.activeElement === MaweDom.cuePanelText) {
      MaweCuePanelState.cuePanelCanceling = true;
      MaweDom.cuePanelText.blur();
      MaweCuePanelState.cuePanelCanceling = false;
    }
    return restored;
  }



  function exitCuePanelEdit() {
    if (!MaweDom.cuePanelText) return false;
    if (document.activeElement === MaweDom.cuePanelText) {
      // blur 事件负责提交，和 Esc 的行为保持一致。
      MaweDom.cuePanelText.blur();
      return true;
    }
    return commitCuePanelEdit();
  }


  function navigateCuePanel(direction) {
  const target = getCurrentCuePanelTarget();
  if (!target) return;
  commitCuePanelEdit();
  const segments = target.kind === 'main' ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments : target.track.segments;
  const next = AsrEditorUtils.findAdjacentCueIndex(
    segments,
    target.index,
    direction,
    MaweDom.hideDisabled,
  );
  if (next < 0) return;
  if (target.kind === 'extension') {
    selectOnlyExtension(next);
    MaweSelection.lastClickedExtensionIdx = next;
  } else if (target.kind === 'overlay') {
    setCuePanelTarget('overlay', next);
  } else {
    selectOnly(next);
    MaweSelection.lastClickedIdx = next;
  }
  const cue = MaweCoreState.container.querySelector(target.kind === 'extension'
    ? `.cue[data-ext-idx="${next}"]`
    : target.kind === 'overlay'
      ? `.overlay-track-cue[data-overlay-idx="${next}"]`
      : `.cue[data-idx="${next}"]`);
  if (cue) scrollCueToCenter(cue);
  MaweCoreState.waveformEditor?.revealTime(segments[next].start, true);
}



  function splitCuePanelAtCursor() {
  const target = getCurrentCuePanelTarget();
  if (!target) return;
  const cursorOffset = MaweDom.cuePanelText.selectionStart;
  if (target.kind === 'overlay') {
    commitCuePanelEdit();
    const splitTime = splitTimeForTextOffset(target.segment, cursorOffset);
    openOverlaySplitModal(target.index, splitTime);
    return;
  }
  if (target.kind === 'extension') {
    const cursorOffset = MaweDom.cuePanelText.selectionStart;
    const splitTime = splitTimeForTextOffset(target.segment, cursorOffset);
    commitCuePanelEdit();
    const refreshed = getCurrentCuePanelTarget();
    if (!refreshed) return;
    openExtensionSplitModal(
      refreshed.index,
      splitTimeForTextOffset(refreshed.segment, cursorOffset) || splitTime,
      refreshed.track,
    );
    return;
  }
  const idx = target.index;
  commitCuePanelEdit();
  selectOnly(idx);
  const cue = MaweCoreState.container.querySelector(`.cue[data-idx="${idx}"]`);
  if (!cue) return;
  startEdit(cue, idx);
  const textEl = MaweInlineEdit.editingState?.textEl;
  if (!textEl || !textEl.firstChild) return;
  const range = document.createRange();
  const offset = Math.max(
    0,
    Math.min(Number.isFinite(cursorOffset) ? cursorOffset : 0, textEl.firstChild.textContent.length),
  );
  range.setStart(textEl.firstChild, offset);
  range.setEnd(textEl.firstChild, offset);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  splitAtCursor(null, { listFeedback: false });
}



  // === 拖动提交补丁 ===
  // 长工程下 renderAll() 全量重建整张字幕列表（几千条时每次松手冻结数百毫秒，
  // 全选状态下秒级；研究见 docs/logs/unversioned/2026-10-07/PERF_CUE_DRAG_RESEARCH.md）。时间类拖动提交
  // 只需更新受影响行的时间/字数/dirty 显示并修复列表顺序，不必重建 DOM。

  function patchCueRowTime(el, segment) {
  if (!el || !segment) return;
  const timeStart = el.querySelector('.time-start');
  const timeEnd = el.querySelector('.time-end');
  if (timeStart) timeStart.textContent = fmtShort(segment.start);
  if (timeEnd) timeEnd.textContent = fmtShort(segment.end);
  const cntEl = el.querySelector('.charcount');
  if (cntEl) {
    applyCharCount(
      cntEl,
      segment.text,
      MaweMultiSubtitleCore.getMainSubtitleSplitMode(segment),
    );
  }
  el.classList.toggle('dirty', Boolean(segment._dirty));
}



  // 列表行的排序键与 renderAll 的 rows.sort 一致：按 start 升序，
  // 同 start 时主轨行在前、叠加行在后。
  function cueListRowSortKey(el) {
  const overlayIdx = el.dataset.overlayIdx != null ? Number(el.dataset.overlayIdx) : NaN;
  if (Number.isInteger(overlayIdx)) {
    const segment = getOverlayTrack()?.segments?.[overlayIdx];
    return segment ? segment.start * 2 + 1 : Number.MAX_SAFE_INTEGER;
  }
  const mainIdx = el.dataset.idx != null ? Number(el.dataset.idx) : NaN;
  const segment = Number.isInteger(mainIdx) ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[mainIdx] : null;
  return segment ? segment.start * 2 : Number.MAX_SAFE_INTEGER;
}



  // 就地修复被拖动行破坏的列表顺序：只搬移违序行，不重建列表。
  function repairCueListRowOrder(rows) {
  for (let i = 1; i < rows.length; i += 1) {
    const key = cueListRowSortKey(rows[i]);
    if (key >= cueListRowSortKey(rows[i - 1])) continue;
    let j = i - 1;
    while (j > 0 && cueListRowSortKey(rows[j - 1]) > key) j -= 1;
    const source = rows[i].parentElement;
    const destination = rows[j].parentElement;
    destination.insertBefore(rows[i], rows[j]);
    // Insertion sort only moves backwards. Pass the overflow row forward
    // through each crossed batch to preserve its size and scroll estimate.
    for (let batch = destination; batch !== source; batch = batch.nextElementSibling) {
      batch.nextElementSibling.prepend(batch.lastElementChild);
    }
    rows.splice(j, 0, rows.splice(i, 1)[0]);
  }
}



  function patchSpeakerRows(speakers) {
    // A main assignment can also change bound subtitles. Compare the rendered
    // identities in each column, including overlays, without replacing rows.
    MaweMultiSubtitleCore.invalidateSegmentPresentation?.();
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    const extension = MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments;
    const overlay = getOverlayTrack()?.segments;
    MaweCoreState.container.querySelectorAll('.cue:not(.multi-dual-cue), .multi-cue-column:not(.multi-cue-empty)').forEach(el => {
      const { idx, mainIdx, extIdx, overlayIdx } = el.dataset;
      const segment = overlayIdx != null ? overlay?.[Number(overlayIdx)]
        : extIdx != null ? extension?.[Number(extIdx)] : main[Number(idx ?? mainIdx)];
      refreshCueSpeakerPresentation(el, segment, speakers);
    });
    const filtered = MaweColorFilter.speakerFilterSelection || (speakers.modeChanged && MaweColorFilter.colorFilterSelection);
    syncColorFilterControls();
    if (filtered) applySearch(MaweDom.searchEl.value, { refreshText: false, preserveCueListScroll: false });
    syncCuePanelSpeakerField(getCurrentCuePanelTarget());
    MaweCoreState.waveformEditor?.refreshCueOverlay?.();
    MaweExportSrt.updateSubtitleExportUi();
  }

  function patchCueRows({ mainIndices = [], overlayIndices = [], speakers = null } = {}) {
  if (speakers) return patchSpeakerRows(speakers);
  if (MaweMultiSubtitleCore.multiSubtitleVisible() || (!mainIndices.length && !overlayIndices.length)) {
    renderAll({ waveform: 'none' });
    return;
  }
  // 与 renderAll 相同：重绘前把其它入口以毫秒写入的时间投影回当前时间基准。
  syncProjectTimebaseAndBindingOffsets(MaweBoot.DATA, { preferFrames: false });
  MaweStickerOverlay.stickerOverlayDataVersion += 1;
  const mainSet = new Set(mainIndices);
  const overlaySet = new Set(overlayIndices);
  const overlaySegments = getOverlayTrack()?.segments || [];
  const rows = [];
  MaweCoreState.container.querySelectorAll('.cue').forEach((el) => {
    rows.push(el);
    const overlayIdx = el.dataset.overlayIdx != null ? Number(el.dataset.overlayIdx) : NaN;
    if (Number.isInteger(overlayIdx)) {
      if (overlaySet.has(overlayIdx)) patchCueRowTime(el, overlaySegments[overlayIdx]);
      return;
    }
    const mainIdx = el.dataset.idx != null ? Number(el.dataset.idx) : NaN;
    if (Number.isInteger(mainIdx) && mainSet.has(mainIdx)) {
      patchCueRowTime(el, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[mainIdx]);
    }
  });
  repairCueListRowOrder(rows);
  renderCurrentCuePanel();
  if (!MaweMediaPlayback.hasLoadedMedia()) MaweMediaPlayback.syncMediaControls();
}

  MaweCuePanel = Object.freeze({
    renderAll,
    patchCueRows,
    parsePanelTime,
    remapPanelItems,
    getCurrentCuePanelTarget,
    assCueScope,
    syncAssInspector,
    editAssCues,
    getCuePanelTextElement,
    setCuePanelTarget,
    setCurrentCuePanelIndex,
    setCurrentCuePanelExtensionIndex,
    ensureCuePanelUndo,
    commitCuePanelEdit,
    renderCurrentCuePanel,
    updateCuePanelMetrics,
    focusCuePanelText,
    dirtyFlagSnapshot,
    restoreDirtyFlag,
    captureCuePanelTextEditSnapshot,
    restoreCuePanelTextEditSnapshot,
    discardPendingCuePanelUndo,
    cancelCuePanelTextEdit,
    exitCuePanelEdit,
    navigateCuePanel,
    splitCuePanelAtCursor
  });
}

export function renderAll(...args) { return MaweCuePanel.renderAll(...args); }
export function patchCueRows(...args) { return MaweCuePanel.patchCueRows(...args); }
export function parsePanelTime(...args) { return MaweCuePanel.parsePanelTime(...args); }
export function remapPanelItems(...args) { return MaweCuePanel.remapPanelItems(...args); }
export function getCurrentCuePanelTarget(...args) { return MaweCuePanel.getCurrentCuePanelTarget(...args); }
export function syncAssInspector() { return MaweCuePanel.syncAssInspector(); }
export function assCueScope() { return MaweCuePanel.assCueScope(); }
export function editAssCues(...args) { return MaweCuePanel.editAssCues(...args); }
export function getCuePanelTextElement(...args) { return MaweCuePanel.getCuePanelTextElement(...args); }
export function setCuePanelTarget(...args) { return MaweCuePanel.setCuePanelTarget(...args); }
export function setCurrentCuePanelIndex(...args) { return MaweCuePanel.setCurrentCuePanelIndex(...args); }
export function setCurrentCuePanelExtensionIndex(...args) { return MaweCuePanel.setCurrentCuePanelExtensionIndex(...args); }
export function ensureCuePanelUndo(...args) { return MaweCuePanel.ensureCuePanelUndo(...args); }
export function commitCuePanelEdit(...args) { return MaweCuePanel.commitCuePanelEdit(...args); }
export function updateCuePanelMetrics(target) { return MaweCuePanel.updateCuePanelMetrics(target); }
export function renderCurrentCuePanel(...args) { return MaweCuePanel.renderCurrentCuePanel(...args); }
export function focusCuePanelText(...args) { return MaweCuePanel.focusCuePanelText(...args); }
export function dirtyFlagSnapshot(...args) { return MaweCuePanel.dirtyFlagSnapshot(...args); }
export function restoreDirtyFlag(...args) { return MaweCuePanel.restoreDirtyFlag(...args); }
export function captureCuePanelTextEditSnapshot(...args) { return MaweCuePanel.captureCuePanelTextEditSnapshot(...args); }
export function restoreCuePanelTextEditSnapshot(...args) { return MaweCuePanel.restoreCuePanelTextEditSnapshot(...args); }
export function discardPendingCuePanelUndo(...args) { return MaweCuePanel.discardPendingCuePanelUndo(...args); }
export function cancelCuePanelTextEdit(...args) { return MaweCuePanel.cancelCuePanelTextEdit(...args); }
export function exitCuePanelEdit(...args) { return MaweCuePanel.exitCuePanelEdit(...args); }
export function navigateCuePanel(...args) { return MaweCuePanel.navigateCuePanel(...args); }
export function splitCuePanelAtCursor(...args) { return MaweCuePanel.splitCuePanelAtCursor(...args); }
