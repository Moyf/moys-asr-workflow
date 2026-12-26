import { buildSearchRegex, calcCharWidth, cueElementHasTemporarySplitVisibility, getCharCountThreshold, setTextHtml } from './editor-cue-elements.js';
import { captureCueListRenderAnchor, restoreCueListRenderAnchor } from './editor-cue-list-anchor.js';
import { colorFilterSuspended, effectiveCueColorKey } from './editor-color-filter.js';
import { getOverlayTrack } from './overlay-track.js';

export function initMaweSearch() {
'use strict';

// 搜索：过滤应用与防抖。
// 由 split-cluster codemod 自 editor.js 拆出：状态为本模块私有，外部仅经
// window.MaweSearch 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
(function initMaweSearch(global) {
  'use strict';

  // 新建副字幕在首次输入前仍可编辑。草稿只跟随当前字幕对象，不写入工程。
  const newExtensionDrafts = new WeakSet();
  function markNewExtensionDraft(segment) {
    if (!segment.text) newExtensionDrafts.add(segment);
  }

  function isNewExtensionDraft(segment) {
    return !segment.text && newExtensionDrafts.has(segment);
  }

  // === 搜索 ===
  function applySearch(query, { refreshText = true, preserveCueListScroll = true } = {}) {
  const cueListAnchor = preserveCueListScroll ? captureCueListRenderAnchor() : null;
  try {
    const trimmed = query.trim();
    let visible = 0;
    const re = buildSearchRegex(trimmed, false);
    const filterOver = document.getElementById('filter-over').classList.contains('active');
    const threshold = getCharCountThreshold();
    const extensionTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
    // 容器内还有布局拖拽栏和“加载工程后显示字幕列表”占位层；过滤只作用于真实字幕行。
    const cueElements = MaweCoreState.container.querySelectorAll(':scope > .cue');
    cueElements.forEach(el => {
      const mainIdx = el.dataset.mainIdx != null
        ? Number(el.dataset.mainIdx)
        : (el.dataset.idx != null ? Number(el.dataset.idx) : -1);
      const extIdx = el.dataset.extIdx != null ? Number(el.dataset.extIdx) : -1;
      const overlayIdx = el.dataset.overlayIdx != null ? Number(el.dataset.overlayIdx) : -1;
      const mainSeg = Number.isInteger(mainIdx) && mainIdx >= 0 ? MaweBoot.DATA.segments[mainIdx] : null;
      const extensionSeg = Number.isInteger(extIdx) && extIdx >= 0 && extensionTrack
        ? extensionTrack.segments[extIdx] : null;
      const overlaySeg = Number.isInteger(overlayIdx) && overlayIdx >= 0
        ? getOverlayTrack()?.segments?.[overlayIdx] : null;
      // Search and count only columns actually shown when disabled cues are hidden.
      const shownMain = mainSeg && (!MaweDom.hideDisabled || !mainSeg.disabled) ? mainSeg : null;
      const shownExtension = extensionSeg && (!MaweDom.hideDisabled || !extensionSeg.disabled) ? extensionSeg : null;
      const shownOverlay = overlaySeg && (!MaweDom.hideDisabled || !overlaySeg.disabled) ? overlaySeg : null;
      const searchableText = [shownMain?.text, shownExtension?.text, shownOverlay?.text]
        .filter(Boolean).join('\n');
      if (refreshText && !el.classList.contains('editing')) {
        const mainTextEl = el.querySelector('.multi-cue-column.main .text');
        const extensionTextEl = el.querySelector('.multi-cue-column.extension .text');
        if (mainTextEl && mainSeg) setTextHtml(mainTextEl, mainSeg.text, trimmed);
        if (extensionTextEl && extensionSeg) setTextHtml(extensionTextEl, extensionSeg.text, trimmed);
        if (!mainTextEl && !extensionTextEl) {
          const textEl = el.querySelector('.text');
          if (textEl) setTextHtml(textEl, [mainSeg?.text, extensionSeg?.text, overlaySeg?.text].filter(Boolean).join('\n'), trimmed);
        }
      }
      if (extensionSeg?.text) newExtensionDrafts.delete(extensionSeg);
      // 独显副轨时，已清空的字幕仍保留行节点，但不占用可见行。
      const emptySecondaryRow = shownExtension && !shownExtension.text
        && el.classList.contains('multi-extension-cue') && !isNewExtensionDraft(shownExtension);
      if (emptySecondaryRow || (!shownMain && !shownExtension && !shownOverlay)) {
        el.classList.add('hidden');
        return;
      }
      let matched = !re || re.test(searchableText);
      if (re) re.lastIndex = 0;
      if (matched && MaweColorFilter.colorFilterSelection && !colorFilterSuspended()) {
        matched = MaweColorFilter.colorFilterSelection.has(effectiveCueColorKey(shownMain || shownExtension || shownOverlay));
      }
      const keepTemporaryVisible = filterOver
        && MaweSettings.EDITOR_SETTINGS.cueListKeepSplitVisible
        && cueElementHasTemporarySplitVisibility(el);
      if (matched && filterOver && !keepTemporaryVisible) {
        const count = (shownMain ? calcCharWidth(shownMain.text, MaweMultiSubtitleCore.getMainSubtitleSplitMode(shownMain)) : 0)
          + (shownExtension
            ? calcCharWidth(shownExtension.text, MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(extensionTrack, shownExtension))
            : 0)
          + (shownOverlay ? calcCharWidth(shownOverlay.text, MaweMultiSubtitleCore.getMainSubtitleSplitMode(shownOverlay)) : 0);
        matched = count > threshold;
      }
      el.classList.toggle('hidden', !matched);
      if (matched) visible++;

    });
    MaweDom.visibleCountEl.textContent = visible;
  } finally {
    restoreCueListRenderAnchor(cueListAnchor);
  }
}


  let searchDebounce = null;


  global.MaweSearch = Object.freeze({
    applySearch,
    markNewExtensionDraft,
    isNewExtensionDraft,
    get searchDebounce() { return searchDebounce; },
    set searchDebounce(v) { searchDebounce = v; },
  });
})(typeof window !== 'undefined' ? window : globalThis);
}

export function applySearch(...args) { return window.MaweSearch.applySearch(...args); }
export function isNewExtensionDraft(segment) { return window.MaweSearch.isNewExtensionDraft(segment); }
export function markNewExtensionDraft(segment) { return window.MaweSearch.markNewExtensionDraft(segment); }
