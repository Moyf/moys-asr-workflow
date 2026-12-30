import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { MaweColors } from '../styles/editor-colors.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweDisplaySettings } from '../ui/editor-display-settings.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { splitGroupsAtCutPoints } from './editor-segment-ops.js';
import { refreshColorAssignmentUi, refreshStickerAssignmentUi } from './editor-color-filter.js';
import { pruneHiddenSelections, stickerUrl } from './editor-selection.js';
import { getOverlayTrack, updateOverlayColors, stickerSegmentsForTrack, overlaySticker } from './overlay-track.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// 表情包选择器：网格渲染、分配/清除与时长拓展。
  // === 表情包 ===
let stickerTargetMode = null;

    // 'single' | 'multi'
let stickerTargetIdxs = [];

       // 要分配的 segment indexes

let stickerOpener = null;

function showStickerModal(modal, focusId) {
  stickerOpener = document.activeElement;
  modal.classList.add('show');
  document.getElementById(focusId)?.focus?.({ preventScroll: true });
}

export function closeStickerModal(modal) {
  modal.classList.remove('show');
  if (stickerOpener?.isConnected) stickerOpener.focus({ preventScroll: true });
  stickerOpener = null;
}

export function openStickerPicker(idxs, isMulti, { overlay = false } = {}) {
  if (!MaweBoot.STICKERS.length) {
    MaweHint.flashHint(MAWE_I18N.t('ui.no.stickers.are.available.use.the.button.to.configure'), 'invalid');
    return;
  }
  stickerTargetMode = isMulti ? 'multi' : 'single';
  stickerTargetIdxs = idxs;
  overlaySticker.stickerTargetTrack = overlay ? 'overlay' : 'main';
  document.getElementById('sticker-modal-title').textContent =
    isMulti ? `分配表情包到 ${idxs.length} 条字幕（跨时间）` : `分配表情包到${overlay ? '叠加字幕' : '第'} ${idxs[0] + 1}${overlay ? '' : ' 条'}`;
  renderStickerGrid('');
  /** @type {HTMLInputElement} */ (document.getElementById('sticker-filter')).value = '';
  showStickerModal(MaweDom.stickerModal, 'sticker-filter');
}



export function renderStickerGrid(filter) {
  const grid = document.getElementById('sticker-grid');
  grid.innerHTML = '';
  const f = filter.trim().toLowerCase();
  MaweBoot.STICKERS.forEach((s, i) => {
    const it = document.createElement('div');
    it.className = 'sticker-item';
    if (f && !s.name.toLowerCase().includes(f) && !s.filename.toLowerCase().includes(f)) {
      it.classList.add('hidden');
    }
    const img = document.createElement('img');
    img.src = stickerUrl(s); img.alt = s.name;
    const nameEl = document.createElement('div');
    nameEl.className = 'sname'; nameEl.textContent = s.name;
    it.appendChild(img); it.appendChild(nameEl);
    it.addEventListener('click', () => assignSticker(s));
    grid.appendChild(it);
  });
}



export function assignSticker(sticker) {
  const segments = overlaySticker.stickerTargetTrack === 'overlay'
    ? (getOverlayTrack()?.segments || null) : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
  if (!segments) return;
  const hadStickers = MaweBoot.DATA.subtitle_groups.sticker.length > 0;
  return MaweCommands.run('分配表情包', () => {
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, segments, stickerTargetIdxs, 'sticker', sticker, null, { replaceHead: true });
    closeStickerModal(MaweDom.stickerModal);
    // 叠加轨目标：同步脏标记与保存调度，否则分配只改内存、不落盘。
    if (overlaySticker.stickerTargetTrack === 'overlay') {
      const overlay = getOverlayTrack();
      if (overlay) {
        overlay._dirty = true;
        stickerTargetIdxs.forEach((idx) => {
          const segment = overlay.segments?.[idx];
          if (segment) segment._dirty = true;
        });
        // 叠加轨表情包分配不走命令；这里直接收口脏态事件。
        MaweState.markProjectDirty();
      }
    }
    if (!hadStickers && !MaweSettings.EDITOR_SETTINGS.cueListShowSticker && !MaweSettings.EDITOR_SETTINGS.cueEditorShowSticker
        && editorDialogs.confirm(MAWE_I18N.t('ui.oi.you.added.a.sticker.would.you.like.to'))) {
      MaweSettings.updateEditorSettings({ cueListShowSticker: true, cueEditorShowSticker: true });
      MaweDisplaySettings.applyCueListDisplaySettings();
      MaweDisplaySettings.applyCueEditorDisplaySettings();
    }
    refreshStickerAssignmentUi();
    MaweHint.flashHint(`已分配表情包「${sticker.name}」`, 'success');
  });
}



function removeStickers(idxs, overlay) {
  const track = overlay ? getOverlayTrack() : AsrEditorUtils.getMainTrack(MaweBoot.DATA);
  const targets = new Set(idxs.filter(index => track?.segments?.[index]?.sticker_group_id));
  if (!targets.size) return;
  return MaweCommands.run('移除表情包', command => {
    splitGroupsAtCutPoints(targets, 'sticker', 'sticker_ref', track.segments);
    for (const index of targets) track.segments[index]._dirty = true;
    if (overlay) track._dirty = true;
    refreshStickerAssignmentUi();
    command.commit({}, { text: '已移除表情包', undo: true });
  });
}

export function clearStickerOnTargets() {
  closeStickerModal(MaweDom.stickerModal);
  return removeStickers(stickerTargetIdxs, overlaySticker.stickerTargetTrack === 'overlay');
}

  // 表情包预览 modal
let previewIdx = -1;


export function openStickerPreview(idx, { overlay = false } = {}) {
  const segments = stickerSegmentsForTrack(overlay ? 'overlay' : 'main');
  const sticker = AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, segments[idx], 'sticker');
  if (!sticker) return;
  previewIdx = idx;
  overlaySticker.previewTrack = overlay ? 'overlay' : 'main';
  /** @type {HTMLImageElement} */ (document.getElementById('sticker-preview-img')).src = stickerUrl(sticker);
  document.getElementById('sticker-preview-name').textContent = sticker.name;
  showStickerModal(MaweDom.stickerPreviewModal, 'sticker-preview-close');
}



export function removeStickerCascade(idx, { overlay = false } = {}) {
  return removeStickers([idx], overlay);
}

  // 拓展表情包时间到多选范围
  // 选中范围内可以包含 sticker（head）或 sticker_ref（引用），都视作"已有表情包"
export function expandStickerTime(idxs) {
  const sorted = [...idxs].sort((a, b) => a - b);
  // 找选中范围内的 sticker：优先取 head；如果只有 ref，从 ref 回溯到原 head
  const sourceGroupId = sorted.map(i => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[i].sticker_group_id).find(Boolean);
  let sourceSticker = MaweBoot.DATA.subtitle_groups?.sticker.find(group => group.id === sourceGroupId)?.value || null;
  if (!sourceSticker) {
    MaweHint.flashHint(MAWE_I18N.t('ui.there.are.no.stickers.in.the.selected.range'), 'invalid');
    return;
  }
  return MaweCommands.run('延长表情包', (command) => {
    const existing = sorted.map(i => AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[i].sticker_group_id).find(Boolean);
    AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, sorted, 'sticker', sourceSticker, existing);
    command.commit({ cueList: true });
    MaweHint.flashHint(`已拓展到 ${sorted.length} 条`, 'success');
  });
}



  // === 标记颜色 ===
  // 数据结构与表情包同构：head 持完整 color，后续条持 color_ref（仅 name + headIdx）
  // 单选 → 设为 head；多选 → 第一条为 head，时间跨整个范围，后续为 ref
function syncBoundMainColors(idxs, color) {
  let changedCount = 0;
  const project = MaweBoot.DATA;
  const main = AsrEditorUtils.getMainTrack(project);
  const refs = idxs.filter(index => main.segments[index])
    .map(index => ({ track_id: main.id, segment_id: main.segments[index].id }));
  const targets = AsrEditorUtils.expandMainBoundCueRefs(project, refs);
  for (const track of project.tracks.filter(track => track.role === 'secondary')) {
    const ids = new Set(targets.filter(ref => ref.track_id === track.id).map(ref => ref.segment_id));
    const indexes = track.segments.flatMap((segment, index) => {
      if (!ids.has(segment.id)) return [];
      const current = AsrEditorUtils.getSubtitleGroupValue(project, segment, 'color');
      const changed = color ? current?.name !== color.name || current?.value !== color.value : !!current;
      return changed ? [index] : [];
    });
    if (!indexes.length) continue;
    changedCount += indexes.length;
    // A separate group prevents later independent secondary color edits from
    // changing the main track or unrelated members of an old secondary group.
    if (color) AsrEditorUtils.assignSubtitleGroup(project, track.segments, indexes, 'color', color);
    else splitGroupsAtCutPoints(new Set(indexes), 'color', 'color_ref', track.segments);
  }
  return changedCount;
}

export function assignColor(idxs, colorName, overlayIdxs = []) {
  if (!idxs.length) return;
  if (MaweSpeakerLabels?.assignFromColorShortcut(AsrEditorUtils.getMainTrack(MaweBoot.DATA), idxs, colorName)) return;
  const def = MaweColors.COLOR_BY_NAME[colorName];
  if (!def) return;
  return MaweCommands.run('标记颜色', () => {
    const sorted = [...idxs].sort((a, b) => a - b);
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    if (overlayIdxs.length) updateOverlayColors(getOverlayTrack(), overlayIdxs, { name: colorName, value: def.value });
    const currentGroupId = main.segments[sorted[0]]?.color_group_id;
    const currentColor = AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, main.segments[sorted[0]], 'color');
    const alreadyUnified = currentGroupId && currentColor?.name === colorName && currentColor?.value === def.value
      && sorted.every(index => main.segments[index]?.color_group_id === currentGroupId);
    const groupId = alreadyUnified ? currentGroupId
      : AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, main.segments, sorted, 'color', { name: colorName, value: def.value }, null, { replaceHead: true });
    // Recoloring a single existing group member updates the whole main
    // group. Follow bindings for every affected main member, not just its head.
    const affected = sorted.length === 1
      ? main.segments.flatMap((segment, index) => segment.color_group_id === groupId ? [index] : []) : sorted;
    syncBoundMainColors(affected, { name: colorName, value: def.value });
    // 单条修改 lead（其 color_ref 成员仍指向它）或多选统一分配时，视为整组联动修改
    const isUnifiedGroup = overlayIdxs.length > 0 || sorted.length > 1
      || AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.filter(s => s.color_group_id === AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[sorted[0]].color_group_id).length > 1;
    refreshColorAssignmentUi();
    MaweHint.flashHint(isUnifiedGroup
      ? `已将关联字幕统一设为「${def.label}色」`
      : `已将字幕设为「${def.label}色」`, 'success');
  }, { annotationOnly: 'color' });
}



  // 删除颜色（级联清理）：
  //   - idx 是 head: 清自己 + 所有 headIdx===idx 的 ref
  //   - idx 是 ref: 仅清自己
export function removeColorCascade(idx) {
  // 走组拆分：被切除的 idx 后面的同 group ref 自动晋升新 head
  splitGroupsAtCutPoints(new Set([idx]), 'color', 'color_ref');
  syncBoundMainColors([idx], null);
}



export function clearColorOnTargets(idxs, overlayIdxs = []) {
  if (MaweSpeakerLabels?.assignFromColorShortcut(AsrEditorUtils.getMainTrack(MaweBoot.DATA), idxs, null)) return;
  return MaweCommands.run('清除颜色', (command) => {
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const targets = new Set(idxs.filter(index => main.segments[index]?.color_group_id));
    if (targets.size) splitGroupsAtCutPoints(targets, 'color', 'color_ref');
    const count = targets.size + syncBoundMainColors(idxs, null)
      + (overlayIdxs.length ? updateOverlayColors(getOverlayTrack(), overlayIdxs, null) : 0);
    if (!count) return;
    refreshColorAssignmentUi();
    command.commit({}, { text: '已清除 ' + count + ' 条字幕的颜色', undo: true });
  }, { annotationOnly: 'color' });
}

function assignTrackColor(track, idxs, colorName) {
  if (!track?.segments) return;
  const valid = [...new Set(idxs)].filter(index => Number.isInteger(index) && track.segments[index]);
  if (!valid.length) return;
  if (MaweSpeakerLabels?.assignFromColorShortcut(track, valid, colorName)) return;
  if (track.role === 'main') return colorName === null ? clearColorOnTargets(valid) : assignColor(valid, colorName);
  const color = colorName === null ? null : MaweColors.COLOR_BY_NAME[colorName];
  if (colorName !== null && !color) return;
  return MaweCommands.run(color ? '标记颜色' : '清除颜色', command => {
    if (color) AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, track.segments, valid, 'color',
      { name: color.name, value: color.value }, null, { replaceHead: true });
    else {
      const targets = new Set(valid.filter(index => track.segments[index].color_group_id));
      if (!targets.size) return;
      splitGroupsAtCutPoints(targets, 'color', 'color_ref', track.segments);
      refreshColorAssignmentUi();
      return command.commit({},
        { text: '已清除 ' + targets.size + ' 条字幕的颜色', undo: true });
    }
    refreshColorAssignmentUi();
  }, { annotationOnly: 'color' });
}



  // === 禁用/启用 ===
  // 统一切换语义：目标全部禁用 → 全部启用；否则全部禁用
  // 单条时即"切换这一条的状态"（Alt+点击 / 右键菜单均走这里）
  /** @param {number[]} idxs @param {string | {segments: ProjectSegment[]}} [track] */
export function toggleDisabled(idxs, track = 'main', { successDetail = null } = {}) {
  const overlayTrackObj = track === 'overlay' ? getOverlayTrack() : null;
  const extensionTrack = track === 'extension'
    ? MaweMultiSubtitleCore.getActiveExtensionTrack()
    : (typeof track === 'object' && track?.segments ? track : null);
  const isOverlay = Boolean(overlayTrackObj);
  const isExtension = Boolean(extensionTrack);
  const segments = isOverlay ? overlayTrackObj.segments
    : isExtension ? extensionTrack.segments
    : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
  const validIdxs = [...new Set(idxs.filter((index) => Number.isInteger(index) && segments[index]))];
  if (!validIdxs.length) return;
  return MaweCommands.run('切换禁用', (command) => {
    const allDisabled = validIdxs.every((index) => segments[index].disabled);
    const nextDisabled = !allDisabled;
    const boundExtensionTargets = new Map();
    validIdxs.forEach((index) => {
      segments[index].disabled = nextDisabled;
      segments[index]._dirty = true;
    });
    if (!isExtension && !isOverlay) {
      // 主字幕是绑定关系的控制端：禁用/启用时同步同一绑定的副字幕；
      // 副字幕自身的操作不反向修改主字幕，保持它可以单独禁用。
      validIdxs.forEach((index) => {
        const binding = MaweMultiSubtitleCore.bindingForMainIndex(index);
        const boundTrack = binding ? MaweMultiSubtitleCore.getExtensionTrack(binding.target?.track_id) : null;
        if (!boundTrack) return;
        const targets = boundExtensionTargets.get(boundTrack) || new Set();
        (binding.target?.segment_id ? [binding.target.segment_id] : []).forEach((id) => {
          const extensionIndex = boundTrack.segments.findIndex((segment) => segment?.id === id);
          if (extensionIndex < 0) return;
          const extension = boundTrack.segments[extensionIndex];
          extension.disabled = nextDisabled;
          extension._dirty = true;
          targets.add(extensionIndex);
        });
        if (targets.size) boundExtensionTargets.set(boundTrack, targets);
      });
    }
    if (isExtension) MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
    else if (boundExtensionTargets.size) MaweMultiSubtitleCore.markMultiSubtitleDirty();
    if (isOverlay) overlayTrackObj._dirty = true;
    command.commit({ cueList: true });
    if (MaweDom.hideDisabled && nextDisabled) pruneHiddenSelections();
    const action = allDisabled ? '启用' : '禁用';
    const extensionCount = [...boundExtensionTargets.values()]
      .reduce((total, indexes) => total + indexes.size, 0);
    const detail = successDetail && !allDisabled
      ? `${validIdxs.length} 条${successDetail}${!isExtension && extensionCount ? `，以及副字幕 ${extensionCount} 条` : ''}`
      : !isExtension && extensionCount
      ? `主字幕 ${validIdxs.length} 条及副字幕 ${extensionCount} 条`
      : `${validIdxs.length} 条`;
    MaweHint.flashHint(`已${action} ${detail}`, 'success');
    // 禁用状态同时决定当前时间的预览可见性；列表重绘不会自动触发播放头刷新。
    MaweViewUpdates.invalidate({ preview: 'update' });
  });
}

export const MaweStickerPicker = {
  get stickerTargetMode() { return stickerTargetMode; },
  set stickerTargetMode(v) { stickerTargetMode = v; },
  get stickerTargetIdxs() { return stickerTargetIdxs; },
  set stickerTargetIdxs(v) { stickerTargetIdxs = v; },
  openStickerPicker,
  renderStickerGrid,
  assignSticker,
  clearStickerOnTargets,
  get previewIdx() { return previewIdx; },
  set previewIdx(v) { previewIdx = v; },
  openStickerPreview,
  removeStickerCascade,
  expandStickerTime,
  assignColor,
  assignTrackColor,
  removeColorCascade,
  clearColorOnTargets,
  toggleDisabled
};
Object.freeze(MaweStickerPicker);
