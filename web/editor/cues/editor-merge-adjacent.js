import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweAi } from '../ai/editor-wiring-ai.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweSelection } from './editor-selection.js';
import { mergeExtensionSegments, mergeSegments } from './editor-segment-ops.js';
import { getCurrentCuePanelTarget } from './editor-cue-panel.js';
import { getOverlayTrack, mergeOverlayCues, mergeOverlaySegments } from './overlay-track.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// UI callers opt in to quick edit. Batch and AI operations keep using the merge primitives.
export function mergeSubtitlesFromUser(indices, { kind = 'main', track = null, detachPanel = false, sourceIndex = null } = {}) {
  const waveform = MaweSettings.EDITOR_SETTINGS.quickEditAfterMerge ? MaweCoreState.waveformEditor : null;
  // Close any older popup before replacing its cue, whose ID the merge can reuse.
  if (waveform?.cueQuickEdit) waveform.closeCueQuickEdit();
  const onMerged = waveform && ((index, segment, caretOffset, seam) => {
    if (waveform !== MaweCoreState.waveformEditor || waveform.options.getSegments(kind)?.[index] !== segment) return;
    if (!waveform.firstVisibleCueBlock(kind, index, seam)) {
      // An end at the row boundary belongs to the row just before it.
      const reveal = seam?.edge === 'end' ? Math.max(0, seam.time - 1) : seam?.time ?? segment.start;
      waveform.revealTime(reveal, true, { behavior: 'instant' });
    }
    waveform.openCueQuickEditAtIndex(kind, index, null, caretOffset, seam);
  });
  if (kind === 'extension') return mergeExtensionSegments(indices, track, onMerged, sourceIndex);
  if (kind === 'overlay') {
    return detachPanel ? mergeOverlayCues(indices, onMerged, sourceIndex) : mergeOverlaySegments(indices, { onMerged, sourceIndex });
  }
  if (indices.length === 2 && MaweAi?.tryAutoMerge(indices, onMerged, sourceIndex)) return true;
  return mergeSegments(indices, onMerged, sourceIndex);
}

// 相邻字幕合并。
export function mergeAdjacentSubtitle(direction, target = getCurrentCuePanelTarget(), finishEdit = null) {
  const extension = target?.kind === 'extension';
  const overlay = target?.kind === 'overlay';
  const track = extension ? target.track : null;
  const segments = extension
    ? track?.segments || []
    : overlay ? (getOverlayTrack()?.segments || []) : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
  let index = Number.isInteger(target?.index) ? target.index : -1;
  if (index < 0) {
    const selected = extension ? MaweSelection.selectedExtensionIdxs
      : overlay ? MaweState.selection.indices('overlay') : MaweSelection.selectedIdxs;
    if (selected.size === 1) index = [...selected][0];
    else index = extension ? MaweSelection.lastClickedExtensionIdx
      : overlay ? MaweState.selection.overlayAnchor : MaweSelection.lastClickedIdx;
  }
  const neighbor = index + direction;
  if (!segments[index] || !segments[neighbor]) {
    MaweHint.flashHint(direction < 0 ? MAWE_I18N.t('ui.palette.no.previous') : MAWE_I18N.t('ui.palette.no.next'), 'warning');
    return false;
  }
  const indices = direction < 0 ? [neighbor, index] : [index, neighbor];
  finishEdit?.();
  return mergeSubtitlesFromUser(indices, { kind: target?.kind, track, sourceIndex: index }) !== false;
}
