import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrGapRemoveCore } from '../../shared/gap-remove-core.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCueElements } from '../cues/editor-cue-elements.js';
import { MaweCueListAnchor } from '../cues/editor-cue-list-anchor.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweExportSrt } from '../io/editor-export-srt.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweAppearance } from '../styles/editor-appearance.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweAssFrame } from '../styles/editor-wiring-ass-frame.js';
import { MaweAssStorageWiring } from '../styles/editor-wiring-ass-storage.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweGapPlayback } from './editor-gap-playback.js';
import { MaweMediaPlayback } from './editor-media-playback.js';
import { MaweStickerOverlay } from './editor-sticker-overlay.js';
import { getMaweDomPanels } from '../ui/editor-dom-panels.js';
import { getOverlayTrack, overlayTrackVisible } from '../cues/overlay-track.js';
import { applyAssSubtitlePreview, restoreCssSubtitlePreview } from '../styles/editor-wiring-ass-preview.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// 播放循环：活动字幕追踪、预览刷新与统一渲染帧。
  // === 当前行高亮 + overlay ===
let lastActive = -1;


  // 列表点击关闭自动滚动时，避免这次 seek 的同步 active 更新再次滚动列表；
  // 播放指针拖动期间也暂时保持列表位置，避免连续 seek 触发滚动布局。
let suppressCueListAutoScroll = false;


let waveformPlayheadDragging = false;


function findActiveSegmentIndex(segments, tMs, skipDisabled = false) {
  if (!Array.isArray(segments) || !segments.length || !Number.isFinite(Number(tMs))) return -1;
  let lo = 0;
  let hi = segments.length;
  const time = Number(tMs);
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const start = Number(segments[mid]?.start);
    if (Number.isFinite(start) && start <= time) lo = mid + 1;
    else hi = mid;
  }
  let index = lo - 1;
  if (skipDisabled) {
    while (index >= 0 && segments[index]?.disabled) index -= 1;
  }
  return index;
}



function findActive(tMs) {
  // 相邻字幕共用边界时，右侧字幕的 start 优先；处于时间间隙时保留
  // 前一条字幕作为当前项，和原有列表高亮语义一致。
  return findActiveSegmentIndex(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, tMs);
}



function isSubtitlePreviewActive(segment, tMs) {
  if (!segment || segment.disabled) return false;
  const start = Number(segment.start);
  const end = Number(segment.end);
  return Number.isFinite(start) && Number.isFinite(end) && tMs >= start && tMs < end;
}



function extensionSegmentAtTime(tMs, mainIndex = -1) {
  if (!MaweMultiSubtitleCore.multiSubtitleVisible()) return null;
  const bound = mainIndex >= 0 ? MaweMultiSubtitleCore.extensionForMainIndex(mainIndex) : null;
  if (isSubtitlePreviewActive(bound, tMs)) return bound;
  const segments = MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || [];
  const index = findActiveSegmentIndex(segments, tMs, true);
  const segment = index >= 0 ? segments[index] : null;
  return isSubtitlePreviewActive(segment, tMs) ? segment : null;
}



function previewGapAt(index, timeMs) {
  const state = MaweGapRemoveData.getGapRemoveData(false);
  const gap = MaweGapRemoveData.getGapRemoveGaps()[index];
  if (!state?.skip_playback || !gap || gap.removed === false
      || timeMs < gap.start || timeMs >= gap.end) {
    MaweCuePanelState.gapPreviewRange = null;
    return;
  }
  MaweCuePanelState.gapPreviewRange = { start: gap.start, end: gap.end };
  MaweGapPlayback?.refresh();
  MaweHint.flashHint(MAWE_I18N.t('ui.previewing.this.gap.skipping.resumes.when.the.playhead.leaves'));
}



function updateActiveCue(idx) {
const changed = idx !== lastActive;
if (changed && lastActive >= 0) {
const prev = MaweCoreState.container.querySelector(`.cue[data-idx="${lastActive}"]`);
if (prev) prev.classList.remove('active');
}
if (changed && idx >= 0) {
const cur = MaweCoreState.container.querySelector(`.cue[data-idx="${idx}"]`);
if (cur) {
cur.classList.add('active');
}
}
lastActive = idx;
if ((!MaweCoreState.player.paused || MaweMediaPlayback.isSubtitlePlaying)
 && MaweCueListAnchor.cueListScroll.following && !MaweCueListAnchor.cueListScroll.owner
&& !MaweInlineEdit.editingState && !MaweInlineEdit.extensionEditingState && document.activeElement !== MaweDom.cuePanelText
 && !suppressCueListAutoScroll && !waveformPlayheadDragging && !MaweMediaPlayback.isMediaScrubbing) {
const key = MaweCueListAnchor.playbackCueListKey();
if (key !== MaweCueListAnchor.cueListScroll.playbackKey) {
MaweCueListAnchor.cueListScroll.playbackKey = key;
MaweCueListAnchor.scrollCueIntoViewIfNeeded(MaweCueListAnchor.playbackCueListElement(), { owner: 'follow' });
}
}
}



function applyGapPlaybackSkip(skippedGap, player) {
  return MaweGapPlayback?.update(player, skippedGap) === true;
}

function updatePlaybackFrame() {
  const tMs = MaweMediaPlayback.timelineTimeMs();
  if (MaweCuePanelState.gapPreviewRange && (tMs < MaweCuePanelState.gapPreviewRange.start || tMs >= MaweCuePanelState.gapPreviewRange.end)) {
    MaweCuePanelState.gapPreviewRange = null;
  }
  if (!MaweMediaPlayback.isSubtitlePlaying) {
    const gapState = MaweGapRemoveData.getGapRemoveData(false);
    const skippedGap = AsrGapRemoveCore.getGapPlaybackSkip(
      MaweGapRemoveData.getRemovedGapRanges(),
      tMs,
      {
        skipPlayback: gapState?.skip_playback === true && !MaweMediaPlayback.isAuditioning,
        isPlaying: !MaweCoreState.player.paused,
        previewRange: MaweCuePanelState.gapPreviewRange,
      },
    );
    if (applyGapPlaybackSkip(skippedGap, MaweCoreState.player)) return;
  }
  const nowLabel = MaweCueElements.fmtShort(tMs);
  if (MaweDom.nowEl.textContent !== nowLabel) MaweDom.nowEl.textContent = nowLabel;
  const idx = findActive(tMs);
  updateActiveCue(idx);
  refreshSubtitlePreview(tMs, idx);
  MaweCoreState.waveformEditor?.updatePlayback();
}



function refreshSubtitlePreview(tMs = MaweMediaPlayback.timelineTimeMs(), idx = findActive(tMs)) {
  if (refreshHtmlSubtitlePreview(tMs)) {
    MaweAssFrame?.syncPreview();
    MaweStickerOverlay.renderStickerOverlay(tMs);
    return;
  }
  // 编辑字幕文本时只刷新播放器预览，避免每输入一个字都触发字幕列表的自动滚动。
  const sourceSegment = idx >= 0 ? AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[idx] : null;
  const seg = sourceSegment
    ? MaweExportSrt.cleanupPreviewSegment(sourceSegment)
    : null;
  const policy = AsrEditorUtils.TrackPolicy;
  const mainVisible = policy.isTrackEnabled(AsrEditorUtils.getMainTrack(MaweBoot.DATA), 'preview')
    && !!MaweDom.overlayToggle.checked && isSubtitlePreviewActive(seg, tMs);
  const extension = extensionSegmentAtTime(tMs, idx);
  const extensionVisible = policy.isTrackEnabled(MaweMultiSubtitleCore.getActiveExtensionTrack(), 'preview')
    && !!MaweDom.extensionOverlayToggle?.checked && !!extension;
  // 独立叠加轨预览：播放头落在叠加字幕内时显示其文本（叠加轨开启即预览）。
  const overlayCue = policy.isTrackEnabled(getOverlayTrack(), 'preview') && overlayTrackVisible()
    ? (getOverlayTrack()?.segments || []).find((segment) => isSubtitlePreviewActive(segment, tMs)) || null
    : null;
  const overlayCueVisible = Boolean(overlayCue);
  // 播放刷新每帧都会经过这里；只在可见状态或文字真的变化时触碰 DOM，
  // 避免连续 textContent/classList 写入触发不必要的样式和绘制工作。
  if (MaweDom.overlayTextEl.classList.contains('hidden') === mainVisible) {
    MaweDom.overlayTextEl.classList.toggle('hidden', !mainVisible);
  }
  if (MaweDom.overlayExtensionTextEl.classList.contains('hidden') === extensionVisible) {
    MaweDom.overlayExtensionTextEl.classList.toggle('hidden', !extensionVisible);
  }
  if (getMaweDomPanels().overlayTrackTextEl.classList.contains('hidden') === overlayCueVisible) {
    getMaweDomPanels().overlayTrackTextEl.classList.toggle('hidden', !overlayCueVisible);
  }
  const subtitleAppearance = MaweAppearance.getSubtitleAppearance();
  const colorPreviewEnabled = subtitleAppearance.color_underline !== false;
  const colorStyle = subtitleAppearance.color_style || MaweSettings.DEFAULT_SUBTITLE_COLOR_STYLE;
  const mainSubtitleColor = subtitleAppearance.color || MaweSettings.DEFAULT_SUBTITLE_COLOR;
  const speakerLabels = MaweSpeakerLabels.getSpeakerLabelSettings();
  const identityLabels = Array.isArray(MaweBoot.DATA.speakers) || speakerLabels.mapping_enabled;
  const mainColor = mainVisible ? AsrEditorUtils.effectiveSegmentColor(MaweBoot.DATA, seg, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments) : null;
  const mainColorName = mainColor?.name;
  const speakerLabel = mainVisible && identityLabels && speakerLabels.enabled
    ? AsrEditorUtils.speakerLabelForSegment(
      seg, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, speakerLabels.names,
    )
    : '';
  const speakerLabelVisible = Boolean(speakerLabel);
  const speakerLabelColor = speakerLabelVisible
    ? colorPreviewEnabled && colorStyle === 'stroke'
      ? mainSubtitleColor
      : mainColor?.value || mainSubtitleColor
    : '';
  const speakerLabelText = speakerLabelVisible
    ? `${speakerLabel}${speakerLabels.separator}`
    : '';
  const mainText = mainVisible ? String(seg.text || '') : '';
  const extensionText = extensionVisible ? (extension.text || '') : '';
  const assMode = MaweSettings.EDITOR_SETTINGS.assMode === true;
  if (MaweDom.overlayMainSpeakerLabelEl.classList.contains('hidden') === speakerLabelVisible) {
    MaweDom.overlayMainSpeakerLabelEl.classList.toggle('hidden', !speakerLabelVisible);
  }
  if (MaweDom.overlayMainSpeakerLabelEl.textContent !== speakerLabelText) {
    MaweDom.overlayMainSpeakerLabelEl.textContent = speakerLabelText;
  }
  if (MaweDom.overlayMainSpeakerLabelEl.dataset.color !== speakerLabelColor) {
    MaweDom.overlayMainSpeakerLabelEl.dataset.color = speakerLabelColor;
    MaweDom.overlayMainSpeakerLabelEl.style.color = speakerLabelColor;
  }
  if (!assMode && MaweDom.overlayMainTextNode.nodeValue !== mainText) MaweDom.overlayMainTextNode.nodeValue = mainText;
  if (!assMode && MaweDom.overlayExtensionTextNode.nodeValue !== extensionText) {
    MaweDom.overlayExtensionTextNode.nodeValue = extensionText;
  }
  if (assMode) {
    applyAssSubtitlePreview({
      tMs,
      segment: mainVisible ? seg : null,
      extension: extensionVisible ? extension : null,
      overlay: overlayCueVisible ? overlayCue : null,
      overlaySegments: getOverlayTrack()?.segments || [],
      mainColorName,
      speakerLabelVisible,
    });
  } else if (MaweDom.overlayEl.dataset.assMode === 'true') {
    restoreCssSubtitlePreview();
    MaweDom.overlayMainTextNode.nodeValue = mainText;
    MaweDom.overlayExtensionTextNode.nodeValue = extensionText;
  }
  // 副字幕与主/叠加轨共用前缀开关，颜色引用在副字幕自己的数组中解析。
  const extensionColorContext = MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || [];
  const extensionColor = extensionVisible ? AsrEditorUtils.effectiveSegmentColor(MaweBoot.DATA, extension, extensionColorContext) : null;
  const extensionSpeakerLabel = extensionVisible && identityLabels && speakerLabels.enabled
    ? AsrEditorUtils.speakerLabelForSegment(extension, extensionColorContext, speakerLabels.names) : '';
  const extensionSpeakerVisible = Boolean(extensionSpeakerLabel);
  const extensionSpeakerText = extensionSpeakerVisible ? `${extensionSpeakerLabel}${speakerLabels.separator}` : '';
  const extensionSpeakerColor = extensionSpeakerVisible
    ? colorPreviewEnabled && colorStyle === 'stroke'
      ? MaweAppearance.getExtensionSubtitleAppearance().color || MaweSettings.DEFAULT_EXTENSION_SUBTITLE_COLOR
      : extensionColor?.value || MaweAppearance.getExtensionSubtitleAppearance().color || mainSubtitleColor
    : '';
  const extensionLabelEl = MaweDom.overlayExtensionSpeakerLabelEl;
  if (extensionLabelEl.classList.contains('hidden') === extensionSpeakerVisible) {
    extensionLabelEl.classList.toggle('hidden', !extensionSpeakerVisible);
  }
  if (extensionLabelEl.textContent !== extensionSpeakerText) extensionLabelEl.textContent = extensionSpeakerText;
  if (extensionLabelEl.dataset.color !== extensionSpeakerColor) {
    extensionLabelEl.dataset.color = extensionSpeakerColor;
    extensionLabelEl.style.color = extensionSpeakerColor;
  }
  if (!assMode) {
    const value = MaweBoot.DATA.annotation_mode === 'speaker' && colorPreviewEnabled ? extensionColor?.value || '' : '';
    const element = MaweDom.overlayExtensionTextEl;
    const baseColor = MaweAppearance.getExtensionSubtitleAppearance().color || MaweSettings.DEFAULT_EXTENSION_SUBTITLE_COLOR;
    const signature = `${value}|${colorStyle}|${baseColor}`;
    if (element.dataset.speakerDisplayColor !== signature) {
      element.dataset.speakerDisplayColor = signature;
      element.style.color = colorStyle === 'text' && value ? value : baseColor;
      element.style.textDecorationLine = colorStyle === 'underline' && value ? 'underline' : '';
      element.style.textDecorationColor = value;
      element.style.webkitTextStroke = colorStyle === 'stroke' && value ? `.125em ${value}` : '';
      element.style.paintOrder = colorStyle === 'stroke' && value ? 'stroke fill' : '';
    }
  }
  const overlayCueText = overlayCueVisible ? String(overlayCue.text || '') : '';
  MaweAssFrame?.syncPreview();
  // 叠加轨说话人标签：颜色→说话人映射按叠加轨自身数组解析，与主字幕同源。
  const overlayColorContext = getOverlayTrack()?.segments || [];
  const overlaySpeakerLabel = overlayCueVisible
    && identityLabels && speakerLabels.enabled
    ? AsrEditorUtils.speakerLabelForSegment(
      overlayCue, overlayColorContext, speakerLabels.names,
    )
    : '';
  const overlaySpeakerColor = overlayCueVisible ? AsrEditorUtils.effectiveSegmentColor(MaweBoot.DATA, overlayCue, overlayColorContext) : null;
  const overlaySpeakerLabelVisible = Boolean(
    overlaySpeakerLabel,
  );
  const assColorStyle = subtitleAppearance.ass_color_style || MaweAssStorageWiring.DEFAULT_ASS_COLOR_STYLE;
  const overlaySpeakerLabelColor = overlaySpeakerLabelVisible
    ? assMode
      ? assColorStyle === 'text' || assColorStyle === 'speaker'
        ? overlaySpeakerColor?.value || mainSubtitleColor
        : ''
      : colorPreviewEnabled && colorStyle === 'stroke'
        ? mainSubtitleColor
        : overlaySpeakerColor?.value || mainSubtitleColor
    : '';
  const overlaySpeakerLabelText = overlaySpeakerLabelVisible
    ? `${overlaySpeakerLabel}${speakerLabels.separator}`
    : '';
  if (getMaweDomPanels().overlayTrackSpeakerLabelEl.classList.contains('hidden') === overlaySpeakerLabelVisible) {
    getMaweDomPanels().overlayTrackSpeakerLabelEl.classList.toggle('hidden', !overlaySpeakerLabelVisible);
  }
  if (getMaweDomPanels().overlayTrackSpeakerLabelEl.textContent !== overlaySpeakerLabelText) {
    getMaweDomPanels().overlayTrackSpeakerLabelEl.textContent = overlaySpeakerLabelText;
  }
  if (getMaweDomPanels().overlayTrackSpeakerLabelEl.dataset.color !== overlaySpeakerLabelColor) {
    getMaweDomPanels().overlayTrackSpeakerLabelEl.dataset.color = overlaySpeakerLabelColor;
    getMaweDomPanels().overlayTrackSpeakerLabelEl.style.color = overlaySpeakerLabelColor;
  }
  if (!assMode && getMaweDomPanels().overlayTrackTextNode.nodeValue !== overlayCueText) {
    getMaweDomPanels().overlayTrackTextNode.nodeValue = overlayCueText;
  }
  // 预览字幕颜色：读取当前字幕的颜色快照（head/color_ref），按设置应用到
  // 预览文字颜色、下划线或描边。dataset 记录上次应用的结果，避免
  // 播放刷新每帧都写内联样式。
  let previewSegmentColor = '';
  if (mainVisible && colorPreviewEnabled && seg) {
    previewSegmentColor = mainColor?.value || '';
  }
  const colorUnderline = colorPreviewEnabled
    && colorStyle === 'underline'
    ? previewSegmentColor : '';
  const textColor = colorPreviewEnabled
    && colorStyle === 'text'
    && previewSegmentColor
    ? previewSegmentColor
    : mainSubtitleColor;
  const textStroke = colorPreviewEnabled
    && colorStyle === 'stroke'
    && previewSegmentColor
    ? `.125em ${previewSegmentColor}`
    : '';
  if (!assMode && MaweDom.overlayTextEl.dataset.colorUnderline !== colorUnderline) {
    MaweDom.overlayTextEl.dataset.colorUnderline = colorUnderline;
    MaweDom.overlayTextEl.style.textDecorationLine = colorUnderline ? 'underline' : '';
    MaweDom.overlayTextEl.style.textDecorationColor = colorUnderline;
    MaweDom.overlayTextEl.style.textUnderlineOffset = colorUnderline ? '0.25em' : '';
  }
  if (!assMode && MaweDom.overlayTextEl.dataset.colorText !== textColor) {
    MaweDom.overlayTextEl.dataset.colorText = textColor;
    MaweDom.overlayTextEl.style.color = textColor;
  }
  if (!assMode && MaweDom.overlayTextEl.dataset.colorStroke !== textStroke) {
    MaweDom.overlayTextEl.dataset.colorStroke = textStroke;
    MaweDom.overlayTextEl.style.webkitTextStroke = textStroke;
    MaweDom.overlayTextEl.style.paintOrder = textStroke ? 'stroke fill' : '';
  }
  // 叠加轨预览颜色：与主字幕同一套颜色快照样式（下划线/文字色/描边），
  // 颜色引用按叠加轨自身段解析（effectiveColorName 传入叠加轨数组）。
  // ASS 模式下叠加轨外观由 applyAssOverlayTrackPreview 按 ass_color_style
  // 接管，这里不再写 CSS 颜色，避免两套语义互相覆盖。
  let overlayTrackSegmentColor = '';
  if (!assMode && overlayCueVisible && colorPreviewEnabled) {
    overlayTrackSegmentColor = overlaySpeakerColor?.value || '';
  }
  const overlayTrackUnderline = colorStyle === 'underline' ? overlayTrackSegmentColor : '';
  const overlayTrackTextColor = colorStyle === 'text' && overlayTrackSegmentColor
    ? overlayTrackSegmentColor : '';
  const overlayTrackStroke = colorStyle === 'stroke' && overlayTrackSegmentColor
    ? `.125em ${overlayTrackSegmentColor}` : '';
  if (!assMode && getMaweDomPanels().overlayTrackTextEl.dataset.colorUnderline !== overlayTrackUnderline) {
    getMaweDomPanels().overlayTrackTextEl.dataset.colorUnderline = overlayTrackUnderline;
    getMaweDomPanels().overlayTrackTextEl.style.textDecorationLine = overlayTrackUnderline ? 'underline' : '';
    getMaweDomPanels().overlayTrackTextEl.style.textDecorationColor = overlayTrackUnderline;
    getMaweDomPanels().overlayTrackTextEl.style.textUnderlineOffset = overlayTrackUnderline ? '0.25em' : '';
  }
  if (!assMode && getMaweDomPanels().overlayTrackTextEl.dataset.colorText !== overlayTrackTextColor) {
    getMaweDomPanels().overlayTrackTextEl.dataset.colorText = overlayTrackTextColor;
    getMaweDomPanels().overlayTrackTextEl.style.color = overlayTrackTextColor;
  }
  if (!assMode && getMaweDomPanels().overlayTrackTextEl.dataset.colorStroke !== overlayTrackStroke) {
    getMaweDomPanels().overlayTrackTextEl.dataset.colorStroke = overlayTrackStroke;
    getMaweDomPanels().overlayTrackTextEl.style.webkitTextStroke = overlayTrackStroke;
    getMaweDomPanels().overlayTrackTextEl.style.paintOrder = overlayTrackStroke ? 'stroke fill' : '';
  }
  // 仅叠加轨活跃（主/副预览都关）时预览层也要可见，否则叠加文字节点有内容而父层被隐藏。
  const overlayHidden = !mainVisible && !extensionVisible && !overlayCueVisible;
  if (MaweDom.overlayEl.classList.contains('hidden') !== overlayHidden) {
    MaweDom.overlayEl.classList.toggle('hidden', overlayHidden);
  }
  MaweStickerOverlay.renderStickerOverlay(tMs);
}



function update() {
  const tMs = MaweMediaPlayback.timelineTimeMs();
  if (MaweCuePanelState.gapPreviewRange && (tMs < MaweCuePanelState.gapPreviewRange.start || tMs >= MaweCuePanelState.gapPreviewRange.end)) {
    MaweCuePanelState.gapPreviewRange = null;
  }
  const gapState = MaweGapRemoveData.getGapRemoveData(false);
  const skippedGap = AsrGapRemoveCore.getGapPlaybackSkip(
    MaweGapRemoveData.getRemovedGapRanges(),
    tMs,
    {
      skipPlayback: gapState?.skip_playback === true && !MaweMediaPlayback.isAuditioning,
      isPlaying: !MaweCoreState.player.paused,
      previewRange: MaweCuePanelState.gapPreviewRange,
    },
  );
  if (applyGapPlaybackSkip(skippedGap, MaweCoreState.player)) return;
  MaweDom.nowEl.textContent = MaweCueElements.fmtShort(tMs);
  const idx = findActive(tMs);
  updateActiveCue(idx);
  refreshSubtitlePreview(tMs, idx);
}



  // 列表重绘或属性批量变更后的 update() 只刷新时间码与激活态，不触发播放跟随滚动。
  // renderAll 刚重建列表时，content-visibility 让视口外的行仍处于估算占位
  // 高度，updateActiveCue 量到的瞬态几何会把「活动行不在视口」误判成真，
  // 再用被污染的 offsetTop 算出错误目标平滑滚走（页面放大倍率越高、真实
  // 行高与估算差异越大越容易触发）。这些操作是否滚动、滚到哪里都应由
  // 调用方显式决定（例如拆分按来源保持原位或居中新右半段）。
function updateWithoutCueListAutoScroll() {
  const previousSuppress = suppressCueListAutoScroll;
  suppressCueListAutoScroll = true;
  try {
    update();
  } finally {
    suppressCueListAutoScroll = previousSuppress;
  }
}

export const MawePlaybackLoop = {
  get lastActive() { return lastActive; },
  set lastActive(v) { lastActive = v; },
  get suppressCueListAutoScroll() { return suppressCueListAutoScroll; },
  set suppressCueListAutoScroll(v) { suppressCueListAutoScroll = v; },
  get waveformPlayheadDragging() { return waveformPlayheadDragging; },
  set waveformPlayheadDragging(v) { waveformPlayheadDragging = v; },
  findActiveSegmentIndex,
  findActive,
  isSubtitlePreviewActive,
  extensionSegmentAtTime,
  previewGapAt,
  updateActiveCue,
  updatePlaybackFrame,
  refreshSubtitlePreview,
  update,
  updateWithoutCueListAutoScroll
};
Object.freeze(MawePlaybackLoop);
import { refreshHtmlSubtitlePreview } from '../styles/editor-html-subtitles.js';
