import { captureForgeSeam, showForgeSeam } from '../ui/editor-forge.js';
import { commitMergeAndCapture, showMergeSeparatorNotice } from './editor-merge-separator.js';
// 叠加轨（overlay track）领域模块：轨道查询、主轨 ↔ 叠加轨迁移与叠加轨
// 编辑动作。ESM 纯模块，不进 editor-scripts.txt 清单：模块求值只有函数与
// 状态定义、零副作用，共享状态（MaweBoot.DATA、MaweSelection 等）经 window
// 门面在调用时解析。classic 时代的两个 overlay 函数转发门面由对本模块的
// 静态 import 取代；e2e 的数据层直调经 window.MAWE.resolve('overlay-track')
// 访问，注册在 editor-wiring-overlay-transfer.js 的启动位置。

// === 轨道查询 ===

function getOverlayTrack() {
  MaweMultiSubtitleCore.getMultiSubtitleState();
  return MaweBoot.DATA.overlay_track;
}

function overlayTrackVisible() {
  const track = getOverlayTrack();
  return track?.enabled === true && Array.isArray(track.segments) && track.segments.length > 0;
}

// 多重字幕关闭时轨道数据仍保留在工程里，但副字幕不参与 ASS 预览与导出；
// 与 multiSubtitleVisible() 的开合语义保持一致。
function activeExtensionSegments() {
  if (MaweMultiSubtitleCore.getMultiSubtitleState().enabled !== true) return [];
  return MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || [];
}

// === 表情包分配/预览的目标轨状态 ===
// 原 overlay-actions 的顶层 let；跨模块读写经访问器对象保持原语义。
let stickerTargetTrack = 'main'; // 'main' | 'overlay'：分配目标所在轨
let previewTrack = 'main';

export const overlaySticker = Object.freeze({
  get stickerTargetTrack() { return stickerTargetTrack; },
  set stickerTargetTrack(value) { stickerTargetTrack = value; },
  get previewTrack() { return previewTrack; },
  set previewTrack(value) { previewTrack = value; },
});

function stickerSegmentsForTrack(track) {
  return track === 'overlay' ? (getOverlayTrack()?.segments || []) : MaweBoot.DATA.segments;
}

// === 主轨 ↔ 叠加轨 段落迁移 ===
// 两条轨道互不绑定；迁移保持目标轨按 start 升序（同 start 插到既有段之后），
// 返回段在目标轨中的新下标，失败返回 -1。数组操作委托给 editor-utils 纯函数。
function moveSegmentToOverlayTrack(index) {
  const segment = MaweBoot.DATA.segments[index];
  const overlay = getOverlayTrack();
  if (!segment || !overlay || !Array.isArray(overlay.segments)) return -1;
  const newIndex = window.AsrEditorUtils.moveSegmentBetweenTracks(MaweBoot.DATA.segments, overlay.segments, index);
  if (newIndex < 0) return -1;
  overlay.enabled = true;
  overlay._dirty = true;
  segment._dirty = true;
  MaweState.markProjectDirty();
  return newIndex;
}

function moveOverlaySegmentToMainTrack(index) {
  const overlay = getOverlayTrack();
  const segment = overlay?.segments?.[index];
  if (!segment || !Array.isArray(MaweBoot.DATA.segments)) return -1;
  const newIndex = window.AsrEditorUtils.moveSegmentBetweenTracks(overlay.segments, MaweBoot.DATA.segments, index);
  if (newIndex < 0) return -1;
  overlay._dirty = true;
  segment._dirty = true;
  MaweState.markProjectDirty();
  return newIndex;
}

function shiftMainGroupRefsAfterMove(movedIndexes) {
  const removeSet = new Set(movedIndexes);
  // 迁移对主轨组关系的影响与删除一致：先按切点拆组（清掉被迁移段的 head/ref），
  // 再把剩余 ref 的 headIdx 前移，最后断开仍指向被迁移下标的残余 ref。
  MaweSegmentOps.splitGroupsAtCutPoints(removeSet, 'sticker', 'sticker_ref');
  MaweSegmentOps.splitGroupsAtCutPoints(removeSet, 'color', 'color_ref');
  // 被迁移段若曾绑定副字幕，绑定一并解除（叠加轨不参与主副绑定）。
  const movedIds = [...removeSet].map((index) => MaweBoot.DATA.segments[index]?.id).filter(Boolean);
  let removedBindings = [];
  if (movedIds.length) {
    removedBindings = MaweMultiSubtitleCore.removeBindingsForSegmentIds(movedIds, []);
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
  }
  const shiftHeadIdx = (ref) => {
    let shift = 0;
    for (const index of movedIndexes) { if (index < ref.headIdx) shift += 1; else break; }
    if (shift) ref.headIdx -= shift;
  };
  MaweBoot.DATA.segments.forEach((segment) => {
    if (segment.sticker_ref) {
      // 兜底判定必须用迁移前的原始 headIdx：先平移再判定会把「平移后恰好
      // 撞上已迁移下标」的合法引用（如 head@5、迁移 [1,3] → 3）误清掉。
      if (removeSet.has(segment.sticker_ref.headIdx)) segment.sticker_ref = null;
      else shiftHeadIdx(segment.sticker_ref);
    }
    if (segment.color_ref) {
      if (removeSet.has(segment.color_ref.headIdx)) segment.color_ref = null;
      else shiftHeadIdx(segment.color_ref);
    }
  });
  return removedBindings;
}

// 回轨方向：主轨在 insertAt 处插入一段后，其后所有 *_ref.headIdx 需 +1，
// 否则组引用会指到错误的段（保存校验报 "must point to a color head"）。
function shiftMainGroupRefsAfterInsert(insertAt) {
  MaweBoot.DATA.segments.forEach((segment) => {
    if (segment.sticker_ref && segment.sticker_ref.headIdx >= insertAt) segment.sticker_ref.headIdx += 1;
    if (segment.color_ref && segment.color_ref.headIdx >= insertAt) segment.color_ref.headIdx += 1;
  });
}

function resetOverlayGroupRefs(index) {
  // 叠加轨的 ref 只引用叠加轨自身段；一条段离开后断开指向它的 ref 并前移 headIdx。
  const overlay = getOverlayTrack();
  (overlay?.segments || []).forEach((segment) => {
    if (segment.sticker_ref?.headIdx === index) segment.sticker_ref = null;
    if (segment.color_ref?.headIdx === index) segment.color_ref = null;
    if (segment.sticker_ref && segment.sticker_ref.headIdx > index) segment.sticker_ref.headIdx -= 1;
    if (segment.color_ref && segment.color_ref.headIdx > index) segment.color_ref.headIdx -= 1;
  });
}

function detachCuePanelFromTrackEdits() {
  MaweCuePanel.commitCuePanelEdit();
  MaweCuePanelState.currentCuePanelIdx = -1;
  MaweCuePanelState.currentCuePanelKind = 'main';
  MaweCuePanelState.currentCuePanelTrackId = null;
  MaweCuePanelState.resetCuePanelEditState();
}

// === 迁移字幕的颜色继承 ===
// 主轨 ↔ 叠加轨互转时颜色标记跟着走：head 保留原色值，ref 物化为自持
// head（start/end 取段自身范围，与 syncTimelineGroupRanges 对无组员 head 的
// 语义一致）。叠加轨的 color_ref 只引用叠加轨自身段，因此迁移后的颜色
// 一律以「单段 head」形式存在，不产生跨轨引用。
function captureCueColorSnapshot(segment) {
  if (!segment) return null;
  if (segment.color?.name) return { name: segment.color.name, value: segment.color.value ?? null };
  if (segment.color_ref?.name) return { name: segment.color_ref.name, value: null };
  return null;
}

function applyCueColorSnapshot(segment, snapshot) {
  if (!segment || !snapshot?.name) return false;
  segment.color_ref = null;
  segment.color = {
    name: snapshot.name,
    value: snapshot.value || MaweColors.colorValue(snapshot.name),
    start: segment.start,
    end: segment.end,
  };
  return true;
}

// 表情包继承：与颜色同理。ref 迁移时需要 head 的完整素材数据（文件名、
// 尺寸等），因此快照按所在轨数组解析并深拷贝；应用时物化为自持 head，
// 时间范围改写为段自身范围，避免跨轨引用。
function captureCueStickerSnapshot(segments, index) {
  const segment = segments?.[index];
  if (!segment) return null;
  if (segment.sticker) return JSON.parse(JSON.stringify(segment.sticker));
  const head = segments[segment.sticker_ref?.headIdx];
  return head?.sticker ? JSON.parse(JSON.stringify(head.sticker)) : null;
}

function applyCueStickerSnapshot(segment, snapshot) {
  if (!segment || !snapshot) return false;
  segment.sticker_ref = null;
  segment.sticker = { ...snapshot, start: segment.start, end: segment.end };
  return true;
}

// 拖动换轨入口专用的面板分离：不走 commitCuePanelEdit——它会把段钳回
// 主轨非重叠区间（previousEnd/nextStart 夹逼），与 Shift+拖动「故意重叠」
// 的换轨意图冲突；文字编辑已在 input 事件实时写入段，这里只清空面板。
function detachCuePanelDuringDrag() {
  MaweCuePanelState.currentCuePanelIdx = -1;
  MaweCuePanelState.currentCuePanelKind = 'main';
  MaweCuePanelState.currentCuePanelTrackId = null;
  MaweCuePanelState.resetCuePanelEditState();
  MaweCuePanel.renderCurrentCuePanel();
}

// 菜单入口：把选中的主轨字幕转为叠加字幕。返回成功迁移的数量。
function convertMainCuesToOverlay(idxs, { label = '转为叠加字幕', pushHistory = true, silent = false } = {}) {
  const targets = [...new Set(Array.isArray(idxs) ? idxs : [])]
    .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < MaweBoot.DATA.segments.length)
    .sort((a, b) => a - b);
  if (!targets.length) return 0;
  detachCuePanelFromTrackEdits();
  const mutate = (command) => {
    // 迁移前快照颜色与表情包：splitGroupsAtCutPoints 会把切点的
    // color/color_ref/sticker/sticker_ref 清空，迁移后按快照物化回段上。
    const colorSnapshots = new Map(targets.map((index) => [index, {
      segment: MaweBoot.DATA.segments[index],
      color: captureCueColorSnapshot(MaweBoot.DATA.segments[index]),
      sticker: captureCueStickerSnapshot(MaweBoot.DATA.segments, index),
    }]));
    shiftMainGroupRefsAfterMove(targets);
    let converted = 0;
    // 倒序迁移：主轨下标在移除后仍然稳定。
    for (let position = targets.length - 1; position >= 0; position -= 1) {
      const targetIndex = targets[position];
      const newIndex = moveSegmentToOverlayTrack(targetIndex);
      if (newIndex < 0) continue;
      const { segment, color, sticker } = colorSnapshots.get(targetIndex);
      applyCueColorSnapshot(segment, color);
      applyCueStickerSnapshot(segment, sticker);
      converted += 1;
    }
    if (!converted) return 0;
    MaweSelection.clearSelection({ silent: true });
    MawePlaybackLoop.lastActive = -1;
    if (!silent) {
      command.commit({ cueList: true, waveform: 'full' });
      MaweViewUpdates.invalidate({ save: true });
      MaweHint.flashHint(`已转为叠加字幕 ${converted} 条`, 'success');
    }
    return converted;
  };
  return pushHistory ? MaweCommands.run(label, mutate) : mutate({ commit: options => MaweViewUpdates.invalidate(options) });
}

// 拖动逃逸入口：单条迁移，不推送历史（拖动开始时已推）、不渲染（拖动中由
// 波形自刷新，列表在 onCommitEdit 的 renderAll 里更新）。返回新叠加轨下标。
// 迁移后主轨下标整体前移：同步主轨选中集与 Shift 锚点，避免选中状态落到
// 后面的字幕上；被迁移字幕保持选中（转入叠加轨选中集与字幕面板）。
function convertMainCueToOverlayForDrag(index, onBindingsRemoved = null) {
  if (!Number.isInteger(index) || index < 0 || index >= MaweBoot.DATA.segments.length) return -1;
  const panelWasHere = MaweCuePanelState.currentCuePanelKind === 'main' && MaweCuePanelState.currentCuePanelIdx === index;
  detachCuePanelDuringDrag();
  const segment = MaweBoot.DATA.segments[index];
  const colorSnapshot = captureCueColorSnapshot(segment);
  const stickerSnapshot = captureCueStickerSnapshot(MaweBoot.DATA.segments, index);
  const removedBindings = shiftMainGroupRefsAfterMove([index]);
  const newIndex = moveSegmentToOverlayTrack(index);
  if (newIndex < 0) return -1;
  onBindingsRemoved?.(removedBindings);
  applyCueColorSnapshot(segment, colorSnapshot);
  applyCueStickerSnapshot(segment, stickerSnapshot);
  const { wasSelected, nextAnchor } = MaweState.selection.removeAndShift('main', index);
  MaweSelection.lastClickedIdx = nextAnchor;
  window.MaweCuePanelWiring.updateSelectionCountText();
  if (panelWasHere) MaweCuePanel.setCuePanelTarget('overlay', newIndex);
  if (wasSelected) {
    MaweState.selection.add('overlay', newIndex);
    MaweState.selection.overlayAnchor = newIndex;
  }
  return newIndex;
}

// 拖动往返入口：把叠加轨字幕移回主轨（不推历史、不渲染——拖动的
// 单次撤销在 onBeginEdit 已建立，列表在 onCommitEdit 的 renderAll 更新）。
// 返回段在主轨中的新下标。选择同步逻辑与主转叠加的拖动入口对称。
function convertOverlayCueToMainForDrag(index) {
  const overlay = getOverlayTrack();
  if (!overlay?.segments?.[index]) return -1;
  const panelWasHere = MaweCuePanelState.currentCuePanelKind === 'overlay' && MaweCuePanelState.currentCuePanelIdx === index;
  // 与主转叠加的拖动入口同理：面板提交会把段钳回轨道非重叠区间，
  // 冲突换轨意图；只清空面板目标，不提交任何时间。
  detachCuePanelDuringDrag();
  const segment = overlay.segments[index];
  const colorSnapshot = captureCueColorSnapshot(segment);
  const stickerSnapshot = captureCueStickerSnapshot(overlay.segments, index);
  // 剩下的叠加轨组员按主轨同款「组拆分」语义提升新 head，然后迁移段
  // 物化自持颜色/表情回到主轨（split 依赖迁移前下标，必须在 splice 前调用）。
  MaweSegmentOps.splitGroupsAtCutPoints(new Set([index]), 'color', 'color_ref', overlay.segments);
  MaweSegmentOps.splitGroupsAtCutPoints(new Set([index]), 'sticker', 'sticker_ref', overlay.segments);
  resetOverlayGroupRefs(index);
  const newIndex = moveOverlaySegmentToMainTrack(index);
  if (newIndex < 0) return -1;
  applyCueColorSnapshot(segment, colorSnapshot);
  applyCueStickerSnapshot(segment, stickerSnapshot);
  shiftMainGroupRefsAfterInsert(newIndex);
  const { wasSelected, nextAnchor } = MaweState.selection.removeAndShift('overlay', index);
  MaweState.selection.overlayAnchor = nextAnchor;
  window.MaweCuePanelWiring.updateSelectionCountText();
  if (panelWasHere) MaweCuePanel.setCuePanelTarget('main', newIndex);
  if (wasSelected && !MaweSelection.isHiddenDisabled(newIndex)) {
    MaweSelection.addMainIndexToSelection(newIndex);
    MaweSelection.lastClickedIdx = newIndex;
  }
  return newIndex;
}

function convertOverlayCueToMain(index) {
  const overlay = getOverlayTrack();
  if (!overlay?.segments?.[index]) return false;
  detachCuePanelFromTrackEdits();
  return MaweCommands.run('叠加字幕转为主字幕', (command) => {
    const segment = overlay.segments[index];
    const colorSnapshot = captureCueColorSnapshot(segment);
    const stickerSnapshot = captureCueStickerSnapshot(overlay.segments, index);
    // 与拖动入口一致：剩余组员先提升新 head，迁移段物化自持颜色/表情。
    MaweSegmentOps.splitGroupsAtCutPoints(new Set([index]), 'color', 'color_ref', overlay.segments);
    MaweSegmentOps.splitGroupsAtCutPoints(new Set([index]), 'sticker', 'sticker_ref', overlay.segments);
    resetOverlayGroupRefs(index);
    const newIndex = moveOverlaySegmentToMainTrack(index);
    if (newIndex < 0) return false;
    applyCueColorSnapshot(segment, colorSnapshot);
    applyCueStickerSnapshot(segment, stickerSnapshot);
    shiftMainGroupRefsAfterInsert(newIndex);
    MaweState.selection.removeAndShift('overlay', index);
    command.commit({ cueList: true, waveform: 'full' });

    MaweHint.flashHint('已转为主字幕', 'success');
    return true;
  });
}

// 混合选区由主/副字幕命令统一记录历史。这里仅准备索引，在同一事务中修改叠加轨。
export function prepareOverlayDeletion(indices) {
  const overlay = getOverlayTrack();
  const segments = overlay?.segments;
  const removed = new Set((Array.isArray(indices) ? indices : [])
    .filter(index => Number.isInteger(index) && segments?.[index]));
  if (!removed.size) return null;
  return {
    count: removed.size,
    apply() {
      // 同叠加转主轨：先为保留下来的组员提升新组首。只传受影响的组，
      // 避免重新计算无关组的时间；稀疏数组保留原下标，供拆组逻辑解析引用。
      for (const field of ['sticker', 'color']) {
        const ref = field + '_ref';
        const heads = new Set([...removed].map(i => segments[i][ref]?.headIdx ?? i));
        const groups = [];
        segments.forEach((cue, i) => {
          if (heads.has(cue[ref]?.headIdx ?? i)) groups[i] = cue;
        });
        MaweSegmentOps.splitGroupsAtCutPoints(removed, field, ref, groups);
      }
      // 一次压缩数组并映射存活引用，避免每删除一条都重新扫描整轨。
      const shifted = new Map();
      segments.forEach((cue, i) => {
        if (removed.has(i)) return;
        segments[shifted.size] = cue;
        shifted.set(i, shifted.size);
      });
      segments.length = shifted.size;
      for (const cue of segments) {
        for (const field of ['sticker_ref', 'color_ref']) {
          const ref = cue[field];
          if (!ref) continue;
          if (shifted.has(ref.headIdx)) ref.headIdx = shifted.get(ref.headIdx);
          else cue[field] = null;
        }
      }
      MaweState.selection.clear('overlay');
      MaweState.selection.overlayAnchor = -1;
      overlay._dirty = true;
    },
  };
}

function deleteOverlayCues(indices) {
  const removal = prepareOverlayDeletion(indices);
  if (!removal) return;
  MaweCuePanel.commitCuePanelEdit();
  return MaweCommands.run(`删除 ${removal.count} 条叠加字幕`, (command) => {
    // 右键删除选区外的一条时，保留其余选区的身份和编辑焦点，而不是沿用旧下标。
    const selection = MaweHistory.snapshotEditorSelection();
    removal.apply();
    MaweHistory.restoreEditorSelection(selection);
    MaweSelection.retargetAfterDeselect('overlay');
    command.commit({ cueList: true, waveform: 'full' }, {
      text: `已删除 ${removal.count} 条叠加字幕`, undo: removal.count > 1,
    });
  }, { captureView: true });
}

// === 叠加轨的颜色标记 ===
// 叠加段的颜色组只引用叠加轨自身段；这里按「单段自持 head」分配，
// 不产生跨轨引用，也不走主轨的组拆分逻辑。
// 混合选区由一条命令提交；仅调整叠加轨数据，保留主轨的颜色组规则。
function updateOverlayColors(idxs, colorName) {
  const overlay = getOverlayTrack();
  const def = MaweColors.COLOR_BY_NAME[colorName];
  if (!overlay || (colorName && !def)) return;
  for (const index of idxs) {
    const segment = overlay.segments[index];
    if (!segment) continue;
    segment.color = def ? { name: colorName, value: def.value, start: segment.start, end: segment.end } : null;
    segment.color_ref = null;
    segment._dirty = true;
    overlay._dirty = true;
  }
}

function assignOverlayColor(idxs, colorName) {
  return MaweStickerPicker.assignColor([], colorName, idxs);
}

// === 主轨颜色组（右键「移出颜色组」的数据面） ===
// 数据结构与表情包同构：head 持完整 color，后续条持 color_ref（仅 name + headIdx）
function colorGroupHeadIndex(idx) {
  const segment = MaweBoot.DATA.segments[idx];
  if (!segment) return -1;

  const refHeadIdx = Number(segment.color_ref?.headIdx);
  if (segment.color_ref
      && Number.isInteger(refHeadIdx)
      && refHeadIdx >= 0
      && refHeadIdx < MaweBoot.DATA.segments.length
      && refHeadIdx !== idx
      && MaweBoot.DATA.segments[refHeadIdx]?.color) {
    return refHeadIdx;
  }

  if (!segment.color) return -1;
  return MaweBoot.DATA.segments.some((candidate, candidateIdx) => (
    candidateIdx !== idx
    && candidate?.color_ref
    && Number(candidate.color_ref.headIdx) === idx
  )) ? idx : -1;
}

function detachColorFromGroup(idx) {
  const segment = MaweBoot.DATA.segments[idx];
  const headIdx = colorGroupHeadIndex(idx);
  const groupColor = headIdx >= 0 ? MaweBoot.DATA.segments[headIdx]?.color : null;
  if (!segment || !groupColor) return false;

  // 先复制颜色；拆分组时原 head 的时间范围可能会被收缩。
  // 颜色组的 head 必为对象形态（captureCueColorSnapshot 同一假设）。
  const detachedColor = {
    .../** @type {ProjectColorMark} */ (groupColor),
    start: segment.start,
    end: segment.end,
  };
    return MaweCommands.run('移出颜色组', () => {
    MaweSegmentOps.splitGroupsAtCutPoints(new Set([idx]), 'color', 'color_ref');
    segment.color = detachedColor;
    segment.color_ref = null;
    MaweColorFilter.refreshColorAssignmentUi();
    MaweHint.flashHint('已移出颜色组', 'success');
    return true;
  });
}

function clearOverlayColorOnTargets(idxs) {
  return MaweStickerPicker.clearColorOnTargets([], idxs);
}

function clearOverlaySticker(index) {
  const overlay = getOverlayTrack();
  const segment = overlay?.segments?.[index];
  if (!segment || (!segment.sticker && !segment.sticker_ref)) return;
  return MaweCommands.run('清除叠加字幕表情包', (command) => {
    MaweSegmentOps.splitGroupsAtCutPoints(new Set([index]), 'sticker', 'sticker_ref', overlay.segments);
    segment._dirty = true;
    overlay._dirty = true;
    return command.commit({ cueList: true, waveform: 'full', preview: 'update' }, {
      text: '已清除叠加字幕表情包', undo: true,
    });
  }, { captureView: true });
}

// === 叠加轨合并 ===

// C 键批量合并：复用 Ctrl/Cmd+Shift+A / D 的 mergeOverlaySegments，共享
// 「下标连续」校验与颜色/表情包组继承语义。旧实现只延长首段自带的标记、
// 且仅按时间连续校验：混合组会丢标记，跳过中间段的合并会留下被新段覆盖
// 的旧段，保存后违反相邻段 end <= next.start 的契约导致工程无法再打开。
function mergeOverlayCues(idxs) {
  detachCuePanelFromTrackEdits();
  if (!mergeOverlaySegments(idxs)) return;
  MaweViewUpdates.invalidate({ save: true });
}

// 只合并叠加轨连续字幕。叠加轨的分组（颜色/表情包）引用叠加轨自身段，
// 与主轨一致：颜色同组沿用引用、跨组同色独立保色；表情包仅同组继承。
function mergeOverlaySegments(idxs, sourceIndex = null) {
  const track = getOverlayTrack();
  if (!track || !idxs?.length) return false;
  const sorted = [...new Set(idxs)].sort((a, b) => a - b);
  if (sorted.length < 2) {
    MaweHint.flashHint('请选择至少两个叠加字幕块！', 'invalid');
    return false;
  }
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] !== sorted[i - 1] + 1) {
      MaweHint.flashHint('选中的叠加字幕必须连续', 'invalid');
      return false;
    }
  }
  const segments = sorted.map((index) => track.segments[index]).filter(Boolean);
  if (segments.length !== sorted.length) return false;
  const forgeSeam = captureForgeSeam('overlay', sorted, track.segments, sourceIndex);
  const sourceEl = MaweCoreState.container.querySelector(`.overlay-track-cue[data-overlay-idx="${sorted[0]}"]`);
  const cueListAnchor = MaweCueListAnchor.captureVisibleCueListVisualAnchor(sourceEl);
  const stickerGroup = window.AsrEditorUtils.resolveMergedGroupInheritance(
    track.segments, sorted, 'sticker', 'sticker_ref',
  );
  // 颜色按有效颜色名继承（同组沿用组引用、跨组同色物化自持 head），与主/副轨一致。
  const colorGroup = window.AsrEditorUtils.resolveMergedColorInheritance(track.segments, sorted);
  // 组未被整组继承时按切点拆组（合并前下标），避免 head 被并走后留下悬空引用；
  // 拆组是对 track.segments 的变更，必须放在 MaweCommands.run 内保证可撤销。
  const mergeSet = new Set(sorted);
  const separator = MaweMultiSubtitleCore.mergeJoinSeparatorForMode(
    MaweMultiSubtitleCore.getMainSubtitleSplitMode({ text: segments.map((s) => s.text || '').join('\n') }),
  );
  const assRule = MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule;
  const overlayJoin = window.AsrEditorUtils.joinSegmentTextsMassFold(segments, separator, assRule, {
      deduplicate: MaweSettings.EDITOR_SETTINGS.mergeIdenticalCaptions !== false,
    });
  const correction = overlayJoin.deduplicated ? null
      : window.AsrEditorUtils.planInsertedMergeSeparator(segments, separator, assRule, overlayJoin);
  const merged = {
    id: window.AsrEditorUtils.uniqueStableSegmentId(
      track.segments,
      `${segments[0].id || track.id}-merged`,
      'overlay',
    ),
    start: segments[0].start,
    end: segments[segments.length - 1].end,
    text: overlayJoin.text,
    items: overlayJoin.items,
    sticker: stickerGroup.head,
    sticker_ref: stickerGroup.ref,
    color: colorGroup.head,
    color_ref: colorGroup.ref,
    disabled: !!segments[0].disabled,
    _dirty: true,
  };
  // 逐句缩放/定位与主字幕合并同规则：取最左句的完整覆盖（独立副本）。
  if (segments[0].assOverride) {
    merged.assOverride = window.AsrEditorUtils.normalizeAssOverride(segments[0].assOverride);
  }
  if (segments[0].assStyle) merged.assStyle = JSON.parse(JSON.stringify(segments[0].assStyle));
  if (Array.isArray(merged.items) && merged.items.length === 0) merged.items = null;
  MaweSelection.clearSelection();
  const record = MaweCommands.run('合并叠加字幕', (command) => {
    const originalLength = track.segments.length;
    if (stickerGroup.headIdx === null) {
      MaweSegmentOps.splitGroupsAtCutPoints(mergeSet, 'sticker', 'sticker_ref', track.segments);
    }
    if (!colorGroup.groupInherited) {
      MaweSegmentOps.splitGroupsAtCutPoints(mergeSet, 'color', 'color_ref', track.segments);
    }
    track.segments.splice(sorted[0], sorted.length, merged);
    // 叠加轨组引用是数组下标，不随 splice 自动更新：合并后统一平移/改指。
    window.AsrEditorUtils.remapGroupRefsAfterMergeSplice(track.segments, sorted, undefined, originalLength);
    track._dirty = true;
    const published = commitMergeAndCapture(command, { cueList: true });
    MaweState.selection.clear('overlay');
    MaweState.selection.add('overlay', sorted[0]);
    MaweState.selection.overlayAnchor = sorted[0];
    MaweCuePanel.setCuePanelTarget('overlay', sorted[0]);
    MaweViewUpdates.invalidate({ preview: 'update' });
    const el = MaweCoreState.container.querySelector(`.overlay-track-cue[data-overlay-idx="${sorted[0]}"]`);
    if (cueListAnchor) MaweCueListAnchor.restoreCueListVisualAnchor(el, cueListAnchor);
    MaweHint.flashHint(`已合并 ${sorted.length} 条叠加字幕`, 'success');
    return published;
  });
  showForgeSeam(forgeSeam);
  MaweCoreState.waveformEditor?.openMergedCueQuickEdit?.('overlay', sorted[0], merged, overlayJoin.firstJoinOffset, forgeSeam);
  showMergeSeparatorNotice(record, correction, 'overlay', merged);
  return true;
}

// === 从波形空白处新增叠加字幕 ===

// 叠加轨创建入口：与主轨不同，允许与主字幕时间重叠（这正是叠加轨的用途）；
// 只要求不与叠加轨自身已有段重叠，范围夹进相邻叠加段之间。
function addOverlayRangeFromWaveform(requestedStart, requestedEnd, clickX, clickY, textTiming = null) {
  const overlay = getOverlayTrack();
  if (!overlay || !Array.isArray(overlay.segments)) {
    MaweHint.flashHint('当前没有可用的叠加字幕轨', 'invalid');
    return;
  }
  const duration = MaweCoreState.waveformEditor?.durationMs || (Number.isFinite(MaweCoreState.player.duration) ? MaweCoreState.player.duration * 1000 : 0);
  if (!duration) { MaweHint.flashHint('媒体时长尚未加载', 'invalid'); return; }
  requestedStart = MaweTimeline.timelineFrameAlignedMilliseconds(requestedStart);
  requestedEnd = MaweTimeline.timelineFrameAlignedMilliseconds(requestedEnd);
  const start = Math.min(requestedStart, requestedEnd);
  const end = Math.max(requestedStart, requestedEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return;
  if (overlay.segments.some((segment) => start < Number(segment?.end) && end > Number(segment?.start))) {
    MaweHint.flashHint('拖动范围包含已有叠加字幕，无法新增叠加字幕', 'warning');
    return;
  }
  const insertAt = overlay.segments.findIndex((segment) => Number(segment.start) > start);
  const index = insertAt < 0 ? overlay.segments.length : insertAt;
  const previousEnd = index > 0 ? Number(overlay.segments[index - 1].end) : 0;
  const nextStart = index < overlay.segments.length ? Number(overlay.segments[index].start) : duration;
  const safeStart = Math.max(previousEnd, Math.min(duration, Math.round(start / 10) * 10));
  const safeEnd = Math.min(nextStart, Math.max(safeStart, Math.round(end / 10) * 10));
  if (safeEnd - safeStart < 100) {
    MaweHint.flashHint('该空白区域不足 100ms，无法新增叠加字幕', 'warning');
    return;
  }
  MaweCuePanel.commitCuePanelEdit();
  return MaweCommands.run('新增叠加字幕', (command) => {
    overlay.segments.splice(index, 0, {
      id: window.AsrEditorUtils.uniqueStableSegmentId(overlay.segments, `overlay-${index + 1}`, 'overlay'),
      start: safeStart,
      end: safeEnd,
      text: textTiming?.text ?? '',
      items: [],
      _dirty: true,
    });
    // 叠加轨组引用是数组下标：插入点及其后的 head 右移一位。
    window.AsrEditorUtils.shiftGroupReferenceIndices(overlay.segments, index, 1);
    overlay._dirty = true;
    MaweSelection.clearSelection({ silent: true });
    const committed = command.commit({ cueList: true, preserveCueListScroll: Boolean(textTiming) });
    if (textTiming) return committed;
    window.MaweCuePanelWiring.selectOverlayCueRow(index);
    // 与主/副字幕一致：新建后在字幕块上方弹出快速编辑气泡直接输入；
    // 气泡打不开时回退聚焦下方字幕面板文本框。
    if (MaweCoreState.waveformEditor?.openCueQuickEditAtIndex) {
      MaweCoreState.waveformEditor.openCueQuickEditAtIndex(
        'overlay', index, () => MaweCuePanel.focusCuePanelText(index, 'overlay'));
    } else {
      MaweCuePanel.focusCuePanelText(index, 'overlay');
    }
    MaweCoreState.waveformEditor?.revealTime(safeStart, true);

    MaweHint.flashHint(`已新增第 ${index + 1} 条叠加字幕`, 'success');
  }, { textTiming });
}

// 右键菜单 / 后续菜单入口：在指针时间点创建一条默认时长的叠加字幕，
// 范围夹进叠加轨相邻段之间（主轨是否占用不参与判断）。
function addOverlayAtWaveformTime(timeMs, clickX, clickY) {
  const overlay = getOverlayTrack();
  if (!overlay || !Array.isArray(overlay.segments)) {
    MaweHint.flashHint('当前没有可用的叠加字幕轨', 'invalid');
    return;
  }
  const duration = MaweCoreState.waveformEditor?.durationMs || (Number.isFinite(MaweCoreState.player.duration) ? MaweCoreState.player.duration * 1000 : 0);
  if (!duration) { MaweHint.flashHint('媒体时长尚未加载', 'invalid'); return; }
  timeMs = MaweTimeline.timelineFrameAlignedMilliseconds(timeMs);
  if (MaweContextMenus.findWaveformCueAtTime(timeMs, overlay.segments) >= 0) {
    MaweHint.flashHint('当前位置已有叠加字幕', 'invalid');
    return;
  }
  const insertAt = overlay.segments.findIndex((segment) => Number(segment.start) > timeMs);
  const index = insertAt < 0 ? overlay.segments.length : insertAt;
  const previousEnd = index > 0 ? Number(overlay.segments[index - 1].end) : 0;
  const nextStart = index < overlay.segments.length ? Number(overlay.segments[index].start) : duration;
  const gap = nextStart - previousEnd;
  if (gap < 100) {
    MaweHint.flashHint('这里没有足够的空白区域', 'warning');
    return;
  }
  const start = Math.max(previousEnd, Math.min(Math.round(timeMs / 10) * 10, nextStart - 100));
  const end = Math.min(nextStart, start + 1000);
  const adjustedStart = end - start >= 100 ? start : Math.max(previousEnd, nextStart - 1000);
  if (end - adjustedStart < 100) {
    MaweHint.flashHint('这里没有足够的空白区域', 'warning');
    return;
  }
  addOverlayRangeFromWaveform(adjustedStart, end, clickX, clickY);
}

// 公共 API：消费方静态 import 本对象以外的具名导出；这里集中 re-export
// 便于 editor-wiring-overlay-transfer.js 向 window.MAWE 注册整体命名空间
// （e2e 数据层直调入口）。
export {
  getOverlayTrack,
  overlayTrackVisible,
  activeExtensionSegments,
  stickerSegmentsForTrack,
  moveSegmentToOverlayTrack,
  moveOverlaySegmentToMainTrack,
  shiftMainGroupRefsAfterMove,
  shiftMainGroupRefsAfterInsert,
  resetOverlayGroupRefs,
  detachCuePanelFromTrackEdits,
  convertMainCuesToOverlay,
  convertMainCueToOverlayForDrag,
  convertOverlayCueToMainForDrag,
  convertOverlayCueToMain,
  deleteOverlayCues,
  assignOverlayColor,
  updateOverlayColors,
  colorGroupHeadIndex,
  detachColorFromGroup,
  clearOverlayColorOnTargets,
  clearOverlaySticker,
  mergeOverlayCues,
  mergeOverlaySegments,
  addOverlayRangeFromWaveform,
  addOverlayAtWaveformTime,
};
