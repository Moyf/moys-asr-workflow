import { captureForgeSeam, showForgeSeam } from '../ui/editor-forge.js';
import { captureVisibleCueListVisualAnchor } from './editor-cue-list-anchor.js';
import { commitCuePanelEdit } from './editor-cue-panel.js';
import { finishEdit } from './editor-inline-edit.js';
import { prepareOverlayDeletion } from './overlay-track.js';
import { commitMergeAndCapture, showMergeSeparatorNotice } from './editor-merge-separator.js';
import { clearSelection, selectOnly, selectOnlyExtension } from './editor-selection.js';
import { syncTimelineGroupRanges } from './editor-text-cleanup.js';
import { projectTimebase, syncSegmentTimebase, timelineTimingAdapter, timelineUiText } from './editor-timeline.js';

// 段落操作：连续合并、主/副合并与范围延展。
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweSegmentOps 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
// 段落操作：连续合并、主/副合并与范围延展。 ESM init 模块：initMaweSegmentOps 在原清单位次执行原 IIFE 体（挂
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweSegmentOps 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。

// window.MaweSegmentOps 冻结门面——classic 侧出接口）；底部具名导出经门面在调用时转发，
// 兄弟模块可静态 import。
export function initMaweSegmentOps() {
(function initMaweSegmentOps(global) {
  'use strict';



  // === 合并 ===
  // 把 DATA.segments 中连续下标 sorted 合并为一条，并维护 group 引用与组时间范围。
  // 不做参数校验、撤销与渲染，由调用方负责（mergeSegments / autoMergeSegments 共用）。
  function mergeContiguousIndices(sorted, { manual = false } = {}) {
    const segs = sorted.map(i => MaweBoot.DATA.segments[i]);
    const mergeStart = segs[0]?.start;
    const mergeEnd = segs[segs.length - 1]?.end;
    const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
    const extensionTrack = MaweMultiSubtitleCore.multiSubtitleVisible() ? MaweMultiSubtitleCore.getActiveExtensionTrack() : null;
    const oldMainIds = segs.map((segment) => segment.id).filter(Boolean);
    const boundExtensionIds = new Set();
    if (extensionTrack) {
      oldMainIds.forEach((mainId) => {
        const binding = window.AsrEditorUtils.bindingForSegment(multi, mainId, 'main');
        (binding?.extension_segment_ids || []).forEach((extensionId) => boundExtensionIds.add(extensionId));
      });
    }
    const hasMeaningfulExtensionOverlap = (segment) => {
      const overlapStart = Math.max(Number(segment.start), Number(mergeStart));
      const overlapEnd = Math.min(Number(segment.end), Number(mergeEnd));
      return Number.isFinite(overlapStart) && Number.isFinite(overlapEnd)
        && overlapEnd - overlapStart >= MaweMultiSubtitleCore.MULTI_SUBTITLE_MERGE_OVERLAP_TOLERANCE_MS;
    };
    const extensionMergeIndices = extensionTrack
      ? extensionTrack.segments.map((segment, index) => ({ segment, index }))
        .filter(({ segment }) => boundExtensionIds.has(segment.id)
          || hasMeaningfulExtensionOverlap(segment))
        .map(({ index }) => index)
      : [];
    const extensionMergeSegments = extensionMergeIndices.map((index) => extensionTrack.segments[index]);
    // 副轨段可带颜色组（JSON_SCHEMA §1.6）；合并联动副轨时同样按颜色继承规则处理
    // （同组沿用组引用，跨组同色物化自持 head，见 resolveMergedColorInheritance）。
    const extensionColorGroup = extensionTrack
      ? window.AsrEditorUtils.resolveMergedColorInheritance(extensionTrack.segments, extensionMergeIndices)
      : { head: null, ref: null, groupInherited: false };
    const oldExtensionIds = extensionMergeSegments.map((segment) => segment.id).filter(Boolean);
    const stickerGroup = window.AsrEditorUtils.resolveMergedGroupInheritance(
      MaweBoot.DATA.segments, sorted, 'sticker', 'sticker_ref',
    );
    // 颜色按「有效颜色名」继承：相邻同色但分属不同组（两次标记、交换映射）不丢色。
    const colorGroup = window.AsrEditorUtils.resolveMergedColorInheritance(
      MaweBoot.DATA.segments, sorted,
    );
    const commonSpeaker = segs[0].speaker != null
      && segs.every((segment) => segment.speaker === segs[0].speaker)
      ? segs[0].speaker
      : null;
    // 拼接后折叠相邻「闭符号+开符号」的同符号对（防止拼出 ** 被误解析为强调），
    // items 层同步裁掉被折叠的符号，保持 items 拼接 == 合并文本。
    const separator = MaweMultiSubtitleCore.mergeJoinSeparatorForMode(
      MaweMultiSubtitleCore.getMainSubtitleSplitMode({ text: segs.map((s) => s.text || '').join('\n') }),
    );
    const assRule = MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule;
    const mainJoin = window.AsrEditorUtils.joinSegmentTextsMassFold(segs, separator, assRule, {
      deduplicate: MaweSettings.EDITOR_SETTINGS.mergeIdenticalCaptions !== false,
    });
    // The linked secondary merge has its own language and separator. This
    // correction concerns only the main cue the person explicitly merged.
    const correction = manual && !mainJoin.deduplicated
      ? window.AsrEditorUtils.planInsertedMergeSeparator(segs, separator, assRule, mainJoin)
      : null;
    const merged = {
      id: window.AsrEditorUtils.uniqueStableSegmentId(
        MaweBoot.DATA.segments, `${segs[0].id || 'main'}-merged`, 'main',
      ),
      start: segs[0].start,
      end: segs[segs.length - 1].end,
      text: mainJoin.text,
      items: mainJoin.items,
      sticker: stickerGroup.head,
      sticker_ref: stickerGroup.ref,
      color: colorGroup.head,
      color_ref: colorGroup.ref,
      ...(commonSpeaker !== null ? { speaker: commonSpeaker } : {}),
      ...(segs[0].assOverride ? { assOverride: window.AsrEditorUtils.normalizeAssOverride(segs[0].assOverride) } : {}),
      ...(segs[0].assStyle ? { assStyle: JSON.parse(JSON.stringify(segs[0].assStyle)) } : {}),
      disabled: !!segs[0].disabled,  // 合并后取 index=0 的禁用状态
      _dirty: true,
    };
    if (merged.items.length === 0) merged.items = null;

    let mergedExtension = null;
    if (extensionTrack && extensionMergeSegments.length) {
      const extensionJoin = window.AsrEditorUtils.joinSegmentTextsMassFold(
        extensionMergeSegments,
        MaweMultiSubtitleCore.mergeJoinSeparatorForMode(MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(extensionTrack, {
          text: extensionMergeSegments.map((s) => s.text || '').join('\n'),
        })),
        MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
        { deduplicate: MaweSettings.EDITOR_SETTINGS.mergeIdenticalCaptions !== false },
      );
      mergedExtension = {
        id: window.AsrEditorUtils.uniqueStableSegmentId(
          extensionTrack.segments, `${extensionMergeSegments[0].id || extensionTrack.id}-merged`, `${extensionTrack.id}-segment`,
        ),
        start: Math.min(...extensionMergeSegments.map((segment) => segment.start)),
        end: Math.max(...extensionMergeSegments.map((segment) => segment.end)),
        text: extensionJoin.text,
        // 副轨段可带颜色组（JSON_SCHEMA §1.6）：颜色按有效颜色名继承（同组沿用
        // 组引用、跨组同色物化自持 head）；未继承时 splice 前按切点拆组（见下方）。
        color: extensionColorGroup.head,
        color_ref: extensionColorGroup.ref,
        ...(extensionMergeSegments[0].assOverride ? { assOverride: window.AsrEditorUtils.normalizeAssOverride(extensionMergeSegments[0].assOverride) } : {}),
        ...(extensionMergeSegments[0].assStyle ? { assStyle: JSON.parse(JSON.stringify(extensionMergeSegments[0].assStyle)) } : {}),
        _dirty: true,
      };
      if (extensionMergeSegments.some((segment) => Array.isArray(segment.items))) {
        mergedExtension.items = extensionJoin.items;
      }
    }

    MaweMultiSubtitleCore.removeBindingsForSegmentIds(oldMainIds, oldExtensionIds);

    // 表情包仅同组继承；颜色跨组同色仍保色，但不沿用原组引用。
    // 未继承原组时先按删除切点规则重组外部存活成员，避免留下悬空引用。
    const mergeSet = new Set(sorted);
    if (stickerGroup.headIdx === null) {
      splitGroupsAtCutPoints(mergeSet, 'sticker', 'sticker_ref');
    }
    if (!colorGroup.groupInherited) {
      splitGroupsAtCutPoints(mergeSet, 'color', 'color_ref');
    }

    MaweBoot.DATA.segments.splice(sorted[0], sorted.length, merged);
    if (extensionTrack && extensionMergeIndices.length) {
      const originalExtensionLength = extensionTrack.segments.length;
      // 颜色组未被整组继承（跨组物化或混合）时先按切点拆组（用合并前下标），
      // 避免 head 被并走后留下悬空引用。
      if (mergedExtension && !extensionColorGroup.groupInherited) {
        splitGroupsAtCutPoints(new Set(extensionMergeIndices), 'color', 'color_ref', extensionTrack.segments);
      }
      for (let i = extensionMergeIndices.length - 1; i >= 0; i--) {
        extensionTrack.segments.splice(extensionMergeIndices[i], 1);
      }
      if (mergedExtension) extensionTrack.segments.splice(extensionMergeIndices[0], 0, mergedExtension);
      // 副轨 color_ref 是数组下标引用，不随 splice 自动更新：合并后统一平移/改指。
      window.AsrEditorUtils.remapGroupRefsAfterMergeSplice(
        extensionTrack.segments, extensionMergeIndices, ['color_ref'], originalExtensionLength,
      );
      if (mergedExtension) {
        multi.bindings.push(window.AsrEditorUtils.buildSubtitleBinding(merged, mergedExtension, extensionTrack.id));
        if (MaweSettings.EDITOR_SETTINGS.multiSubtitleAutoSyncDuration) {
          // C 合并会重新创建一对绑定字幕；与手动绑定保持一致，按开关
          // 将新副字幕的时间范围同步到合并后的主字幕，并整理副轨冲突。
          MaweMultiSubtitleCore.setExtensionSegmentRange(mergedExtension, merged.start, merged.end);
          MaweMultiSubtitleCore.reconcileExtensionTrack(extensionTrack, [mergedExtension]);
          MaweMultiSubtitleCore.syncBindingOffsets();
        }
      }
      MaweMultiSubtitleCore.markMultiSubtitleDirty();
    }
    // splice 后统一重映射 group head：选区内继承的 head 移到首项，
    // 选区之后的 head 则按减少的字幕数量左移。
    const removedCount = sorted.length - 1;  // 合并把 sorted.length 条变成 1 条
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    function remapRef(ref) {
      if (!ref || !Number.isInteger(ref.headIdx)) return;
      if (ref.headIdx >= first && ref.headIdx <= last) {
        ref.headIdx = first;
      } else if (ref.headIdx > last) {
        ref.headIdx -= removedCount;
      }
    }
    MaweBoot.DATA.segments.forEach((segment) => {
      remapRef(segment.sticker_ref);
      remapRef(segment.color_ref);
    });
    syncTimelineGroupRanges();
    return { merged, firstJoinOffset: mainJoin.firstJoinOffset, correction };
  }



  function mergeSegments(idxs, sourceIndex = null) {
  if (idxs.length < 2) { MaweHint.flashHint('请选择至少两个同轨道字幕块！', 'invalid'); return; }
  const sorted = [...new Set(idxs)].sort((a, b) => a - b);
  if (sorted.length < 2) { MaweHint.flashHint('请选择至少两个同轨道字幕块！', 'invalid'); return; }
  // 确保连续
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) {
      MaweHint.flashHint('选中的字幕必须连续', 'invalid');
      return;
    }
  }
  const forgeSeam = captureForgeSeam('main', sorted, MaweBoot.DATA.segments, sourceIndex);
  const sourceEl = MaweCoreState.container.querySelector(`.cue[data-idx="${sorted[0]}"]`);
  const cueListAnchor = captureVisibleCueListVisualAnchor(sourceEl);
  commitCuePanelEdit();
  const { merged, firstJoinOffset, correction, record } = MaweCommands.run('合并字幕', (command) => {
    clearSelection({ silent: true });
    const result = mergeContiguousIndices(sorted, { manual: true });
    const record = commitMergeAndCapture(command, { cueList: true, cueListAnchor });
    // 合并完成后选中合并结果，方便继续对这句新字幕操作
    selectOnly(sorted[0]);
    MaweViewUpdates.invalidate({ preview: 'update' });
    MaweHint.flashHint(sorted.length === 2 ? '已合并两条字幕' : `已合并 ${sorted.length} 条`, 'success');
    return { ...result, record };
  }, { captureView: true });
  showForgeSeam(forgeSeam);
  MaweCoreState.waveformEditor?.openMergedCueQuickEdit?.('main', sorted[0], merged, firstJoinOffset, forgeSeam);
  showMergeSeparatorNotice(record, correction, 'main', merged);
}



  // 只合并副轨连续字幕，并按所在副轨维护颜色组；主轨文本与时间不变。
  // 如果被合并段存在一对一绑定，
  // 合并后无法同时指向多个主字幕，旧绑定会被移除并提示用户重新绑定。
  function mergeExtensionSegments(idxs, track = MaweMultiSubtitleCore.getActiveExtensionTrack(), sourceIndex = null) {
    if (!track || !idxs?.length) return false;
    const sorted = [...new Set(idxs)].sort((a, b) => a - b);
    if (sorted.length < 2) {
      MaweHint.flashHint('请选择至少两个副字幕块！', 'invalid');
      return false;
    }
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] !== sorted[i - 1] + 1) {
        MaweHint.flashHint('选中的副字幕必须连续', 'invalid');
        return false;
      }
    }
    const segments = sorted.map((index) => track.segments[index]).filter(Boolean);
    if (segments.length !== sorted.length) return false;
    const forgeSeam = captureForgeSeam('extension', sorted, track.segments, sourceIndex);
    const sourceEl = MaweCoreState.container.querySelector(`.cue[data-ext-idx="${sorted[0]}"]`);
    const cueListAnchor = captureVisibleCueListVisualAnchor(sourceEl);

    const oldIds = segments.map((segment) => segment.id).filter(Boolean);
    const separator = MaweMultiSubtitleCore.mergeJoinSeparatorForMode(
      MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(track, { text: segments.map((s) => s.text || '').join('\n') }),
    );
    const assRule = MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule;
    const extensionJoin = window.AsrEditorUtils.joinSegmentTextsMassFold(segments, separator, assRule, {
      deduplicate: MaweSettings.EDITOR_SETTINGS.mergeIdenticalCaptions !== false,
    });
    const correction = extensionJoin.deduplicated ? null
      : window.AsrEditorUtils.planInsertedMergeSeparator(segments, separator, assRule, extensionJoin);
    // 副轨段可带颜色组（JSON_SCHEMA §1.6）：颜色按有效颜色名继承（同组沿用组
    // 引用、跨组同色物化自持 head）；未继承时 splice 前按切点拆组。
    const colorGroup = window.AsrEditorUtils.resolveMergedColorInheritance(track.segments, sorted);
    const merged = {
      id: window.AsrEditorUtils.uniqueStableSegmentId(
        track.segments,
        `${segments[0].id || track.id}-merged`,
        `${track.id}-segment`,
      ),
      start: segments[0].start,
      end: segments[segments.length - 1].end,
      text: extensionJoin.text,
      ...(extensionJoin.deduplicated && extensionJoin.items.length ? { items: extensionJoin.items } : {}),
      ...(segments[0].assOverride ? { assOverride: window.AsrEditorUtils.normalizeAssOverride(segments[0].assOverride) } : {}),
      color: colorGroup.head,
      color_ref: colorGroup.ref,
      _dirty: true,
    };
    const hadBindings = oldIds.some((id) => window.AsrEditorUtils.bindingForSegment(
      MaweMultiSubtitleCore.getMultiSubtitleState(), id, 'extension', track.id,
    ));

    const record = MaweCommands.run('合并副字幕', (command) => {
      clearSelection();
      MaweMultiSubtitleCore.removeBindingsForSegmentIds([], oldIds);
      const originalLength = track.segments.length;
      if (!colorGroup.groupInherited) {
        splitGroupsAtCutPoints(new Set(sorted), 'color', 'color_ref', track.segments);
      }
      track.segments.splice(sorted[0], sorted.length, merged);
      // 副轨 color_ref 是数组下标引用，不随 splice 自动更新：合并后统一平移/改指。
      window.AsrEditorUtils.remapGroupRefsAfterMergeSplice(track.segments, sorted, ['color_ref'], originalLength);
      MaweMultiSubtitleCore.markMultiSubtitleDirty();
      const published = commitMergeAndCapture(command, { cueList: true, cueListAnchor });
      selectOnlyExtension(sorted[0]);
      MaweSelection.lastClickedExtensionIdx = sorted[0];
      MaweViewUpdates.invalidate({ preview: 'update' });
      MaweHint.flashHint(
        hadBindings
          ? `已合并 ${sorted.length} 条副字幕，原绑定已解除`
          : `已合并 ${sorted.length} 条副字幕`,
        'success',
      );
      return published;
    }, { captureView: true });
    showForgeSeam(forgeSeam);
    MaweCoreState.waveformEditor?.openMergedCueQuickEdit?.('extension', sorted[0], merged, extensionJoin.firstJoinOffset, forgeSeam);
    showMergeSeparatorNotice(record, correction, 'extension', merged, track.id);
    return true;
  }



  function parseSubtitleExtendMs(input) {
    const raw = String(input?.value ?? '').trim();
    const value = Number(raw);
    if (!raw || !Number.isFinite(value) || value < 0) return null;
    return Math.round(value);
  }


  function openSubtitleTimeOffsetModal(indices) {
    const dialog = document.getElementById('subtitle-time-offset-dialog');
    const form = document.getElementById('subtitle-time-offset-form');
    const input = document.getElementById('subtitle-time-offset-ms');
    const cancel = document.getElementById('subtitle-time-offset-cancel');
    if (!dialog || !form || !input || !cancel || typeof dialog.showModal !== 'function') return false;
    const targets = [...new Set(Array.from(indices || [], Number))]
      .filter((index) => Number.isInteger(index) && index >= 0 && index < MaweBoot.DATA.segments.length);
    if (!targets.length) return false;
    dialog.dataset.targetIndices = JSON.stringify(targets);
    input.value = '0';
    cancel.onclick = () => dialog.close();
    form.onsubmit = (event) => {
      event.preventDefault();
      const delta = input.value.trim();
      applySubtitleTimeOffset(targets, delta);
    };
    dialog.showModal();
    input.focus();
    input.select();
    return true;
  }


  function applySubtitleTimeOffset(indices, rawOffset) {
    const ui = (zh, en) => timelineUiText(zh, en);
    if (MaweInlineEdit.editingState) finishEdit(true);
    commitCuePanelEdit();
    if (!String(rawOffset).trim() || !Number.isSafeInteger(Number(rawOffset))) {
      MaweHint.flashHint(ui('偏移量必须是整数毫秒', 'Offset must be a whole number of milliseconds'), 'invalid');
      return false;
    }
    const timebase = projectTimebase();
    const timing = timelineTimingAdapter();
    const frameMode = timing.unit === 'frames';
    const requestedOffset = Number(rawOffset);
    const offset = frameMode
      ? Math.sign(requestedOffset) * timing.fromMs(Math.abs(requestedOffset)) : requestedOffset;
    const offsetMs = frameMode ? Math.sign(offset) * timing.toMs(Math.abs(offset)) : offset;
    const durationMs = MaweMultiSubtitleCore.getSubtitleTimelineDuration();
    const plan = window.AsrEditorUtils.planSubtitleTimeOffset(
      MaweBoot.DATA.segments,
      indices,
      offsetMs,
      durationMs,
      timing,
    );
    const failures = {
      invalid_selection: ui('无法调整：选中的字幕已失效', 'Cannot adjust: the selected cues are no longer available'),
      invalid_offset: ui('无法调整：偏移量无效', 'Cannot adjust: invalid offset'),
      duration_unavailable: ui('无法调整：请先加载媒体并确认媒体时长', 'Cannot adjust: load media and confirm its duration first'),
      invalid_range: ui('无法调整：选中字幕的时间范围无效', 'Cannot adjust: a selected cue has an invalid time range'),
      media_bounds: ui('无法调整：时间范围会超出媒体边界', 'Cannot adjust: the time range would exceed the media bounds'),
      overlap: ui('无法调整：会越过或重叠未选中的字幕', 'Cannot adjust: the cues would cross or overlap unselected subtitles'),
    };
    if (!plan.ok) {
      MaweHint.flashHint(failures[plan.reason] || ui('无法调整：时间范围受阻', 'Cannot adjust: the time range is blocked'), 'invalid');
      return false;
    }
    if (!plan.changes.length) {
      MaweHint.flashHint(ui('偏移量为 0，字幕时间没有变化', 'Offset is 0; cue times were not changed'), 'invalid');
      return false;
    }

    let linkedChanged = false;
    let boundConflict = false;
    let movedCount = plan.changes.length;
    const changedSegments = [];
    const followerMoves = new Map();
    const moveSegment = (segment, change) => {
      const delta = frameMode ? change.start_frame - timing.getStart(segment) : change.start - Number(segment.start);
      if (Array.isArray(segment.items)) {
        segment.items = segment.items.map((item) => {
          const moved = { ...item };
          if (frameMode) {
            timing.setItemStart(moved, timing.getItemStart(item) + delta);
            timing.setItemEnd(moved, timing.getItemEnd(item) + delta);
          } else {
            moved.start = Number(item.start) + delta;
            moved.end = Number(item.end) + delta;
          }
          return moved;
        });
      }
      segment.start = change.start;
      segment.end = change.end;
      if (frameMode) {
        segment.start_frame = change.start_frame;
        segment.end_frame = change.end_frame;
      }
      syncSegmentTimebase(segment, timebase, { preferFrames: frameMode });
      segment._dirty = true;
    };
    const applied = MaweCommands.run('调整字幕时间', (command) => {
      plan.changes.forEach((change) => {
        if (!MaweMultiSubtitleCore.multiSubtitleVisible()) return;
        const binding = MaweMultiSubtitleCore.bindingForMainIndex(change.index);
        const extension = MaweMultiSubtitleCore.extensionForMainIndex(change.index);
        const track = binding && MaweMultiSubtitleCore.getExtensionTrack(binding.track_id);
        if (!binding || !extension || !track) return;
        if (!followerMoves.has(track)) followerMoves.set(track, new Set());
        followerMoves.get(track).add(track.segments.indexOf(extension));
      });
      const followerPlans = new Map();
      followerMoves.forEach((followers, track) => {
        const followerPlan = window.AsrEditorUtils.planSubtitleTimeOffset(
          track.segments, followers, offsetMs, durationMs, timing,
        );
        if (!followerPlan.ok) boundConflict = true;
        else followerPlans.set(track, followerPlan);
      });
      if (boundConflict) {
        command.cancel();
        return false;
      }
      // 先完成两个轨道的计划，任一受阻都不写入；绑定字幕/items 使用相同的
      // 帧位移，不能复用主字幕某一端点取整后得到的毫秒差。
      plan.changes.forEach((change) => {
        const segment = MaweBoot.DATA.segments[change.index];
        moveSegment(segment, change);
        changedSegments.push(segment);
      });
      followerPlans.forEach((followerPlan, track) => {
        followerPlan.changes.forEach((change) => moveSegment(track.segments[change.index], change));
        movedCount += followerPlan.changes.length;
        track._dirty = true;
        linkedChanged = true;
      });
      MaweMultiSubtitleCore.markMainSegmentsDirty(changedSegments);
      if (linkedChanged) MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
      MaweMultiSubtitleCore.syncBindingOffsets();
      syncTimelineGroupRanges();
      return command.commit({ cueList: true, preview: 'update' }, {
        text: ui(
          `已将 ${movedCount} 条字幕平移 ${offsetMs > 0 ? '+' : ''}${offsetMs} ms`,
          `Shifted ${movedCount} cue(s) by ${offsetMs > 0 ? '+' : ''}${offsetMs} ms`,
        ),
        undo: movedCount > 1,
      });
    }, { captureView: true });

    const dialog = document.getElementById('subtitle-time-offset-dialog');
    if (dialog?.open) dialog.close();
    if (boundConflict) {
      MaweHint.flashHint(ui('无法调整：绑定的副字幕空间受阻，未更改任何字幕', 'Cannot adjust: bound subtitles have no free space; no cues were changed'), 'invalid');
    }
    return applied;
  }



  function extendSubtitleRanges() {
    const forwardMs = parseSubtitleExtendMs(MaweDom.subtitleExtendForwardInput);
    if (forwardMs === null) {
      MaweHint.flashHint('向前延长时长必须是大于等于 0 的数字', 'invalid');
      return;
    }
    const backwardMs = parseSubtitleExtendMs(MaweDom.subtitleExtendBackwardInput);
    if (backwardMs === null) {
      MaweHint.flashHint('向后延长时长必须是大于等于 0 的数字', 'invalid');
      return;
    }

    const hasSelection = MaweSelection.selectedIdxs.size > 0;
    const indices = hasSelection ? [...MaweSelection.selectedIdxs] : [];
    if (MaweInlineEdit.editingState) finishEdit(false);
    commitCuePanelEdit();
    const plan = window.AsrEditorUtils.planSubtitleExtension(MaweBoot.DATA.segments, indices, {
      forwardMs,
      backwardMs,
      durationMs: MaweMultiSubtitleCore.getSubtitleTimelineDuration(),
    });
    if (plan.changedIndices.length) {
      MaweCommands.run('延长字幕', (command) => {
        let linkedChanged = false;
        const changedSegments = [];
        plan.changes.forEach((change) => {
          const segment = MaweBoot.DATA.segments[change.index];
          if (!segment || !change.changed) return;
          const syncPatch = { oldStart: segment.start, oldEnd: segment.end, mode: 'range' };
          // 这里的 items 绝对时间码保持原样，延长只改变字幕段的外壳范围。
          segment.start = change.start;
          segment.end = change.end;
          segment._dirty = true;
          changedSegments.push(segment);
          linkedChanged = MaweMultiSubtitleCore.syncBoundExtensionForMain(segment, syncPatch) || linkedChanged;
        });
        MaweMultiSubtitleCore.markMainSegmentsDirty(changedSegments);
        syncTimelineGroupRanges();
        if (linkedChanged || MaweMultiSubtitleCore.multiSubtitleVisible()) MaweMultiSubtitleCore.markMultiSubtitleDirty();
        MaweMultiSubtitleCore.syncBindingOffsets();

        command.commit({ cueList: true, preview: 'update' });

      });
    }
    const scope = hasSelection ? `已处理 ${plan.indices.length} 个选中字幕` : `已处理 ${plan.indices.length} 个字幕`;
    MaweHint.flashHint(
      `${scope}：完整延长 ${plan.fullCount} 条，部分延长 ${plan.partialCount} 条，未延长 ${plan.unchangedCount} 条`,
      plan.changedIndices.length ? 'success' : 'warning',
    );
  }



  // === 拼合字幕 ===
  // 把工具窗参数同步到控件；「合并短句」关闭时禁用短句相关参数。
  function syncAutoMergePanelInputs(options = MaweProcessing.effectiveJoin) {
    MaweDom.autoMergeGapMsInput.value = String(options.gapMs);
    MaweDom.autoMergeSnapDirectionSelect.value = options.snapDirection;
    MaweDom.autoMergeAbsorbShortToggle.checked = options.absorbShort;
    MaweDom.autoMergeShortCountInput.value = String(options.shortCount);
    MaweDom.autoMergeAbsorbDirectionSelect.value = options.absorbDirection;
    syncAutoMergeAbsorbFields();
  }

  function readAutoMergePanelInputs() {
    return {
      gapMs: MaweSettings.clampAutoMergeGapMs(MaweDom.autoMergeGapMsInput.value),
      snapDirection: MaweDom.autoMergeSnapDirectionSelect.value === 'forward' ? 'forward' : 'backward',
      absorbShort: MaweDom.autoMergeAbsorbShortToggle.checked,
      shortCount: MaweSettings.clampAutoMergeShortCount(MaweDom.autoMergeShortCountInput.value),
      absorbDirection: MaweDom.autoMergeAbsorbDirectionSelect.value === 'next' ? 'next' : 'previous',
    };
  }

  function syncAutoMergeAbsorbFields() {
    const enabled = MaweDom.autoMergeAbsorbShortToggle.checked;
    MaweDom.autoMergeShortCountInput.disabled = !enabled;
    MaweDom.autoMergeAbsorbDirectionSelect.disabled = !enabled;
    MaweDom.autoMergePanel?.classList.toggle('absorb-disabled', !enabled);
  }

  // Apply the displayed values once to the entire project.
  function autoMergeSegments() {
    const options = readAutoMergePanelInputs();
    syncAutoMergePanelInputs(options);
    const plan = window.AsrEditorUtils.planAutoMerge(MaweBoot.DATA.segments, options);
    if (!plan.snaps.length && !plan.groups.length) {
      MaweHint.flashHint('没有需要拼合的间隔或过短字幕', 'invalid');
      return;
    }
    if (MaweInlineEdit.editingState) finishEdit(false);
    commitCuePanelEdit();
    clearSelection({ silent: true });
    return MaweCommands.run('拼合字幕', (command) => {
      const snappedCount = applyAutoMergeSnapsWithBindings(plan.snaps);
      // 合并从后往前进行，保持靠前组的下标仍然有效
      for (let i = plan.groups.length - 1; i >= 0; i--) {
        mergeContiguousIndices(plan.groups[i]);
      }
      command.commit({ cueList: true, preview: 'update' });

      const mergedCount = plan.groups.reduce((sum, group) => sum + group.length - 1, 0);
      const parts = [];
      if (snappedCount) parts.push(`吸附 ${snappedCount} 处间隔`);
      if (mergedCount) parts.push(`吸收 ${mergedCount} 条短字幕`);
      MaweHint.flashHint(`已拼合字幕：${parts.join('，')}`, 'success');
    });
  }



  // 「拼合字幕」的自动延展直接修改主轨边界，不能绕过普通时间编辑使用的
  // 绑定同步路径。每个 snap 单独记录旧边界，确保连续间隔同时调整时，副字幕
  // 仍按对应的 start/end offset 跟随；Alt 独立拖动不会进入这里。
  function applyAutoMergeSnapsWithBindings(snaps) {
    let changed = 0;
    let linkedChanged = false;
    (Array.isArray(snaps) ? snaps : []).forEach((snap) => {
      const segment = MaweBoot.DATA.segments[snap?.index];
      if (!segment || !Number.isFinite(snap?.time)) return;
      const oldStart = segment.start;
      const oldEnd = segment.end;
      const snapChanged = window.AsrEditorUtils.applyAutoMergeSnaps(MaweBoot.DATA.segments, [snap]);
      if (!snapChanged) return;
      changed += snapChanged;
      linkedChanged = MaweMultiSubtitleCore.syncBoundExtensionForMain(segment, {
        oldStart,
        oldEnd,
        edge: snap.edge === 'end' ? 'end' : 'start',
      }) || linkedChanged;
    });
    if (linkedChanged) {
      MaweMultiSubtitleCore.markMultiSubtitleDirty();
      MaweMultiSubtitleCore.syncBindingOffsets();
    }
    return changed;
  }



  // === 组拆分 helper（删除 / 清除颜色 / 清除表情包 通用）===
  // cutSet: Set<number> 包含被"切开"的 idx；这些 idx 的 head/ref 字段都会被清空，
  //         同时把它们所在 group 的成员从切点处拆开，切点之后的部分重新组队，
  //         首条升级为新 head，后续 ref 指向它。
  //   - 删除场景：cutSet = 被物理删除的 idx；切完后由调用方负责 splice
  //   - 清除场景：cutSet = 被清除 group 字段的 idx；调用方不删除字幕本身
  function splitGroupsAtCutPoints(cutSet, headField, refField, segments = MaweBoot.DATA.segments) {
  function groupHeadOf(seg, idx) {
    if (seg[headField]) return idx;
    if (seg[refField]) return seg[refField].headIdx;
    return -1;
  }
  // 1) 收集所有原始 group：headIdx → [members 升序]
  const groups = new Map();
  segments.forEach((s, i) => {
    const g = groupHeadOf(s, i);
    if (g < 0) return;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(i);
  });

  for (const [oldHeadIdx, members] of groups.entries()) {
    // 把成员按"切点"切成多个连续段
    const sub = [];
    let cur = [];
    for (const m of members) {
      if (cutSet.has(m)) {
        if (cur.length) { sub.push(cur); cur = []; }
      } else {
        cur.push(m);
      }
    }
    if (cur.length) sub.push(cur);

    // 拿原 head 数据作为新 head 的模板（深拷贝）
    const oldHead = segments[oldHeadIdx];
    const template = oldHead ? oldHead[headField] : null;
    if (!template) continue;

    sub.forEach((segIdxs, segNo) => {
      if (!segIdxs.length) return;
      const segHeadIdx = segIdxs[0];
      const segLastIdx = segIdxs[segIdxs.length - 1];
      const newStart = segments[segHeadIdx].start;
      const newEnd = segments[segLastIdx].end;

      if (segNo === 0 && segHeadIdx === oldHeadIdx) {
        // 原 head 还活着且未被切除 → 仅修正其时间范围
        if (oldHead[headField].end !== newEnd || oldHead[headField].start !== newStart) {
          oldHead[headField].end = newEnd;
          oldHead[headField].start = newStart;
        }
      } else {
        // 新段段首升级为 head
        const promoted = JSON.parse(JSON.stringify(template));
        promoted.start = newStart;
        promoted.end = newEnd;
        segments[segHeadIdx][headField] = promoted;
        segments[segHeadIdx][refField] = null;
        // 段内其余 ref 改指向新 head
        for (let k = 1; k < segIdxs.length; k++) {
          const refSeg = segments[segIdxs[k]];
          if (refSeg[refField]) {
            refSeg[refField].headIdx = segHeadIdx;
          }
        }
      }
    });
  }

  // 把切点位置的 head/ref 字段全部清空（调用方期望的副作用）
  cutSet.forEach(i => {
    const s = segments[i];
    if (!s) return;
    if (s[headField]) s[headField] = null;
    if (s[refField])  s[refField]  = null;
  });
}



  // === 删除 ===
  // 删除一组 idx，并智能维持 head/ref 链（"组拆分"语义）：
  function resetCuePanelBeforeDeletion() {
    // Pending text must be committed before a splice changes cue indices.
    commitCuePanelEdit();
    MaweCuePanelState.currentCuePanelIdx = -1;
    MaweCuePanelState.currentCuePanelKind = 'main';
    MaweCuePanelState.currentCuePanelTrackId = null;
    MaweCuePanelState.resetCuePanelEditState();
  }

  function spliceDeletedExtensionSegments(track, indices) {
    const sorted = [...indices].sort((a, b) => a - b);
    // Promote surviving color-group members before shifting their index refs.
    splitGroupsAtCutPoints(indices, 'color', 'color_ref', track.segments);
    track.segments.forEach((segment, index) => {
      if (!indices.has(index) && indices.has(segment.color_ref?.headIdx)) segment.color_ref = null;
    });
    for (let i = sorted.length - 1; i >= 0; i--) track.segments.splice(sorted[i], 1);
    track.segments.forEach(({ color_ref: ref }) => {
      if (!ref) return;
      let shift = 0;
      for (const removedIndex of sorted) { if (removedIndex < ref.headIdx) shift++; else break; }
      ref.headIdx -= shift;
    });
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
  }

  function removeDeletedCueBindings(multi, mainIds, track, extensionIndices) {
    const extensionIds = new Set([...extensionIndices].map(index => track?.segments[index]?.id).filter(Boolean));
    return window.AsrEditorUtils.removeSubtitleBindings(multi, binding => (
      binding.main_segment_ids?.some(id => mainIds.has(id))
      || (binding.track_id === track?.id && binding.extension_segment_ids?.some(id => extensionIds.has(id)))
    ));
  }

  //   核心规则：被删的任一 idx 都会把它所属的 group 拆成"前段"和"后段"
  //     - 前段（idx < 被删 idx 且原本同组）：保留原 head；head 的 .end 收缩到
  //       前段最后一个存活的 ref/head 的 .end
  //     - 后段（idx > 被删 idx 且原本同组）：第一个存活 ref 晋升为新 head，
  //       后续同组 ref 改指向它
  //   当被删的是 head：前段为空，整段后段重组（与之前的"head 晋升"语义吻合）
  //   当被删的是 ref：head 仍是 head，但 group 被切成两块——这是用户原话
  //     "删除中间的 3 → 4 变 head，5 改 ref→4"
  function deleteSegments(idxs, extensionSelection = null, overlaySelection = []) {
    const sorted = [...new Set(idxs)].filter(index => Number.isInteger(index) && index >= 0 && index < MaweBoot.DATA.segments.length)
      .sort((a, b) => a - b);
    if (!sorted.length) return;
    if (sorted.length === MaweBoot.DATA.segments.length) {
      MaweHint.flashHint('不能删除全部字幕', 'warning');
      return;
    }
    resetCuePanelBeforeDeletion();
    const mainIds = new Set(sorted.map(index => MaweBoot.DATA.segments[index]?.id).filter(Boolean));
    const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
    const extensionTrack = MaweMultiSubtitleCore.multiSubtitleVisible() ? MaweMultiSubtitleCore.getActiveExtensionTrack() : null;
    const extensionIndices = new Set();
    if (extensionTrack) {
      if (extensionSelection !== null) {
        extensionSelection.forEach(index => {
          if (Number.isInteger(index) && index >= 0 && index < extensionTrack.segments.length) extensionIndices.add(index);
        });
      } else {
        // Main-track context menu keeps the existing paired deletion behavior.
        (multi.bindings || []).forEach((binding) => {
          if (binding.track_id !== extensionTrack.id
              || !binding.main_segment_ids?.some(id => mainIds.has(id))) return;
          const extensionId = binding.extension_segment_ids?.[0];
          const extensionIndex = extensionTrack.segments.findIndex(segment => segment.id === extensionId);
          if (extensionIndex >= 0) extensionIndices.add(extensionIndex);
        });
      }
    }
    const overlay = overlaySelection.length ? prepareOverlayDeletion(overlaySelection) : null;
    const count = sorted.length + extensionIndices.size + (overlay?.count || 0);
    return MaweCommands.run(`删除 ${count} 条字幕`, (command) => {
      // Hidden or unselected secondary cues stay in the project; only their orphaned bindings are removed.
      const removedBindings = removeDeletedCueBindings(multi, mainIds, extensionTrack, extensionIndices);
      const removeSet = new Set(sorted);

      // ---- 用通用 helper 做组拆分（同时清掉被删 idx 的 head/ref 字段）----
      splitGroupsAtCutPoints(removeSet, 'sticker', 'sticker_ref');
      splitGroupsAtCutPoints(removeSet, 'color',   'color_ref');

      // ---- 兜底：清"指向被删 idx 但没被规划"的残余 ref（理论上 splitGroups 已处理）----
      MaweBoot.DATA.segments.forEach((s, i) => {
        if (removeSet.has(i)) return;
        if (s.sticker_ref && removeSet.has(s.sticker_ref.headIdx)) {
          s.sticker_ref = null;
        }
        if (s.color_ref && removeSet.has(s.color_ref.headIdx)) {
          s.color_ref = null;
        }
      });

      // ---- 倒序 splice 实际删除 ----
      for (let i = sorted.length - 1; i >= 0; i--) {
        MaweBoot.DATA.segments.splice(sorted[i], 1);
      }

      // ---- 修正剩余 *_ref.headIdx：减去"前面被删的数量"----
      function shiftHeadIdx(ref) {
        let shift = 0;
        for (const r of sorted) { if (r < ref.headIdx) shift++; else break; }
        if (shift) ref.headIdx -= shift;
      }
      MaweBoot.DATA.segments.forEach(s => {
        if (s.sticker_ref) shiftHeadIdx(s.sticker_ref);
        if (s.color_ref)   shiftHeadIdx(s.color_ref);
      });
      if (extensionTrack && extensionIndices.size) spliceDeletedExtensionSegments(extensionTrack, extensionIndices);
      else if (removedBindings.length) MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
      // 同样修正"刚被晋升为新 head 的段中"指向它的 ref：
      // splitGroups 写入的 refField.headIdx 是删除前的 idx，需要同样位移
      // 上面 shiftHeadIdx 已经覆盖（它扫所有 segments 的所有 ref）
      overlay?.apply();
      clearSelection({ silent: true });
      MawePlaybackLoop.lastActive = -1;
      command.commit({ cueList: true, ...(overlay ? { waveform: 'full' } : {}) }, { text: `已删除 ${count} 条字幕`, undo: count > 1 });
    }, { captureView: true });
  }



  function deleteExtensionSegments(indices, track = MaweMultiSubtitleCore.getActiveExtensionTrack(), overlaySelection = []) {
    if (!track || !indices?.length) return;
    const removeSet = new Set(indices.filter(index => Number.isInteger(index) && index >= 0 && index < track.segments.length));
    if (!removeSet.size) return;
    const overlay = overlaySelection.length ? prepareOverlayDeletion(overlaySelection) : null;
    const count = removeSet.size + (overlay?.count || 0);
    resetCuePanelBeforeDeletion();
    return MaweCommands.run(overlay ? `删除 ${count} 条字幕` : `删除 ${count} 条副字幕`, (command) => {
      // Pair selection is visual; an explicit secondary delete never touches the main track.
      const removedBindings = removeDeletedCueBindings(MaweMultiSubtitleCore.getMultiSubtitleState(), new Set(), track, removeSet);
      spliceDeletedExtensionSegments(track, removeSet);
      overlay?.apply();
      clearSelection({ silent: true });
      const message = `已删除 ${count} 条副字幕`;
      const detail = removedBindings.length
        ? `${message}，已解除 ${removedBindings.length} 组绑定，主字幕已保留` : message;
      command.commit({ cueList: true, ...(overlay ? { waveform: 'full' } : {}) }, {
        text: overlay ? `已删除 ${count} 条字幕` : detail, undo: count > 1,
      });
    }, { captureView: true });
  }

  global.MaweSegmentOps = Object.freeze({
    mergeContiguousIndices: (sorted) => mergeContiguousIndices(sorted).merged,
    mergeSegments,
    mergeExtensionSegments,
    parseSubtitleExtendMs,
    openSubtitleTimeOffsetModal,
    applySubtitleTimeOffset,
    extendSubtitleRanges,
    syncAutoMergePanelInputs,
    readAutoMergePanelInputs,
    syncAutoMergeAbsorbFields,
    autoMergeSegments,
    applyAutoMergeSnapsWithBindings,
    splitGroupsAtCutPoints,
    deleteSegments,
    deleteExtensionSegments
  });
})(typeof window !== 'undefined' ? window : globalThis);
}

export function mergeContiguousIndices(...args) { return window.MaweSegmentOps.mergeContiguousIndices(...args); }
export function mergeSegments(...args) { return window.MaweSegmentOps.mergeSegments(...args); }
export function mergeExtensionSegments(...args) { return window.MaweSegmentOps.mergeExtensionSegments(...args); }
export function parseSubtitleExtendMs(...args) { return window.MaweSegmentOps.parseSubtitleExtendMs(...args); }
export function openSubtitleTimeOffsetModal(...args) { return window.MaweSegmentOps.openSubtitleTimeOffsetModal(...args); }
export function applySubtitleTimeOffset(...args) { return window.MaweSegmentOps.applySubtitleTimeOffset(...args); }
export function extendSubtitleRanges(...args) { return window.MaweSegmentOps.extendSubtitleRanges(...args); }
export function syncAutoMergePanelInputs(...args) { return window.MaweSegmentOps.syncAutoMergePanelInputs(...args); }
export function syncAutoMergeAbsorbFields(...args) { return window.MaweSegmentOps.syncAutoMergeAbsorbFields(...args); }
export function autoMergeSegments(...args) { return window.MaweSegmentOps.autoMergeSegments(...args); }
export function applyAutoMergeSnapsWithBindings(...args) { return window.MaweSegmentOps.applyAutoMergeSnapsWithBindings(...args); }
export function splitGroupsAtCutPoints(...args) { return window.MaweSegmentOps.splitGroupsAtCutPoints(...args); }
export function deleteSegments(...args) { return window.MaweSegmentOps.deleteSegments(...args); }
export function deleteExtensionSegments(...args) { return window.MaweSegmentOps.deleteExtensionSegments(...args); }
