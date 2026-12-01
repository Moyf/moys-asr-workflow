import { MaweBoot } from '../boot/editor-boot.js';
import { MaweInitialConfigWiring } from '../boot/editor-wiring-initial-config.js';
import { MaweExportSrt } from '../io/editor-export-srt.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MawePreviewGeometry } from '../media/editor-preview-geometry.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweAppearance } from './editor-appearance.js';
import { MaweColors } from './editor-colors.js';
import { MaweSpeakerLabels } from './editor-speaker-labels.js';
import { MaweAssCanvas } from './editor-wiring-ass-canvas.js';
import { MaweAssCuePosition } from './editor-wiring-ass-cue-position.js';
import { MaweAssFontAliases } from './editor-wiring-ass-font-aliases.js';
import { MaweAssStorageWiring } from './editor-wiring-ass-storage.js';
import { getMaweDomPanels } from '../ui/editor-dom-panels.js';
export let MaweAssPreview;
import { getAssStyleLibrary } from './editor-wiring-ass-storage.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// The functions are installed at this file's manifest position. Static imports
// can resolve earlier without running DOM or Canvas work during module evaluation.
const previewService = {};

export function applyAssSubtitlePreview(options) {
  return previewService.apply(options);
}

export function restoreCssSubtitlePreview() {
  return previewService.restore();
}

export function initMaweAssPreviewWiring() {
  'use strict';


// === ASS 预览接线（Canvas 合成） + 当前行高亮 ===

// ASS 模式下文本统一由 MaweAssCanvas 在 PlayRes 原生分辨率画布上绘制
//（描边质量与 libass 一致的理由见该模块头注）；本文件只负责组装样式、
// 动画状态与锚定参数，并把 ASS 模式的 DOM 文本元素整体隐藏。
// SRT/CSS 预览仍走原有的 DOM 路径，退出 ASS 模式时 restore* 恢复。

// 列表点击关闭自动滚动时，避免这次 seek 的同步 active 更新再次滚动列表；
// 播放指针拖动期间也暂时保持列表位置，避免连续 seek 触发滚动布局。













let lastStableAssPreviewGeometry = null;
function assPreviewMetrics() {
  const resolution = MaweExportSrt.currentAssVideoResolution()
    || { width: 1920, height: 1080 };
  const rect = MaweDom.playerStage?.getBoundingClientRect?.();
  const boxWidth = Math.max(1, Number(rect?.width) || Number(MaweDom.playerStage?.clientWidth) || resolution.width);
  const boxHeight = Math.max(1, Number(rect?.height) || Number(MaweDom.playerStage?.clientHeight) || resolution.height);
  const player = MaweCoreState.player;
  const aspect = player?.videoWidth && player?.videoHeight
    ? player.videoWidth / player.videoHeight : resolution.width / resolution.height;
  const video = player?.tagName === 'VIDEO';
  const stageWidth = video ? Math.min(boxWidth, boxHeight * aspect) : boxWidth;
  const stageHeight = video ? Math.min(boxHeight, boxWidth / aspect) : boxHeight;
  if (stageWidth >= 48 && stageHeight >= 48) {
    lastStableAssPreviewGeometry = {
      stageWidth,
      stageHeight,
      offsetX: (boxWidth - stageWidth) / 2,
      offsetY: (boxHeight - stageHeight) / 2,
    };
  } else if (lastStableAssPreviewGeometry) {
    // Playback refreshes the ASS canvas every frame, including while a fullscreen
    // layout transition briefly collapses the stage. Keep the last usable geometry
    // until ResizeObserver's settled refresh supplies the new dimensions.
    return {
      resolution,
      ...lastStableAssPreviewGeometry,
      scaleX: lastStableAssPreviewGeometry.stageWidth / resolution.width,
      scaleY: lastStableAssPreviewGeometry.stageHeight / resolution.height,
    };
  } else {
    // A first render can race the initial layout. Use the native canvas size until
    // the stage has a meaningful rectangle rather than squeezing ASS into a few px.
    return {
      resolution,
      stageWidth: resolution.width,
      stageHeight: resolution.height,
      offsetX: 0,
      offsetY: 0,
      scaleX: 1,
      scaleY: 1,
    };
  }
  return {
    resolution,
    stageWidth,
    stageHeight,
    offsetX: (boxWidth - stageWidth) / 2,
    offsetY: (boxHeight - stageHeight) / 2,
    scaleX: stageWidth / resolution.width,
    scaleY: stageHeight / resolution.height,
  };
}

function assPreviewStyleVariant(style, segment, segments, appearance) {
  // ASS 预览的颜色映射只跟随 ass_color_style；color_underline 只控制 CSS 预览。
  const paletteValue = AsrEditorUtils.effectiveSegmentColor(MaweBoot.DATA, segment, segments)?.value || '';
  if (!paletteValue || typeof AsrEditorUtils.assStyleVariant !== 'function') return style;
  return AsrEditorUtils.assStyleVariant(
    style,
    paletteValue,
    appearance.ass_color_style || MaweAssStorageWiring.DEFAULT_ASS_COLOR_STYLE,
  );
}

function assPreviewAnimatedStyle(style, profile, animationState, metrics) {
  if (animationState.transformProgress === null) return style;
  const tags = profile?.animations?.t?.tags || '';
  // \fs targets are in native PlayRes pixels, whereas the library stores its
  // base size at 1080p. Interpolate both endpoints in native coordinates.
  const native = { ...style, fontSize: assPreviewExportFontSize(style, metrics) };
  const result = AsrEditorUtils.assPreviewStyleAt(native, tags, animationState.transformProgress, { popScale: animationState.popScale });
  return { ...result, __assNativeFontSize: result.fontSize };
}

const assPreviewFontMetrics = new Map();

function assPreviewFontScale(style) {
  // ASS sizes the font by ascent + descent, CSS by unitsPerEm. The browser's
  // normal line box approximates that ratio without reading local font files.
  // This remains approximate (fallback fonts and OS/2 vs hhea metrics differ);
  // the paused Server preview uses libass itself for exact shaping/layout.
  // 预览优先用字体别名链：浏览器对样式存储名的匹配不可预测，把 canonical
  // 与其余别名一并列入可让预览与 libass 尽量渲染同一字形。
  const family = MaweAssFontAliases?.chainCssFor?.(style.fontName, { fallback: 'var(--font-sans)' })
    || MaweAppearance.subtitleFontFamilyCss(style.fontName);
  const key = JSON.stringify([family, style.bold, style.italic]);
  if (assPreviewFontMetrics.has(key)) return assPreviewFontMetrics.get(key);
  const probe = document.createElement('div');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;width:max-content;padding:0;border:0;margin:0;line-height:normal;font-size:200px;';
  probe.style.fontFamily = family;
  probe.style.fontWeight = style.bold ? '700' : '400';
  probe.style.fontStyle = style.italic ? 'italic' : 'normal';
  probe.textContent = 'Mg';
  document.body.append(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  const scale = height > 0 ? 200 / height : 1;
  assPreviewFontMetrics.set(key, scale);
  return scale;
}

function assPreviewExportFontSize(style, metrics) {
  if (Number.isFinite(style.__assNativeFontSize)) return Math.max(1, style.__assNativeFontSize);
  return AsrEditorUtils.normalizeAssFontSize(
    Number(style.fontSize) * metrics.resolution.height / MaweInitialConfigWiring.ASS_PREVIEW_REFERENCE_HEIGHT,
  );
}

document.fonts?.addEventListener('loadingdone', () => {
  assPreviewFontMetrics.clear();
  MaweAssCanvas?.clearCaches();
  MawePlaybackLoop?.refreshSubtitlePreview();
});

// 字体别名表异步就绪后同样失效度量缓存：别名链改变 font-family 输出，
// 排版计划（含字体度量）必须按新链重建。
document.addEventListener('mawe:ass-font-aliases-loaded', () => {
  assPreviewFontMetrics.clear();
  assStackFontRevision += 1;
  cachedAssStackKey = '';
});

function clearAssPreviewSpeakerLabelStyle(element) {
  if (!element) return;
  [
    'font-size', 'font-family', 'font-weight', 'font-style', 'text-decoration-line',
    'text-decoration-color', 'text-underline-offset', 'color', '-webkit-text-stroke',
    'paint-order', 'filter', 'letter-spacing', 'line-height',
  ].forEach((property) => element.style.removeProperty(property));
}

function restoreCssSubtitlePreviewElement(element, appearance, fallbackSize, fallbackColor) {
  if (!element) return;
  [
    'font-size', 'font-family', 'font-weight', 'font-style', 'text-decoration-line',
    'text-decoration-color', 'text-underline-offset', 'color', ' -webkit-text-stroke',
    '-webkit-text-stroke', 'paint-order', 'filter', 'letter-spacing', 'line-height',
    'max-width', 'word-break', 'padding', 'background-color', 'border-radius', 'opacity', 'position',
    'left', 'right', 'top', 'bottom', 'white-space', 'text-align', 'transform-origin', 'transform',
  ].forEach((property) => element.style.removeProperty(property.trim()));
  element.style.setProperty(
    '--subtitle-preview-font-size',
    `${appearance.font_size || fallbackSize}px`,
  );
  element.style.fontFamily = MaweAppearance.subtitleFontFamilyCss(appearance.font_family);
  const hasCustomBackground = Object.prototype.hasOwnProperty.call(appearance, 'background_color')
    || Object.prototype.hasOwnProperty.call(appearance, 'background_alpha');
  element.style.backgroundColor = hasCustomBackground ? MaweAppearance.subtitleBackgroundCss(appearance) : '';
  element.style.color = appearance.color || fallbackColor;
}

function restoreCssSubtitlePreviewImpl() {
  MaweAssCanvas?.hide();
  MaweAssCuePosition?.sync();
  clearAssEmphasisPreview(MaweDom.overlayTextEl);
  clearAssEmphasisPreview(MaweDom.overlayExtensionTextEl);
  clearAssEmphasisPreview(getMaweDomPanels().overlayTrackTextEl);
  MaweDom.overlayEl.removeAttribute('data-ass-mode');
  MaweDom.overlayEl.classList.remove('ass-preview-active');
  delete MaweDom.overlayTextEl.dataset.colorUnderline;
  delete MaweDom.overlayTextEl.dataset.colorText;
  delete MaweDom.overlayTextEl.dataset.colorStroke;
  delete MaweDom.overlayMainSpeakerLabelEl.dataset.color;
  delete MaweDom.overlayExtensionTextEl.dataset.speakerDisplayColor;
  ['align-items', 'justify-content', 'text-align', 'padding', 'box-sizing'].forEach((property) => {
    MaweDom.overlayEl.style.removeProperty(property);
  });
  MawePreviewGeometry.applyPreviewGeometryToDom(MaweAppearance.getPreviewGeometry());
  restoreCssSubtitlePreviewElement(
    MaweDom.overlayTextEl,
    MaweAppearance.getSubtitleAppearance(),
    MaweSettings.SUBTITLE_DEFAULT_FONT_SIZE,
    MaweSettings.DEFAULT_SUBTITLE_COLOR,
  );
  restoreCssSubtitlePreviewElement(
    MaweDom.overlayExtensionTextEl,
    MaweAppearance.getExtensionSubtitleAppearance(),
    MaweSettings.EXTENSION_SUBTITLE_DEFAULT_FONT_SIZE,
    MaweSettings.DEFAULT_EXTENSION_SUBTITLE_COLOR,
  );
  clearAssPreviewSpeakerLabelStyle(MaweDom.overlayMainSpeakerLabelEl);
  restoreAssOverlayTrackPreview();
}

function clearAssEmphasisPreview(element) {
  const wrapper = element?.querySelector(':scope > .ass-emphasis-runs');
  wrapper?.remove();
  if (element) delete element.dataset.assEmphasisKey;
}

// ASS 文本 run 构建：预览剥离单句渐入渐出（`>>`/`<<` 由 fad 动画表现）与
// 放大出现标记（`{{`/`}}` 由 pop 动画表现），不显示为文字，再按编辑器标记
// 语法切成强调/下划线/删除线/大小字号 run——与旧 DOM 预览同源，绘制交给
// MaweAssCanvas。
function assPreviewTrackRuns(text) {
  const source = AsrEditorUtils.stripSentencePopMarkers(
    AsrEditorUtils.stripSentenceFadeMarkers(
      String(text ?? ''), MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    ), MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
  );
  return AsrEditorUtils.assInlineStyleRuns(
    source, MaweSettings.EDITOR_SETTINGS.assEmphasisSyntax, MaweSettings.EDITOR_SETTINGS,
  );
}

let cachedAssStackKey = '';
let cachedAssStackPlan = null;
let lastAssStackDiagnostic = '';
let assStackFontRevision = 0;
const assStackCueSnapshots = [[], [], []];
let assStackCueRevision = 0;
function assStackInputRevision(tracks, identityTracks = tracks) {
  let changed = false;
  for (let track = 0; track < tracks.length; track += 1) {
    const source = tracks[track] || [], snapshot = assStackCueSnapshots[track];
    if (snapshot.length !== source.length) { snapshot.length = source.length; changed = true; }
    for (let index = 0; index < source.length; index += 1) {
      const cue = source[index] || {}, previous = snapshot[index];
      const identity = identityTracks[track]?.[index] || cue;
      const color = JSON.stringify(AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, cue, 'color'));
      // Locally projected cues are temporary objects. Keep raw identity stable,
      // but include retained item boundaries so equal repeated text cannot hide
      // a different selection or a source restoration from the cached plan.
      const retainedItems = cue !== identity ? JSON.stringify(cue.items) : cue.items;
      if (!previous || previous[0] !== identity || previous[1] !== cue.start || previous[2] !== cue.end
        || previous[3] !== cue.text || previous[4] !== cue.disabled || previous[5] !== color
        || previous[6] !== cue.speaker || previous[7] !== cue.id
        || previous[8] !== cue.color_ref?.headIdx || previous[9] !== cue.color_ref?.name
        || previous[10] !== retainedItems || previous[11] !== JSON.stringify(cue.assOverride)
        || previous[12] !== (cue.cue_style_id || JSON.stringify(cue.assStyle))) {
        snapshot[index] = [identity, cue.start, cue.end, cue.text, cue.disabled, color, cue.speaker, cue.id,
          cue.color_ref?.headIdx, cue.color_ref?.name, retainedItems, JSON.stringify(cue.assOverride), (cue.cue_style_id || JSON.stringify(cue.assStyle))]; changed = true;
      }
    }
  }
  if (changed) assStackCueRevision += 1;
  return assStackCueRevision;
}
document.fonts?.addEventListener('loadingdone', () => { assStackFontRevision += 1; cachedAssStackKey = ''; });

function applyAssSubtitlePreviewImpl({ tMs, overlaySegments }) {
  void MaweAssFontAliases?.ensureCoverage?.();
  const metrics = assPreviewMetrics();
  // Snapshot only project inputs: measurements and animation envelopes are
  // computed once per revision, never once per playback frame. Direct edits
  // to mutable imported cue/style records also invalidate this snapshot.
  const policy = AsrEditorUtils.TrackPolicy;
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
  const extension = MaweMultiSubtitleCore.getActiveExtensionTrack();
  const overlay = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA);
  const rawTracks = [policy.isTrackEnabled(main, 'preview') ? main.segments : [],
    policy.isTrackEnabled(extension, 'preview') ? extension.segments : [],
    policy.isTrackEnabled(overlay, 'preview') ? overlaySegments : []];
  const revision = assStackInputRevision([
    rawTracks[0].length ? MaweExportSrt.cleanupSegments(rawTracks[0]) : [],
    rawTracks[1].length && MaweDom.extensionOverlayToggle?.checked ? MaweExportSrt.cleanupSegments(rawTracks[1]) : [],
    rawTracks[2],
  ], rawTracks);
  const key = JSON.stringify([revision, getAssStyleLibrary(), MaweBoot.DATA.styles, MaweBoot.DATA.cue_styles, main?.style, extension?.style, overlay?.style, MaweSettings.EDITOR_SETTINGS,
    MaweAppearance.getSubtitleAppearance(), metrics.resolution, MaweColors.COLOR_PALETTE,
    MaweSpeakerLabels.getSpeakerLabelSettings(), MaweBoot.DATA.speakers, MaweBoot.DATA.annotation_mode, MaweDom.overlayToggle.checked,
    MaweDom.extensionOverlayToggle?.checked, assStackFontRevision]);
  if (key !== cachedAssStackKey || !cachedAssStackPlan) {
    MaweExportSrt.buildAss({ preview: true, allowAssPlanDiagnostics: true,
      onAssPlan: plan => { cachedAssStackPlan = plan; } });
    cachedAssStackKey = key;
  }
  const frame = AsrEditorUtils.assStackFrame(cachedAssStackPlan, Number(tMs));
  MaweDom.overlayEl.dataset.assStackStatus = frame.diagnostic ? 'unavailable' : 'ready';
  MaweDom.overlayEl.title = frame.diagnostic;
  if (frame.diagnostic !== lastAssStackDiagnostic) {
    if (frame.diagnostic) MaweHint.flashHint(frame.diagnostic, 'warning');
    lastAssStackDiagnostic = frame.diagnostic;
  }
  MaweDom.overlayEl.dataset.assMode = 'true';
  MaweDom.overlayEl.classList.add('ass-preview-active');
  // ASS 的坐标系覆盖整个 PlayRes 画布；旧版 CSS 预览保存的自定义字幕盒
  // 只在 CSS 模式下生效，否则会把 Alignment / Margin 的语义再次套一层。
  // overlayEl 只是 Canvas 的定位容器，文字绘制全部在画布内完成。
  MaweDom.overlayEl.style.left = `${metrics.offsetX}px`;
  MaweDom.overlayEl.style.top = `${metrics.offsetY}px`;
  MaweDom.overlayEl.style.right = 'auto';
  MaweDom.overlayEl.style.bottom = 'auto';
  MaweDom.overlayEl.style.width = `${metrics.stageWidth}px`;
  MaweDom.overlayEl.style.height = `${metrics.stageHeight}px`;
  // ASS 文本由 Canvas 合成，DOM 文本元素整体隐藏（refreshSubtitlePreview
  // 在 CSS 模式下按可见性切换 hidden，这里每帧强制覆盖）。
  [MaweDom.overlayTextEl, MaweDom.overlayExtensionTextEl, getMaweDomPanels().overlayTrackTextEl, MaweDom.overlayMainSpeakerLabelEl]
    .forEach((element) => {
      if (element && !element.classList.contains('hidden')) element.classList.add('hidden');
    });

  const profile = cachedAssStackPlan.profile;
  const tracks = frame.items.map(item => {
    const animation = (item.legacy && !item.sharedStackCue ? AsrEditorUtils.assPreviewAnimationState : AsrEditorUtils.assStackAnimationState)(profile,
      Number(tMs) - item.start, item.end - item.start, { fad: item.fad, pop: item.pop || null });
    const native = { ...item.style, fontSize: item.fontSize };
    const animated = animation.transformProgress === null ? native
      : AsrEditorUtils.assPreviewStyleAt(native, profile.animations.t.tags, animation.transformProgress, { nativeFontSize: true, popScale: animation.popScale });
    if (profile.animations.t.enabled) {
      // libass applies discrete style tags inside t immediately, even before
      // the numeric transform window starts (real b/i frame-hash verification).
      const targets = AsrEditorUtils.assTransformStyleTargets(profile.animations.t.tags);
      const shared = !item.legacy || item.sharedStackCue;
      const inlineItalic = item.runs.some(run => run.italic);
      for (const key of ['bold', 'italic', 'underline', 'strikeOut']) {
        // Only the new inline italic path needs an immediate solo baseline;
        // keep other legacy decoration and numeric animation behavior intact.
        if (targets[key] !== undefined && (shared || (key === 'italic' && inlineItalic))) {
          animated[key] = Boolean(targets[key]);
        }
      }
    }
    const scale = item.scale * (item.cueScale || 1);
    const style = { ...animated, spacing: animated.spacing * scale,
      outline: animated.outline * scale, shadow: animated.shadow * scale,
      __assMove: item.legacy && !item.manual && item.role === 'main' && profile.animations.move.enabled ? { x: animation.moveX, y: animation.moveY } : null };
    // KTV：逐 run 标注已唱/未唱（翻转时刻 ≤ 当前播放进度即已唱）；包裹后的
    // runs 经 assStackWrappedRuns 展开继承 karaoke 元数据，这里只加只读标记。
    const karaokeElapsed = item.karaoke ? Number(tMs) - item.start : 0;
    const runs = item.karaoke
      ? item.runs.map(run => run.karaoke === undefined ? run
        : { ...run, ktvSung: karaokeElapsed >= run.karaoke.flipMs })
      : item.runs;
    return { visible: true, role: item.role, manual: item.manual === true, cueId: item.segment.id ?? item.index,
      runs, style, animation,
      shakeOffset: item.shakeOffset || null,
      fractionalFontSize: !item.legacy || item.sharedStackCue,
      nativeFontSize: Math.max(1, animated.fontSize * scale), alignment: item.alignment,
      anchor: item.anchor || null, margins: { left: item.style.marginL, right: item.style.marginR, vertical: item.style.marginV } };
  });
  MaweAssCanvas?.render({ playResX: metrics.resolution.width, playResY: metrics.resolution.height, tracks });
}

function restoreAssOverlayTrackPreview() {
  if (!getMaweDomPanels().overlayTrackTextEl) return;
  [
    'position', 'left', 'right', 'top', 'bottom', 'white-space', 'word-break', 'text-align',
    'font-size', 'font-family', 'font-weight', 'font-style', 'text-decoration-line',
    'text-decoration-color', 'text-underline-offset', 'color', '-webkit-text-stroke',
    'paint-order', 'text-shadow', 'letter-spacing', 'line-height',
    'max-width', 'padding', 'background-color', 'border-radius', 'opacity',
    'transform-origin', 'transform',
  ].forEach((property) => getMaweDomPanels().overlayTrackTextEl.style.removeProperty(property));
  delete getMaweDomPanels().overlayTrackTextEl.dataset.colorUnderline;
  delete getMaweDomPanels().overlayTrackTextEl.dataset.colorText;
  delete getMaweDomPanels().overlayTrackTextEl.dataset.colorStroke;
}

// The manager also uses the calibrated font metrics after boot has completed;
// the Canvas layer reuses exportFontSize for native run sizes.
previewService.apply = applyAssSubtitlePreviewImpl;
previewService.restore = restoreCssSubtitlePreviewImpl;
MaweAssPreview = Object.freeze({
  applyAssSubtitlePreview: applyAssSubtitlePreviewImpl,
  restoreCssSubtitlePreview: restoreCssSubtitlePreviewImpl,
  fontScale: assPreviewFontScale,
  get stackPlan() { return cachedAssStackPlan; },
  exportFontSize: assPreviewExportFontSize,
});







// 列表重绘或属性批量变更后的 update() 只刷新时间码与激活态，不触发播放跟随滚动。
// renderAll 刚重建列表时，content-visibility 让视口外的行仍处于估算占位
// 高度，updateActiveCue 量到的瞬态几何会把「活动行不在视口」误判成真，
// 再用被污染的 offsetTop 算出错误目标平滑滚走（页面放大倍率越高、真实
// 行高与估算差异越大越容易触发）。这些操作是否滚动、滚到哪里都应由
// 调用方显式决定（例如拆分按来源保持原位或居中新右半段）。
}
