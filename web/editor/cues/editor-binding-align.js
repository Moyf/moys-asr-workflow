import { releaseTemporaryVisibleSplitCuesUnless } from './editor-cue-elements.js';
import { commitCuePanelEdit, setCurrentCuePanelIndex } from './editor-cue-panel.js';
import { clearSelection, isHiddenDisabled, selectOnly, selectOnlyExtension, syncBoundSelection, updateMultiSelectionClasses } from './editor-selection.js';

// 绑定对齐：主副字幕绑定、按点击选中与对齐批处理。
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweBindingAlign 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
// 绑定对齐：主副字幕绑定、按点击选中与对齐批处理。 ESM init 模块：initMaweBindingAlign 在原清单位次执行原 IIFE 体（挂
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweBindingAlign 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。

// window.MaweBindingAlign 冻结门面——classic 侧出接口）；底部具名导出经门面在调用时转发，
// 兄弟模块可静态 import。
export function initMaweBindingAlign() {
(function initMaweBindingAlign(global) {
  'use strict';


  // 返回与 idx 同属一个表情包/颜色分组的全部字幕下标（含 idx 自身）。
  // head 持有 sticker/color，成员持 sticker_ref/color_ref 指向 head。
  function groupMemberIdxs(idx) {
    const seg = MaweBoot.DATA.segments[idx];
    if (!seg) return [idx];
    const heads = new Set();
    if (seg.sticker) heads.add(idx);
    else if (seg.sticker_ref) heads.add(seg.sticker_ref.headIdx);
    if (seg.color) heads.add(idx);
    else if (seg.color_ref) heads.add(seg.color_ref.headIdx);
    if (!heads.size) return [idx];
    const members = [];
    MaweBoot.DATA.segments.forEach((s, i) => {
      const sHead = s.sticker ? i : (s.sticker_ref ? s.sticker_ref.headIdx : null);
      const cHead = s.color ? i : (s.color_ref ? s.color_ref.headIdx : null);
      if ((sHead !== null && heads.has(sHead)) || (cHead !== null && heads.has(cHead))) {
        members.push(i);
      }
    });
    return members.length ? members : [idx];
  }


  // 普通单击字幕时的选择逻辑：开启「同时选中分组内项目」且属于分组时选整组，否则只选本行。
  function selectCueByClick(idx) {
    releaseTemporaryVisibleSplitCuesUnless('main', idx);
    if (MaweSelection.pendingExtensionBinding) {
      const pending = MaweSelection.pendingExtensionBinding;
      MaweSelection.pendingExtensionBinding = null;
      const track = MaweMultiSubtitleCore.getExtensionTrack(pending.trackId);
      const extensionIndex = track?.segments?.findIndex(
        (segment) => segment.id === pending.extensionId,
      ) ?? -1;
      if (extensionIndex < 0) {
        MaweHint.flashHint('副字幕已不存在，绑定已取消', 'warning');
        return;
      }
      // selectOnly 会清空副轨选择，因此先完成主轨选择，再恢复待绑定的副轨选择。
      selectOnly(idx, false);
      selectOnlyExtension(extensionIndex, track, false, true);
      bindSelectedSubtitlePair();
      return;
    }
    if (MaweSettings.EDITOR_SETTINGS.selectGroupMembers) {
      const members = groupMemberIdxs(idx);
      if (members.length > 1) {
        commitCuePanelEdit();
        clearSelection({ silent: true });
        members.forEach((i) => {
          MaweState.selection.add('main', i);
          syncBoundSelection('main', i);
          const el = MaweCoreState.container.querySelector(`.cue[data-idx="${i}"]`);
          if (el) el.classList.add('selected');
        });
        updateMultiSelectionClasses();
        window.MaweCuePanelWiring.updateSelectionCountText();
        if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
        setCurrentCuePanelIndex(idx);
        return;
      }
    }
    selectOnly(idx);
  }



  function overlappingMainIndexesForExtension(extension) {
    const start = Number(extension?.start);
    const end = Number(extension?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
    return MaweBoot.DATA.segments.map((main, mainIndex) => ({ main, mainIndex }))
      .filter(({ main }) => Number(main?.start) < end && Number(main?.end) > start)
      .map(({ mainIndex }) => mainIndex);
  }



  function beginPendingExtensionBinding(index, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
    const extension = track?.segments?.[index];
    if (!extension || !track) return;
    const overlapping = overlappingMainIndexesForExtension(extension);
    const unbound = overlapping.filter((mainIndex) => !MaweMultiSubtitleCore.bindingForMainIndex(mainIndex));
    if (unbound.length) {
      // 有多个候选时仍优先选择时间最早且尚未绑定的主字幕，避免每次绑定都要手动点选。
      const mainIndex = unbound.slice().sort((left, right) => (
        Number(MaweBoot.DATA.segments[left]?.start) - Number(MaweBoot.DATA.segments[right]?.start) || left - right
      ))[0];
      selectOnly(mainIndex);
      selectOnlyExtension(index, track, true, true);
      bindSelectedSubtitlePair({
        successMessage: overlapping.length > 1
          ? `有多条主字幕与当前副字幕重叠，已自动绑定时间最早的未绑定主字幕（第 ${mainIndex + 1} 条）`
          : null,
      });
      return;
    }
    MaweSelection.pendingExtensionBinding = { trackId: track.id, extensionId: extension.id };
    selectOnlyExtension(index, track);
    if (overlapping.length) {
      MaweHint.flashHint('重叠的主字幕已有绑定，请点击主字幕后替换绑定；按 Esc 取消', 'warning');
    } else {
      MaweHint.flashHint('请点击一条主字幕完成绑定；按 Esc 或点击空白处取消');
    }
  }



  function bindSelectedSubtitlePair({ successMessage = null } = {}) {
  if (!MaweMultiSubtitleCore.multiSubtitleVisible()) return;
  if (MaweSelection.selectedIdxs.size !== 1 || MaweSelection.selectedExtensionIdxs.size !== 1) {
    MaweHint.flashHint('请分别选中一条主字幕和一条副字幕后再绑定', 'invalid');
    return;
  }
  const mainIndex = [...MaweSelection.selectedIdxs][0];
  const extensionIndex = [...MaweSelection.selectedExtensionIdxs][0];
  const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
  const main = MaweBoot.DATA.segments[mainIndex];
  const extension = track?.segments?.[extensionIndex];
  if (!main || !extension) return;
  const replacedBinding = MaweMultiSubtitleCore.bindingForMainIndex(mainIndex);
  // 用候选主字幕预演，不要先建立（或替换）绑定再询问。取消时连历史也不创建。
  const autoSync = MaweSettings.EDITOR_SETTINGS.multiSubtitleAutoSyncDuration;
  const target = autoSync ? alignmentTarget(main, extension, track) : null;
  const sync = Boolean(target && !target.invalid);
  const confirmation = confirmAlignmentImpact(track, [extensionIndex], sync ? [target] : [], { main, extension });
  if (confirmation === false) return;
  return MaweCommands.run('绑定双语字幕', (command) => {
    if (confirmation && (!confirmation.current() || MaweBoot.DATA.segments[mainIndex] !== main
        || autoSync !== MaweSettings.EDITOR_SETTINGS.multiSubtitleAutoSyncDuration)) return staleAlignment();
    MaweMultiSubtitleCore.addSubtitleBinding(main, extension, track);
    if (sync) applyAlignment(track, [target]);
    MaweMultiSubtitleCore.markMainSegmentsDirty([main]);
    if (!sync) MaweMultiSubtitleCore.markMultiSubtitleDirty();
    const notice = confirmation ? {
      text: (window.MAWE_I18N.language === 'en'
        ? (sync ? 'Bound and aligned: ' : 'Bound: ')
        : (sync ? '已绑定并同步时长，' : '已绑定，')) + confirmation.detail,
      type: 'warning', undo: true,
    } : null;
    command.commit({ cueList: true, waveform: 'overlay', ...(sync ? { preview: 'update' } : {}) }, notice);
    MaweCoreState.waveformEditor?.updateSelection();
    if (confirmation) return;
    const bindingMessage = successMessage
      || (replacedBinding
        ? `已替换主字幕 ${mainIndex + 1} 的绑定，改为副字幕 ${extensionIndex + 1}`
        : `已绑定主字幕 ${mainIndex + 1} 与副字幕 ${extensionIndex + 1}`);
    MaweHint.flashHint(`${bindingMessage}${sync ? '，并同步时长' : ''}`, 'success');
  }, { captureView: Boolean(confirmation) });
}



  function unbindSelectedSubtitlePair() {
  const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
  const ids = new Set();
  MaweSelection.selectedIdxs.forEach((index) => { if (MaweBoot.DATA.segments[index]?.id) ids.add(MaweBoot.DATA.segments[index].id); });
  const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
  MaweSelection.selectedExtensionIdxs.forEach((index) => { if (track?.segments[index]?.id) ids.add(track.segments[index].id); });
  if (!ids.size) return;
  const removed = window.AsrEditorUtils.removeSubtitleBindings(multi, (binding) => (
    binding.main_segment_ids?.some((id) => ids.has(id))
      || binding.extension_segment_ids?.some((id) => ids.has(id))
  ));
  if (!removed.length) {
    MaweHint.flashHint('当前选中字幕没有绑定关系', 'invalid');
    return;
  }
  // removeSubtitleBindings 已经返回具体关系；快照必须在真正修改前建立。
  // 这里把预览关系恢复后再记录，避免解绑动作无法撤销。
  multi.bindings.push(...removed);
  return MaweCommands.run('解绑双语字幕', (command) => {
    window.AsrEditorUtils.removeSubtitleBindings(multi, (binding) => removed.includes(binding));
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    MaweMultiSubtitleCore.syncBindingOffsets();
    // 解绑会移除波形上的绑定标记，也需要刷新字幕块覆盖层。
    command.commit({ cueList: true, waveform: 'overlay' });
    MaweCoreState.waveformEditor?.updateSelection();
    MaweHint.flashHint(`已解绑 ${removed.length} 对字幕`, 'success');
  });
}



  // 旧版没有区分主动与联选的副字幕，保留原有 H 行为；新版只对齐主动选中的行。
  // 如果明确右键了一条联选行或选区外的行，目标就是点击的那一条。
  function alignmentIndices(clicked = null) {
    const active = [...MaweSelection.selectedExtensionIdxs]
      .filter(index => !MaweState.selection.isPassiveExtension?.(index));
    return clicked !== null && !active.includes(clicked) ? [clicked] : active;
  }

  function alignmentScope(track, indices) {
    const project = MaweBoot.DATA;
    const selected = [...MaweSelection.selectedExtensionIdxs];
    const active = new Set(alignmentIndices());
    const cues = indices.map(index => track.segments[index]);
    return () => project === MaweBoot.DATA && MaweMultiSubtitleCore.multiSubtitleVisible()
      && track === MaweMultiSubtitleCore.getActiveExtensionTrack()
      && selected.length === MaweSelection.selectedExtensionIdxs.size
      && selected.every(index => MaweSelection.selectedExtensionIdxs.has(index)
        && active.has(index) === !MaweState.selection.isPassiveExtension?.(index))
      && indices.every((index, i) => track.segments[index] === cues[i] && !isHiddenDisabled(index, track));
  }

  function staleAlignment() {
    MaweHint.flashHint(window.MAWE_I18N.language === 'en'
      ? 'Project or selection changed. Align again.' : '工程或选区已变更，请重新对齐', 'warning');
    return false;
  }

  function menuAlignmentAction(indices, track) {
    const current = alignmentScope(track, indices);
    return () => {
      if (!current()) return staleAlignment();
      return alignExtensionToMainTimeRanges(indices, track, { batch: indices.length > 1 });
    };
  }

  function alignmentTarget(main, extension, track) {
    const start = Math.round(Number(main.start));
    const end = Math.round(Number(main.end));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return { invalid: true };
    const aligned = Number(extension.start) === start && Number(extension.end) === end;
    if (aligned && !MaweMultiSubtitleCore.extensionRangeOverlapsNeighbors(extension, start, end, track)) return null;
    return { extension, start, end };
  }

  // G 与 H 共用冲突计算、确认范围和最终写入。无冲突时不弹窗，返回 false 表示不能继续。
  function confirmAlignmentImpact(track, indices, targets, binding = null) {
    const { trim, remove, unbind, replace, otherTracks } =
      MaweMultiSubtitleCore.previewExtensionAlignment(track, targets, binding);
    if (!trim && !remove && !replace) return null;
    const english = window.MAWE_I18N.language === 'en';
    const details = [];
    if (trim) details.push(english ? 'Trim: ' + trim : '裁短 ' + trim + ' 条');
    if (remove) details.push(english ? 'Delete: ' + remove : '删除 ' + remove + ' 条');
    if (replace) {
      const extra = otherTracks
        ? (english ? ' (other tracks: ' + otherTracks + ')' : '（其它轨道 ' + otherTracks + ' 组）') : '';
      details.push((english ? 'Replace existing bindings: ' + replace : '替换已有绑定 ' + replace + ' 组') + extra);
    }
    if (unbind) details.push(english ? 'Unlink: ' + unbind : (replace ? '因删除解除 ' : '解除 ') + unbind + ' 组绑定');
    const detail = details.join(english ? ' · ' : '，');
    const checkScope = alignmentScope(track, indices);
    const before = MaweState.segmentsFingerprint();
    const view = JSON.stringify(MaweHistory.snapshotEditorSelection());
    const limit = MaweCoreState.waveformEditor?.cueEditLimitMs();
    const current = () => checkScope() && before === MaweState.segmentsFingerprint()
      && view === JSON.stringify(MaweHistory.snapshotEditorSelection())
      && limit === MaweCoreState.waveformEditor?.cueEditLimitMs();
    let warning;
    if (binding) {
      warning = english
        ? (trim || remove ? 'Auto-alignment will affect overlapping subtitles.'
                          : 'This will change existing subtitle pairs.')
        : (trim || remove ? '绑定时将自动同步时长，还会影响未选中的副字幕。' : '绑定将改变原有的配对关系。');
      warning += '\n' + detail + (english ? '\nContinue binding?' : '。\n继续绑定？');
    } else {
      warning = english ? 'Some overlapping subtitles may be outside your selection.\n' + detail + '\nContinue?'
                        : '对齐还会影响时间冲突的副字幕，可能包含未选中的条目。\n' + detail + '。\n继续对齐？';
    }
    if (!window.confirm(warning)) return false;
    if (!current()) return staleAlignment();
    return { current, detail };
  }

  function applyAlignment(track, targets, overlapsOnly = true) {
    targets.forEach(({ extension, start, end }) => MaweMultiSubtitleCore.setExtensionSegmentRange(extension, start, end));
    const result = MaweMultiSubtitleCore.reconcileExtensionTrack(
      track, targets.map(({ extension }) => extension), { overlapsOnly },
    );
    if (overlapsOnly) MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
    else MaweMultiSubtitleCore.markMultiSubtitleDirty();
    MaweMultiSubtitleCore.syncBindingOffsets();
    return result;
  }

  function alignExtensionToMainTimeRanges(
    indices,
    track = MaweMultiSubtitleCore.getActiveExtensionTrack(),
    { pushHistory = true, showHint = true, batch = false } = {},
  ) {
    const uniqueIndices = [...new Set((Array.isArray(indices) ? indices : [indices])
      .map((index) => Number(index)).filter(Number.isInteger))];
    const targets = [];
    let skippedUnbound = 0;
    let skippedInvalid = 0;
    uniqueIndices.forEach((index) => {
      const extension = track?.segments?.[index];
      const binding = MaweMultiSubtitleCore.bindingForExtensionIndex(index, track);
      const main = binding ? MaweMultiSubtitleCore.mainSegmentById(binding.main_segment_ids?.[0]) : null;
      if (!extension || !binding || !main) {
        skippedUnbound += 1;
        return;
      }
      const target = alignmentTarget(main, extension, track);
      if (target?.invalid) skippedInvalid += 1;
      else if (target) targets.push(target);
    });

    if (!targets.length) {
      if (showHint) {
        if (skippedInvalid && !skippedUnbound) MaweHint.flashHint('主字幕时间范围无效，无法对齐', 'warning');
        else if (batch || uniqueIndices.length > 1) {
          MaweHint.flashHint(skippedUnbound
            ? '选中的副字幕中没有可对齐的绑定关系'
            : '选中的副字幕已经与各自主字幕时间范围一致');
        } else if (skippedUnbound) {
          MaweHint.flashHint('请先绑定副字幕，才能对齐主字幕时间范围', 'invalid');
        } else {
          MaweHint.flashHint('副字幕已经与主字幕时间范围一致');
        }
      }
      return false;
    }

    const confirmed = pushHistory ? confirmAlignmentImpact(track, uniqueIndices, targets) : null;
    if (confirmed === false) return false;
    const mutate = (command) => {
      if (confirmed && !confirmed.current()) return staleAlignment();
      const resolved = applyAlignment(track, targets, pushHistory);
      const view = { cueList: true, preview: 'update' };
      const details = [];
      if (resolved.squeezedCount) details.push(`挤压 ${resolved.squeezedCount} 条副字幕`);
      if (resolved.removedCount) details.push(`删除 ${resolved.removedCount} 条副字幕`);
      if (showHint) {
        const prefix = batch || targets.length > 1
          ? `已批量对齐 ${targets.length} 条副字幕`
          : '已将副字幕对齐到主字幕时间范围';
        const suffix = details.length
          ? `，${details.join('，')}${resolved.unboundCount ? '并解除绑定' : ''}`
          : skippedUnbound ? `，跳过 ${skippedUnbound} 条未绑定副字幕` : '';
        let text = prefix + suffix;
        if (window.MAWE_I18N.language === 'en') {
          const message = ['Aligned: ' + targets.length];
          if (resolved.squeezedCount) message.push('Trimmed: ' + resolved.squeezedCount);
          if (resolved.removedCount) message.push('Deleted: ' + resolved.removedCount);
          if (resolved.unboundCount) message.push('Unlinked: ' + resolved.unboundCount);
          if (!details.length && skippedUnbound) message.push('Skipped unbound: ' + skippedUnbound);
          text = message.join(' · ');
        }
        command.commit(view, { text, type: details.length ? 'warning' : 'success', undo: Boolean(confirmed) });
      } else command.commit(view);
      return true;
    };
    return pushHistory
      ? MaweCommands.run(batch || targets.length > 1 ? '批量对齐副字幕' : '对齐副字幕时间范围', mutate, { captureView: true })
      : mutate({ commit: options => MaweViewUpdates.invalidate(options) });
  }



  function alignExtensionToMainTimeRange(
    index,
    track = MaweMultiSubtitleCore.getActiveExtensionTrack(),
    { pushHistory = true, showHint = true } = {},
  ) {
    return alignExtensionToMainTimeRanges([index], track, { pushHistory, showHint });
  }



  function alignSelectedExtensionSubtitleRanges() {
    if (!MaweMultiSubtitleCore.multiSubtitleVisible()) return false;
    const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
    const indices = alignmentIndices();
    if (!indices.length) {
      MaweHint.flashHint('请先选中至少一条副字幕', 'invalid');
      return false;
    }
    return alignExtensionToMainTimeRanges(indices, track, {
      batch: indices.length > 1,
    });
  }

  global.MaweBindingAlign = Object.freeze({
    groupMemberIdxs,
    selectCueByClick,
    overlappingMainIndexesForExtension,
    beginPendingExtensionBinding,
    bindSelectedSubtitlePair,
    unbindSelectedSubtitlePair,
    alignExtensionToMainTimeRanges,
    alignmentIndices,
    menuAlignmentAction,
    alignExtensionToMainTimeRange,
    alignSelectedExtensionSubtitleRanges
  });
})(typeof window !== 'undefined' ? window : globalThis);
}

export function groupMemberIdxs(...args) { return window.MaweBindingAlign.groupMemberIdxs(...args); }
export function selectCueByClick(...args) { return window.MaweBindingAlign.selectCueByClick(...args); }
export function overlappingMainIndexesForExtension(...args) { return window.MaweBindingAlign.overlappingMainIndexesForExtension(...args); }
export function beginPendingExtensionBinding(...args) { return window.MaweBindingAlign.beginPendingExtensionBinding(...args); }
export function bindSelectedSubtitlePair(...args) { return window.MaweBindingAlign.bindSelectedSubtitlePair(...args); }
export function unbindSelectedSubtitlePair(...args) { return window.MaweBindingAlign.unbindSelectedSubtitlePair(...args); }
export function alignExtensionToMainTimeRanges(...args) { return window.MaweBindingAlign.alignExtensionToMainTimeRanges(...args); }
export function alignExtensionToMainTimeRange(...args) { return window.MaweBindingAlign.alignExtensionToMainTimeRange(...args); }
export function alignSelectedExtensionSubtitleRanges(...args) { return window.MaweBindingAlign.alignSelectedExtensionSubtitleRanges(...args); }
