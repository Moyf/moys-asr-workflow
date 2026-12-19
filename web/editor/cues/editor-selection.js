import { releaseTemporaryVisibleSplitCuesUnless } from './editor-cue-elements.js';
import { hideCueSplitPreview } from './editor-nav-preview.js';
import { commitCuePanelEdit, renderCurrentCuePanel, setCurrentCuePanelExtensionIndex, setCurrentCuePanelIndex } from './editor-cue-panel.js';
import { getOverlayTrack } from './overlay-track.js';

export function initMaweSelection() {
'use strict';

// 选择状态：主/副选中集、点击锚点与多选类刷新。
// 状态由 MaweState 持有；保留旧接口供尚未迁移的消费者使用，外部仅经
// window.MaweSelection 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
(function initMaweSelection(global) {
  'use strict';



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
  function isHiddenDisabled(idx, track = 'main') {
    const segments = track === 'extension'
      ? (MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || [])
      : (track?.segments || MaweBoot.DATA.segments);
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
    .forEach((el) => el.classList.remove('selected'));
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



  function updateMultiSelectionClasses() {
    MaweCoreState.container.querySelectorAll('.multi-cue, .multi-cue-column').forEach((element) => {
      const mainIndex = element.dataset.mainIdx == null ? -1 : Number(element.dataset.mainIdx);
      const extensionIndex = element.dataset.extIdx == null ? -1 : Number(element.dataset.extIdx);
      const selected = (Number.isInteger(mainIndex) && selectedIdxs.has(mainIndex))
        || (Number.isInteger(extensionIndex) && selectedExtensionIdxs.has(extensionIndex));
      element.classList.toggle('selected', selected);
    });
  }



  function addMainIndexToSelection(index, passive = false) {
    if (!Number.isInteger(index) || !MaweBoot.DATA.segments[index] || isHiddenDisabled(index)) return;
    MaweState.selection.add('main', index, passive);
    const el = MaweCoreState.container.querySelector(`.cue[data-idx="${index}"]`);
    if (el) el.classList.add('selected');
  }



  function addExtensionIndexToSelection(index, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
    if (!track?.segments?.[index] || isHiddenDisabled(index, track)) return;
    MaweState.selection.add('extension', index);
  }



  // 联动选中只补充另一轨的选中集合，不切换当前字幕编辑区；编辑区焦点仍由用户最后点击的字幕决定。
  function syncBoundSelection(kind, index, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
    if (!MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair || !MaweMultiSubtitleCore.multiSubtitleVisible()) return;
    if (kind === 'main') {
      const binding = MaweMultiSubtitleCore.bindingForMainIndex(index);
      const activeTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
      const bindingTrack = binding ? (MaweMultiSubtitleCore.getExtensionTrack(binding.track_id) || activeTrack) : null;
      if (!binding || !activeTrack || bindingTrack?.id !== activeTrack.id) return;
      (binding.extension_segment_ids || []).forEach((id) => {
        const extensionIndex = activeTrack.segments.findIndex((segment) => segment?.id === id);
        if (extensionIndex >= 0) addExtensionIndexToSelection(extensionIndex, activeTrack);
      });
      return;
    }
    const binding = MaweMultiSubtitleCore.bindingForExtensionIndex(index, track);
    if (!binding) return;
    (binding.main_segment_ids || []).forEach((id) => {
      const mainIndex = MaweBoot.DATA.segments.findIndex((segment) => segment?.id === id);
      if (mainIndex >= 0) addMainIndexToSelection(mainIndex, true);
    });
  }



  function captureBoundSelectionHint(kind, index, event, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
    if (!event.isTrusted || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
        || !['main', 'extension'].includes(kind) || !track
        || !MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair || !MaweMultiSubtitleCore.multiSubtitleVisible()
        || MaweMultiSubtitleCore.getMultiSubtitleState()?.display_mode !== 'both'
        || pendingExtensionBinding) return null;
    const segment = kind === 'main' ? MaweBoot.DATA.segments[index] : track.segments[index];
    const binding = kind === 'main' ? MaweMultiSubtitleCore.bindingForMainIndex(index)
      : MaweMultiSubtitleCore.bindingForExtensionIndex(index, track);
    if (!segment || !binding || segment.disabled || binding.track_id !== track.id) return null;
    const opposite = kind === 'main' ? 'extension' : 'main';
    const previous = new Set(MaweState.selection.indices(opposite));
    return () => {
      const current = global.MaweCuePanel.getCurrentCuePanelTarget();
      const focused = MaweState.selection.indices(kind);
      if (current?.segment !== segment || current.kind !== kind || focused.size !== 1 || !focused.has(index)
          || track !== MaweMultiSubtitleCore.getActiveExtensionTrack()
          || !MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair
          || !MaweMultiSubtitleCore.multiSubtitleVisible()
          || MaweMultiSubtitleCore.getMultiSubtitleState()?.display_mode !== 'both') return;
      const oppositeIds = kind === 'main' ? binding.extension_segment_ids : binding.main_segment_ids;
      const oppositeCues = kind === 'main' ? track.segments : MaweBoot.DATA.segments;
      const attr = kind === 'main' ? 'data-ext-idx' : 'data-main-idx';
      const added = [...MaweState.selection.indices(opposite)].some(i => {
        const cue = oppositeCues[i];
        if (previous.has(i) || !cue || cue.disabled || !oppositeIds?.includes(cue.id)) return false;
        const row = MaweCoreState.container.querySelector(`:scope > .multi-cue[${attr}="${i}"]`);
        return Boolean(row && !row.hidden && !row.classList.contains('hidden'));
      });
      if (!added) return;
      MaweHint.flashContextHintOnce('bound-cue-selection', kind === 'main'
        ? '已同时选中绑定的副字幕；编辑区仍是你点的主字幕。'
        : '已同时选中绑定的主字幕；编辑区仍是你点的副字幕。');
    };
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
    MaweState.selection.clear('main');
    MaweState.selection.mainAnchor = -1;
  }
  MaweState.selection.clear('extension');
  MaweState.selection.add('extension', index);
  if (syncPair) syncBoundSelection('extension', index, track);
  updateMultiSelectionClasses();
  window.MaweCuePanelWiring.updateSelectionCountText();
  MaweState.selection.extensionAnchor = index;
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(index, track);
}



  function toggleExtensionSelection(index, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
  if (!track?.segments?.[index] || isHiddenDisabled(index, track)) return;
  releaseTemporaryVisibleSplitCuesUnless('extension', index, track);
  if (selectedExtensionIdxs.has(index)) MaweState.selection.remove('extension', index);
  else {
    MaweState.selection.add('extension', index);
    syncBoundSelection('extension', index, track);
  }
  updateMultiSelectionClasses();
  window.MaweCuePanelWiring.updateSelectionCountText();
  MaweState.selection.extensionAnchor = index;
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(index, track);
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
    lastSelected = index;
  }
  updateMultiSelectionClasses();
  window.MaweCuePanelWiring.updateSelectionCountText();
  if (lastSelected < 0) return;
  MaweState.selection.extensionAnchor = lastSelected;
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(lastSelected, track);
}


  function toggleSel(idx) {
  if (isHiddenDisabled(idx)) return;  // 隐藏禁用项不参与选择
  releaseTemporaryVisibleSplitCuesUnless('main', idx);
  hideCueSplitPreview();
  const el = MaweCoreState.container.querySelector(`.cue[data-idx="${idx}"]`);
  if (selectedIdxs.has(idx)) {
    MaweState.selection.remove('main', idx);
    if (el) el.classList.remove('selected');
  } else {
    MaweState.selection.add('main', idx);
    if (el) el.classList.add('selected');
    syncBoundSelection('main', idx);
  }
  window.MaweCuePanelWiring.updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  updateMultiSelectionClasses();
  setCurrentCuePanelIndex(selectedIdxs.has(idx) ? idx : (selectedIdxs.values().next().value ?? -1));
}


  function selectRange(a, b) {
  hideCueSplitPreview();
  releaseTemporaryVisibleSplitCuesUnless('main', b);
  const lo = Math.min(a, b), hi = Math.max(a, b);
  // 屏外行仍在 DOM 中（content-visibility 只跳过渲染），按过滤后的行选择。
  const visibleIndices = new Set([...MaweCoreState.container.querySelectorAll(':scope > .cue:not(.hidden)')]
    .map(el => Number(el.dataset.mainIdx ?? el.dataset.idx)));
  for (let i = lo; i <= hi; i++) {
    if (!visibleIndices.has(i) || isHiddenDisabled(i)) continue;
    MaweState.selection.add('main', i);
    syncBoundSelection('main', i);
  }
  applyMainSelectionClasses((el) => el.classList.add('selected'));
  window.MaweCuePanelWiring.updateSelectionCountText();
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
  window.MaweCuePanelWiring.updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  updateMultiSelectionClasses();
  setCurrentCuePanelIndex(idx);
}


  function addToSelection(idx) {
  if (isHiddenDisabled(idx) || selectedIdxs.has(idx)) return;
  releaseTemporaryVisibleSplitCuesUnless('main', idx);
  hideCueSplitPreview();
  MaweState.selection.add('main', idx);
  syncBoundSelection('main', idx);
  const el = MaweCoreState.container.querySelector(`.cue[data-idx="${idx}"]`);
  if (el) el.classList.add('selected');
  updateMultiSelectionClasses();
  window.MaweCuePanelWiring.updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  setCurrentCuePanelIndex(idx);
}


  function addExtensionToSelection(index, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
  if (!track?.segments?.[index] || isHiddenDisabled(index, track) || selectedExtensionIdxs.has(index)) return;
  releaseTemporaryVisibleSplitCuesUnless('extension', index, track);
  MaweState.selection.add('extension', index);
  syncBoundSelection('extension', index, track);
  updateMultiSelectionClasses();
  window.MaweCuePanelWiring.updateSelectionCountText();
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(index, track);
}

  // 波形框选/批量追加：语义等同对每个下标调用 addToSelection，但列表类
  // 刷新、计数与面板切换只做一次，避免几千条框选时逐条全表扫描。
  function addManyToSelection(idxs) {
  const added = [];
  (Array.isArray(idxs) ? idxs : []).forEach((idx) => {
    if (!Number.isInteger(idx) || !MaweBoot.DATA.segments[idx] || isHiddenDisabled(idx) || selectedIdxs.has(idx)) return;
    MaweState.selection.add('main', idx);
    added.push(idx);
  });
  if (!added.length) return;
  releaseTemporaryVisibleSplitCuesUnless('main', added[added.length - 1]);
  hideCueSplitPreview();
  added.forEach((idx) => syncBoundSelection('main', idx));
  applyMainSelectionClasses((el) => el.classList.add('selected'));
  updateMultiSelectionClasses();
  window.MaweCuePanelWiring.updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  setCurrentCuePanelIndex(added[added.length - 1]);
}

  function addManyToExtensionSelection(idxs, track = MaweMultiSubtitleCore.getActiveExtensionTrack()) {
  const added = [];
  (Array.isArray(idxs) ? idxs : []).forEach((index) => {
    if (!track?.segments?.[index] || isHiddenDisabled(index, track) || selectedExtensionIdxs.has(index)) return;
    MaweState.selection.add('extension', index);
    added.push(index);
  });
  if (!added.length) return;
  releaseTemporaryVisibleSplitCuesUnless('extension', added[added.length - 1], track);
  added.forEach((index) => syncBoundSelection('extension', index, track));
  updateMultiSelectionClasses();
  window.MaweCuePanelWiring.updateSelectionCountText();
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(added[added.length - 1], track);
}


  // 选中全部字幕（跳过「隐藏禁用项」开启时的禁用条目，与其它选择逻辑一致）。
  function selectAll() {
  commitCuePanelEdit();
  clearSelection({ silent: true });
  MaweBoot.DATA.segments.forEach((_, idx) => {
    if (isHiddenDisabled(idx)) return;
    MaweState.selection.add('main', idx);
    syncBoundSelection('main', idx);
  });
  applyMainSelectionClasses((el) => el.classList.add('selected'));
  const extensionTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
  extensionTrack?.segments.forEach((_, idx) => {
    if (isHiddenDisabled(idx, extensionTrack)) return;
    MaweState.selection.add('extension', idx);
    syncBoundSelection('extension', idx, extensionTrack);
  });
  (getOverlayTrack()?.segments || []).forEach((_, idx) => {
    if (isHiddenDisabled(idx, getOverlayTrack())) return;
    MaweState.selection.add('overlay', idx);
  });
  window.MaweCuePanelWiring.syncOverlaySelectionClasses();
  updateMultiSelectionClasses();
  window.MaweCuePanelWiring.updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  const last = MaweBoot.DATA.segments.length - 1;
  if (last >= 0 && selectedIdxs.has(last)) {
    setCurrentCuePanelIndex(last);
    return;
  }
  const firstMain = selectedIdxs.values().next().value;
  if (firstMain !== undefined) {
    setCurrentCuePanelIndex(firstMain);
    return;
  }
  if (!extensionTrack) {
    setCurrentCuePanelIndex(-1);
    return;
  }
  const lastExtension = extensionTrack.segments.length - 1;
  if (lastExtension >= 0 && selectedExtensionIdxs.has(lastExtension)) {
    setCurrentCuePanelExtensionIndex(lastExtension, extensionTrack);
    return;
  }
  const firstExtension = selectedExtensionIdxs.values().next().value;
  setCurrentCuePanelExtensionIndex(firstExtension ?? -1, extensionTrack);
}

  global.MaweSelection = Object.freeze({
    stickerUrl,
    stickerAbsPath,
    selectedIdxs,
    selectedExtensionIdxs,
    activeMainIndices() {
      return [...selectedIdxs].filter(index => !MaweState.selection.isPassiveMain(index));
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
})(typeof window !== 'undefined' ? window : globalThis);
}

export function activeMainIndices() { return window.MaweSelection.activeMainIndices(); }
export function stickerUrl(...args) { return window.MaweSelection.stickerUrl(...args); }
export function stickerAbsPath(...args) { return window.MaweSelection.stickerAbsPath(...args); }
export function selectedIdxs(...args) { return window.MaweSelection.selectedIdxs(...args); }
export function selectedExtensionIdxs(...args) { return window.MaweSelection.selectedExtensionIdxs(...args); }
export function temporaryVisibleSplitCueKeys(...args) { return window.MaweSelection.temporaryVisibleSplitCueKeys(...args); }
export function isHiddenDisabled(...args) { return window.MaweSelection.isHiddenDisabled(...args); }
export function cancelPendingExtensionBinding(...args) { return window.MaweSelection.cancelPendingExtensionBinding(...args); }
export function clearSelection(...args) { return window.MaweSelection.clearSelection(...args); }
export function updateMultiSelectionClasses(...args) { return window.MaweSelection.updateMultiSelectionClasses(...args); }
export function addMainIndexToSelection(...args) { return window.MaweSelection.addMainIndexToSelection(...args); }
export function addExtensionIndexToSelection(...args) { return window.MaweSelection.addExtensionIndexToSelection(...args); }
export function syncBoundSelection(...args) { return window.MaweSelection.syncBoundSelection(...args); }
export function selectOnlyExtension(...args) { return window.MaweSelection.selectOnlyExtension(...args); }
export function toggleExtensionSelection(...args) { return window.MaweSelection.toggleExtensionSelection(...args); }
export function selectExtensionRange(...args) { return window.MaweSelection.selectExtensionRange(...args); }
export function toggleSel(...args) { return window.MaweSelection.toggleSel(...args); }
export function selectRange(...args) { return window.MaweSelection.selectRange(...args); }
export function selectOnly(...args) { return window.MaweSelection.selectOnly(...args); }
export function addToSelection(...args) { return window.MaweSelection.addToSelection(...args); }
export function addManyToSelection(...args) { return window.MaweSelection.addManyToSelection(...args); }
export function addExtensionToSelection(...args) { return window.MaweSelection.addExtensionToSelection(...args); }
export function addManyToExtensionSelection(...args) { return window.MaweSelection.addManyToExtensionSelection(...args); }
export function selectAll(...args) { return window.MaweSelection.selectAll(...args); }
