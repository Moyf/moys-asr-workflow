import { MaweBoot } from '../boot/editor-boot.js';
import { MaweStickerOverlay } from '../media/editor-sticker-overlay.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { syncOverlaySelectionClasses, updateSelectionCountText } from './editor-overlay-cue-selection.js';
export let MaweSelection;
import { releaseTemporaryVisibleSplitCuesUnless } from './editor-cue-elements.js';
import { hideCueSplitPreview } from './editor-nav-preview.js';
import { commitCuePanelEdit, syncAssInspector, getCurrentCuePanelTarget, renderCurrentCuePanel, setCuePanelTarget, setCurrentCuePanelExtensionIndex, setCurrentCuePanelIndex } from './editor-cue-panel.js';
import { getOverlayTrack, overlayTrackVisible } from './overlay-track.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

export function initMaweSelection() {
  // 选择状态：主/副选中集、点击锚点与多选类刷新。
  //   1) sticker.rel + STICKER_ROOT  - 拼出服务器或 file:// URL
  //   2) sticker.path  - 兼容老版工程
  function stickerUrl(sticker) {
    if (!sticker) return '';
    if (sticker.rel) {
      if (MaweBoot.STICKER_URL_PREFIX) {
        const url = `${MaweBoot.STICKER_URL_PREFIX.replace(/\/$/, '')}/${sticker.rel.split('/').map(encodeURIComponent).join('/')}`;
        return MaweStickerOverlay.stickerAssetRevision ? `${url}?root=${MaweStickerOverlay.stickerAssetRevision}` : url;
      }
      if (!MaweBoot.STICKER_ROOT) return sticker.rel;
      let root = MaweBoot.STICKER_ROOT;
      if (root.startsWith('file://')) return root.replace(/\/+$/, '') + '/' + sticker.rel;
      let prefix = root.startsWith('/') ? 'file://' : 'file:///';
      return prefix + root.replace(/\/+$/, '') + '/' + sticker.rel;
    }
    if (sticker.path) return sticker.path;
    return '';
  }



  // 合成表情包文件的操作系统绝对路径（用于导出表情包 OTIO）。
  function stickerAbsPath(sticker) {
    if (!sticker) return '';
    if (sticker.rel && MaweBoot.STICKER_ROOT) {
      // 去掉可能的 file:// 前缀，保留纯 OS 路径
      let root = MaweBoot.STICKER_ROOT.replace(/^file:\/+/, '');
      // POSIX: 重新加上前导 /
      if (MaweBoot.STICKER_ROOT.startsWith('file:///') && !root.startsWith('/') && !/^[A-Za-z]:/.test(root)) {
        root = '/' + root;
      }
      return root.replace(/\/+$/, '') + '/' + sticker.rel;
    }
    return sticker.path || '';
  }


  const selectedIdxs = MaweState.selection.indices('main');


  const selectedExtensionIdxs = MaweState.selection.indices('extension');




    // 用于 Shift+click 范围选



  // “仅看超长”开启时，刚拆出的字幕临时绕过字数过滤；使用稳定 ID，避免 splice 后下标错位。
  const temporaryVisibleSplitCueKeys = new Set();


  // 右键选择「绑定到主字幕」后的等待状态。使用稳定 ID 而不是数组下标，
  // 这样等待期间即使列表重绘，也不会把另一条副字幕误绑定过去。
  let pendingExtensionBinding = null;


  // 隐藏开关开启时，禁用项视为"不可选"（Shift 范围选 / Ctrl 切换都跳过）
  /** @param {number} idx @param {string | {segments: ProjectSegment[]}} [track] */
  function isHiddenDisabled(idx, track = 'main') {
    const segments = track === 'extension'
      ? (MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || [])
      : (typeof track === 'object' && track?.segments || AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
    return MaweDom.hideDisabled && !!(segments[idx] && segments[idx].disabled);
  }



  function cancelPendingExtensionBinding(message = '已取消绑定副字幕') {
    if (!pendingExtensionBinding) return false;
    pendingExtensionBinding = null;
    MaweHint.flashHint(message);
    return true;
  }



  // 逐行 querySelector 是 O(选中数 × 列表行数)：全选几千条时主线程会冻结
  // 数秒（研究见 docs/logs/unversioned/2026-10-07/PERF_CUE_DRAG_RESEARCH.md）。选中数超过阈值后改为
  // 单次扫描列表行并按选中集合判断；小选区仍走逐行查找（常数更小）。
  const BULK_SELECTION_CLASS_SCAN_THRESHOLD = 64;

  function applyMainSelectionClasses(classFn) {
    if (selectedIdxs.size > BULK_SELECTION_CLASS_SCAN_THRESHOLD) {
      MaweCoreState.container.querySelectorAll(':scope > .cue').forEach((el) => {
        const idx = el.dataset.idx != null ? Number(el.dataset.idx) : NaN;
        if (selectedIdxs.has(idx)) classFn(el);
      });
      return;
    }
    selectedIdxs.forEach((i) => {
      const el = MaweCoreState.container.querySelector(`.cue[data-idx="${i}"]`);
      if (el) classFn(el);
    });
  }



  function clearSelection({ silent = false, commitCuePanel = true } = {}) {
  hideCueSplitPreview();
  cancelPendingExtensionBinding();
  applyMainSelectionClasses((el) => el.classList.remove('selected'));
  MaweState.selection.clear('main');
  MaweCoreState.container.querySelectorAll('.multi-cue.selected, .multi-cue-column.selected')
    .forEach((element) => element.classList.remove('selected'));
  MaweState.selection.clear('extension');
  MaweState.selection.indices('overlay').forEach((index) => {
    MaweCoreState.container.querySelectorAll(`.cue[data-overlay-idx="${index}"]`)
      .forEach((el) => el.classList.remove('selected'));
  });
  MaweState.selection.clear('overlay');
  MaweState.selection.overlayAnchor = -1;
  MaweDom.selCountEl.textContent = '0';
  if (silent) {
    // 结构编辑会马上 renderAll() 并重新选中目标；此时不必先刷新旧波形
    // 覆盖层和空面板，避免同一次操作产生两轮视觉更新。
    MaweCuePanelState.currentCuePanelIdx = -1;
    MaweCuePanelState.resetCuePanelEditState();
    return;
  }
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  if (commitCuePanel) {
    setCurrentCuePanelIndex(-1);
  } else {
    MaweCuePanelState.currentCuePanelKind = 'main';
    MaweCuePanelState.currentCuePanelIdx = -1;
    MaweCuePanelState.currentCuePanelTrackId = null;
    MaweCuePanelState.resetCuePanelEditState();
    renderCurrentCuePanel();
  }
}



  function pruneHiddenSelections() {
    const tracks = selectableTracks();
    const target = getCurrentCuePanelTarget();
    const priorCount = target && MaweState.selection.indices(target.kind).size;
    const hidden = (kind, index) => !tracks[kind]?.segments?.[index] || isHiddenDisabled(index, tracks[kind]);
    for (const kind of Object.keys(tracks)) {
      const anchor = MaweState.selection.anchor(kind);
      if (anchor >= 0 && hidden(kind, anchor)) MaweState.selection.setAnchor(kind, -1);
      for (const index of [...MaweState.selection.indices(kind)]) {
        if (hidden(kind, index)) MaweState.selection.remove(kind, index);
      }
    }
    releaseLinkedCues('extension');
    releaseLinkedCues('main');
    MaweCoreState.container.querySelectorAll(':scope > .cue[data-idx]').forEach(el => {
      el.classList.toggle('selected', selectedIdxs.has(Number(el.dataset.idx)));
    });
    updateMultiSelectionClasses();
    syncOverlaySelectionClasses();
    updateSelectionCountText();
    MaweCoreState.waveformEditor?.updateSelection();
    if (target && hidden(target.kind, target.index)) retargetAfterDeselect(target.kind);
    else if (target && priorCount !== MaweState.selection.indices(target.kind).size) syncAssInspector();
  }

  function updateMultiSelectionClasses() {
    MaweCoreState.container.querySelectorAll('.multi-cue, .multi-cue-column').forEach((element) => {
      const mainIndex = element.dataset.mainIdx == null ? -1 : Number(element.dataset.mainIdx);
      const extensionIndex = element.dataset.extIdx == null ? -1 : Number(element.dataset.extIdx);
      const selected = (Number.isInteger(mainIndex) && selectedIdxs.has(mainIndex))
        || (Number.isInteger(extensionIndex) && selectedExtensionIdxs.has(extensionIndex));
      element.classList.toggle('selected', selected);
    });
  }



  function addMainIndexToSelection(index, options) {
    if (!Number.isInteger(index) || !AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index] || isHiddenDisabled(index)) return;
    MaweState.selection.add('main', index, options);
    const el = MaweCoreState.container.querySelector(`.cue[data-idx="${index}"]`);
    if (el) el.classList.add('selected');
  }



  function addExtensionIndexToSelection(index, track = MaweMultiSubtitleCore.getActiveExtensionTrack(), options) {
    if (!track?.segments?.[index] || isHiddenDisabled(index, track)) return;
    MaweState.selection.add('extension', index, options);
  }



  // 联动选中只补充另一轨的选中集合，不切换当前字幕编辑区；编辑区焦点仍由用户最后点击的字幕决定。
  function syncBoundSelection(kind, index, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
    if (!MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair || !MaweMultiSubtitleCore.multiSubtitleVisible()) return;
    if (kind === 'main') {
      const binding = MaweMultiSubtitleCore.bindingForMainIndex(index);
      const activeTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
      const bindingTrack = binding ? (MaweMultiSubtitleCore.getExtensionTrack(binding.target?.track_id) || activeTrack) : null;
      if (!binding || !activeTrack || bindingTrack?.id !== activeTrack.id) return;
      (binding.target?.segment_id ? [binding.target.segment_id] : []).forEach((id) => {
        const extensionIndex = activeTrack.segments.findIndex((segment) => segment?.id === id);
        if (extensionIndex >= 0) addExtensionIndexToSelection(extensionIndex, activeTrack, { activate: false, linked: true });
      });
      return;
    }
    const binding = MaweMultiSubtitleCore.bindingForExtensionIndex(index, track);
    if (!binding) return;
    (binding.source?.segment_id ? [binding.source.segment_id] : []).forEach((id) => {
      const mainIndex = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.findIndex((segment) => segment?.id === id);
      if (mainIndex >= 0) addMainIndexToSelection(mainIndex, { activate: false, linked: true });
    });
  }



  function captureBoundSelectionHint(kind, index, event, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
    if (!event.isTrusted || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || !['main', 'extension'].includes(kind) || !track
        || !MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair || !MaweMultiSubtitleCore.multiSubtitleVisible()
        || pendingExtensionBinding) return null;
    const segment = kind === 'main' ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index] : track.segments[index];
    const binding = kind === 'main' ? MaweMultiSubtitleCore.bindingForMainIndex(index)
      : MaweMultiSubtitleCore.bindingForExtensionIndex(index, track);
    if (!segment || !binding || segment.disabled || binding.target?.track_id !== track.id) return null;
    const opposite = kind === 'main' ? 'extension' : 'main';
    const previous = new Set(MaweState.selection.indices(opposite));
    return () => {
      const current = getCurrentCuePanelTarget();
      const focused = MaweState.selection.indices(kind);
      if (current?.segment !== segment || current.kind !== kind || focused.size !== 1 || !focused.has(index)
          || track !== MaweMultiSubtitleCore.getActiveExtensionTrack()
          || !MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair
          || !MaweMultiSubtitleCore.multiSubtitleVisible()) return;
      const oppositeId = kind === 'main' ? binding.target.segment_id : binding.source.segment_id;
      const oppositeCues = kind === 'main' ? track.segments : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
      const attr = kind === 'main' ? 'data-ext-idx' : 'data-main-idx';
      const added = [...MaweState.selection.indices(opposite)].some(i => {
        const cue = oppositeCues[i];
        if (previous.has(i) || !cue || cue.disabled || cue.id !== oppositeId) return false;
        const row = MaweCoreState.container.querySelector(`:scope > .multi-cue[${attr}="${i}"]`);
        if (row && !row.hidden && !row.classList.contains('hidden')) return true;
        // A single-column list can still have both tracks on the waveform.
        const waveAttr = opposite === 'main' ? 'data-idx' : 'data-ext-idx';
        return Boolean(MaweCoreState.waveformEditor?.content.querySelector(`.waveform-cue-block[data-track="${opposite}"][${waveAttr}="${i}"]`));
      });
      if (!added) return;
      MaweHint.flashContextHintOnce('bound-cue-selection', kind === 'main'
        ? '已同时选中绑定的副字幕。编辑区仍是你点的主字幕。'
        : '已同时选中绑定的主字幕。编辑区仍是你点的副字幕。');
    };
  }

  // 取消选择或重选范围时，只移除已失去来源的联选项；保留手动选中的另一侧。
  function releaseLinkedCues(source, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
    if (!track) return;
    const fromMain = source === 'main';
    const other = fromMain ? 'extension' : 'main';
    const isLinked = fromMain ? MaweState.selection.isPassiveExtension : MaweState.selection.isPassiveMain;
    const linked = [...MaweState.selection.indices(other)].filter(isLinked);
    if (!linked.length) return;
    const sourceCues = fromMain ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments : track.segments;
    const otherCues = fromMain ? track.segments : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    const ids = new Set([...MaweState.selection.indices(source)].map(i => sourceCues[i]?.id).filter(Boolean));
    const retained = new Set();
    for (const binding of MaweMultiSubtitleCore.getMultiSubtitleState().bindings || []) {
      if (binding.target?.track_id !== track.id) continue;
      const src = fromMain ? binding.source : binding.target;
      const dst = fromMain ? binding.target : binding.source;
      if (ids.has(src.segment_id)) retained.add(dst.segment_id);
    }
    for (const index of linked) {
      if (!retained.has(otherCues[index]?.id)) MaweState.selection.remove(other, index);
    }
    if (other === 'main') {
      // 双列由 updateMultiSelectionClasses 刷新；主字幕单列只扫描一次，避免大范围逐行查找。
      MaweCoreState.container.querySelectorAll(':scope > .cue[data-idx].selected').forEach(el => {
        if (!selectedIdxs.has(Number(el.dataset.idx))) el.classList.remove('selected');
      });
    }
  }

  // 当前编辑区不能继续写入已取消选择的字幕。优先保留原目标，其次回到同轨和其它主动选区。
  function retargetAfterDeselect(preferredKind) {
    const current = getCurrentCuePanelTarget();
    const active = (kind, index) => MaweState.selection.indices(kind).has(index)
      && !(kind === 'main' && MaweState.selection.isPassiveMain(index))
      && !(kind === 'extension' && MaweState.selection.isPassiveExtension(index));
    if (current && active(current.kind, current.index)) {
      commitCuePanelEdit();
      renderCurrentCuePanel();
      return;
    }
    for (const kind of new Set([preferredKind, 'main', 'extension', 'overlay'])) {
      const index = [...MaweState.selection.indices(kind)].reverse().find(i => active(kind, i));
      if (index === undefined) continue;
      setCuePanelTarget(kind, index, kind === 'extension' ? MaweMultiSubtitleCore.getActiveExtensionTrack()?.id : null);
      return;
    }
    setCurrentCuePanelIndex(-1);
  }

  function selectOnlyExtension(
  index,
  track = MaweMultiSubtitleCore.getActiveExtensionTrack(),
  syncPair = true,
  preserveMainSelection = false,
) {
  if (!track?.segments?.[index] || isHiddenDisabled(index, track)) return;
  releaseTemporaryVisibleSplitCuesUnless('extension', index, track);
  if (
    pendingExtensionBinding
    && track?.id === pendingExtensionBinding.trackId
    && track.segments?.[index]?.id !== pendingExtensionBinding.extensionId
  ) {
    cancelPendingExtensionBinding();
  }
  if (!preserveMainSelection) {
    // 普通点击副字幕后，最后点击的轨道成为当前绑定/编辑对象；
    // 不保留旧主字幕选区，避免 G 被误解为“替换旧主字幕的绑定”。
    commitCuePanelEdit();
    applyMainSelectionClasses(el => el.classList.remove('selected'));
    MaweState.selection.clear('main');
    MaweState.selection.mainAnchor = -1;
    if (MaweState.selection.indices('overlay').size) {
      MaweState.selection.clear('overlay');
      MaweState.selection.overlayAnchor = -1;
      syncOverlaySelectionClasses();
    }
  }
  MaweState.selection.clear('extension');
  MaweState.selection.add('extension', index);
  if (syncPair) syncBoundSelection('extension', index, track);
  updateMultiSelectionClasses();
  updateSelectionCountText();
  MaweState.selection.extensionAnchor = index;
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(index, track);
}



  function toggleExtensionSelection(index, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
  if (!track?.segments?.[index] || isHiddenDisabled(index, track)) return;
  releaseTemporaryVisibleSplitCuesUnless('extension', index, track);
  if (selectedExtensionIdxs.has(index)) {
    MaweState.selection.remove('extension', index);
    releaseLinkedCues('extension', track);
  } else {
    MaweState.selection.add('extension', index);
    syncBoundSelection('extension', index, track);
  }
  updateMultiSelectionClasses();
  updateSelectionCountText();
  MaweState.selection.extensionAnchor = index;
  MaweCoreState.waveformEditor?.updateSelection();
  if (selectedExtensionIdxs.has(index)) setCurrentCuePanelExtensionIndex(index, track);
  else retargetAfterDeselect('extension');
}



  function selectExtensionRange(a, b) {
  const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
  if (!track) return;
  releaseTemporaryVisibleSplitCuesUnless('extension', b, track);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  MaweState.selection.clear('extension');
  let lastSelected = -1;
  for (let index = lo; index <= hi; index++) {
    if (!track.segments[index] || isHiddenDisabled(index, track)) continue;
    MaweState.selection.add('extension', index);
    syncBoundSelection('extension', index, track);
    if (lastSelected < 0 || b >= a) lastSelected = index;
  }
  releaseLinkedCues('extension', track);
  updateMultiSelectionClasses();
  updateSelectionCountText();
  if (selectedExtensionIdxs.has(b)) MaweState.selection.add('extension', b);
  MaweState.selection.extensionAnchor = lastSelected;
  MaweCoreState.waveformEditor?.updateSelection();
  if (lastSelected >= 0) setCurrentCuePanelExtensionIndex(lastSelected, track);
  else retargetAfterDeselect('extension');
}


  function toggleSel(idx) {
  if (isHiddenDisabled(idx)) return;  // 隐藏禁用项不参与选择
  releaseTemporaryVisibleSplitCuesUnless('main', idx);
  hideCueSplitPreview();
  const el = MaweCoreState.container.querySelector(`.cue[data-idx="${idx}"]`);
  if (selectedIdxs.has(idx)) {
    MaweState.selection.remove('main', idx);
    releaseLinkedCues('main');
    if (el) el.classList.remove('selected');
  } else {
    MaweState.selection.add('main', idx);
    if (el) el.classList.add('selected');
    syncBoundSelection('main', idx);
  }
  updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  updateMultiSelectionClasses();
  if (selectedIdxs.has(idx)) setCurrentCuePanelIndex(idx);
  else retargetAfterDeselect('main');
}


  function selectRange(a, b, { onlyVisibleListRows = false } = {}) {
  hideCueSplitPreview();
  releaseTemporaryVisibleSplitCuesUnless('main', b);
  const lo = Math.min(a, b), hi = Math.max(a, b);
  // 字幕列表的屏外行仍在 DOM 中；波形的主轨不依赖当前列表显示哪一轨。
  const visibleIndices = onlyVisibleListRows
    ? new Set([...MaweCoreState.container.querySelectorAll(':scope > .cue:not(.hidden)')]
      .map(el => Number(el.dataset.mainIdx ?? el.dataset.idx)))
    : null;
  for (let i = lo; i <= hi; i++) {
    if ((visibleIndices && !visibleIndices.has(i)) || isHiddenDisabled(i)) continue;
    MaweState.selection.add('main', i);
    syncBoundSelection('main', i);
  }
  if (selectedIdxs.has(b)) MaweState.selection.add('main', b);
  applyMainSelectionClasses((el) => el.classList.add('selected'));
  updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  updateMultiSelectionClasses();
  setCurrentCuePanelIndex(selectedIdxs.has(b) ? b : (selectedIdxs.values().next().value ?? -1));
}


  function selectOnly(idx, syncPair = true) {
  hideCueSplitPreview();
  releaseTemporaryVisibleSplitCuesUnless('main', idx);
  // 这是键盘导航的热路径：clearSelection() 会先把面板切到空状态，
  // 再由下面的 setCurrentCuePanelIndex() 切回目标，导致一次按键触发
  // 两次面板刷新和两次波形选区刷新。先提交一次待编辑内容，再批量
  // 更新选区与面板，保持行为不变但只做一次视觉刷新。
  commitCuePanelEdit();
  clearSelection({ silent: true });
  MaweState.selection.extensionAnchor = -1;
  MaweState.selection.add('main', idx);
  if (syncPair) syncBoundSelection('main', idx);
  const el = MaweCoreState.container.querySelector(`.cue[data-idx="${idx}"]`);
  if (el) el.classList.add('selected');
  updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  updateMultiSelectionClasses();
  setCurrentCuePanelIndex(idx);
}


  function addToSelection(idx) {
  if (isHiddenDisabled(idx) || (selectedIdxs.has(idx) && !MaweState.selection.isPassiveMain(idx))) return;
  releaseTemporaryVisibleSplitCuesUnless('main', idx);
  hideCueSplitPreview();
  MaweState.selection.add('main', idx);
  syncBoundSelection('main', idx);
  const el = MaweCoreState.container.querySelector(`.cue[data-idx="${idx}"]`);
  if (el) el.classList.add('selected');
  updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  updateMultiSelectionClasses();
  setCurrentCuePanelIndex(idx);
}


  function addExtensionToSelection(index, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
  if (!track?.segments?.[index] || isHiddenDisabled(index, track) || (selectedExtensionIdxs.has(index) && !MaweState.selection.isPassiveExtension(index))) return;
  releaseTemporaryVisibleSplitCuesUnless('extension', index, track);
  MaweState.selection.add('extension', index);
  syncBoundSelection('extension', index, track);
  updateMultiSelectionClasses();
  updateSelectionCountText();
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(index, track);
}

  // 波形框选/批量追加：语义等同对每个下标调用 addToSelection，但列表类
  // 刷新、计数与面板切换只做一次，避免几千条框选时逐条全表扫描。
  function addManyToSelection(idxs) {
  const added = [];
  (Array.isArray(idxs) ? idxs : []).forEach((idx) => {
    if (!Number.isInteger(idx) || !AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx] || isHiddenDisabled(idx) || (selectedIdxs.has(idx) && !MaweState.selection.isPassiveMain(idx))) return;
    MaweState.selection.add('main', idx);
    added.push(idx);
  });
  if (!added.length) return;
  releaseTemporaryVisibleSplitCuesUnless('main', added[added.length - 1]);
  hideCueSplitPreview();
  added.forEach((idx) => syncBoundSelection('main', idx));
  applyMainSelectionClasses((el) => el.classList.add('selected'));
  updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  updateMultiSelectionClasses();
  setCurrentCuePanelIndex(added[added.length - 1]);
}

  function addManyToExtensionSelection(idxs, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
  const added = [];
  (Array.isArray(idxs) ? idxs : []).forEach((index) => {
    if (!track?.segments?.[index] || isHiddenDisabled(index, track) || (selectedExtensionIdxs.has(index) && !MaweState.selection.isPassiveExtension(index))) return;
    MaweState.selection.add('extension', index);
    added.push(index);
  });
  if (!added.length) return;
  releaseTemporaryVisibleSplitCuesUnless('extension', added[added.length - 1], track);
  added.forEach((index) => syncBoundSelection('extension', index, track));
  updateMultiSelectionClasses();
  updateSelectionCountText();
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(added[added.length - 1], track);
}


  // 单列显示只改变字幕列表，另一条波形仍能操作；仅排除真正关闭的轨道和隐藏的禁用项。
  function selectableTracks() {
    return {
      main: AsrEditorUtils.getMainTrack(MaweBoot.DATA),
      extension: MaweMultiSubtitleCore.multiSubtitleVisible() ? MaweMultiSubtitleCore.getActiveExtensionTrack() : null,
      overlay: overlayTrackVisible() ? getOverlayTrack() : null,
    };
  }

  function selectAll() {
    commitCuePanelEdit();
    clearSelection({ silent: true });
    const tracks = Object.entries(selectableTracks());
    // 每个可选项都属于主动选择，不需要为每一条再次查找绑定、扫描 DOM。
    for (const [kind, track] of tracks) {
      track?.segments.forEach((segment, index) => {
        if (segment && !isHiddenDisabled(index, track)) MaweState.selection.add(kind, index);
      });
    }
    applyMainSelectionClasses(el => el.classList.add('selected'));
    syncOverlaySelectionClasses();
    updateSelectionCountText();
    updateMultiSelectionClasses();
    MaweCoreState.waveformEditor?.updateSelection();
    for (const [kind, track] of tracks) {
      if (!track) continue;
      const indices = MaweState.selection.indices(kind);
      const last = track.segments.length - 1;
      const target = indices.has(last) ? last : indices.values().next().value;
      if (target === undefined) continue;
      MaweState.selection.add(kind, target);
      setCuePanelTarget(kind, target, kind === 'extension' ? track.id : null);
      return;
    }
    setCurrentCuePanelIndex(-1);
  }

  MaweSelection = Object.freeze({
    stickerUrl,
    stickerAbsPath,
    selectedIdxs,
    selectedExtensionIdxs,
    activeMainIndices() {
      return [...selectedIdxs].filter(index => !MaweState.selection.isPassiveMain(index));
    },
    activeExtensionIndices() {
      return [...selectedExtensionIdxs].filter(index => !MaweState.selection.isPassiveExtension(index));
    },
    get lastClickedIdx() { return MaweState.selection.mainAnchor; },
    set lastClickedIdx(v) { MaweState.selection.mainAnchor = v; },
    get lastClickedExtensionIdx() { return MaweState.selection.extensionAnchor; },
    set lastClickedExtensionIdx(v) { MaweState.selection.extensionAnchor = v; },
    temporaryVisibleSplitCueKeys,
    get pendingExtensionBinding() { return pendingExtensionBinding; },
    set pendingExtensionBinding(v) { pendingExtensionBinding = v; },
    isHiddenDisabled,
    cancelPendingExtensionBinding,
    clearSelection,
    updateMultiSelectionClasses,
    addMainIndexToSelection,
    addExtensionIndexToSelection,
    syncBoundSelection,
    captureBoundSelectionHint,
    retargetAfterDeselect,
    pruneHiddenSelections,
    selectOnlyExtension,
    toggleExtensionSelection,
    selectExtensionRange,
    toggleSel,
    selectRange,
    selectOnly,
    addToSelection,
    addManyToSelection,
    addExtensionToSelection,
    addManyToExtensionSelection,
    selectAll
  });
}

export function stickerUrl(...args) { return MaweSelection.stickerUrl(...args); }
export function stickerAbsPath(...args) { return MaweSelection.stickerAbsPath(...args); }
export function selectedIdxs(...args) { return MaweSelection.selectedIdxs(...args); }
export function selectedExtensionIdxs(...args) { return MaweSelection.selectedExtensionIdxs(...args); }
export function temporaryVisibleSplitCueKeys(...args) { return MaweSelection.temporaryVisibleSplitCueKeys(...args); }
export function isHiddenDisabled(...args) { return MaweSelection.isHiddenDisabled(...args); }
export function cancelPendingExtensionBinding(...args) { return MaweSelection.cancelPendingExtensionBinding(...args); }
export function clearSelection(...args) { return MaweSelection.clearSelection(...args); }
export function pruneHiddenSelections() { return MaweSelection.pruneHiddenSelections(); }
export function updateMultiSelectionClasses(...args) { return MaweSelection.updateMultiSelectionClasses(...args); }
export function addMainIndexToSelection(...args) { return MaweSelection.addMainIndexToSelection(...args); }
export function addExtensionIndexToSelection(...args) { return MaweSelection.addExtensionIndexToSelection(...args); }
export function syncBoundSelection(...args) { return MaweSelection.syncBoundSelection(...args); }
export function selectOnlyExtension(...args) { return MaweSelection.selectOnlyExtension(...args); }
export function toggleExtensionSelection(...args) { return MaweSelection.toggleExtensionSelection(...args); }
export function selectExtensionRange(...args) { return MaweSelection.selectExtensionRange(...args); }
export function toggleSel(...args) { return MaweSelection.toggleSel(...args); }
export function selectRange(...args) { return MaweSelection.selectRange(...args); }
export function selectOnly(...args) { return MaweSelection.selectOnly(...args); }
export function addToSelection(...args) { return MaweSelection.addToSelection(...args); }
export function addManyToSelection(...args) { return MaweSelection.addManyToSelection(...args); }
export function addExtensionToSelection(...args) { return MaweSelection.addExtensionToSelection(...args); }
export function addManyToExtensionSelection(...args) { return MaweSelection.addManyToExtensionSelection(...args); }
export function selectAll(...args) { return MaweSelection.selectAll(...args); }
export function captureBoundSelectionHint(...args) { return MaweSelection.captureBoundSelectionHint(...args); }
