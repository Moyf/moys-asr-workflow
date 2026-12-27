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
import { commitCuePanelEdit, getCurrentCuePanelTarget, renderCurrentCuePanel, setCuePanelTarget, setCurrentCuePanelExtensionIndex, setCurrentCuePanelIndex } from './editor-cue-panel.js';
import { getOverlayTrack } from './overlay-track.js';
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
    const target = getCurrentCuePanelTarget();
    const targetHidden = Boolean(target?.segment?.disabled);
    const tracks = {
      main: AsrEditorUtils.getMainTrack(MaweBoot.DATA),
      extension: MaweMultiSubtitleCore.getActiveExtensionTrack(),
      overlay: getOverlayTrack(),
    };
    for (const [kind, track] of Object.entries(tracks)) {
      const anchorName = `${kind}Anchor`;
      const anchor = MaweState.selection[anchorName];
      if (track?.segments?.[anchor]?.disabled) MaweState.selection[anchorName] = -1;
      for (const index of [...MaweState.selection.indices(kind)]) {
        if (!track?.segments?.[index]?.disabled) continue;
        MaweState.selection.remove(kind, index);
        if (kind === 'main') MaweCoreState.container.querySelector(`.cue[data-idx="${index}"]`)?.classList.remove('selected');
      }
    }
    updateMultiSelectionClasses();
    syncOverlaySelectionClasses();
    MaweCoreState.waveformEditor?.updateSelection();
    if (targetHidden) {
      const ref = MaweState.selection.getCurrentCueRef();
      const track = MaweBoot.DATA.tracks.find(item => item.id === ref?.track_id);
      const index = track?.segments?.findIndex(item => item.id === ref.segment_id) ?? -1;
      const kind = track?.role === 'secondary' ? 'extension' : track?.role === 'overlay' ? 'overlay' : 'main';
      setCuePanelTarget(kind, index, kind === 'extension' ? track.id : null);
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
  function syncBoundSelection(kind, index, track = MaweMultiSubtitleCore.getActiveExtensionTrack(), visiblePartnerIndices = null) {
    if (!MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair || !MaweMultiSubtitleCore.multiSubtitleVisible()) return;
    if (kind === 'main') {
      const binding = MaweMultiSubtitleCore.bindingForMainIndex(index);
      const activeTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
      const bindingTrack = binding ? (MaweMultiSubtitleCore.getExtensionTrack(binding.target?.track_id) || activeTrack) : null;
      if (!binding || !activeTrack || bindingTrack?.id !== activeTrack.id) return;
      (binding.target?.segment_id ? [binding.target.segment_id] : []).forEach((id) => {
        const extensionIndex = activeTrack.segments.findIndex((segment) => segment?.id === id);
        if (extensionIndex >= 0 && (!visiblePartnerIndices || visiblePartnerIndices.has(extensionIndex))) addExtensionIndexToSelection(extensionIndex, activeTrack, { activate: false });
      });
      return;
    }
    const binding = MaweMultiSubtitleCore.bindingForExtensionIndex(index, track);
    if (!binding) return;
    (binding.source?.segment_id ? [binding.source.segment_id] : []).forEach((id) => {
      const mainIndex = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.findIndex((segment) => segment?.id === id);
      if (mainIndex >= 0 && (!visiblePartnerIndices || visiblePartnerIndices.has(mainIndex))) addMainIndexToSelection(mainIndex, { activate: false });
    });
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
    MaweState.selection.clear('overlay');
    MaweState.selection.overlayAnchor = -1;
    syncOverlaySelectionClasses();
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
  if (selectedExtensionIdxs.has(index)) MaweState.selection.remove('extension', index);
  else {
    MaweState.selection.add('extension', index);
    syncBoundSelection('extension', index, track);
  }
  updateMultiSelectionClasses();
  updateSelectionCountText();
  MaweState.selection.extensionAnchor = index;
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(index, track);
}



  function visibleListIndices(kind) {
    return new Set([...MaweCoreState.container.querySelectorAll(':scope > .cue:not(.hidden)')]
      .map(el => Number(kind === 'main' ? (el.dataset.mainIdx ?? el.dataset.idx) : el.dataset.extIdx))
      .filter(Number.isInteger));
  }


  function selectExtensionRange(a, b, { onlyVisibleListRows = false } = {}) {
  const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
  if (!track) return;
  releaseTemporaryVisibleSplitCuesUnless('extension', b, track);
  // 像主轨一样追加范围，保留此前手动选择及其自动补选的搭档。
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  const visibleIndices = onlyVisibleListRows ? visibleListIndices('extension') : null;
  const visiblePartners = onlyVisibleListRows ? visibleListIndices('main') : null;
  let lastSelected = -1;
  for (let index = lo; index <= hi; index++) {
    if ((visibleIndices && !visibleIndices.has(index)) || !track.segments[index] || isHiddenDisabled(index, track)) continue;
    if (!selectedExtensionIdxs.has(index)) MaweState.selection.add('extension', index);
    syncBoundSelection('extension', index, track, visiblePartners);
    lastSelected = index;
  }
  if (lastSelected < 0) return;
  const target = selectedExtensionIdxs.has(b) ? b : lastSelected;
  MaweState.selection.add('extension', target);
  MaweState.selection.extensionAnchor = target;
  updateMultiSelectionClasses();
  updateSelectionCountText();
  MaweCoreState.waveformEditor?.updateSelection();
  setCurrentCuePanelExtensionIndex(target, track);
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
  updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  updateMultiSelectionClasses();
  setCurrentCuePanelIndex(selectedIdxs.has(idx) ? idx : (selectedIdxs.values().next().value ?? -1));
}


  function selectRange(a, b, { onlyVisibleListRows = false } = {}) {
  hideCueSplitPreview();
  releaseTemporaryVisibleSplitCuesUnless('main', b);
  const lo = Math.min(a, b), hi = Math.max(a, b);
  // 字幕列表的屏外行仍在 DOM 中；波形的主轨不依赖当前列表显示哪一轨。
  const visibleIndices = onlyVisibleListRows ? visibleListIndices('main') : null;
  const visiblePartners = onlyVisibleListRows ? visibleListIndices('extension') : null;
  for (let i = lo; i <= hi; i++) {
    if ((visibleIndices && !visibleIndices.has(i)) || isHiddenDisabled(i)) continue;
    if (!selectedIdxs.has(i)) {
      MaweState.selection.add('main', i);
    }
    syncBoundSelection('main', i, undefined, visiblePartners);
  }
  if (selectedIdxs.has(b)) MaweState.selection.add('main', b);
  applyMainSelectionClasses((el) => el.classList.add('selected'));
  updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  updateMultiSelectionClasses();
  setCurrentCuePanelIndex(selectedIdxs.has(b) ? b : (selectedIdxs.values().next().value ?? -1));
}


  function crossTrackRangeAnchors(sourceKind, main, extension, visibleByKind = null) {
    if (!extension || !MaweMultiSubtitleCore.multiSubtitleVisible()
      || !MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair) return null;

    const sourceIndex = MaweState.selection.anchor(sourceKind);
    const sourceTrack = sourceKind === 'main' ? main : extension;
    const source = sourceTrack.segments[sourceIndex];
    if (!source || !MaweState.selection.indices(sourceKind).has(sourceIndex)
      || isHiddenDisabled(sourceIndex, sourceTrack)) return null;

    const binding = sourceKind === 'main'
      ? MaweMultiSubtitleCore.bindingForMainIndex(sourceIndex)
      : MaweMultiSubtitleCore.bindingForExtensionIndex(sourceIndex, extension);
    if (binding?.source?.track_id !== main.id || binding?.target?.track_id !== extension.id) return [source];

    const partnerTrack = sourceKind === 'main' ? extension : main;
    const partnerRef = sourceKind === 'main' ? binding.target : binding.source;
    const partnerIndex = partnerTrack.segments.findIndex(({ id }) => id === partnerRef.segment_id);
    return partnerIndex >= 0 && !isHiddenDisabled(partnerIndex, partnerTrack)
      && (!visibleByKind || visibleByKind[sourceKind === 'main' ? 'extension' : 'main'].has(partnerIndex))
      ? [source, partnerTrack.segments[partnerIndex]] : [source];
  }

  function extendCueSelection(kind, index, { onlyVisibleListRows = false } = {}) {
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const extension = MaweMultiSubtitleCore.getActiveExtensionTrack();
    const track = kind === 'main' ? main : extension;
    const target = track?.segments[index];
    if (!target || isHiddenDisabled(index, track)) return;

    const hasCueSelection = selectedIdxs.size > 0 || selectedExtensionIdxs.size > 0;
    if (!hasCueSelection && !MaweState.selection.indices('overlay').size) {
      if (kind === 'main') selectOnly(index);
      else selectOnlyExtension(index, extension);
      MaweState.selection.setAnchor(kind, index);
      return;
    }

    // 编辑目标跟随实际点击，联动补选和另一轨残留的锚点不会改变来源轨。
    const sourceKind = MaweCuePanelState.currentCuePanelKind;
    const anchor = MaweState.selection.anchor(kind);
    if (sourceKind === kind && anchor >= 0 && hasCueSelection) {
      if (kind === 'main') selectRange(anchor, index, { onlyVisibleListRows });
      else selectExtensionRange(anchor, index, { onlyVisibleListRows });
      MaweState.selection.setAnchor(kind, index);
      return;
    }

    hideCueSplitPreview();
    releaseTemporaryVisibleSplitCuesUnless(kind, index, kind === 'extension' ? extension : null);
    const otherKind = kind === 'main' ? 'extension' : 'main';
    const visibleByKind = onlyVisibleListRows
      ? { main: visibleListIndices('main'), extension: visibleListIndices('extension') }
      : null;
    const rangeAnchors = sourceKind === otherKind ? crossTrackRangeAnchors(otherKind, main, extension, visibleByKind) : null;
    if (rangeAnchors) {
      const start = Math.min(target.start, ...rangeAnchors.map(({ start }) => start));
      const end = Math.max(target.end, ...rangeAnchors.map(({ end }) => end));
      // 两轨共用时间范围，字幕与范围有正长度交集时整条入选。
      const addOverlapping = (lane, laneTrack) => {
        laneTrack.segments.forEach((segment, cueIndex) => {
          if (segment.start < end && segment.end > start && !isHiddenDisabled(cueIndex, laneTrack)
            && (!visibleByKind || visibleByKind[lane].has(cueIndex))) {
            MaweState.selection.add(lane, cueIndex, { activate: false });
          }
        });
      };
      addOverlapping('main', main);
      addOverlapping('extension', extension);
      // 目标的绑定搭档直接补选，不扩大时间窗口。
      syncBoundSelection(kind, index, extension, visibleByKind?.[otherKind] ?? null);
    }

    MaweState.selection.add(kind, index);
    MaweState.selection.setAnchor(kind, index);
    applyMainSelectionClasses((element) => element.classList.add('selected'));
    updateMultiSelectionClasses();
    updateSelectionCountText();
    MaweCoreState.waveformEditor?.updateSelection();
    if (kind === 'main') setCurrentCuePanelIndex(index);
    else setCurrentCuePanelExtensionIndex(index, extension);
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
  if (isHiddenDisabled(idx) || selectedIdxs.has(idx)) return;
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
  if (!track?.segments?.[index] || isHiddenDisabled(index, track) || selectedExtensionIdxs.has(index)) return;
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
    if (!Number.isInteger(idx) || !AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx] || isHiddenDisabled(idx) || selectedIdxs.has(idx)) return;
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
    if (!track?.segments?.[index] || isHiddenDisabled(index, track) || selectedExtensionIdxs.has(index)) return;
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


  // 选中全部字幕（跳过「隐藏禁用项」开启时的禁用条目，与其它选择逻辑一致）。
  function selectAll() {
  commitCuePanelEdit();
  clearSelection({ silent: true });
  AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.forEach((_, idx) => {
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
  syncOverlaySelectionClasses();
  updateMultiSelectionClasses();
  updateSelectionCountText();
  if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.updateSelection();
  const last = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length - 1;
  if (last >= 0 && selectedIdxs.has(last)) {
    MaweState.selection.add('main', last);
    setCurrentCuePanelIndex(last);
    return;
  }
  const firstMain = selectedIdxs.values().next().value;
  if (firstMain !== undefined) {
    MaweState.selection.add('main', firstMain);
    setCurrentCuePanelIndex(firstMain);
    return;
  }
  if (!extensionTrack) {
    setCurrentCuePanelIndex(-1);
    return;
  }
  const lastExtension = extensionTrack.segments.length - 1;
  if (lastExtension >= 0 && selectedExtensionIdxs.has(lastExtension)) {
    MaweState.selection.add('extension', lastExtension);
    setCurrentCuePanelExtensionIndex(lastExtension, extensionTrack);
    return;
  }
  const firstExtension = selectedExtensionIdxs.values().next().value;
  if (firstExtension !== undefined) MaweState.selection.add('extension', firstExtension);
  setCurrentCuePanelExtensionIndex(firstExtension ?? -1, extensionTrack);
}

  MaweSelection = Object.freeze({
    stickerUrl,
    stickerAbsPath,
    selectedIdxs,
    selectedExtensionIdxs,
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
    pruneHiddenSelections,
    updateMultiSelectionClasses,
    addMainIndexToSelection,
    addExtensionIndexToSelection,
    syncBoundSelection,
    selectOnlyExtension,
    toggleExtensionSelection,
    selectExtensionRange,
    toggleSel,
    selectRange,
    extendCueSelection,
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
export function extendCueSelection(...args) { return MaweSelection.extendCueSelection(...args); }
export function selectOnly(...args) { return MaweSelection.selectOnly(...args); }
export function addToSelection(...args) { return MaweSelection.addToSelection(...args); }
export function addManyToSelection(...args) { return MaweSelection.addManyToSelection(...args); }
export function addExtensionToSelection(...args) { return MaweSelection.addExtensionToSelection(...args); }
export function addManyToExtensionSelection(...args) { return MaweSelection.addManyToExtensionSelection(...args); }
export function selectAll(...args) { return MaweSelection.selectAll(...args); }
