import { MaweBoot } from '../boot/editor-boot.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSelection } from './editor-selection.js';
import { getCurrentCuePanelTarget } from './editor-cue-panel.js';
export let MaweCueListAnchor;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { isHiddenDisabled, selectOnly, selectOnlyExtension } from './editor-selection.js';
import { beginEditorSpan, endEditorSpan } from '../ui/editor-performance-diagnostics.js';

// 列表滚动锚点：可视区bounds、锚点捕获与恢复补偿。
// 由 split-cluster codemod 自 editor.js 拆出。
// 列表滚动锚点：可视区bounds、锚点捕获与恢复补偿。
// 由 split-cluster codemod 自 editor.js 拆出。

export function initMaweCueListAnchor() {
  // === 滚动 ===
  function cueListVisibleBounds() {
    const containerRect = MaweCoreState.container.getBoundingClientRect();
    const toolbar = MaweCoreState.container.querySelector(':scope > .cue-list-toolbar');
    const toolbarRect = toolbar?.getBoundingClientRect();
    const top = toolbarRect
      ? Math.min(containerRect.bottom, Math.max(containerRect.top, toolbarRect.bottom))
      : containerRect.top;
    return { containerRect, top, bottom: containerRect.bottom };
  }



  function invalidateCueListVisualAnchorRestore({ preserveLayoutAnchor = false } = {}) {
    const previousAnchor = cueListScroll.layoutAnchor;
    cueListScroll.generation += 1;
    cancelAnimationFrame(cueListScroll.frame);
    cueListScroll.frame = 0;
    cueListScroll.owner = null;
    cueListScroll.mutationAnchor = null;
    if (!preserveLayoutAnchor) cueListScroll.layoutAnchor = null;
    else queueMicrotask(() => {
      // 同一个输入事件里的新编辑可以承接尚未稳定的阅读位置；单纯点击、
      // 输入等没有启动新布局操作时，不留下可在以后重新夺权的旧锚点。
      if (!cueListScroll.owner && cueListScroll.layoutAnchor === previousAnchor) cueListScroll.layoutAnchor = null;
    });
    // 同时停止浏览器尚未完成的原生滚动动画。
    MaweCoreState.container.scrollTo({ top: MaweCoreState.container.scrollTop, behavior: 'instant' });
  }



  const anchorRows = new WeakMap();
  function rowsNearViewport(top, bottom) {
    const container = MaweCoreState.container;
    // In single-column flow the visible rows form a range. Read live children
    // so reordering, replacement and variable heights need no index invalidation.
    const children = container.children;
    if (children?.length > 64 && container.lastElementChild?.classList.contains('cue')) {
      let lo = 0, hi = children.length;
      // The dock handle, toolbar and empty-state node precede the rows.
      while (lo < hi && !children[lo].classList.contains('cue')) lo++;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const element = children[mid];
        if (!element.classList.contains('cue')) break;
        const rect = element.getBoundingClientRect();
        if (!(rect.height > 0)) break;
        if (rect.bottom <= top) lo = mid + 1;
        else hi = mid;
      }
      // A filtered row, toolbar or unexpected structure keeps the old path.
      if (lo === hi) {
        const visible = [];
        for (let i = lo; i < children.length; ++i) {
          const row = children[i];
          if (!row.classList.contains('cue')) break;
          const rect = row.getBoundingClientRect();
          if (rect.top >= bottom) return visible;
          if (rect.height > 0 && !row.classList.contains('hidden')) visible.push(row);
          if (i + 1 === children.length) return visible;
        }
        if (lo === children.length) return [];
      }
    }
    const batches = container.querySelectorAll(':scope > .cue-list-batch');
    if (!batches.length) return [...container.querySelectorAll('.cue:not(.hidden)')];
    const rows = [];
    for (const batch of batches) {
      const bounds = batch.getBoundingClientRect();
      if (bounds.bottom > top && bounds.top < bottom) {
        rows.push(...batch.querySelectorAll('.cue:not(.hidden)'));
      }
    }
    return rows;
  }

  function captureCueListVisualAnchor(cueEl, visibleRows = undefined) {
    if (!cueEl?.isConnected || cueEl.classList.contains('hidden')) return null;
    const { containerRect, top, bottom } = cueListVisibleBounds();
    const rect = cueEl.getBoundingClientRect();
    if (!Number.isFinite(rect.top)) return null;
    const pending = cueListScroll.layoutAnchor;
    const pendingRow = pending && (findCueListRenderAnchor(pending)
      || findCueListRenderAnchor(pending, { replacement: true }));
    // 快速连续编辑时，下一次事务承接上一轮的目标视口，而不是把懒布局
    // 尚未补偿的中间位置当作新的基准。用户导航/滚动已在输入入口清除此值。
    const correction = pendingRow
      ? pending.top - (pendingRow.getBoundingClientRect().top - containerRect.top) : 0;
    const anchor = {
      ...cueListIdentity(cueEl), top: rect.top - containerRect.top + correction,
      scrollTop: MaweCoreState.container.scrollTop,
    };
    // 锚点被删除时，优先保持附近存活字幕自己的屏幕位置。
    const neighbors = (visibleRows ?? rowsNearViewport(top, bottom))
      .filter(element => element !== cueEl)
      .map(element => ({ element, rect: element.getBoundingClientRect() }))
      .filter(entry => entry.rect.height > 0 && entry.rect.bottom > top && entry.rect.top < bottom)
      .sort((a, b) => Math.abs(a.rect.top - rect.top) - Math.abs(b.rect.top - rect.top))
      .map(entry => ({ ...cueListIdentity(entry.element), top: entry.rect.top - containerRect.top + correction }));
    const result = { ...anchor, neighbors };
    anchorRows.set(result, cueEl);
    return result;
  }



  function captureVisibleCueListVisualAnchor(cueEl) {
    if (!cueEl?.isConnected || cueEl.classList.contains('hidden')) return null;
    const rect = cueEl.getBoundingClientRect();
    const { top, bottom } = cueListVisibleBounds();
    if (rect.bottom <= top || rect.top >= bottom) return null;
    return captureCueListVisualAnchor(cueEl);
  }



  function captureCueListRenderAnchor() {
    if (!MaweCoreState.container?.isConnected) return null;
    const pending = cueListScroll.layoutAnchor;
    const pendingRow = pending && (findCueListRenderAnchor(pending)
      || findCueListRenderAnchor(pending, { replacement: true }));
    if (pendingRow) return captureCueListVisualAnchor(pendingRow);
    const { top, bottom } = cueListVisibleBounds();
    const candidates = rowsNearViewport(top, bottom);
    const visible = candidates.filter(element => {
      const rect = element.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > top && rect.top < bottom;
    });
    // 使用旧 DOM 的选区而不是可能已改变身份的面板下标。
    const cue = visible.find(element => element.matches('.selected, .selected-extension')
      || element.querySelector('.selected')) || visible.find(element => element.getBoundingClientRect().top >= top)
      || visible[0];
    return captureCueListVisualAnchor(cue, visible) || { scrollTop: MaweCoreState.container.scrollTop };
  }



  function findCueListRenderAnchor(anchor, { replacement = false } = {}) {
    if (!anchor?.segmentId) return null;
    const cached = anchorRows.get(anchor);
    if (!replacement && cached?.isConnected && MaweCoreState.container.contains(cached)
        && !cached.classList.contains('hidden')) {
      const identity = cueListIdentity(cached, anchor.kind);
      if (identity.kind === anchor.kind && identity.trackId === anchor.trackId
          && identity.segmentId === anchor.segmentId) return cached;
    }
    return [...MaweCoreState.container.querySelectorAll('.cue:not(.hidden)')].find(element => {
      const identity = cueListIdentity(element, anchor.kind);
      return identity.kind === anchor.kind && identity.trackId === anchor.trackId
        && (identity.segmentId === anchor.segmentId
          || (replacement && identity.start === anchor.start));
    }) || null;
  }



  function restoreCueListRenderAnchor(anchor) {
    if (!anchor) return;
    // B 的左段和 C 的首段承接原起点；撤销时同样按这一语义回到源句。
    let cue = findCueListRenderAnchor(anchor) || findCueListRenderAnchor(anchor, { replacement: true });
    let target = anchor;
    if (!cue) {
      for (const neighbor of anchor.neighbors || []) {
        cue = findCueListRenderAnchor(neighbor)
          || findCueListRenderAnchor(neighbor, { replacement: true });
        if (cue) { target = { ...anchor, ...neighbor }; break; }
      }
    }
    restoreCueListVisualAnchor(cue, target);
  }



  function restoreCueListVisualAnchor(cueEl, anchor, owner = 'restore', measureFollow = false) {
    invalidateCueListVisualAnchorRestore();
    cueListScroll.playbackKey = playbackCueListKey();
    const generation = cueListScroll.generation;
    cueListScroll.owner = owner;
    cueListScroll.layoutAnchor = owner === 'restore' ? anchor : null;
    const maxFrames = 12;
    let frameCount = 0;
    const restore = () => {
      if (generation !== cueListScroll.generation) return;
      // The first follow frame is included in the caller's synchronous span.
      const timing = measureFollow && frameCount > 0 ? beginEditorSpan() : undefined;
      if (cueEl?.isConnected && !cueEl.classList.contains('hidden') && Number.isFinite(anchor?.top)) {
        const { containerRect, top, bottom } = cueListVisibleBounds();
        const rect = cueEl.getBoundingClientRect();
        // 文字不得被 sticky 工具栏盖住；行顶部留白可以在工具栏下，避免
        // 把本来可读的边缘行无谓推移几个像素。内容不足时交给浏览器最小限幅。
        const paddingTop = Math.max(0, Number.parseFloat(getComputedStyle(cueEl).paddingTop) || 0);
        const targetTop = Math.max(top - containerRect.top - paddingTop,
          Math.min(anchor.top, bottom - containerRect.top - 1));
        const delta = rect.top - containerRect.top - targetTop;
        if (Number.isFinite(delta) && Math.abs(delta) > 0.5) {
          MaweCoreState.container.scrollTo({ top: MaweCoreState.container.scrollTop + delta, behavior: 'instant' });
        }
      } else if (Number.isFinite(anchor?.scrollTop)) {
        MaweCoreState.container.scrollTo({ top: anchor.scrollTop, behavior: 'instant' });
      }
      // 即使当前帧被边界限幅，也继续这个有界布局窗口。后续行高回填后
      // 滚动范围可能恢复；用户输入通过 generation 取消，而非猜测 scrollTop。
      if (cueEl?.isConnected && ++frameCount < maxFrames) cueListScroll.frame = requestAnimationFrame(restore);
      else { cueListScroll.frame = 0; cueListScroll.owner = null; cueListScroll.layoutAnchor = null; }
      if (timing !== undefined) endEditorSpan('cue-list-follow', timing);
    };
    restore();
  }



  function scrollCueToCenter(cueEl, { owner = 'navigate', measureFollow = false } = {}) {
    if (!cueEl || cueEl.classList.contains('hidden')) return;
    invalidateCueListVisualAnchorRestore();
    const { containerRect, top, bottom } = cueListVisibleBounds();
    const rect = cueEl.getBoundingClientRect();
    const inset = Math.min(120, Math.max(48, (bottom - top) * 0.2));
    if (rect.top >= top + inset && rect.bottom <= bottom - inset) return;
    restoreCueListVisualAnchor(cueEl, {
      top: top - containerRect.top + Math.max(0, (bottom - top - rect.height) / 2),
    }, owner, measureFollow);
  }


  function scrollCueIntoViewIfNeeded(cueEl, { owner = 'navigate', measureFollow = owner === 'follow' } = {}) {
    if (!cueEl || cueEl.classList.contains('hidden')) return;
    const timing = measureFollow ? beginEditorSpan() : undefined;
    const { top, bottom } = cueListVisibleBounds();
    const rect = cueEl.getBoundingClientRect();
    if (rect.top < top || rect.bottom > bottom) scrollCueToCenter(cueEl, { owner, measureFollow });
    if (timing !== undefined) endEditorSpan('cue-list-follow', timing);
  }



  // 三种滚动共用一个可取消的操作：布局恢复、主动导航、播放跟随。
  // scroll 事件本身不表示用户输入，懒布局和浏览器边界限制也会触发它。
  const cueListScroll = { generation: 0, frame: 0, owner: null, following: true, playbackKey: null, mutationAnchor: null, layoutAnchor: null };


  const cueListFollowButton = document.getElementById('cue-list-follow');



  function setCueListFollowing(enabled) {
    cueListScroll.following = enabled;
    if (!cueListFollowButton) return;
    const label = enabled ? MAWE_I18N.t('ui.following.2') : MAWE_I18N.t('ui.resume.following');
    const hint = enabled
      ? MAWE_I18N.t('ui.the.list.follows.the.current.subtitle.during.playback.manual')
      : MAWE_I18N.t('ui.locate.the.current.subtitle.and.resume.following');
    cueListFollowButton.textContent = label;
    cueListFollowButton.title = hint;
    cueListFollowButton.setAttribute('aria-label', label);
    cueListFollowButton.setAttribute('aria-pressed', String(enabled));
  }



  setCueListFollowing(cueListScroll.following);


  function interruptCueListFollowing() {
    MaweCueListAnchor.invalidateCueListVisualAnchorRestore();
    setCueListFollowing(false);
  }



  function setCueListIdentity(element, segment, track = null) {
    // 身份写在渲染时的 DOM 上；splice / history 后不能再拿旧下标读新数据。
    const prefix = track ? 'ext' : 'main';
    element.dataset[`${prefix}Id`] = segment.id;
    element.dataset[`${prefix}Start`] = String(segment.start);
    if (track) element.dataset.trackId = track.id;
  }



  function cueListIdentity(element, kind = MaweCuePanelState.currentCuePanelKind) {
    const extension = (kind === 'extension' && element.dataset.extId) || !element.dataset.mainId;
    return {
      kind: extension ? 'extension' : 'main',
      segmentId: extension ? element.dataset.extId : element.dataset.mainId,
      trackId: extension ? element.dataset.trackId : null,
      start: Number(extension ? element.dataset.extStart : element.dataset.mainStart),
    };
  }



  function rememberCueListMutation() {
    const anchor = MaweCueListAnchor.captureCueListRenderAnchor();
    cueListScroll.mutationAnchor = anchor;
    // 只交给同一个同步编辑事务，未重绘的原地改字不会留下过时视口。
    queueMicrotask(() => {
      if (cueListScroll.mutationAnchor === anchor) cueListScroll.mutationAnchor = null;
    });
  }



  function playbackCueListElement() {
    const timeMs = MaweMediaPlayback.timelineTimeMs();
    if (MaweMultiSubtitleCore.multiSubtitleVisible() && MaweBoot.DATA.bilingual.display_mode === 'extension') {
      const segment = MawePlaybackLoop.extensionSegmentAtTime(timeMs);
      return segment ? MaweCueListAnchor.findCueListRenderAnchor({ kind: 'extension', segmentId: segment.id,
        trackId: MaweMultiSubtitleCore.getActiveExtensionTrack()?.id }) : null;
    }
    const index = MawePlaybackLoop.findActive(timeMs);
    return index >= 0 ? MaweCoreState.container.querySelector(`.cue[data-idx="${index}"]`) : null;
  }



  function playbackCueListKey() {
    const element = playbackCueListElement();
    if (!element) return null;
    const identity = cueListIdentity(element,
      MaweBoot.DATA.bilingual.display_mode === 'extension' ? 'extension' : 'main');
    return `${identity.kind}:${identity.trackId || ''}:${identity.segmentId}`;
  }



  function resumeCueListFollowing() {
    MaweCueListAnchor.invalidateCueListVisualAnchorRestore();
    setCueListFollowing(true);
    MaweCueListAnchor.scrollCueIntoViewIfNeeded(playbackCueListElement(), { owner: 'navigate', measureFollow: true });
  }



  function renderedCueBoundaryTarget(target, boundary) {
    const selector = target?.kind === 'extension'
      ? '.multi-dual-cue[data-ext-idx], .multi-extension-cue[data-ext-idx]'
      : '.cue[data-idx], .multi-dual-cue[data-main-idx]';
    const track = target?.kind === 'extension' ? target.track : 'main';
    // A bilingual row can repeat an index. Keep the order of first occurrences.
    const seen = new Set();
    let index;
    for (const cue of MaweCoreState.container.querySelectorAll(selector)) {
      if (cue.classList.contains('hidden')) continue;
      const candidate = Number(target?.kind === 'extension'
        ? cue.dataset.extIdx
        : cue.dataset.idx ?? cue.dataset.mainIdx);
      if (!Number.isInteger(candidate) || seen.has(candidate) || isHiddenDisabled(candidate, track)) continue;
      index = candidate;
      if (boundary === 'first') break;
      seen.add(candidate);
    }
    if (!Number.isInteger(index)) return null;
    const cue = MaweCoreState.container.querySelector(
      target?.kind === 'extension'
        ? `.multi-dual-cue[data-ext-idx="${index}"], .multi-extension-cue[data-ext-idx="${index}"]`
        : `.cue[data-idx="${index}"], .multi-dual-cue[data-main-idx="${index}"]`,
    );
    return cue ? { cue, index } : null;
  }



  function navigateCueListBoundary(key) {
    const target = getCurrentCuePanelTarget();
    if (!target) return false;
    const boundary = renderedCueBoundaryTarget(target, key === 'Home' ? 'first' : 'last');
    if (!boundary) return false;
    interruptCueListFollowing();
    if (target.kind === 'extension') {
      selectOnlyExtension(boundary.index, target.track);
      MaweSelection.lastClickedExtensionIdx = boundary.index;
    } else {
      selectOnly(boundary.index);
      MaweSelection.lastClickedIdx = boundary.index;
    }
    MaweCueListAnchor.scrollCueToCenter(boundary.cue);
    return true;
  }

  MaweCueListAnchor = Object.freeze({
    cueListScroll,
    cueListFollowButton,
    setCueListFollowing,
    interruptCueListFollowing,
    setCueListIdentity,
    cueListIdentity,
    rememberCueListMutation,
    playbackCueListElement,
    playbackCueListKey,
    resumeCueListFollowing,
    renderedCueBoundaryTarget,
    navigateCueListBoundary,
    cueListVisibleBounds,
    invalidateCueListVisualAnchorRestore,
    captureCueListVisualAnchor,
    captureVisibleCueListVisualAnchor,
    captureCueListRenderAnchor,
    findCueListRenderAnchor,
    restoreCueListRenderAnchor,
    restoreCueListVisualAnchor,
    scrollCueToCenter,
    scrollCueIntoViewIfNeeded
  });
}

export function setCueListFollowing(...args) { return MaweCueListAnchor.setCueListFollowing(...args); }
export function interruptCueListFollowing(...args) { return MaweCueListAnchor.interruptCueListFollowing(...args); }
export function setCueListIdentity(...args) { return MaweCueListAnchor.setCueListIdentity(...args); }
export function cueListIdentity(...args) { return MaweCueListAnchor.cueListIdentity(...args); }
export function rememberCueListMutation(...args) { return MaweCueListAnchor.rememberCueListMutation(...args); }
export function playbackCueListElement(...args) { return MaweCueListAnchor.playbackCueListElement(...args); }
export function playbackCueListKey(...args) { return MaweCueListAnchor.playbackCueListKey(...args); }
export function resumeCueListFollowing(...args) { return MaweCueListAnchor.resumeCueListFollowing(...args); }
export function renderedCueBoundaryTarget(...args) { return MaweCueListAnchor.renderedCueBoundaryTarget(...args); }
export function navigateCueListBoundary(...args) { return MaweCueListAnchor.navigateCueListBoundary(...args); }
export function cueListVisibleBounds(...args) { return MaweCueListAnchor.cueListVisibleBounds(...args); }
export function invalidateCueListVisualAnchorRestore(...args) { return MaweCueListAnchor.invalidateCueListVisualAnchorRestore(...args); }
export function captureCueListVisualAnchor(...args) { return MaweCueListAnchor.captureCueListVisualAnchor(...args); }
export function captureVisibleCueListVisualAnchor(...args) { return MaweCueListAnchor.captureVisibleCueListVisualAnchor(...args); }
export function captureCueListRenderAnchor(...args) { return MaweCueListAnchor.captureCueListRenderAnchor(...args); }
export function findCueListRenderAnchor(...args) { return MaweCueListAnchor.findCueListRenderAnchor(...args); }
export function restoreCueListRenderAnchor(...args) { return MaweCueListAnchor.restoreCueListRenderAnchor(...args); }
export function restoreCueListVisualAnchor(...args) { return MaweCueListAnchor.restoreCueListVisualAnchor(...args); }
export function scrollCueToCenter(...args) { return MaweCueListAnchor.scrollCueToCenter(...args); }
export function scrollCueIntoViewIfNeeded(...args) { return MaweCueListAnchor.scrollCueIntoViewIfNeeded(...args); }
