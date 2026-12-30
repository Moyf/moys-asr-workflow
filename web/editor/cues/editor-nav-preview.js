import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweGapPlayback } from '../media/editor-gap-playback.js';
import { MaweJklPlayback } from '../media/editor-jkl.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweAppearance } from '../styles/editor-appearance.js';
import { MaweContextMenus } from '../ui/editor-context-menus.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweInlineEdit } from './editor-inline-edit.js';
import { MaweSelection } from './editor-selection.js';
import { getCurrentCuePanelTarget } from './editor-cue-panel.js';
import { caretInfoFromPoint } from './editor-inline-edit.js';
import { isTextEditingTarget } from './editor-keyboard-targets.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { seekFromWaveform } from './editor-text-cleanup.js';

// 导航与预览：导航归属、拆分预览与 seek 状态。
// 由 split-cluster codemod 自 editor.js 拆出。
// 导航与预览：导航归属、拆分预览与 seek 状态。
// 由 split-cluster codemod 自 editor.js 拆出。

// === seek ===
let seekWarned = false;


let pendingMediaSeekTimeSec = null;




let cueListPointer = null;


// 最后一次指针按下所在的编辑区域：cue-list / waveform。
// Enter（原地编辑 vs 聚焦字幕编辑区）据此分发；指针坐标由 cueListPointer /
// lastPointerPos 提供，两者独立更新、互不替代。
let lastEditRegion = null;


let navigationOwner = null;


let lastPointerPos = null;


let cueSplitPreviewEl = null;


let cueSplitPreviewFrame = 0;


let cueSplitPreviewRequest = null;


export function navigationOwnerForTarget(target) {
  if (!(target instanceof Element)) return null;
  if (target.closest('.cue')) return 'cue-list';
  if (target.closest('.player-stage, #media-controls, .waveform-row, #waveform-scroll')) {
    return 'waveform/player';
  }
  return null;
}


export function updateNavigationOwner(event) {
  const owner = navigationOwnerForTarget(event.target);
  if (owner) navigationOwner = owner;
}



export function hideCueSplitPreview() {
  if (cueSplitPreviewFrame) {
    cancelAnimationFrame(cueSplitPreviewFrame);
    cueSplitPreviewFrame = 0;
  }
  cueSplitPreviewRequest = null;
  cueSplitPreviewEl?.remove();
  cueSplitPreviewEl = null;
}



export function scheduleCueSplitPreview(idx, clientX, clientY, kind = 'main', trackId = null) {
  cueSplitPreviewRequest = { idx, clientX, clientY, kind, trackId };
  if (cueSplitPreviewFrame) return;
  cueSplitPreviewFrame = requestAnimationFrame(() => {
    cueSplitPreviewFrame = 0;
    const request = cueSplitPreviewRequest;
    cueSplitPreviewRequest = null;
    const isExtension = request?.kind === 'extension';
    const selected = isExtension ? MaweSelection.selectedExtensionIdxs : MaweSelection.selectedIdxs;
    if (!request || selected.size !== 1 || !selected.has(request.idx)) {
      hideCueSplitPreview();
      return;
    }
    const track = isExtension ? MaweMultiSubtitleCore.getExtensionTrack(request.trackId) : null;
    const cue = isExtension
      ? MaweCoreState.container.querySelector(
        `.multi-cue-column.extension[data-ext-idx="${request.idx}"], `
          + `.multi-extension-cue[data-ext-idx="${request.idx}"]`,
      )
      : MaweCoreState.container.querySelector(`.cue[data-idx="${request.idx}"]`);
    const segment = isExtension ? track?.segments?.[request.idx] : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[request.idx];
    const textEl = cue?.querySelector('.text');
    const text = String(segment?.text || '');
    if (!cue || !segment || !textEl || text.length < 2 || segment.end - segment.start < 200) {
      hideCueSplitPreview();
      return;
    }
    const info = caretInfoFromPoint(textEl, request.clientX, request.clientY);
    if (!info || info.offset <= 0 || info.offset >= text.length) {
      hideCueSplitPreview();
      return;
    }
    const cueRect = cue.getBoundingClientRect();
    // 光条挂在 .cue 上，而 caret 的坐标是 viewport 坐标；扣除 .cue 的左边框，
    // 才能把 marker 的中心放回真正的字符边界。
    const left = Math.max(0, Math.min(cueRect.width, info.rect.left - cueRect.left - cue.clientLeft));
    if (!cueSplitPreviewEl || cueSplitPreviewEl.parentElement !== cue) {
      cueSplitPreviewEl?.remove();
      cueSplitPreviewEl = document.createElement('span');
      cueSplitPreviewEl.className = 'cue-split-preview';
      cueSplitPreviewEl.setAttribute('aria-hidden', 'true');
      cue.appendChild(cueSplitPreviewEl);
    }
    cueSplitPreviewEl.style.left = `${left}px`;
  });
}



export function waveformPointerContext() {
  if (!lastPointerPos) return null;
  const timeMs = MaweCoreState.waveformEditor?.timeMsAtPoint?.(lastPointerPos.x, lastPointerPos.y);
  if (!Number.isFinite(timeMs)) return null;
  const track = MaweCoreState.waveformEditor?.trackAtPoint?.(lastPointerPos.x, lastPointerPos.y) || 'main';
  return {
    ...lastPointerPos,
    timeMs,
    track,
    trackId: track === 'extension' ? MaweMultiSubtitleCore.getActiveExtensionTrack()?.id || null : null,
  };
}



export function keyboardOperationReference() {
  const pointer = waveformPointerContext();
  const target = getCurrentCuePanelTarget();
  return MaweAppearance.GEO_UTILS.resolveKeyboardOperationReference(
    MaweSettings.EDITOR_SETTINGS.keyboardOperationReference,
    {
      pointer,
      playheadTarget: {
        ...(target || { kind: 'main', trackId: null }),
        timeMs: Math.round(MaweMediaPlayback.timelineTimeMs()),
      },
    },
  );
}



// Z/X 使用最后主动选择的轨道；空选区始终命中主轨。
export function getPointerBoundaryEditTarget(context) {
  if (!context) return null;
  const selection = MaweState.selection;
  const refs = selection.getSelectedCueRefs();
  const track = selection.getCurrentTrack();
  if (!track) return null;
  const kind = track.role === 'secondary' ? 'extension' : track.role;
  if (!['main', 'extension', 'overlay'].includes(kind)) return null;
  const selected = refs.filter((ref) => ref.track_id === track.id);
  if (!refs.length) {
    const index = MaweContextMenus.findWaveformCueAtTime(context.timeMs, track.segments);
    return index >= 0 && track.segments[index]
      ? { kind, index, trackId: track.id, track, segment: track.segments[index] } : null;
  }
  if (selected.length !== 1) return null;
  const current = selection.getCurrentCueRef();
  if (!current || current.track_id !== track.id || current.segment_id !== selected[0].segment_id) return null;
  const index = track.segments.findIndex((segment) => segment.id === current.segment_id);
  if (index < 0) return null;
  const target = { kind, index, trackId: track.id, track, segment: track.segments[index] };
  if (refs.length === 1) return target;
  // Only a linked main/secondary pair can act as one logical cue. An
  // explicitly selected overlay can share that boundary as well.
  const targets = [];
  const kinds = new Set();
  for (const ref of refs) {
    const owner = ref.track_id === track.id ? track : MaweBoot.DATA.tracks.find(item => item.id === ref.track_id);
    if (!owner || kinds.has(owner.role)) return null;
    kinds.add(owner.role);
    const i = owner.segments.findIndex(segment => segment.id === ref.segment_id);
    if (i < 0) return null;
    // Choosing the secondary alone must not move the highlighted primary.
    if (owner.role === 'main' && selection.isPassiveMain(i)) continue;
    targets.push({ kind: owner.role === 'secondary' ? 'extension' : owner.role, index: i });
  }
  const primary = targets.find(item => item.kind === 'main');
  if (primary && kinds.has('secondary')) {
    const partner = MaweMultiSubtitleCore.bindingForMainIndex(primary.index)?.target;
    if (!partner || !refs.some(ref => ref.track_id === partner.track_id && ref.segment_id === partner.segment_id)) return null;
  }
  // A click on an already highlighted secondary changes the active side
  // without discarding any earlier explicit primary selection.
  if (kind === 'extension' && primary && MaweSettings.EDITOR_SETTINGS.selectBoundSubtitlePair) {
    targets.splice(targets.indexOf(primary), 1);
  }
  if (!targets.some(item => item.kind === kind && item.index === index)) return null;
  return targets.length === 1 ? target : { ...target, targets };
}

// Z/X 共用各轨合法区间的交集。同轨选中多条时不改动。
export function handlePointerBoundaryShortcut(event, edge) {
  if (document.getElementById('wrap-chars-modal')?.classList.contains('show')) return;
  if (event.key !== (edge === 'start' ? 'z' : 'x')
      && event.key !== (edge === 'start' ? 'Z' : 'X')) return;
  if (event.repeat || MaweInlineEdit.editingState || MaweInlineEdit.extensionEditingState || isTextEditingTarget(event)) return;
  const active = /** @type {HTMLElement} */ (document.activeElement);
  if (active && (
    active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'
      || active.tagName === 'SELECT' || active.isContentEditable
  )) return;
  if (MaweDom.textProcessModal.classList.contains('show') || MaweDom.stickerModal.classList.contains('show')
      || MaweDom.stickerPreviewModal.classList.contains('show') || MaweDom.projectMediaModal.classList.contains('show')
      || MaweDom.multiSubtitleSplitModal?.classList.contains('show')
      || MaweDom.multiSubtitleImportModal?.classList.contains('show')
      || MaweDom.ctxmenu.classList.contains('show')) return;
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;

  const reference = keyboardOperationReference();
  const context = reference ? { ...reference } : null;
  const target = getPointerBoundaryEditTarget(context);
  if (!reference || !target || !MaweCoreState.waveformEditor?.setCueBoundaryToTime) {
    if (!reference) MaweHint.flashHint(MAWE_I18N.t('ui.no.valid.shortcut.timebase.is.available'), 'invalid');
    return;
  }
  if (!MaweCoreState.waveformEditor.setCueBoundaryToTime(context.timeMs, edge, target.kind, target.index, target.targets)) return;
  event.preventDefault();
  event.stopPropagation();
}



export function hoveredSelectedCueContext() {
  if (!cueListPointer) return null;
  const isExtension = cueListPointer.kind === 'extension';
  const selected = isExtension ? MaweSelection.selectedExtensionIdxs : MaweSelection.selectedIdxs;
  if (!selected.has(cueListPointer.idx)) return null;
  const track = isExtension ? MaweMultiSubtitleCore.getExtensionTrack(cueListPointer.trackId) : null;
  const el = isExtension
    ? MaweCoreState.container.querySelector(
      `.multi-cue-column.extension[data-ext-idx="${cueListPointer.idx}"], `
        + `.multi-extension-cue[data-ext-idx="${cueListPointer.idx}"]`,
    )
    : MaweCoreState.container.querySelector(`.cue[data-idx="${cueListPointer.idx}"]`);
  if (!el || !el.matches(':hover')) return null;
  const caret = caretInfoFromPoint(el.querySelector('.text'), cueListPointer.x, cueListPointer.y);
  return { ...cueListPointer, el, track, offset: caret?.offset ?? null, caretRect: caret?.rect ?? null };
}



export function seekCurrentCueBoundary(boundary) {
  const target = getCurrentCuePanelTarget();
  const timeMs = Number(target?.segment?.[boundary]);
  if (!target || !Number.isFinite(timeMs)) return false;
  const waveform = MaweCoreState.waveformEditor;
  if (waveform?.durationMs && (!MaweMediaPlayback.hasLoadedMedia()
      || timeMs > MaweCoreState.player.duration * 1000)) {
    seekFromWaveform(timeMs / 1000);
    waveform.revealTime(timeMs, true);
    return true;
  }
  MaweJklPlayback.stopJklReversePlayback({ render: false });
  MaweGapPlayback?.cancelPendingPlayback();
  MaweCoreState.player.pause();
  return MaweMediaPlayback.seekMediaTo(timeMs / 1000);
}

export const MaweNavPreview = {
  seekCurrentCueBoundary,
  get seekWarned() { return seekWarned; },
  set seekWarned(v) { seekWarned = v; },
  get pendingMediaSeekTimeSec() { return pendingMediaSeekTimeSec; },
  set pendingMediaSeekTimeSec(v) { pendingMediaSeekTimeSec = v; },
  get cueListPointer() { return cueListPointer; },
  set cueListPointer(v) { cueListPointer = v; },
  get lastEditRegion() { return lastEditRegion; },
  set lastEditRegion(v) { lastEditRegion = v; },
  get navigationOwner() { return navigationOwner; },
  set navigationOwner(v) { navigationOwner = v; },
  get lastPointerPos() { return lastPointerPos; },
  set lastPointerPos(v) { lastPointerPos = v; },
  get cueSplitPreviewEl() { return cueSplitPreviewEl; },
  set cueSplitPreviewEl(v) { cueSplitPreviewEl = v; },
  get cueSplitPreviewFrame() { return cueSplitPreviewFrame; },
  set cueSplitPreviewFrame(v) { cueSplitPreviewFrame = v; },
  get cueSplitPreviewRequest() { return cueSplitPreviewRequest; },
  set cueSplitPreviewRequest(v) { cueSplitPreviewRequest = v; },
  navigationOwnerForTarget,
  updateNavigationOwner,
  hideCueSplitPreview,
  scheduleCueSplitPreview,
  waveformPointerContext,
  keyboardOperationReference,
  getPointerBoundaryEditTarget,
  handlePointerBoundaryShortcut,
  hoveredSelectedCueContext
};
Object.freeze(MaweNavPreview);
