import { MaweState } from '../state/editor-state.js';
import { showMergeSeparatorNotice } from './editor-merge-separator.js';
import { prepareOverlayDeletion } from './overlay-track.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweInlineEdit } from './editor-inline-edit.js';
import { MaweSelection } from './editor-selection.js';
import { MaweProcessing } from './editor-text-presets.js';
import { captureVisibleCueListVisualAnchor } from './editor-cue-list-anchor.js';
import { captureForgeSeam, showForgeSeam } from '../ui/editor-forge.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { commitCuePanelEdit } from './editor-cue-panel.js';
import { finishEdit } from './editor-inline-edit.js';
import { clearSelection, selectOnly, selectOnlyExtension } from './editor-selection.js';
import { syncTimelineGroupRanges } from './editor-text-cleanup.js';
import { projectTimebase, syncSegmentTimebase, timelineTimingAdapter, timelineUiText } from './editor-timeline.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// 段落操作：连续合并、主/副合并与范围延展。
// 由 split-cluster codemod 自 editor.js 拆出。
// 段落操作：连续合并、主/副合并与范围延展。
// 由 split-cluster codemod 自 editor.js 拆出。

  // === 合并 ===
function clearInconsistentSpeaker(merged, sources) {
  const speaker = sources[0].speaker;
  if (speaker == null || sources.some(segment => segment.speaker !== speaker)) delete merged.speaker;
}

  // Use the same actual linked-cue set for preflight and the merge itself.
function collectMainMergeSources(sorted) {
  const mainTrack = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
  const segs = sorted.map(i => mainTrack.segments[i]);
  const mergeStart = segs[0]?.start;
  const mergeEnd = segs[segs.length - 1]?.end;
  const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
  const extensionTrack = MaweMultiSubtitleCore.multiSubtitleVisible() ? MaweMultiSubtitleCore.getActiveExtensionTrack() : null;
  const oldMainIds = segs.map((segment) => segment.id).filter(Boolean);
  const selectedMainIds = new Set(oldMainIds);
  const boundExtensionIds = new Set();
  const otherBoundExtensionIds = new Set();
  if (extensionTrack) {
    for (const binding of multi.bindings || []) {
      if (binding.target?.track_id !== extensionTrack.id) continue;
      const target = binding.target.segment_id;
      if (binding.source?.track_id === mainTrack.id && selectedMainIds.has(binding.source.segment_id)) {
        boundExtensionIds.add(target);
      } else otherBoundExtensionIds.add(target);
    }
  }
  const hasMeaningfulExtensionOverlap = (segment) => {
    const overlapStart = Math.max(Number(segment.start), Number(mergeStart));
    const overlapEnd = Math.min(Number(segment.end), Number(mergeEnd));
    return Number.isFinite(overlapStart) && Number.isFinite(overlapEnd)
      && overlapEnd - overlapStart >= MaweMultiSubtitleCore.MULTI_SUBTITLE_MERGE_OVERLAP_TOLERANCE_MS;
  };
  const extensionMergeIndices = extensionTrack
    ? extensionTrack.segments.map((segment, index) => ({ segment, index }))
      .filter(({ segment }) => !otherBoundExtensionIds.has(segment.id)
        && (boundExtensionIds.has(segment.id) || hasMeaningfulExtensionOverlap(segment)))
      .map(({ index }) => index)
    : [];
  const extensionMergeSegments = extensionMergeIndices.map((index) => extensionTrack.segments[index]);
  const extensionColorGroup = extensionTrack
    ? AsrEditorUtils.resolveMergedColorInheritance(extensionTrack.segments, extensionMergeIndices, MaweBoot.DATA)
    : { groupId: null, value: null, groupInherited: false };
  const oldExtensionIds = extensionMergeSegments.map((segment) => segment.id).filter(Boolean);
  // Bridging a retained cue would create an overlapping secondary timeline,
  // even when that cue is unbound and shorter than the overlap threshold.
  const crossesRetainedSecondary = extensionMergeIndices.length > 1
    && extensionMergeIndices.at(-1) - extensionMergeIndices[0] + 1 !== extensionMergeIndices.length;
  return { segs, multi, extensionTrack, oldMainIds, extensionMergeIndices, extensionMergeSegments,
    extensionColorGroup, oldExtensionIds, otherBoundExtensionIds, crossesRetainedSecondary };
}

function speakerMergeConflict(sources) {
  if (!AsrEditorUtils.canMergeSpeakerSegments(sources.segs)) {
    return MAWE_I18N.t('ui.subtitles.with.different.speakers.cannot.be.merged.assign.them');
  }
  if (sources.crossesRetainedSecondary) {
    return MAWE_I18N.t('ui.secondary.merge.candidates.have.a.retained.subtitle.between.them');
  }
  return null;
}

function showSpeakerMergeConflict(message) {
  MaweHint.flashHint(message, 'invalid');
}

function firstGroupSpeakerMergeConflict(groups) {
  for (const group of groups) {
    const conflict = speakerMergeConflict(collectMainMergeSources(group));
    if (conflict) return conflict;
  }
  return null;
}

  // 把主轨连续下标 sorted 合并为一条，并维护 group 引用与组时间范围。
  // 入口先检查说话人；这里再次守卫，避免内部调用静默清除身份。
// Everything before the splice is also used by the read-only AI preview.
function planMerge(sorted, sources, syncImpact, separator, manual = false) {
  const { segs, extensionTrack, extensionMergeSegments, extensionColorGroup } = sources;
  const stickerGroup = AsrEditorUtils.resolveMergedGroupInheritance(
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, sorted, 'sticker', 'sticker_ref',
  );
  const colorGroup = AsrEditorUtils.resolveMergedColorInheritance(
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, sorted, MaweBoot.DATA,
  );
  // 拼接后折叠相邻「闭符号+开符号」的同符号对（防止拼出 ** 被误解析为强调），
  // items 层同步裁掉被折叠的符号，保持 items 拼接 == 合并文本。
  separator ??= MaweMultiSubtitleCore.mergeJoinSeparatorForMode(MaweMultiSubtitleCore.getMainSubtitleSplitMode({ text: segs.map((s) => s.text || '').join('\n') }));
  const mainJoin = AsrEditorUtils.joinSegmentTextsMassFold(
    segs,
    separator,
    MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    { deduplicate: MaweSettings.EDITOR_SETTINGS.mergeIdenticalCaptions !== false },
  );
  const correction = manual && AsrEditorUtils.planInsertedMergeSeparator(
    segs, separator, MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule, mainJoin,
  );
  const merged = {
    ...AsrEditorUtils.cloneJsonValue(segs[0]),
    color_group_id: colorGroup.groupId || undefined,
    sticker_group_id: segs.every(s => s.sticker_group_id === segs[0].sticker_group_id) ? segs[0].sticker_group_id : undefined,
    id: segs[0].id,
    start: segs[0].start,
    end: segs[segs.length - 1].end,
    text: mainJoin.text,
    items: mainJoin.items,
    ...(segs[0].assOverride ? { assOverride: AsrEditorUtils.normalizeAssOverride(segs[0].assOverride) } : {}),
    ...(segs[0].assStyle ? { assStyle: JSON.parse(JSON.stringify(segs[0].assStyle)) } : {}),
    disabled: !!segs[0].disabled,  // 合并后取 index=0 的禁用状态
    _dirty: true,
  };
  if (!merged.color_group_id) delete merged.color_group_id;
  if (!merged.sticker_group_id) delete merged.sticker_group_id;
  if (!colorGroup.groupInherited) delete merged.color_group_metadata;
  clearInconsistentSpeaker(merged, segs);

  let mergedExtension = null;
  if (extensionTrack && extensionMergeSegments.length) {
    const extensionJoin = AsrEditorUtils.joinSegmentTextsMassFold(
      extensionMergeSegments,
      MaweMultiSubtitleCore.mergeJoinSeparatorForMode(MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(extensionTrack, {
        text: extensionMergeSegments.map((s) => s.text || '').join('\n'),
      })),
      MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
      { deduplicate: MaweSettings.EDITOR_SETTINGS.mergeIdenticalCaptions !== false },
    );
    mergedExtension = {
      ...AsrEditorUtils.cloneJsonValue(extensionMergeSegments[0]),
      color_group_id: extensionColorGroup.groupId || undefined,
      sticker_group_id: extensionMergeSegments.every(s => s.sticker_group_id === extensionMergeSegments[0].sticker_group_id) ? extensionMergeSegments[0].sticker_group_id : undefined,
      id: extensionMergeSegments[0].id,
      start: Math.min(...extensionMergeSegments.map((segment) => segment.start)),
      end: Math.max(...extensionMergeSegments.map((segment) => segment.end)),
      text: extensionJoin.text,
      ...(extensionMergeSegments[0].assStyle ? { assStyle: JSON.parse(JSON.stringify(extensionMergeSegments[0].assStyle)) } : {}),
      _dirty: true,
    };
    if (!mergedExtension.color_group_id) delete mergedExtension.color_group_id;
    if (!mergedExtension.sticker_group_id) delete mergedExtension.sticker_group_id;
    if (!extensionColorGroup.groupInherited) delete mergedExtension.color_group_metadata;
    if (extensionMergeSegments.some(segment => (segment.speaker ?? null) !== (merged.speaker ?? null))) {
      if (syncImpact) syncImpact.speakerUnified = true;
    }
    if (merged.speaker == null) delete mergedExtension.speaker;
    else mergedExtension.speaker = merged.speaker;
    if (extensionMergeSegments.some((segment) => Array.isArray(segment.items))) {
      mergedExtension.items = extensionJoin.items;
    }
  }

  return { merged, mergedExtension, stickerGroup, colorGroup, mainJoin, correction };
}

function previewMerge(sorted, notify = false, separator = undefined) {
  if (sorted.length < 2 || sorted.some((index, i) => index !== sorted[0] + i
      || !AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index])) {
    if (notify) MaweHint.flashHint(MAWE_I18N.t('ui.the.selected.subtitles.must.be.contiguous'), 'invalid');
    return null;
  }
  const sources = collectMainMergeSources(sorted);
  const conflict = speakerMergeConflict(sources);
  if (conflict) {
    if (notify) showSpeakerMergeConflict(conflict);
    return null;
  }
  const { merged, mergedExtension } = planMerge(sorted, sources, null, separator);
  const { segs, extensionMergeSegments, oldMainIds, oldExtensionIds, multi } = sources;
  const bindings = (multi.bindings || []).filter(b => oldMainIds.includes(b.source?.segment_id) || oldExtensionIds.includes(b.target?.segment_id));
  const sync = MaweSettings.EDITOR_SETTINGS.multiSubtitleAutoSyncDuration === true;
  const snapshot = JSON.stringify([segs, extensionMergeSegments, bindings, merged, mergedExtension, sync,
    sync && mergedExtension ? sources.extensionTrack.segments : null]);
  return { merged, mergedExtension, snapshot, sync, secondaryCount: extensionMergeSegments.length };
}

function mergeContiguousIndicesWithJunction(sorted, syncImpact, separator, manual = false) {
  const sources = collectMainMergeSources(sorted);
  const conflict = speakerMergeConflict(sources);
  if (conflict) { showSpeakerMergeConflict(conflict); return null; }
  const { multi, extensionTrack, oldMainIds, extensionMergeIndices,
    extensionColorGroup, oldExtensionIds, otherBoundExtensionIds } = sources;
  const { merged, mergedExtension, stickerGroup, colorGroup, mainJoin, correction } = planMerge(sorted, sources, syncImpact, separator, manual);
  MaweMultiSubtitleCore.removeBindingsForSegmentIds(oldMainIds, oldExtensionIds);

  // 表情包仅同组继承；颜色跨组同色仍保色，但不沿用原组引用。
  // 未继承原组时先按删除切点规则重组外部存活成员，避免留下悬空引用。
  const mergeSet = new Set(sorted);
  if (!stickerGroup.groupId) {
    splitGroupsAtCutPoints(mergeSet, 'sticker', 'sticker_ref');
  }
  if (!colorGroup.groupInherited) {
    splitGroupsAtCutPoints(mergeSet, 'color', 'color_ref');
  }

  AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(sorted[0], sorted.length, merged);
  if (colorGroup.value) {
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA,
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, [sorted[0]], 'color', colorGroup.value);
  }
  if (extensionTrack && extensionMergeIndices.length) {
    if (mergedExtension && !extensionColorGroup.groupInherited) {
      splitGroupsAtCutPoints(new Set(extensionMergeIndices), 'color', 'color_ref', extensionTrack.segments);
    }
    if (mergedExtension && !mergedExtension.sticker_group_id) {
      splitGroupsAtCutPoints(new Set(extensionMergeIndices), 'sticker', 'sticker_ref', extensionTrack.segments);
    }
    for (let i = extensionMergeIndices.length - 1; i >= 0; i--) {
      extensionTrack.segments.splice(extensionMergeIndices[i], 1);
    }
    if (mergedExtension) extensionTrack.segments.splice(extensionMergeIndices[0], 0, mergedExtension);
    if (mergedExtension && extensionColorGroup.value) {
      AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, extensionTrack.segments,
        [extensionMergeIndices[0]], 'color', extensionColorGroup.value);
    }
    if (mergedExtension) {
      multi.bindings.push(AsrEditorUtils.buildSubtitleBinding(merged, mergedExtension, extensionTrack.id, null, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id, multi.bindings));
      if (MaweSettings.EDITOR_SETTINGS.multiSubtitleAutoSyncDuration) {
        // C 合并会重新创建一对绑定字幕；与手动绑定保持一致，按开关
        // 将新副字幕的时间范围同步到合并后的主字幕，并整理副轨冲突。
        // Duration sync may squeeze unbound neighbours, but must not trim or
        // delete secondary cues explicitly owned by unselected main cues.
        const protectedTrack = extensionTrack.segments.filter(segment => segment === mergedExtension
          || otherBoundExtensionIds.has(segment.id));
        const range = protectedTrack.length > 1
          ? MaweMultiSubtitleCore.constrainCueRangeToTrack(mergedExtension, merged.start, merged.end, protectedTrack)
          : { start: merged.start, end: merged.end, blocked: false };
        if (!range.blocked) {
          MaweMultiSubtitleCore.setExtensionSegmentRange(mergedExtension, range.start, range.end);
          const impact = MaweMultiSubtitleCore.reconcileExtensionTrack(extensionTrack, [mergedExtension]);
          addSyncImpact(syncImpact, impact);
        }
        MaweMultiSubtitleCore.syncBindingOffsets();
      }
    }
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
  }
  syncTimelineGroupRanges();
  return { merged, firstJunctionOffset: mainJoin.firstJunctionOffset, correction };
}

export function mergeContiguousIndices(sorted, syncImpact = null) {
  return mergeContiguousIndicesWithJunction(sorted, syncImpact)?.merged ?? null;
}

// Only remove the space belonging to this junction. Keep the merged cue, timing and bindings.
function notifySmartMerge(record, index, result, direct, impactText, speakerText) {
  const { merged, firstJunctionOffset } = result;
  const text = merged.text;
  const tr = value => MAWE_I18N?.translateText?.(value) || value;
  const title = direct ? 'AI 智能合并（空格分隔）' : 'AI 智能合并（直接合并）';
  const undoLabel = MAWE_I18N.t('ui.ai.jev.undo.space');
  const undoAction = direct && MaweHistory.issueToastUndo(record, () => {
    const cue = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index];
    const offset = firstJunctionOffset - 1;
    if (cue !== merged || cue.text !== text || text[offset] !== ' ') return false;
    return MaweCommands.run(undoLabel, command => {
      cue.text = text.slice(0, offset) + text.slice(offset + 1);
      // Folded markup may also prefix the second cue's first timed word with the space.
      if (cue.text === direct.text) cue.items = direct.items;
      return command.commit({ cueList: true, preview: 'update' });
    });
  });
  const message = [tr(title), impactText, speakerText].filter(Boolean).join(' · ');
  MaweHint.flashHint(message, impactText ? 'warning' : 'success', {
    detail: text, undoAction, undoLabel, durationMs: 6500,
  });
}

// The local merge already owns the history entry and all linked-track edits.
// A late answer may only change the junction of that exact, untouched cue.
function applyMergeSpacing(local, join, direct) {
  const { merged, record, original, firstJunctionOffset } = local;
  const { segments } = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
  const index = segments.indexOf(merged);
  if (index < 0 || JSON.stringify([merged.text, merged.items, merged.start, merged.end]) !== original) return;
  const activeEdit = MaweCoreState.waveformEditor?.cueQuickEdit;
  // Only a live merge popup survives waveform redraw. Never touch a later merge's input.
  if (activeEdit && (!activeEdit.isCurrent() || !activeEdit.mergeTarget ||
      !segments.includes(activeEdit.mergeTarget))) return;
  const popup = activeEdit?.mergeTarget === merged ? activeEdit : null;
  if (popup && (popup.edited || popup.hasUncommittedText(popup))) return;
  let owner = record;
  if (merged.text !== join.text) {
    const update = () => {
      merged.text = join.text;
      merged.items = join.items;
      merged._dirty = true;
    };
    if (MaweHistory.editorHistory.peekUndo() === record) {
      // Undo still returns to the two original cues. Redo snapshots the final text.
      update();
      MaweState.changes.projectImportDirty = true;
      AsrEditorUtils.refreshSubtitleGroupViews(MaweBoot.DATA);
      MaweState.markProjectDirty();
      MaweViewUpdates.invalidate({ cueList: true, preview: 'update', save: true });
    } else {
      // An unrelated command is now on top. Never amend its undo record.
      MaweCommands.run('AI 智能合并', command => {
        update();
        command.commit({ cueList: true, preview: 'update' });
        owner = command.record;
      });
    }
    if (popup && popup === MaweCoreState.waveformEditor?.cueQuickEdit) {
      const input = popup.textarea;
      const shift = offset => offset < firstJunctionOffset ? offset : offset + join.firstJunctionOffset - firstJunctionOffset;
      const range = [shift(input.selectionStart), shift(input.selectionEnd), input.selectionDirection];
      input.value = join.text;
      input.setSelectionRange(range[0], range[1], range[2]);
    }
  }
  notifySmartMerge(owner, index, { merged, firstJunctionOffset: join.firstJunctionOffset }, direct, '', '');
  return owner;
}

export function mergeSegments(idxs, onMerged = null, sourceIndex = null, review = null) {
  if (idxs.length < 2) { MaweHint.flashHint(MAWE_I18N.t('ui.select.at.least.two.subtitle.blocks.on.the.same'), 'invalid'); return; }
  const sorted = [...new Set(idxs)].sort((a, b) => a - b);
  if (sorted.length < 2) { MaweHint.flashHint(MAWE_I18N.t('ui.select.at.least.two.subtitle.blocks.on.the.same'), 'invalid'); return; }
  // 确保连续
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.selected.subtitles.must.be.contiguous'), 'invalid');
      return;
    }
  }
  const forgeSeam = captureForgeSeam('main', sorted, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, sourceIndex);
  const conflict = speakerMergeConflict(collectMainMergeSources(sorted));
  if (conflict) { showSpeakerMergeConflict(conflict); return false; }
  const sourceEl = MaweCoreState.container.querySelector(`.cue[data-idx="${sorted[0]}"]`);
  const cueListAnchor = captureVisibleCueListVisualAnchor(sourceEl);
  commitCuePanelEdit();
  if (review && !review.onLocalMerge && previewMerge(sorted)?.snapshot !== review.snapshot) return false;
  const originals = review?.onLocalMerge && collectMainMergeSources(sorted).segs;
  const keepWhitespace = originals && (/\s$/u.test(originals[0].text) || /^\s/u.test(originals[1].text));
  return MaweCommands.run(review?.text != null ? 'AI 智能合并' : '合并字幕', (command) => {
    clearSelection({ silent: true });
    const syncImpact = {};
    const result = mergeContiguousIndicesWithJunction(sorted, syncImpact, keepWhitespace ? '' : review?.separator, !review);
    if (!result) { command.cancel(); return false; }
    if (review?.text != null && review.text !== result.merged.text) {
      const previous = result.merged.text;
      result.merged.text = review.text;
      const timing = AsrEditorUtils.planWordTimingTextSync(result.merged, previous);
      if (timing?.items) result.merged.items = timing.items;
      if (timing?.warn) MaweHint.flashHint(MAWE_I18N.t('ui.word.timing.text.on.the.merged.cue.was.not'), 'warning');
    }
    const committed = command.commit({ cueList: true, cueListAnchor });
    // 合并完成后选中合并结果，方便继续对这句新字幕操作
    selectOnly(sorted[0]);
    MaweViewUpdates.invalidate({ preview: 'update' });
    const impactText = MaweMultiSubtitleCore.boundSyncImpactText(syncImpact);
    const speakerText = speakerSyncImpactText(syncImpact);
    const message = sorted.length === 2 && !impactText && !speakerText ? '已合并两条字幕'
      : `已合并 ${sorted.length} 条${impactText ? `，${impactText}` : ''}${speakerText ? `，${speakerText}` : ''}`;
    // 分隔符撤销会成为最新的叠放提示。单独显示同步影响，避免遮住裁短、解绑或说话人变更。
    if (!review?.onLocalMerge || keepWhitespace || impactText || speakerText) {
      MaweHint.flashHint(MAWE_I18N?.translateText?.(message) || message, impactText ? 'warning' : 'success', {
        dismissible: Boolean(committed && result.correction && (impactText || speakerText)),
      });
    }
    if (committed) {
      showForgeSeam(forgeSeam);
      showMergeSeparatorNotice(command.record, result.correction, 'main', result.merged);
      onMerged?.(sorted[0], result.merged, result.firstJunctionOffset, forgeSeam);
      if (originals && !keepWhitespace) review.onLocalMerge(command.record, result, originals);
    }
    return Boolean(committed);
  }, { captureView: true });
}



  // 只合并副轨连续字幕，保留颜色、表情组及可选字词时间码；主轨文本与时间不变。
  // 如果被合并段存在一对一绑定，
  // 合并后无法同时指向多个主字幕，旧绑定会被移除并提示用户重新绑定。
export function mergeExtensionSegments(idxs, track = MaweMultiSubtitleCore.getActiveExtensionTrack(), onMerged = null, sourceIndex = null) {
  if (!track || !idxs?.length) return false;
  const sorted = [...new Set(idxs)].sort((a, b) => a - b);
  if (sorted.length < 2) {
    MaweHint.flashHint(MAWE_I18N.t('ui.select.at.least.two.secondary.subtitle.blocks'), 'invalid');
    return false;
  }
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.selected.secondary.subtitles.must.be.contiguous'), 'invalid');
      return false;
    }
  }
  const segments = sorted.map((index) => track.segments[index]).filter(Boolean);
  if (segments.length !== sorted.length) return false;
  const forgeSeam = captureForgeSeam('extension', sorted, track.segments, sourceIndex);
  if (!AsrEditorUtils.canMergeSpeakerSegments(segments)) {
    showSpeakerMergeConflict(MAWE_I18N.t('ui.subtitles.with.different.speakers.cannot.be.merged.assign.them'));
    return false;
  }
  const sourceEl = MaweCoreState.container.querySelector(`.cue[data-ext-idx="${sorted[0]}"]`);
  const cueListAnchor = captureVisibleCueListVisualAnchor(sourceEl);

  const oldIds = segments.map((segment) => segment.id).filter(Boolean);
  const separator = MaweMultiSubtitleCore.mergeJoinSeparatorForMode(MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(track, {
      text: segments.map((s) => s.text || '').join('\n'),
    }));
  const extensionJoin = AsrEditorUtils.joinSegmentTextsMassFold(
    segments,
    separator,
    MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    { deduplicate: MaweSettings.EDITOR_SETTINGS.mergeIdenticalCaptions !== false },
  );
  const correction = AsrEditorUtils.planInsertedMergeSeparator(
    segments, separator, MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule, extensionJoin,
  );
  const colorGroup = AsrEditorUtils.resolveMergedColorInheritance(track.segments, sorted, MaweBoot.DATA);
  const merged = {
    ...AsrEditorUtils.cloneJsonValue(segments[0]),
    color_group_id: colorGroup.groupId || undefined,
    sticker_group_id: segments.every(s => s.sticker_group_id === segments[0].sticker_group_id) ? segments[0].sticker_group_id : undefined,
    id: segments[0].id,
    start: segments[0].start,
    end: segments[segments.length - 1].end,
    text: extensionJoin.text,
    _dirty: true,
  };
  if (!merged.color_group_id) delete merged.color_group_id;
  if (!merged.sticker_group_id) delete merged.sticker_group_id;
  if (!colorGroup.groupInherited) delete merged.color_group_metadata;
  clearInconsistentSpeaker(merged, segments);
  if (segments.some(segment => Array.isArray(segment.items))) merged.items = extensionJoin.items;
  const hadBindings = oldIds.some((id) => AsrEditorUtils.bindingForSegment(
    MaweMultiSubtitleCore.getMultiSubtitleState(), id, 'extension', track.id,
  ));

  return MaweCommands.run('合并副字幕', (command) => {
    clearSelection();
    MaweMultiSubtitleCore.removeBindingsForSegmentIds([], oldIds);
    if (!colorGroup.groupInherited) {
      splitGroupsAtCutPoints(new Set(sorted), 'color', 'color_ref', track.segments);
    }
    if (!merged.sticker_group_id) {
      splitGroupsAtCutPoints(new Set(sorted), 'sticker', 'sticker_ref', track.segments);
    }
    track.segments.splice(sorted[0], sorted.length, merged);
    if (colorGroup.value) {
      AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, track.segments, [sorted[0]], 'color', colorGroup.value);
    }
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    const committed = command.commit({ cueList: true, cueListAnchor });
    selectOnlyExtension(sorted[0]);
    MaweSelection.lastClickedExtensionIdx = sorted[0];
    MaweViewUpdates.invalidate({ preview: 'update' });
    MaweHint.flashHint(
      hadBindings
        ? `已合并 ${sorted.length} 条副字幕，原绑定已解除`
        : `已合并 ${sorted.length} 条副字幕`,
      'success',
      { dismissible: Boolean(committed && correction && hadBindings) },
    );
    if (committed) showForgeSeam(forgeSeam);
    if (committed) showMergeSeparatorNotice(command.record, correction, 'extension', merged, track.id);
    if (committed) onMerged?.(sorted[0], merged, extensionJoin.firstJunctionOffset, forgeSeam);
    return true;
  }, { captureView: true });
}



export function parseSubtitleExtendMs(input) {
  const raw = String(input?.value ?? '').trim();
  const value = Number(raw);
  if (!raw || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}


export function openSubtitleTimeOffsetModal(indices) {
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('subtitle-time-offset-dialog'));
  const form = document.getElementById('subtitle-time-offset-form');
  const input = /** @type {HTMLInputElement} */ (document.getElementById('subtitle-time-offset-ms'));
  const cancel = document.getElementById('subtitle-time-offset-cancel');
  if (!dialog || !form || !input || !cancel || typeof dialog.showModal !== 'function') return false;
  const targets = [...new Set(Array.from(indices || [], Number))]
    .filter((index) => Number.isInteger(index) && index >= 0 && index < AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length);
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


export function applySubtitleTimeOffset(indices, rawOffset) {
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
  const plan = AsrEditorUtils.planSubtitleTimeOffset(
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments,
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
      const track = binding && MaweMultiSubtitleCore.getExtensionTrack(binding.target?.track_id);
      if (!binding || !extension || !track) return;
      if (!followerMoves.has(track)) followerMoves.set(track, new Set());
      followerMoves.get(track).add(track.segments.indexOf(extension));
    });
    const followerPlans = new Map();
    followerMoves.forEach((followers, track) => {
      const followerPlan = AsrEditorUtils.planSubtitleTimeOffset(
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
      const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[change.index];
      moveSegment(segment, change);
      changedSegments.push(segment);
    });
    followerPlans.forEach((followerPlan, track) => {
      followerPlan.changes.forEach((change) => moveSegment(track.segments[change.index], change));
      track._dirty = true;
      linkedChanged = true;
    });
    MaweMultiSubtitleCore.markMainSegmentsDirty(changedSegments);
    if (linkedChanged) MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
    MaweMultiSubtitleCore.syncBindingOffsets();
    syncTimelineGroupRanges();
    const movedCount = plan.changes.length + [...followerPlans.values()].reduce((total, entry) => total + entry.changes.length, 0);
    command.commit({ cueList: true, preview: 'update' }, {
      text: ui(
        `已将 ${movedCount} 条字幕平移 ${offsetMs > 0 ? '+' : ''}${offsetMs} ms`,
        `Shifted ${movedCount} cue(s) by ${offsetMs > 0 ? '+' : ''}${offsetMs} ms`,
      ),
      undo: movedCount > 1,
    });
    return true;
  }, { captureView: true });

  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('subtitle-time-offset-dialog'));
  if (dialog?.open) dialog.close();
  if (!applied || boundConflict) {
    MaweHint.flashHint(ui('无法调整：绑定的副字幕空间受阻，未更改任何字幕', 'Cannot adjust: bound subtitles have no free space; no cues were changed'), 'invalid');
    return false;
  }
  return true;
}



export function extendSubtitleRanges() {
  const forwardMs = parseSubtitleExtendMs(MaweDom.subtitleExtendForwardInput);
  if (forwardMs === null) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.earlier.extension.duration.must.be.a.number.greater'), 'invalid');
    return;
  }
  const backwardMs = parseSubtitleExtendMs(MaweDom.subtitleExtendBackwardInput);
  if (backwardMs === null) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.later.extension.duration.must.be.a.number.greater'), 'invalid');
    return;
  }

  const hasSelection = MaweSelection.selectedIdxs.size > 0;
  const indices = hasSelection ? [...MaweSelection.selectedIdxs] : [];
  if (MaweInlineEdit.editingState) finishEdit(false);
  commitCuePanelEdit();
  const plan = AsrEditorUtils.planSubtitleExtension(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, indices, {
    forwardMs,
    backwardMs,
    durationMs: MaweMultiSubtitleCore.getSubtitleTimelineDuration(),
  });
  const syncImpact = {};
  if (plan.changedIndices.length) {
    MaweCommands.run('延长字幕', (command) => {
      let linkedChanged = false;
      const changedSegments = [];
      plan.changes.forEach((change) => {
        const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[change.index];
        if (!segment || !change.changed) return;
        const syncPatch = { oldStart: segment.start, oldEnd: segment.end, mode: 'range' };
        // 这里的 items 绝对时间码保持原样，延长只改变字幕段的外壳范围。
        segment.start = change.start;
        segment.end = change.end;
        segment._dirty = true;
        changedSegments.push(segment);
        linkedChanged = MaweMultiSubtitleCore.syncBoundExtensionForMain(segment, syncPatch) || linkedChanged;
        addSyncImpact(syncImpact, { squeezedCount: syncPatch.syncSqueezedCount, removedCount: syncPatch.syncRemovedCount, unboundCount: syncPatch.syncUnboundCount });
      });
      MaweMultiSubtitleCore.markMainSegmentsDirty(changedSegments);
      syncTimelineGroupRanges();
      if (linkedChanged || MaweMultiSubtitleCore.multiSubtitleVisible()) MaweMultiSubtitleCore.markMultiSubtitleDirty();
      MaweMultiSubtitleCore.syncBindingOffsets();

      command.commit({ cueList: true, preview: 'update' });

    });
  }
  const scope = hasSelection ? `已处理 ${plan.indices.length} 个选中字幕` : `已处理 ${plan.indices.length} 个字幕`;
  const impactText = MaweMultiSubtitleCore.boundSyncImpactText(syncImpact);
  MaweHint.flashHint(
    `${scope}：完整延长 ${plan.fullCount} 条，部分延长 ${plan.partialCount} 条，未延长 ${plan.unchangedCount} 条${impactText ? `，${impactText}` : ''}`,
    impactText || !plan.changedIndices.length ? 'warning' : 'success',
  );
}



  // === 拼合字幕 ===
  // 把工具窗参数同步到控件；「合并短句」关闭时禁用短句相关参数。
export function syncAutoMergePanelInputs(options = MaweProcessing.effectiveJoin) {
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

export function syncAutoMergeAbsorbFields() {
  const enabled = MaweDom.autoMergeAbsorbShortToggle.checked;
  MaweDom.autoMergeShortCountInput.disabled = !enabled;
  MaweDom.autoMergeAbsorbDirectionSelect.disabled = !enabled;
  MaweDom.autoMergePanel?.classList.toggle('absorb-disabled', !enabled);
}

  // Apply the displayed values once to the entire project.
export function autoMergeSegments() {
  const options = readAutoMergePanelInputs();
  syncAutoMergePanelInputs(options);
  const plan = AsrEditorUtils.planAutoMerge(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, options);
  if (!plan.snaps.length && !plan.groups.length) {
    MaweHint.flashHint(MAWE_I18N.t('ui.no.intervals.or.short.subtitles.to.join'), 'invalid');
    return;
  }
  const conflict = firstGroupSpeakerMergeConflict(plan.groups);
  if (conflict) {
    showSpeakerMergeConflict(conflict);
    return false;
  }
  if (MaweInlineEdit.editingState) finishEdit(false);
  commitCuePanelEdit();
  return MaweCommands.run('拼合字幕', (command) => {
    clearSelection({ silent: true });
    const syncImpact = {};
    const snappedCount = applyAutoMergeSnapsWithBindings(plan.snaps, syncImpact);
    // Recheck main identities after snaps; cancel the whole transaction if
    // they changed, restoring data and selection from the same snapshot.
    const snappedConflict = firstGroupSpeakerMergeConflict(plan.groups);
    if (snappedConflict) {
      command.cancel();
      showSpeakerMergeConflict(snappedConflict);
      return false;
    }
    // 合并从后往前进行，保持靠前组的下标仍然有效
    let mergedCount = 0;
    for (let i = plan.groups.length - 1; i >= 0; i--) {
      if (!mergeContiguousIndices(plan.groups[i], syncImpact)) {
        command.cancel();
        return false;
      }
      mergedCount += plan.groups[i].length - 1;
    }
    command.commit({ cueList: true, preview: 'update' });

    const parts = [];
    if (snappedCount) parts.push(`吸附 ${snappedCount} 处间隔`);
    if (mergedCount) parts.push(`吸收 ${mergedCount} 条短字幕`);
    const impactText = MaweMultiSubtitleCore.boundSyncImpactText(syncImpact);
    const speakerText = speakerSyncImpactText(syncImpact);
    const message = `已拼合字幕：${parts.join('，')}${impactText ? `，${impactText}` : ''}${speakerText ? `，${speakerText}` : ''}`;
    MaweHint.flashHint(MAWE_I18N?.translateText?.(message) || message, impactText ? 'warning' : 'success');
    return true;
  }, { captureView: true });
}



  // 「拼合字幕」的自动延展直接修改主轨边界，不能绕过普通时间编辑使用的
  // 绑定同步路径。每个 snap 单独记录旧边界，确保连续间隔同时调整时，副字幕
  // 仍按对应的 start/end offset 跟随；Alt 独立拖动不会进入这里。
function addSyncImpact(total, impact) {
  if (!total || !impact) return;
  for (const key of ['squeezedCount', 'removedCount', 'unboundCount']) {
    total[key] = (total[key] || 0) + (impact[key] || 0);
  }
}

function speakerSyncImpactText(impact) {
  if (!impact?.speakerUnified) return '';
  return '副字幕说话人已按主字幕统一';
}



export function applyAutoMergeSnapsWithBindings(snaps, syncImpact = null) {
  let changed = 0;
  let linkedChanged = false;
  (Array.isArray(snaps) ? snaps : []).forEach((snap) => {
    const segment = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[snap?.index];
    if (!segment || !Number.isFinite(snap?.time)) return;
    const oldStart = segment.start;
    const oldEnd = segment.end;
    const snapChanged = AsrEditorUtils.applyAutoMergeSnaps(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, [snap]);
    if (!snapChanged) return;
    changed += snapChanged;
    const patch = { oldStart, oldEnd, edge: snap.edge === 'end' ? 'end' : 'start' };
    linkedChanged = MaweMultiSubtitleCore.syncBoundExtensionForMain(segment, patch) || linkedChanged;
    addSyncImpact(syncImpact, { squeezedCount: patch.syncSqueezedCount, removedCount: patch.syncRemovedCount, unboundCount: patch.syncUnboundCount });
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
export function splitGroupsAtCutPoints(cutSet, headField, refField, segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments) {
  // Stable group membership survives deletion of other members. Explicit
  // clearing only removes selected members and then collects empty groups.
  AsrEditorUtils.clearSubtitleGroupMembers(MaweBoot.DATA, segments, cutSet, headField);
}



  // === 删除 ===
  // 删除一组 idx，并智能维持 head/ref 链（"组拆分"语义）：
  //   核心规则：被删的任一 idx 都会把它所属的 group 拆成"前段"和"后段"
  //     - 前段（idx < 被删 idx 且原本同组）：保留原 head；head 的 .end 收缩到
  //       前段最后一个存活的 ref/head 的 .end
  //     - 后段（idx > 被删 idx 且原本同组）：第一个存活 ref 晋升为新 head，
  //       后续同组 ref 改指向它
  //   当被删的是 head：前段为空，整段后段重组（与之前的"head 晋升"语义吻合）
  //   当被删的是 ref：head 仍是 head，但 group 被切成两块——这是用户原话
  //     "删除中间的 3 → 4 变 head，5 改 ref→4"
function resetCuePanelBeforeDeletion() {
  // Clear the panel only after the history snapshot retains its original target.
  MaweCuePanelState.currentCuePanelIdx = -1;
  MaweCuePanelState.currentCuePanelKind = 'main';
  MaweCuePanelState.currentCuePanelTrackId = null;
  MaweCuePanelState.resetCuePanelEditState();
}

export function deleteSegments(idxs, extensionSelection = null, overlaySelection = []) {
  if (!idxs.length) return;
  const segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
  const sorted = [...new Set(idxs)].filter(index => Number.isInteger(index) && index >= 0 && index < segments.length)
    .sort((a, b) => a - b);
  if (!sorted.length) return;
  if (sorted.length === AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length) {
    MaweHint.flashHint(MAWE_I18N.t('ui.you.cannot.delete.every.subtitle'), 'warning');
    return;
  }
  commitCuePanelEdit();
  const pairedMainIds = sorted.map(index => segments[index]?.id).filter(Boolean);
  const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
  const extensionTrack = MaweMultiSubtitleCore.multiSubtitleVisible() ? MaweMultiSubtitleCore.getActiveExtensionTrack() : null;
  const extensionIndices = new Set();
  if (extensionTrack) {
    if (extensionSelection !== null) {
      extensionSelection.forEach(index => {
        if (Number.isInteger(index) && index >= 0 && index < extensionTrack.segments.length) extensionIndices.add(index);
      });
    } else {
      (multi.bindings || []).forEach((binding) => {
        if (!pairedMainIds.includes(binding.source?.segment_id)) return;
        const extensionIndex = extensionTrack.segments.findIndex(segment => segment.id === binding.target?.segment_id);
        if (extensionIndex >= 0) extensionIndices.add(extensionIndex);
      });
    }
  }
  const overlay = prepareOverlayDeletion(overlaySelection);
  const count = sorted.length + extensionIndices.size + (overlay?.count || 0);
  return MaweCommands.run(`删除 ${count} 条字幕`, (command) => {
    resetCuePanelBeforeDeletion();
    // 关闭多字幕时仍清理已失效的主轨绑定，但不删除隐藏的副字幕。
    MaweMultiSubtitleCore.removeBindingsForSegmentIds(
      pairedMainIds,
      MaweMultiSubtitleCore.multiSubtitleVisible()
        ? [...extensionIndices].map((index) => extensionTrack?.segments[index]?.id)
        : [],
    );
    const removeSet = new Set(sorted);

    // ---- 用通用 helper 做组拆分（同时清掉被删 idx 的 head/ref 字段）----
    splitGroupsAtCutPoints(removeSet, 'sticker', 'sticker_ref');
    splitGroupsAtCutPoints(removeSet, 'color',   'color_ref');

    // ---- 倒序 splice 实际删除 ----
    for (let i = sorted.length - 1; i >= 0; i--) {
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.splice(sorted[i], 1);
    }

    if (extensionTrack && extensionIndices.size) {
      splitGroupsAtCutPoints(extensionIndices, 'color', 'color_ref', extensionTrack.segments);
      splitGroupsAtCutPoints(extensionIndices, 'sticker', 'sticker_ref', extensionTrack.segments);
      [...extensionIndices].sort((a, b) => b - a).forEach((index) => extensionTrack.segments.splice(index, 1));
    }
    overlay?.apply();
    if (extensionIndices.size) MaweMultiSubtitleCore.markMultiSubtitleDirty();
    else MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
    clearSelection({ silent: true });
    MawePlaybackLoop.lastActive = -1;
    if (command.commit({ cueList: true, ...(overlay ? { waveform: 'full' } : {}) })) MaweHistory.notifyDeleted(command.record, count, `已删除 ${count} 条字幕`);
  });
}



export function deleteExtensionSegments(indices, track = MaweMultiSubtitleCore.getActiveExtensionTrack(), overlaySelection = []) {
  if (!track || !indices?.length) return;
  const sorted = [...new Set(indices)].filter((index) => Number.isInteger(index)
    && index >= 0 && index < track.segments.length).sort((a, b) => a - b);
  if (!sorted.length) return;
  commitCuePanelEdit();
  const overlay = prepareOverlayDeletion(overlaySelection);
  const count = sorted.length + (overlay?.count || 0);
  const ids = sorted.map((index) => track.segments[index]?.id).filter(Boolean);
  const bindings = MaweMultiSubtitleCore.getMultiSubtitleState().bindings || [];
  const unboundCount = bindings.filter(binding => ids.includes(binding.target?.segment_id)).length;
  return MaweCommands.run(`删除 ${sorted.length} 条副字幕`, (command) => {
    resetCuePanelBeforeDeletion();
    // 明确从副轨删除只解除绑定，主字幕与其他副轨保持原样。
    MaweMultiSubtitleCore.removeBindingsForSegmentIds([], ids);
    const removed = new Set(sorted);
    splitGroupsAtCutPoints(removed, 'color', 'color_ref', track.segments);
    splitGroupsAtCutPoints(removed, 'sticker', 'sticker_ref', track.segments);
    [...sorted].reverse().forEach((index) => track.segments.splice(index, 1));
    overlay?.apply();
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    clearSelection({ silent: true });
    if (!command.commit({ cueList: true, ...(overlay ? { waveform: 'full' } : {}) })) return;
    const message = `已删除 ${sorted.length} 条副字幕`;
    MaweHistory.notifyDeleted(command.record, count,
      overlay ? '已删除 ' + count + ' 条字幕' : unboundCount ? `${message}，已解除 ${unboundCount} 组绑定，主字幕已保留` : message);
  });
}

export const MaweSegmentOps = Object.freeze({
  mergeContiguousIndices,
  previewMerge,
  applyMergeSpacing,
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
