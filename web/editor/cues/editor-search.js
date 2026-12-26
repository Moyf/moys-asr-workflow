import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweColorFilter } from './editor-color-filter.js';
import { buildSearchRegex, calcCharWidth, cueElementHasTemporarySplitVisibility, getCharCountThreshold, setTextHtml } from './editor-cue-elements.js';
import { captureCueListRenderAnchor, restoreCueListRenderAnchor } from './editor-cue-list-anchor.js';
import { colorFilterSuspended, effectiveCueColorKey, speakerMatches } from './editor-color-filter.js';
import { getOverlayTrack } from './overlay-track.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// 新建副字幕在首次输入前仍可编辑。草稿只跟随当前字幕对象，不写入工程。
const newExtensionDrafts = new WeakSet();

export function markNewExtensionDraft(segment) {
  if (!segment.text) newExtensionDrafts.add(segment);
}

export function isNewExtensionDraft(segment) {
  return !segment.text && newExtensionDrafts.has(segment);
}

// 搜索：过滤应用与防抖。
  // === 搜索 ===
export function applySearch(query, { refreshText = true, preserveCueListScroll = true } = {}) {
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
      const mainSeg = Number.isInteger(mainIdx) && mainIdx >= 0 ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[mainIdx] : null;
      const extensionSeg = Number.isInteger(extIdx) && extIdx >= 0 && extensionTrack
        ? extensionTrack.segments[extIdx] : null;
      const overlaySeg = Number.isInteger(overlayIdx) && overlayIdx >= 0
        ? getOverlayTrack()?.segments?.[overlayIdx] : null;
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
      if (matched && MaweColorFilter.speakerFilterSelection) {
        matched = [shownMain, shownExtension, shownOverlay].some(segment => speakerMatches(segment));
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


export const MaweSearch = {
  applySearch,
  get searchDebounce() { return searchDebounce; },
  set searchDebounce(v) { searchDebounce = v; },
};
Object.freeze(MaweSearch);
