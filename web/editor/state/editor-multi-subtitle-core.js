import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { remapPanelItems } from '../cues/editor-cue-panel.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { MaweAssManagerWiring } from '../styles/editor-wiring-ass-manager.js';
import { MaweCoreState } from './editor-core-state.js';
import { MaweCuePanelState } from './editor-cue-panel-state.js';
import { MaweSettings } from './editor-settings.js';
import { MaweState } from './editor-state.js';
import { updateSelectionCountText } from '../cues/editor-overlay-cue-selection.js';
export let MaweMultiSubtitleCore;
import { AsrEditorUtils } from '../../shared/editor-utils.js';
// 多重字幕核心：副轨状态、绑定关系、范围钳制与双轨联动计算。
export function initMaweMultiSubtitleCore() {
  const MULTI_SUBTITLE_TOLERANCE_MS = AsrEditorUtils.MULTI_SUBTITLE_TOLERANCE_MS || 300;


  const MULTI_SUBTITLE_MERGE_OVERLAP_TOLERANCE_MS = 500;


  const SUBTITLE_MIN_DURATION_MS = 100;


  const PROJECT_SEGMENT_OVERLAP_AUTO_FIX_MAX_MS = 2;


  const MULTI_SUBTITLE_IMPORT_PROMPT = '现在导入副字幕吗？稍后也可拖入字幕或工程文件。';

  const MULTI_SUBTITLE_TOGGLE_TITLE = '显示副轨，可手动添加或导入副字幕。';


  const projectTracks = new AsrEditorUtils.LegacyProjectAdapter(() => MaweBoot.DATA);


  let pendingSrtImportAsExtension = false;



  function normalizeMultiSubtitleState() {
    AsrEditorUtils.normalizeMultiSubtitleProject(MaweBoot.DATA);
    return MaweBoot.DATA;
  }

  function getMultiSubtitleState() {
    return MaweBoot.DATA;
  }

  function ensureEmptyExtensionTrack(project = MaweBoot.DATA) {
    const track = AsrEditorUtils.ensureExtensionTrack(project);
    if (project === MaweBoot.DATA) MaweAssManagerWiring?.initializeProjectStyles?.();
    return track;
  }

  function getTrackStore() { return projectTracks; }
  function getExtensionTrack(trackId = null) {
    return AsrEditorUtils.getExtensionTrack(MaweBoot.DATA,
      trackId || MaweBoot.DATA.bilingual?.active_track_id);
  }

  function getActiveExtensionTrack() {
    return getExtensionTrack();
  }

  function multiSubtitleVisible() {
    return getActiveExtensionTrack()?.enabled === true;
  }

  function isConfiguredSubtitleSplitMode(value) {
    return AsrEditorUtils.MULTI_SUBTITLE_SPLIT_MODES.has(value);
  }



  function getMainSubtitleSplitMode(segment = null) {
    // 主轨类型覆盖值在单轨与双语模式下都生效。
    const override = MaweSettings.EDITOR_SETTINGS.mainSplitModeOverride;
    if (override === 'word' || override === 'continuous') return override;
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    if (isConfiguredSubtitleSplitMode(main.split_mode_override)) return main.split_mode_override;
    const text = segment?.text ?? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((item) => item?.text || '').join('\n');
    return AsrEditorUtils.detectSubtitleSplitMode(text);
  }



  function getExtensionSubtitleSplitMode(track = getActiveExtensionTrack(), segment = null) {
    if (isConfiguredSubtitleSplitMode(track?.split_mode)) return track.split_mode;
    const text = segment?.text ?? (track?.segments || []).map((item) => item?.text || '').join('\n');
    return AsrEditorUtils.detectSubtitleSplitMode(text, track?.language);
  }



  function splitModeLabel(mode) {
    return mode === 'continuous' ? '字符型' : '单词型';
  }


  function splitModeExample(mode) {
    return mode === 'continuous' ? '（适用于中文、日文等语言）' : '（适用于英文、俄文等语言）';
  }



  // 合并多条字幕时按「字符型/单词型」取对应连接符：中文直接拼接，西文默认空格。
  function mergeJoinSeparatorForMode(splitMode) {
    return splitMode === 'continuous'
      ? MaweSettings.EDITOR_SETTINGS.mergeJoinTextContinuous
      : MaweSettings.EDITOR_SETTINGS.mergeJoinTextWord;
  }



  function multiSubtitleWaveformStructureKey(project = MaweBoot.DATA) {
    return JSON.stringify([project.bilingual?.active_track_id,
      project.tracks.map(track => [track.id, track.role, track.enabled])]);
  }

  let presentationEpoch = -1;
  let presentationTracks = null;
  let presentationGroups = null;
  let presentCue;
  function invalidateSegmentPresentation() { presentationEpoch = -1; }
  function segmentPresentation(segment) {
    if (!segment?.color_group_id && !segment?.sticker_group_id) return segment;
    const epoch = MaweState.getProjectDirtyEpoch();
    if (presentationEpoch !== epoch || presentationTracks !== MaweBoot.DATA.tracks || presentationGroups !== MaweBoot.DATA.subtitle_groups) {
      presentCue = AsrEditorUtils.createSegmentPresentation(MaweBoot.DATA);
      presentationEpoch = epoch;
      presentationTracks = MaweBoot.DATA.tracks;
      presentationGroups = MaweBoot.DATA.subtitle_groups;
    }
    return presentCue(segment);
  }

  function mainSegmentById(id) {
    const target = String(id || '');
    return AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.find((segment) => segment?.id === target) || null;
  }



  function extensionSegmentById(id, track = getActiveExtensionTrack()) {
    const target = String(id || '');
    return track?.segments?.find((segment) => segment?.id === target) || null;
  }



  function bindingForMainIndex(index) {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index];
    return segment ? AsrEditorUtils.bindingForSegment(getMultiSubtitleState(), segment.id, 'main', getActiveExtensionTrack()?.id) : null;
  }



  function bindingForExtensionIndex(index, track = getActiveExtensionTrack()) {
    const segment = track?.segments?.[index];
    return segment ? AsrEditorUtils.bindingForSegment(getMultiSubtitleState(), segment.id, 'extension', track.id) : null;
  }



  // Build once for a bulk operation. A later gesture sees any splice, rebind
  // or active-track change without a second persistent copy of project state.
  function activeBindingIndices(track) {
    const mainById = new Map(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((cue, i) => [cue.id, i]));
    const extensionById = new Map(track.segments.map((cue, i) => [cue.id, i]));
    const mainToExtension = new Map();
    const extensionToMain = new Map();
    for (const binding of getMultiSubtitleState().bindings) {
      if (binding.target?.track_id !== track.id) continue;
      const main = mainById.get(binding.source?.segment_id);
      const extension = extensionById.get(binding.target.segment_id);
      if (main !== undefined && !mainToExtension.has(main)) mainToExtension.set(main, extension);
      if (extension !== undefined && !extensionToMain.has(extension)) extensionToMain.set(extension, main);
    }
    return { mainToExtension, extensionToMain };
  }

  function getBindingMarkerTargets() {
    const main = new Set();
    const extension = new Set();
    if (!multiSubtitleVisible()) return { main, extension };
    const track = getActiveExtensionTrack();
    const selectedMain = [...MaweSelection.selectedIdxs];
    const selectedExtension = [...MaweSelection.selectedExtensionIdxs];
    if (selectedMain.length + selectedExtension.length > 8) {
      const pairs = activeBindingIndices(track);
      for (const index of selectedMain) {
        if (!pairs.mainToExtension.has(index)) continue;
        main.add(index);
        const target = pairs.mainToExtension.get(index);
        if (target !== undefined) extension.add(target);
      }
      for (const index of selectedExtension) {
        if (!pairs.extensionToMain.has(index)) continue;
        extension.add(index);
        const source = pairs.extensionToMain.get(index);
        if (source !== undefined) main.add(source);
      }
      return { main, extension };
    }
    const addBindingTargets = (binding) => {
      if (!binding) return;
      (binding.source?.segment_id ? [binding.source.segment_id] : []).forEach((id) => {
        const index = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.findIndex((segment) => segment?.id === id);
        if (index >= 0) main.add(index);
      });
      const bindingTrack = getExtensionTrack(binding.target?.track_id) || track;
      (binding.target?.segment_id ? [binding.target.segment_id] : []).forEach((id) => {
        const index = bindingTrack?.segments?.findIndex((segment) => segment?.id === id) ?? -1;
        if (index >= 0 && bindingTrack === track) extension.add(index);
      });
    };
    selectedMain.forEach((index) => addBindingTargets(bindingForMainIndex(index)));
    selectedExtension.forEach((index) => addBindingTargets(bindingForExtensionIndex(index, track)));
    return { main, extension };
  }



  function extensionForMainIndex(index) {
    const binding = bindingForMainIndex(index);
    return binding ? extensionSegmentById(binding.target?.segment_id, getExtensionTrack(binding.target?.track_id)) : null;
  }



  function mainIndexForExtensionIndex(index, track = getActiveExtensionTrack()) {
    const segment = track?.segments?.[index];
    if (!segment) return -1;
    const binding = AsrEditorUtils.bindingForSegment(getMultiSubtitleState(), segment.id, 'extension', track.id);
    const mainId = binding?.source?.segment_id;
    return AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.findIndex((candidate) => candidate.id === mainId);
  }



  function bindingTouches(mainIds, extensionIds) {
    const mainSet = new Set(mainIds.filter(Boolean));
    const extensionSet = new Set(extensionIds.filter(Boolean));
    return binding => mainSet.has(binding.source?.segment_id)
      || extensionSet.has(binding.target?.segment_id);
  }

  function removeBindingsForSegmentIds(mainIds = [], extensionIds = []) {
    const multi = getMultiSubtitleState();
    const removed = AsrEditorUtils.removeSubtitleBindings(multi, bindingTouches(mainIds, extensionIds));
    AsrEditorUtils.rebuildBindingOffsets(multi, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
    return removed;
  }



  function addSubtitleBinding(mainSegment, extensionSegment, track = getActiveExtensionTrack()) {
    if (!mainSegment || !extensionSegment || !track) return null;
    const multi = getMultiSubtitleState();
    AsrEditorUtils.removeSubtitleBindings(multi, binding =>
      (binding.target?.track_id === track.id && binding.source?.segment_id === mainSegment.id)
      || binding.target?.segment_id === extensionSegment.id);
    const binding = AsrEditorUtils.buildSubtitleBinding(mainSegment, extensionSegment, track.id, null, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id, multi.bindings);
    multi.bindings.push(binding);
    track.enabled = true;
    AsrEditorUtils.rebuildBindingOffsets(multi, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
    return binding;
  }



  function markMultiSubtitleStateDirty() {
    const multi = getMultiSubtitleState();
    if (!AsrEditorUtils.getTracksByRole(multi, 'secondary').length) return null;
    multi._dirty = true;
    MaweState.markProjectDirty();
    return multi;
  }



  function markMultiSubtitleDirty() {
    const multi = markMultiSubtitleStateDirty();
    if (!multi) return;
    AsrEditorUtils.getTracksByRole(multi, 'secondary').forEach((track) => track.segments.forEach((segment) => { segment._dirty = true; }));
  }



  function markMainSegmentsDirty(segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments) {
    let marked = false;
    (Array.isArray(segments) ? segments : []).forEach((segment) => {
      if (segment) { segment._dirty = true; marked = true; }
    });
    // 批量写入在循环外收口一次；空列表不动 epoch。
    if (marked) MaweState.markProjectDirty();
  }



  function syncBindingOffsets() {
    AsrEditorUtils.rebuildBindingOffsets(getMultiSubtitleState(), AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
  }



  function clampExtensionRange(segment, start, end, duration = MaweCoreState.waveformEditor?.cueEditLimitMs() ?? Infinity) {
    const safeStart = Math.max(0, Math.round(Number(start) || 0));
    const safeEnd = Math.max(
      safeStart + SUBTITLE_MIN_DURATION_MS,
      Math.round(Number(end) || safeStart + SUBTITLE_MIN_DURATION_MS),
    );
    const maxEnd = Number.isFinite(duration) && duration > 0 ? duration : safeEnd;
    const nextStart = Math.min(
      safeStart,
      Math.max(0, maxEnd - SUBTITLE_MIN_DURATION_MS),
    );
    const nextEnd = Math.min(
      maxEnd,
      Math.max(nextStart + SUBTITLE_MIN_DURATION_MS, safeEnd),
    );
    if (segment) {
      segment.start = nextStart;
      segment.end = nextEnd;
    }
    return { start: nextStart, end: nextEnd };
  }



  function clampNumber(value, lower, upper) {
    return Math.min(Math.max(value, lower), upper);
  }



  function getSubtitleTimelineDuration() {
    const duration = MaweCoreState.waveformEditor?.cueEditLimitMs();
    return Number.isFinite(duration) && duration > 0 ? duration : Infinity;
  }



  function getTrackNeighborBounds(segment, segments, movedSegments = new Set()) {
    const index = Array.isArray(segments) ? segments.indexOf(segment) : -1;
    if (index < 0) return null;
    let previousIndex = index - 1;
    while (previousIndex >= 0 && movedSegments.has(segments[previousIndex])) previousIndex -= 1;
    let nextIndex = index + 1;
    while (nextIndex < segments.length && movedSegments.has(segments[nextIndex])) nextIndex += 1;
    return {
      previousEnd: previousIndex >= 0
        ? Number(segments[previousIndex]?.end) : 0,
      nextStart: nextIndex < segments.length
        ? Number(segments[nextIndex]?.start) : getSubtitleTimelineDuration(),
    };
  }



  function extensionRangeOverlapsNeighbors(segment, start, end, track, movedSegments = new Set()) {
    return (track?.segments || []).some((candidate) => (
      candidate !== segment
        && !movedSegments.has(candidate)
        && Number(candidate.start) < end
        && Number(candidate.end) > start
    ));
  }



  function setExtensionSegmentRange(segment, start, end) {
    if (!segment) return { start, end, changed: false };
    const oldStart = Number(segment.start);
    const oldEnd = Number(segment.end);
    const safe = clampExtensionRange(null, start, end);
    segment.start = safe.start;
    segment.end = safe.end;
    segment.items = remapPanelItems(
      segment.items,
      Number.isFinite(oldStart) ? oldStart : safe.start,
      Number.isFinite(oldEnd) ? oldEnd : safe.end,
      safe.start,
      safe.end,
    );
    segment._dirty = true;
    MaweState.markProjectDirty();
    return {
      ...safe,
      changed: oldStart !== safe.start || oldEnd !== safe.end,
    };
  }



  function extensionTrackSelectionSnapshot(track) {
    if (!track) return null;
    const active = getActiveExtensionTrack()?.id === track.id;
    const selectedIds = active ? new Set([...MaweSelection.selectedExtensionIdxs]
      .map((index) => track.segments[index]?.id)
      .filter(Boolean)) : new Set();
    const passiveIds = new Set([...MaweSelection.selectedExtensionIdxs]
      .filter(index => active && MaweState.selection.isPassiveExtension(index))
      .map(index => track.segments[index]?.id).filter(Boolean));
    const currentId = active && MaweCuePanelState.currentCuePanelKind === 'extension'
      && MaweCuePanelState.currentCuePanelTrackId === track.id
      ? track.segments[MaweCuePanelState.currentCuePanelIdx]?.id : null;
    const lastClickedId = active ? track.segments[MaweSelection.lastClickedExtensionIdx]?.id || null : null;
    return { active, selectedIds, passiveIds, currentId, lastClickedId };
  }



  function restoreExtensionTrackSelection(track, snapshot) {
  if (!track || !snapshot?.active) return;
  // Sorting and follower reconciliation are background operations. Preserve
  // whichever selected cue is current at restoration time.
  const current = MaweState.selection.getCurrentCueRef();
  MaweState.selection.clear('extension');
  snapshot.selectedIds.forEach((id) => {
    const index = track.segments.findIndex((segment) => segment?.id === id);
    if (index >= 0) MaweState.selection.add('extension', index, { activate: false, linked: snapshot.passiveIds?.has(id) });
  });
  if (current) MaweState.selection.activateRef(current);
  if (snapshot.currentId && MaweCuePanelState.currentCuePanelKind === 'extension'
      && MaweCuePanelState.currentCuePanelTrackId === track.id) {
    MaweCuePanelState.currentCuePanelIdx = track.segments.findIndex((segment) => segment?.id === snapshot.currentId);
    if (MaweCuePanelState.currentCuePanelIdx < 0) {
      MaweCuePanelState.currentCuePanelKind = 'main';
      MaweCuePanelState.currentCuePanelTrackId = null;
    }
  }
  MaweSelection.lastClickedExtensionIdx = snapshot.lastClickedId
    ? track.segments.findIndex((segment) => segment?.id === snapshot.lastClickedId) : -1;
  updateSelectionCountText();
}



  function sortExtensionTrackSegments(track) {
    if (!track?.segments || track.segments.length < 2) return false;
    const entries = track.segments.map((segment, index) => ({ segment, index }));
    const numberCompare = (left, right) => {
      const leftFinite = Number.isFinite(Number(left));
      const rightFinite = Number.isFinite(Number(right));
      if (leftFinite !== rightFinite) return leftFinite ? -1 : 1;
      if (!leftFinite) return 0;
      return Number(left) - Number(right);
    };
    entries.sort((left, right) => (
      numberCompare(left.segment?.start, right.segment?.start)
        || numberCompare(left.segment?.end, right.segment?.end)
        || left.index - right.index
    ));
    const changed = entries.some((entry, index) => entry.segment !== track.segments[index]);
    if (!changed) return false;
    const snapshot = extensionTrackSelectionSnapshot(track);
    const segmentsBefore = track.segments;
    track.segments = entries.map((entry) => entry.segment);
    // 副轨 color_ref 是数组下标引用：重排后按下标失效。按对象身份把每条 ref
    // 重新指向旧 head 的新位置；head 被排到成员之后时物化颜色保持可见。
    const newIndexOf = new Map(track.segments.map((segment, index) => [segment, index]));
    track.segments.forEach((segment, index) => {
      const ref = segment?.color_ref;
      if (!ref || !Number.isInteger(ref.headIdx)) return;
      const headIndex = newIndexOf.get(segmentsBefore[ref.headIdx]);
      if (!Number.isInteger(headIndex) || headIndex === index) {
        segment.color_ref = null;
        return;
      }
      if (headIndex > index) {
        const headColor = segmentsBefore[ref.headIdx]?.color;
        segment.color_ref = null;
        if (headColor) segment.color = { ...headColor, start: segment.start, end: segment.end };
        return;
      }
      ref.headIdx = headIndex;
    });
    track._dirty = true;
    MaweState.markProjectDirty();
    restoreExtensionTrackSelection(track, snapshot);
    return true;
  }



  // 预检与实际写入共用同一次序、最短时长和最长剩余片段规则。
  // adjust 必须同步更新传入段的起止位置；预检传入的是只含时间的副本。
  function resolveExtensionCollisions(track, preferredSegments, adjust, { overlapsOnly = false } = {}) {
    const preferred = preferredSegments.filter((segment) => track.segments.includes(segment));
    const preferredSet = new Set(preferred);
    const removed = new Set();
    let squeezedCount = 0;

    // 优先保护正在对齐/联动的字幕；主字幕轨的时间范围不能被副字幕反向修改。
    const orderedPreferred = preferred.slice().sort((left, right) => (
      Number(left.start) - Number(right.start)
        || Number(left.end) - Number(right.end)
        || track.segments.indexOf(left) - track.segments.indexOf(right)
    ));
    let previousPreferred = null;
    orderedPreferred.forEach((segment) => {
      if (removed.has(segment)) return;
      if (previousPreferred && Number(segment.start) < Number(previousPreferred.end)) {
        const nextStart = Number(previousPreferred.end);
        if (Number(segment.end) - nextStart < SUBTITLE_MIN_DURATION_MS) {
          removed.add(segment);
          return;
        }
        adjust(segment, nextStart, segment.end);
        squeezedCount += 1;
      }
      if (!previousPreferred || Number(segment.end) > Number(previousPreferred.end)) {
        previousPreferred = segment;
      }
    });

    const protectedRanges = orderedPreferred
      .filter((segment) => !removed.has(segment))
      .sort((left, right) => Number(left.start) - Number(right.start));

    // 一个旧字幕被目标范围穿过时，保留未被覆盖的最长连续一侧；如果没有达到最短时长，
    // 就删除它并解除绑定。这样既保持副轨不重叠，也不会凭空复制一条相同文本字幕。
    track.segments.forEach((candidate) => {
      if (preferredSet.has(candidate) || removed.has(candidate)) return;
      const candidateStart = Number(candidate.start);
      const candidateEnd = Number(candidate.end);
      if (!Number.isFinite(candidateStart) || !Number.isFinite(candidateEnd)) return;
      // The minimum editable duration applies to pieces produced by an actual
      // overlap, not to untouched valid short cues elsewhere in the project.
      if (!protectedRanges.some(range => Number(range.start) < candidateEnd && Number(range.end) > candidateStart)) return;
      const pieces = [];
      let cursor = candidateStart;
      protectedRanges.forEach((range) => {
        const rangeStart = Number(range.start);
        const rangeEnd = Number(range.end);
        if (rangeEnd <= cursor || rangeStart >= candidateEnd) return;
        if (rangeStart > cursor) pieces.push([cursor, Math.min(rangeStart, candidateEnd)]);
        cursor = Math.max(cursor, rangeEnd);
      });
      // G 和 H 只处理确实发生交叠的字幕。外部导入的短字幕可以小于新增字幕的
      // 最短时长；没有任何保护区间推进游标时，不做时长校验或数据重写。
      if (overlapsOnly && cursor === candidateStart) return;
      if (cursor < candidateEnd) pieces.push([cursor, candidateEnd]);
      const viable = pieces.filter(([start, end]) => end - start >= SUBTITLE_MIN_DURATION_MS);
      if (!viable.length) {
        removed.add(candidate);
        return;
      }
      viable.sort((left, right) => (right[1] - right[0]) - (left[1] - left[0]) || left[0] - right[0]);
      const [nextStart, nextEnd] = viable[0];
      if (nextStart !== candidateStart || nextEnd !== candidateEnd) {
        adjust(candidate, nextStart, nextEnd);
        squeezedCount += 1;
      }
    });

    return { removed, squeezedCount };
  }

  function previewExtensionAlignment(track, targets, pair = null) {
    const bindings = getMultiSubtitleState().bindings || [];
    // 与真实写入顺序相同：先替换任一端的旧关系，再处理碰撞。
    // 同一旧关系若又被碰撞命中，不能二次计数；原样重建同一对也不算替换。
    const replaced = new Set();
    if (pair) {
      const touches = bindingTouches([pair.main.id], [pair.extension.id]);
      for (const binding of bindings) {
        if (!touches(binding)) continue;
        if (binding.source?.segment_id === pair.main.id && binding.target?.segment_id === pair.extension.id) continue;
        replaced.add(binding.id || binding);
      }
    }
    const pairing = { replace: replaced.size };
    if (!targets.length) return { trim: 0, remove: 0, unbind: 0, ...pairing };
    const copies = new Map(track.segments.map(cue => [cue, { id: cue.id, start: cue.start, end: cue.end }]));
    const preferred = targets.map(({ extension, start, end }) => {
      const cue = copies.get(extension);
      clampExtensionRange(cue, start, end);
      return cue;
    });
    const { removed, squeezedCount } = resolveExtensionCollisions(
      { segments: [...copies.values()] }, preferred, clampExtensionRange, { overlapsOnly: true },
    );
    const removedIds = new Set([...removed].map(cue => cue.id).filter(Boolean));
    const unlinked = new Set();
    for (const binding of bindings) {
      const key = binding.id || binding;
      if (!replaced.has(key) && removedIds.has(binding.target?.segment_id)) unlinked.add(key);
    }
    return { trim: squeezedCount, remove: removed.size, unbind: unlinked.size, ...pairing };
  }

  function reconcileExtensionTrack(
    track, preferredSegments = [], { sortSegments = true, onImpact = null, overlapsOnly = false } = {},
  ) {
    const result = { changed: false, squeezedCount: 0, removedCount: 0, unboundCount: 0 };
    if (!track?.segments?.length) return result;
    const snapshot = extensionTrackSelectionSnapshot(track);
    const { removed, squeezedCount } = resolveExtensionCollisions(track, preferredSegments, (segment, start, end) => {
      onImpact?.(segment, 'shorten', track.id);
      if (setExtensionSegmentRange(segment, start, end).changed) result.changed = true;
    }, { overlapsOnly });
    result.squeezedCount = squeezedCount;
    if (removed.size) {
      const removedIds = new Set([...removed].map((segment) => segment.id).filter(Boolean));
      const multi = getMultiSubtitleState();
      const removedBindings = AsrEditorUtils.removeSubtitleBindings(multi, (binding) => (
        removedIds.has(binding.target?.segment_id)
      ));
      if (onImpact) {
        const unboundIds = new Set(removedBindings.map(binding => binding.target?.segment_id));
        removed.forEach(segment => {
          onImpact(segment, 'remove', track.id);
          if (unboundIds.has(segment.id)) onImpact(segment, 'unbind', track.id);
        });
      }
      // 副轨 color_ref 是数组下标引用：先记录被删下标与旧 head 对象，删除后
      // 平移幸存 ref；指向被删 head 的成员物化自持颜色，避免颜色标记丢失。
      const segmentsBefore = track.segments;
      const removedIndexes = new Set(track.segments
        .map((segment, index) => (removed.has(segment) ? index : -1))
        .filter((index) => index >= 0));
      track.segments = track.segments.filter((segment) => !removed.has(segment));
      track.segments.forEach((segment) => {
        const ref = segment.color_ref;
        if (!ref || !Number.isInteger(ref.headIdx)) return;
        if (removedIndexes.has(ref.headIdx)) {
          const headColor = segmentsBefore[ref.headIdx]?.color;
          segment.color_ref = null;
          if (headColor) segment.color = { ...headColor, start: segment.start, end: segment.end };
          return;
        }
        let shift = 0;
        removedIndexes.forEach((index) => { if (index < ref.headIdx) shift += 1; });
        if (shift) ref.headIdx -= shift;
      });
      result.removedCount = removed.size;
      result.unboundCount = removedBindings.length;
      result.changed = true;
      restoreExtensionTrackSelection(track, snapshot);
    }
    if (sortSegments && sortExtensionTrackSegments(track)) result.changed = true;
    if (result.changed) {
      track._dirty = true;
      MaweState.markProjectDirty();
      syncBindingOffsets();
    }
    return result;
  }



  // 主字幕驱动副字幕时，目标范围优先；其它副字幕会被裁剪到目标范围之外，
  // 完全被覆盖或无法保留最短时长的字幕会被删除。主字幕时间始终不反向改变。
  function resolveExtensionFollowerRange(
    segment,
    start,
    end,
    mode,
    track,
    movedSegments = new Set(),
    { sortSegments = true, onImpact = null } = {},
  ) {
    if (!track?.segments?.includes(segment)) {
      const safe = clampExtensionRange(null, start, end);
      return { ...safe, adjusted: false, conflict: false, squeezedCount: 0, removedCount: 0 };
    }
    const safe = setExtensionSegmentRange(segment, start, end);
    const protectedSegments = movedSegments.size
      ? track.segments.filter((candidate) => movedSegments.has(candidate) && candidate !== segment)
      : [];
    const result = reconcileExtensionTrack(
      track,
      [segment, ...protectedSegments],
      { sortSegments, onImpact },
    );
    return {
      start: segment.start,
      end: segment.end,
      adjusted: safe.changed,
      conflict: false,
      squeezedCount: result.squeezedCount,
      removedCount: result.removedCount,
      unboundCount: result.unboundCount,
    };
  }



  function constrainCueRangeToTrack(segment, desiredStart, desiredEnd, segments) {
    const bounds = getTrackNeighborBounds(segment, segments);
    if (!bounds) return { start: segment.start, end: segment.end, blocked: false };
    const gapStart = Math.max(0, bounds.previousEnd);
    const gapEnd = Math.min(getSubtitleTimelineDuration(), bounds.nextStart);
    const gapDuration = gapEnd - gapStart;
    if (gapDuration < SUBTITLE_MIN_DURATION_MS) {
      return { start: segment.start, end: segment.end, blocked: true };
    }
    const duration = Math.min(
      Math.max(SUBTITLE_MIN_DURATION_MS, Number(desiredEnd) - Number(desiredStart)),
      gapDuration,
    );
    const start = clampNumber(
      Number(desiredStart),
      gapStart,
      gapEnd - duration,
    );
    return { start, end: start + duration, blocked: false };
  }



  function boundSyncImpactText(impact) {
    const { squeezedCount = 0, removedCount = 0, unboundCount = 0 } = impact || {};
    if (!squeezedCount && !removedCount) return '';
    const suffix = unboundCount ? MAWE_I18N.t('feedback.and.removed.related.bindings') : '';
    const details = [];
    if (squeezedCount) details.push(MAWE_I18N.t('feedback.trimmed.0.other.secondary.subtitle.1.2',
      squeezedCount, MAWE_I18N.pluralSuffix(squeezedCount), removedCount ? '' : suffix));
    if (removedCount) details.push(MAWE_I18N.t('feedback.deleted.0.secondary.subtitle.1.2',
      removedCount, MAWE_I18N.pluralSuffix(removedCount), suffix));
    return details.join(' · ');
  }






  function syncBoundExtensionForMain(mainSegment, patch = {}) {
    if (!mainSegment || patch.independent || !multiSubtitleVisible()) return false;
    const binding = AsrEditorUtils.bindingForSegment(getMultiSubtitleState(), mainSegment.id, 'main');
    const extension = binding
      ? extensionSegmentById(binding.target?.segment_id, getExtensionTrack(binding.target?.track_id))
      : null;
    if (!extension) return false;
    const oldStart = Number(patch.oldStart ?? mainSegment.start);
    const oldEnd = Number(patch.oldEnd ?? mainSegment.end);
    const deltaStart = Number(mainSegment.start) - oldStart;
    const deltaEnd = Number(mainSegment.end) - oldEnd;
    const mode = patch.mode || (patch.edge
      ? patch.edge
      : deltaStart === deltaEnd ? 'move' : 'range');
    let nextStart = extension.start;
    let nextEnd = extension.end;
    if (patch.mode === 'move' || mode === 'move') {
      nextStart = extension.start + deltaStart;
      nextEnd = extension.end + deltaStart;
    } else {
      nextStart = patch.edge === 'end' ? extension.start : extension.start + deltaStart;
      nextEnd = patch.edge === 'start' ? extension.end : extension.end + deltaEnd;
    }
    const resolved = resolveExtensionFollowerRange(extension, nextStart, nextEnd, mode, getExtensionTrack(binding.target?.track_id));
    patch.syncConflict = resolved.adjusted || resolved.conflict
      || resolved.squeezedCount > 0 || resolved.removedCount > 0;
    patch.syncSqueezedCount = (patch.syncSqueezedCount || 0) + (resolved.squeezedCount || 0);
    patch.syncRemovedCount = (patch.syncRemovedCount || 0) + (resolved.removedCount || 0);
    patch.syncUnboundCount = (patch.syncUnboundCount || 0) + (resolved.unboundCount || 0);
    return true;
  }



  function constrainBoundExtensionPanelEdit(extension, track, oldStart, oldEnd) {
    if (!extension || !track || !multiSubtitleVisible()) return false;
    const binding = AsrEditorUtils.bindingForSegment(
      getMultiSubtitleState(), extension.id, 'extension', track.id,
    );
    const main = binding ? mainSegmentById(binding.source?.segment_id) : null;
    if (!main) return false;
    const desiredMainStart = main.start + (extension.start - oldStart);
    const desiredMainEnd = main.end + (extension.end - oldEnd);
    const constrained = constrainCueRangeToTrack(
      main,
      desiredMainStart,
      desiredMainEnd,
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments,
    );
    const blocked = constrained.blocked
      || constrained.start !== desiredMainStart
      || constrained.end !== desiredMainEnd;
    const nextStart = oldStart + (constrained.start - main.start);
    const nextEnd = oldEnd + (constrained.end - main.end);
    extension.items = remapPanelItems(extension.items, oldStart, oldEnd, nextStart, nextEnd);
    extension.start = nextStart;
    extension.end = nextEnd;
    main.start = constrained.start;
    main.end = constrained.end;
    main._dirty = true;
    extension._dirty = true;
    MaweState.markProjectDirty();
    return blocked;
  }

  MaweMultiSubtitleCore = Object.freeze({
    MULTI_SUBTITLE_TOLERANCE_MS,
    MULTI_SUBTITLE_MERGE_OVERLAP_TOLERANCE_MS,
    SUBTITLE_MIN_DURATION_MS,
    PROJECT_SEGMENT_OVERLAP_AUTO_FIX_MAX_MS,
    MULTI_SUBTITLE_IMPORT_PROMPT,
    MULTI_SUBTITLE_TOGGLE_TITLE,
    get pendingSrtImportAsExtension() { return pendingSrtImportAsExtension; },
    set pendingSrtImportAsExtension(v) { pendingSrtImportAsExtension = v; },
    normalizeMultiSubtitleState,
    getMultiSubtitleState,
    ensureEmptyExtensionTrack,
    getTrackStore,
    getExtensionTrack,
    getActiveExtensionTrack,
    multiSubtitleVisible,
    isConfiguredSubtitleSplitMode,
    getMainSubtitleSplitMode,
    getExtensionSubtitleSplitMode,
    splitModeLabel,
    splitModeExample,
    mergeJoinSeparatorForMode,
    multiSubtitleWaveformStructureKey,
    mainSegmentById,
    segmentPresentation,
    invalidateSegmentPresentation,
    extensionSegmentById,
    bindingForMainIndex,
    bindingForExtensionIndex,
    getBindingMarkerTargets,
    activeBindingIndices,
    extensionForMainIndex,
    mainIndexForExtensionIndex,
    removeBindingsForSegmentIds,
    addSubtitleBinding,
    markMultiSubtitleStateDirty,
    markMultiSubtitleDirty,
    markMainSegmentsDirty,
    syncBindingOffsets,
    clampExtensionRange,
    clampNumber,
    getSubtitleTimelineDuration,
    getTrackNeighborBounds,
    extensionRangeOverlapsNeighbors,
    setExtensionSegmentRange,
    extensionTrackSelectionSnapshot,
    restoreExtensionTrackSelection,
    sortExtensionTrackSegments,
    reconcileExtensionTrack,
    previewExtensionAlignment,
    resolveExtensionFollowerRange,
    constrainCueRangeToTrack,
    boundSyncImpactText,
    syncBoundExtensionForMain,
    constrainBoundExtensionPanelEdit
  });
}

export function normalizeMultiSubtitleState(...args) { return MaweMultiSubtitleCore.normalizeMultiSubtitleState(...args); }
export function getMultiSubtitleState(...args) { return MaweMultiSubtitleCore.getMultiSubtitleState(...args); }
export function ensureEmptyExtensionTrack(...args) { return MaweMultiSubtitleCore.ensureEmptyExtensionTrack(...args); }
export function getExtensionTrack(...args) { return MaweMultiSubtitleCore.getExtensionTrack(...args); }
export function getActiveExtensionTrack(...args) { return MaweMultiSubtitleCore.getActiveExtensionTrack(...args); }
export function multiSubtitleVisible(...args) { return MaweMultiSubtitleCore.multiSubtitleVisible(...args); }
export function isConfiguredSubtitleSplitMode(...args) { return MaweMultiSubtitleCore.isConfiguredSubtitleSplitMode(...args); }
export function getMainSubtitleSplitMode(...args) { return MaweMultiSubtitleCore.getMainSubtitleSplitMode(...args); }
export function getExtensionSubtitleSplitMode(...args) { return MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(...args); }
export function splitModeLabel(...args) { return MaweMultiSubtitleCore.splitModeLabel(...args); }
export function splitModeExample(...args) { return MaweMultiSubtitleCore.splitModeExample(...args); }
export function mergeJoinSeparatorForMode(...args) { return MaweMultiSubtitleCore.mergeJoinSeparatorForMode(...args); }
export function multiSubtitleWaveformStructureKey(...args) { return MaweMultiSubtitleCore.multiSubtitleWaveformStructureKey(...args); }
export function mainSegmentById(...args) { return MaweMultiSubtitleCore.mainSegmentById(...args); }
export function extensionSegmentById(...args) { return MaweMultiSubtitleCore.extensionSegmentById(...args); }
export function bindingForMainIndex(...args) { return MaweMultiSubtitleCore.bindingForMainIndex(...args); }
export function bindingForExtensionIndex(...args) { return MaweMultiSubtitleCore.bindingForExtensionIndex(...args); }
export function getBindingMarkerTargets(...args) { return MaweMultiSubtitleCore.getBindingMarkerTargets(...args); }
export function extensionForMainIndex(...args) { return MaweMultiSubtitleCore.extensionForMainIndex(...args); }
export function mainIndexForExtensionIndex(...args) { return MaweMultiSubtitleCore.mainIndexForExtensionIndex(...args); }
export function removeBindingsForSegmentIds(...args) { return MaweMultiSubtitleCore.removeBindingsForSegmentIds(...args); }
export function addSubtitleBinding(...args) { return MaweMultiSubtitleCore.addSubtitleBinding(...args); }
export function markMultiSubtitleStateDirty(...args) { return MaweMultiSubtitleCore.markMultiSubtitleStateDirty(...args); }
export function markMultiSubtitleDirty(...args) { return MaweMultiSubtitleCore.markMultiSubtitleDirty(...args); }
export function markMainSegmentsDirty(...args) { return MaweMultiSubtitleCore.markMainSegmentsDirty(...args); }
export function syncBindingOffsets(...args) { return MaweMultiSubtitleCore.syncBindingOffsets(...args); }
export function clampExtensionRange(...args) { return MaweMultiSubtitleCore.clampExtensionRange(...args); }
export function clampNumber(...args) { return MaweMultiSubtitleCore.clampNumber(...args); }
export function getSubtitleTimelineDuration(...args) { return MaweMultiSubtitleCore.getSubtitleTimelineDuration(...args); }
export function getTrackNeighborBounds(...args) { return MaweMultiSubtitleCore.getTrackNeighborBounds(...args); }
export function extensionRangeOverlapsNeighbors(...args) { return MaweMultiSubtitleCore.extensionRangeOverlapsNeighbors(...args); }
export function setExtensionSegmentRange(...args) { return MaweMultiSubtitleCore.setExtensionSegmentRange(...args); }
export function extensionTrackSelectionSnapshot(...args) { return MaweMultiSubtitleCore.extensionTrackSelectionSnapshot(...args); }
export function restoreExtensionTrackSelection(...args) { return MaweMultiSubtitleCore.restoreExtensionTrackSelection(...args); }
export function sortExtensionTrackSegments(...args) { return MaweMultiSubtitleCore.sortExtensionTrackSegments(...args); }
export function reconcileExtensionTrack(...args) { return MaweMultiSubtitleCore.reconcileExtensionTrack(...args); }
export function resolveExtensionFollowerRange(...args) { return MaweMultiSubtitleCore.resolveExtensionFollowerRange(...args); }
export function constrainCueRangeToTrack(...args) { return MaweMultiSubtitleCore.constrainCueRangeToTrack(...args); }
export function syncBoundExtensionForMain(...args) { return MaweMultiSubtitleCore.syncBoundExtensionForMain(...args); }
export function constrainBoundExtensionPanelEdit(...args) { return MaweMultiSubtitleCore.constrainBoundExtensionPanelEdit(...args); }
