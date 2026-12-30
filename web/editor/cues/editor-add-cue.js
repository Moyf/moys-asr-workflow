import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweContextMenus } from '../ui/editor-context-menus.js';
import { MaweHint } from '../ui/editor-hint.js';
import { scrollCueToCenter } from './editor-cue-list-anchor.js';
import { timelineFrameAlignedMilliseconds, waveformCreationRange } from './editor-timeline.js';
import { commitCuePanelEdit, focusCuePanelText, setCurrentCuePanelExtensionIndex } from './editor-cue-panel.js';
import { markNewExtensionDraft } from './editor-search.js';
import { clearSelection, selectOnly, selectOnlyExtension } from './editor-selection.js';
import { getOverlayTrack, addOverlayRangeFromWaveform } from './overlay-track.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// 波形空白处新增主/副字幕。
  // 创建空字幕后的编辑入口：优先在新字幕块上方弹出快速编辑气泡（与
  // 双击波形字幕块一致）；气泡彻底打不开时回退聚焦下方字幕面板文本框。
function editNewCue(track, index, fallback) {
  const editor = MaweCoreState.waveformEditor;
  if (editor?.openCueQuickEditAtIndex) editor.openCueQuickEditAtIndex(track, index, fallback);
  else fallback();
}



  // === 从波形空白处新增字幕 ===
export function addExtensionRangeFromWaveform(
  requestedStart,
  requestedEnd,
  clickX,
  clickY,
  track = MaweMultiSubtitleCore.getActiveExtensionTrack(),
  { initialText = null, textTiming = null } = {},
) {
  if (initialText !== null && (typeof initialText !== 'string' || !initialText.trim())) return;
  const duration = MaweCoreState.waveformEditor?.durationMs || (Number.isFinite(MaweCoreState.player.duration) ? MaweCoreState.player.duration * 1000 : 0);
  if (!duration) { MaweHint.flashHint(MAWE_I18N.t('ui.media.duration.has.not.loaded.yet'), 'invalid'); return; }
  if (!track?.segments) { MaweHint.flashHint(MAWE_I18N.t('ui.no.secondary.subtitle.track.is.available'), 'invalid'); return; }
  requestedStart = timelineFrameAlignedMilliseconds(requestedStart);
  requestedEnd = timelineFrameAlignedMilliseconds(requestedEnd);
  const start = Math.min(requestedStart, requestedEnd);
  const end = Math.max(requestedStart, requestedEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return;
  if (track.segments.some((segment) => start < segment.end && end > segment.start)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.a.secondary.subtitle.already.occupies.part.of.the.dragged'), 'warning');
    return;
  }
  const insertAt = track.segments.findIndex((segment) => segment.start > start);
  const index = insertAt < 0 ? track.segments.length : insertAt;
  const previousEnd = index > 0 ? Number(track.segments[index - 1].end) : 0;
  const nextStart = index < track.segments.length ? Number(track.segments[index].start) : duration;
  const { safeStart, safeEnd } = waveformCreationRange(start, end, previousEnd, nextStart, duration);
  if (safeEnd - safeStart < MaweMultiSubtitleCore.SUBTITLE_MIN_DURATION_MS) {
    MaweHint.flashHint(MAWE_I18N.t('ui.this.space.is.shorter.than.100.ms.a.secondary'), 'warning');
    return;
  }
  commitCuePanelEdit();
  return MaweCommands.run('新增副字幕', (command) => {
    const segment = {
      id: AsrEditorUtils.uniqueStableSegmentId(
        AsrEditorUtils.subtitleGroupTracks(MaweBoot.DATA).flatMap(t => t.segments), `${track.id}-${index + 1}`, 'extension'),
      start: safeStart,
      end: safeEnd,
      text: initialText ?? '',
      items: [],
      _dirty: true,
    };
    markNewExtensionDraft(segment);
    track.segments.splice(index, 0, segment);
    // 副轨 color_ref 是数组下标引用：插入点及其后的 head 右移一位。
    AsrEditorUtils.shiftGroupReferenceIndices(track.segments, index, 1);
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    clearSelection({ silent: true });
    if (!command.commit({ cueList: true, preserveCueListScroll: Boolean(textTiming) })) return;
    if (textTiming) return { track_id: track.id, segment_id: segment.id };
    selectOnlyExtension(index, track);
    const extensionText = MaweCoreState.container.querySelector(
      `.multi-extension-cue[data-ext-idx="${index}"] .multi-cue-column.extension, `
        + `.multi-dual-cue[data-ext-idx="${index}"] .multi-cue-column.extension`,
    );
    if (extensionText) {
      const cue = extensionText.closest('.cue');
      if (cue) scrollCueToCenter(cue);
    }
    // 拖动创建后在新字幕块上方弹出快速编辑气泡（与双击波形块一致），
    // 视线自然落在「新建条目 → 直接打字」的路径上；打不开时回退聚焦
    // 下方副字幕编辑区。
    setCurrentCuePanelExtensionIndex(index, track);
    if (initialText === null) editNewCue('extension', index, () => focusCuePanelText(index, 'extension'));
    MaweCoreState.waveformEditor?.revealTime(safeStart, true);
    MaweHint.flashHint(`已新增第 ${index + 1} 条副字幕`, 'success');
    return { track_id: track.id, segment_id: segment.id };
  }, { textTiming });
}



// 批准提交后返回工程内稳定 CueRef；传入文稿时在同一条命令内写入，不再弹空白编辑框。
export function addCueRangeFromWaveform(requestedStart, requestedEnd, clickX, clickY, track = 'main', options = {}) {
  const { initialText = null, textTiming = null } = options;
  if (initialText !== null && (typeof initialText !== 'string' || !initialText.trim())) return;
  if (track === 'extension') {
    return addExtensionRangeFromWaveform(requestedStart, requestedEnd, clickX, clickY, undefined, options);
  }
  if (track === 'overlay') {
    return addOverlayRangeFromWaveform(requestedStart, requestedEnd, clickX, clickY, options);
  }
  const duration = MaweCoreState.waveformEditor?.durationMs || (Number.isFinite(MaweCoreState.player.duration) ? MaweCoreState.player.duration * 1000 : 0);
  if (!duration) { MaweHint.flashHint(MAWE_I18N.t('ui.media.duration.has.not.loaded.yet'), 'invalid'); return; }
  requestedStart = timelineFrameAlignedMilliseconds(requestedStart);
  requestedEnd = timelineFrameAlignedMilliseconds(requestedEnd);
  const start = Math.min(requestedStart, requestedEnd);
  const end = Math.max(requestedStart, requestedEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return;
  if (AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.some((segment) => start < segment.end && end > segment.start)) {
    MaweHint.flashHint(getOverlayTrack()?.enabled === true
      ? MAWE_I18N.t('ui.the.dragged.range.contains.an.existing.subtitle.cannot.create')
      : MAWE_I18N.t('ui.the.dragged.range.contains.an.existing.subtitle.cannot.create.2'), 'warning');
    return;
  }
  const insertAt = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.findIndex((segment) => segment.start > start);
  const index = insertAt < 0 ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length : insertAt;
  const previousEnd = index > 0 ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index - 1].end : 0;
  const nextStart = index < AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index].start : duration;
  const { safeStart, safeEnd } = waveformCreationRange(start, end, previousEnd, nextStart, duration);
  if (safeEnd - safeStart < 100) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.blank.range.is.shorter.than.100.ms.cannot'), 'warning');
    return;
  }
  commitCuePanelEdit();
  return MaweCommands.run('新增字幕', (command) => {
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const segment = {
      id: AsrEditorUtils.uniqueStableSegmentId(
        AsrEditorUtils.subtitleGroupTracks(MaweBoot.DATA).flatMap(t => t.segments), `main-${index + 1}`, 'main'),
      start: safeStart,
      end: safeEnd,
      text: initialText ?? '',
      items: [],
      _dirty: true,
    };
    main.segments.splice(index, 0, segment);
    AsrEditorUtils.shiftGroupReferenceIndices(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, index, 1);
    clearSelection({ silent: true });
    if (!command.commit({ cueList: true, preserveCueListScroll: Boolean(textTiming) })) return;
    if (textTiming) return { track_id: main.id, segment_id: segment.id };
    selectOnly(index);
    const cue = MaweCoreState.container.querySelector(`.cue[data-idx="${index}"]`);
    if (cue) {
      scrollCueToCenter(cue);
    }
    // 新字幕块上方弹出快速编辑气泡（块渲染是异步的，内部带重试与回退）。
    if (initialText === null) editNewCue('main', index, () => focusCuePanelText(index));
    MaweCoreState.waveformEditor?.revealTime(safeStart, true);
    MaweHint.flashHint(`已新增第 ${index + 1} 条字幕`, 'success');
    return { track_id: main.id, segment_id: segment.id };
  }, { textTiming });
}



export function addCueAtWaveformTime(timeMs, clickX, clickY) {
  const duration = MaweCoreState.waveformEditor?.durationMs || (Number.isFinite(MaweCoreState.player.duration) ? MaweCoreState.player.duration * 1000 : 0);
  if (!duration) { MaweHint.flashHint(MAWE_I18N.t('ui.media.duration.has.not.loaded.yet'), 'invalid'); return; }
  timeMs = timelineFrameAlignedMilliseconds(timeMs);
  if (MaweContextMenus.findWaveformCueAtTime(timeMs) >= 0) {
    MaweHint.flashHint(MAWE_I18N.t('ui.there.is.already.a.subtitle.here.use.split.current'), 'invalid');
    return;
  }
  const insertAt = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.findIndex((segment) => segment.start > timeMs);
  const index = insertAt < 0 ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length : insertAt;
  const previousEnd = index > 0 ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index - 1].end : 0;
  const nextStart = index < AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index].start : duration;
  if (timeMs < previousEnd) {
    MaweHint.flashHint(MAWE_I18N.t('ui.there.is.already.a.subtitle.here.use.split.current'), 'invalid');
    return;
  }
  const gap = nextStart - previousEnd;
  if (gap < 100) {
    MaweHint.flashHint(MAWE_I18N.t('ui.there.is.not.enough.blank.space.here'), 'warning');
    return;
  }
  const start = Math.max(previousEnd, Math.min(Math.round(timeMs / 10) * 10, nextStart - 100));
  const end = Math.min(nextStart, start + 1000);
  const adjustedStart = end - start >= 100 ? start : Math.max(previousEnd, nextStart - 1000);
  addCueRangeFromWaveform(adjustedStart, end, clickX, clickY);
}



export function addExtensionAtWaveformTime(timeMs, clickX, clickY, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
  const duration = MaweCoreState.waveformEditor?.durationMs || (Number.isFinite(MaweCoreState.player.duration) ? MaweCoreState.player.duration * 1000 : 0);
  if (!duration) { MaweHint.flashHint(MAWE_I18N.t('ui.media.duration.has.not.loaded.yet'), 'invalid'); return; }
  timeMs = timelineFrameAlignedMilliseconds(timeMs);
  if (!track || !Array.isArray(track.segments)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.no.secondary.subtitle.track.is.available'), 'invalid');
    return;
  }
  const insertAt = track.segments.findIndex((segment) => Number(segment.start) > timeMs);
  const index = insertAt < 0 ? track.segments.length : insertAt;
  const previousEnd = index > 0 ? Number(track.segments[index - 1].end) : 0;
  const nextStart = index < track.segments.length ? Number(track.segments[index].start) : duration;
  if (timeMs < previousEnd || timeMs > nextStart) {
    MaweHint.flashHint(MAWE_I18N.t('ui.there.is.already.a.secondary.subtitle.here.adjust.the'), 'invalid');
    return;
  }
  const gap = nextStart - previousEnd;
  if (gap < 100) {
    MaweHint.flashHint(MAWE_I18N.t('ui.there.is.not.enough.blank.space.here'), 'warning');
    return;
  }
  const start = Math.max(previousEnd, Math.min(Math.round(timeMs / 10) * 10, nextStart - 100));
  const end = Math.min(nextStart, start + 1000);
  const adjustedStart = end - start >= 100 ? start : Math.max(previousEnd, nextStart - 1000);
  if (end - adjustedStart < 100) {
    MaweHint.flashHint(MAWE_I18N.t('ui.there.is.not.enough.blank.space.here'), 'warning');
    return;
  }
  return MaweCommands.run('新增副字幕', (command) => {
    const segment = {
      id: AsrEditorUtils.uniqueStableSegmentId(
        AsrEditorUtils.subtitleGroupTracks(MaweBoot.DATA).flatMap(t => t.segments),
        `${track.id}-segment-${index + 1}`,
        'extension',
      ),
      start: adjustedStart,
      end,
      text: '',
      _dirty: true,
    };
    markNewExtensionDraft(segment);
    track.segments.splice(index, 0, segment);
    // 副轨 color_ref 是数组下标引用：插入点及其后的 head 右移一位。
    AsrEditorUtils.shiftGroupReferenceIndices(track.segments, index, 1);
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    clearSelection();
    command.commit({ cueList: true, preserveCueListScroll: false });
    selectOnlyExtension(index);
    const extensionText = MaweCoreState.container.querySelector(
      `.multi-extension-cue[data-ext-idx="${index}"] .multi-cue-column.extension, `
        + `.multi-dual-cue[data-ext-idx="${index}"] .multi-cue-column.extension`,
    );
    if (extensionText) {
      const cue = extensionText.closest('.cue');
      if (cue) scrollCueToCenter(cue);
    }
    // 与拖动创建一致：弹出快速编辑气泡直接输入文本，打不开时回退聚焦
    // 下方副字幕编辑区。
    setCurrentCuePanelExtensionIndex(index, track);
    editNewCue('extension', index, () => focusCuePanelText(index, 'extension'));
    MaweCoreState.waveformEditor?.revealTime(adjustedStart, true);
    MaweHint.flashHint(`已新增第 ${index + 1} 条副字幕`, 'success');
  });
}
