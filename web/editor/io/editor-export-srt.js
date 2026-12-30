import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MawePreviewAudio } from '../media/editor-preview-audio.js';
import { AsrGapRemoveCore } from '../../shared/gap-remove-core.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweCueElements } from '../cues/editor-cue-elements.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweTimeline } from '../cues/editor-timeline.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweAppearance } from '../styles/editor-appearance.js';
import { MaweColors } from '../styles/editor-colors.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweAssCanvas } from '../styles/editor-wiring-ass-canvas.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweExportTimeline } from './editor-export-timeline.js';
import { MaweExportContext } from './editor-wiring-export-context.js';
import { getAssStyleLibrary } from '../styles/editor-wiring-ass-storage.js';
export let MaweExportSrt;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

export function initMaweExportSrt() {
  // SRT 导出：主/副/去空隙 SRT、配色分拆与动态字幕数据。
  // 由 split-cluster codemod 自 editor.js 拆出。
  /** @param {Window & typeof globalThis} global */
  // === 下载 ===
  // 程序内开关（不暴露 GUI）：导出 SRT 时保留禁用项的时间轴序号但内容替换为空白
  let EXPORT_KEEP_DISABLED_PLACEHOLDER = false;

  const cleanupProjection = AsrEditorUtils.createCleanupProjectionCache({
    createRetainedProjector: AsrGapRemoveCore.createCleanupRetainedProjector,
    createExportProjector: AsrEditorUtils.createAiCleanupProjector,
  });

  const textCutPlaybackProjection = AsrEditorUtils.createCleanupProjectionCache({
    createRetainedProjector: (gapRemove) => AsrGapRemoveCore.createCleanupRetainedProjector(gapRemove, { includeTextCuts: true }),
    createExportProjector: (gapRemove) => AsrEditorUtils.createAiCleanupProjector(gapRemove, { includeTextCuts: true }),
    sources: ['ai_cleanup', 'text_cut'],
  });

  function previewCleanupCache() {
    const state = MaweBoot.DATA.gap_remove;
    return state?.skip_playback && !MaweMediaPlayback.isAuditioning && state.provenance?.sources?.text_cut?.length
      ? textCutPlaybackProjection : cleanupProjection;
  }

  function cleanupPreviewSegment(segment) {
    return previewCleanupCache().retainedCue(segment, MaweBoot.DATA.gap_remove);
  }

  function cleanupPreviewSegments(segments) {
    return previewCleanupCache().exportSegments(segments, MaweBoot.DATA.gap_remove);
  }

  function setCleanupProjectionCacheEnabled(enabled) {
    cleanupProjection.setEnabled(enabled);
    textCutPlaybackProjection.setEnabled(enabled);
  }
  function isCleanupProjectionCacheEnabled() { return cleanupProjection.isEnabled(); }

  function cleanupSegments(segments, { includeTextCuts = false } = {}) {
    if (includeTextCuts && MaweBoot.DATA.gap_remove?.provenance?.sources?.text_cut?.length) {
      return AsrEditorUtils.createAiCleanupProjector(MaweBoot.DATA.gap_remove, { includeTextCuts })(segments);
    }
    return cleanupProjection.exportSegments(segments, MaweBoot.DATA.gap_remove);
  }

  function cleanupMainSegments(options = {}) {
    return cleanupSegments(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, options);
  }

  function cleanupMergedExportSegments(options = {}) {
    const merged = MaweExportContext.mergedExportSegments((segments) => cleanupSegments(segments, options));
    return { ...merged, segments: [...merged.segments].sort((left, right) => left.start - right.start) };
  }

  function buildSrt({ alignFirstStart = MaweSettings.EDITOR_SETTINGS.exportStartAtZero } = {}) {
  AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA);
  const { segments, overlaySet, overlaySegments } = cleanupMergedExportSegments();
  const firstEnabledIndex = AsrEditorUtils.getSrtExportFirstIndex(
    segments,
    alignFirstStart,
  );
  return AsrEditorUtils.buildSrtPayload(segments, {
    alignFirstStart,
    firstEnabledIndex,
    keepDisabledPlaceholder: EXPORT_KEEP_DISABLED_PLACEHOLDER,
    colorContextResolver: MaweExportContext.exportColorContextResolver(overlaySet, overlaySegments),
    ...MaweSpeakerLabels.speakerLabelExportOptions(),
    assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    formatTime: MaweCueElements.fmtSrtTime,
  });
}

  // Capture rendered text now: the result panel may outlive edits or a newly
  // loaded project. Video subtitles follow the returned media timeline rather
  // than the independent, millisecond-precise gap-removed SRT preference.
  function captureVideoSrt() {
    AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA);
    const { segments, overlaySet, overlaySegments } = cleanupMergedExportSegments({ includeTextCuts: true });
    const options = {
      colorContextResolver: MaweExportContext.exportColorContextResolver(overlaySet, overlaySegments),
      ...MaweSpeakerLabels.speakerLabelExportOptions(),
      assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
      formatTime: MaweCueElements.fmtSrtTime,
    };
    const snapshot = segments.filter(segment => segment.disabled !== true).map(segment => ({
      start: segment.start, end: segment.end,
      text: AsrEditorUtils.buildSrtPayload([segment], options).split('\n').slice(2).join('\n').trimEnd(),
    }));
    return (timeline) => {
      if (!Array.isArray(timeline?.intervals) || !timeline.intervals.length) return null;
      let previousSourceEnd = -Infinity;
      let previousOutputEnd = 0;
      for (const interval of timeline.intervals) {
        const values = [interval.sourceStartMs, interval.sourceEndMs, interval.outputStartMs, interval.outputEndMs];
        if (!values.every(Number.isFinite) || interval.sourceStartMs < previousSourceEnd
            || interval.sourceEndMs <= interval.sourceStartMs || interval.outputStartMs < previousOutputEnd
            || Math.abs(interval.outputEndMs - interval.outputStartMs - interval.sourceEndMs + interval.sourceStartMs) > 1) return null;
        previousSourceEnd = interval.sourceEndMs;
        previousOutputEnd = interval.outputEndMs;
      }
      const cues = [];
      for (const segment of snapshot) {
        let low = 0;
        let high = timeline.intervals.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (timeline.intervals[middle].sourceEndMs <= segment.start) low = middle + 1;
          else high = middle;
        }
        for (let index = low; index < timeline.intervals.length; index += 1) {
          const interval = timeline.intervals[index];
          if (interval.sourceStartMs >= segment.end) break;
          const start = Math.max(segment.start, interval.sourceStartMs);
          const end = Math.min(segment.end, interval.sourceEndMs);
          if (end <= start) continue;
          const mappedStart = Math.round(interval.outputStartMs + start - interval.sourceStartMs);
          const mappedEnd = Math.round(interval.outputStartMs + end - interval.sourceStartMs);
          if (mappedEnd > mappedStart) cues.push({ start: mappedStart, end: mappedEnd, text: segment.text });
        }
      }
      cues.sort((left, right) => left.start - right.start);
      return cues.map((cue, index) => `${index + 1}\n${MaweCueElements.fmtSrtTime(cue.start)} --> ${MaweCueElements.fmtSrtTime(cue.end)}\n${cue.text}\n`).join('\n');
    };
  }









  async function downloadColorSrts(gapRemoved = false) {
  try { AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA); }
  catch (error) { MaweHint.flashHint(error.message, 'warning'); return; }
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const colors = usedSubtitleColors();
  const removed = gapRemoved ? MaweGapRemoveData.getRemovedGapRanges() : [];
  if (!colors.length) {
    MaweHint.flashHint(MAWE_I18N.t('ui.there.are.no.color.coded.subtitles.to.export'), 'invalid');
    return;
  }
  if (gapRemoved && !removed.length) {
    MaweHint.flashHint(MAWE_I18N.t('ui.no.silent.gaps.removed.yet.open.silent.gaps.and'), 'invalid');
    return;
  }
  const { segments, overlaySet, overlaySegments } = cleanupMergedExportSegments({ includeTextCuts: gapRemoved });
  const mapping = gapRemoved ? AsrGapRemoveCore.createGapTimeMapping(removed) : null;
  const keptSegments = gapRemoved ? filterSegmentsInsideRemovedGaps(segments, mapping) : segments;
  const firstEnabledIndex = AsrEditorUtils.getSrtExportFirstIndex(
    keptSegments,
    MaweSettings.EDITOR_SETTINGS.exportStartAtZero,
  );
  const gapSuffix = gapRemoved ? `_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}` : '';
  const speakerSettings = MaweSpeakerLabels.getSpeakerLabelSettings();
  const buildPayload = (color) => AsrEditorUtils.buildSrtPayload(keptSegments, {
    colorName: color.name,
    timeOffset: 0,
    alignFirstStart: MaweSettings.EDITOR_SETTINGS.exportStartAtZero,
    firstEnabledIndex,
    colorContextResolver: MaweExportContext.exportColorContextResolver(overlaySet, overlaySegments),
    mapTime: mapping?.mapTime,
    ensurePositiveDuration: gapRemoved,
    ...MaweSpeakerLabels.speakerLabelExportOptions(),
    assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    formatTime: MaweCueElements.fmtSrtTime,
  });
  let filenameBase = `${MaweBoot.FILENAME_BASE}${gapSuffix}`;
  // 浏览器不允许从一个文件句柄取得其父目录，因此不再请求文件夹权限。
  // 先让用户选择一个 SRT 文件名，并把该名称（不含 .srt）作为所有颜色文件的前缀。
  if (MaweSettings.EDITOR_SETTINGS.exportColorUnified && MaweHost.files.hasSavePicker()) {
    try {
      const handle = await MaweHost.files.pickSaveFile({
        id: 'maw-color-srt-export-prefix',
        suggestedName: `${filenameBase}.srt`,
        types: [{ description: 'SRT 字幕文件（作为导出前缀）', accept: { 'text/plain': ['.srt'] } }],
      });
      filenameBase = handle.name.replace(/\.srt$/i, '') || filenameBase;
    } catch (e) {
      // 用户取消文件名选择 — 静默退出，不回退
      if (e && e.name === 'AbortError') return;
      // 其他错误（如安全限制）：回退到默认文件名前缀。
    }
  }
  for (const color of colors) {
    const filename = `${filenameBase}_${colorExportFilenameSuffix(color, speakerSettings)}.srt`;
    if (MaweSettings.EDITOR_SETTINGS.exportColorUnified) {
      const blob = new Blob([buildPayload(color)], { type: 'text/plain;charset=utf-8' });
      MaweHost.files.downloadBlob(blob, filename);
    } else {
      const saved = await MaweExportTimeline.downloadFile(
        buildPayload(color), filename, 'text/plain',
        { desc: `${color.label}色字幕 SRT`, types: { 'text/plain': ['.srt'] } },
      );
      if (!saved) return;
    }
  }
  MaweHint.flashHint(`已按颜色导出 ${colors.length} 份字幕`, 'success');
}

  function gapRemovedExportContext() {
    const removed = MaweGapRemoveData.getRemovedGapRanges();
    if (!removed.length) {
      MaweHint.flashHint(MAWE_I18N.t('ui.no.silent.gaps.removed.yet.open.silent.gaps.and'), 'invalid');
      return null;
    }
    const waveform = MaweCoreState.waveformEditor;
    const preview = MawePreviewAudio;
    const mediaDuration = preview?.originalDurationMs / 1000 || Number(MaweCoreState.player?.duration);
    const config = MaweBoot.SERVER_CONFIG;
    const metadata = MaweBoot.DATA.media_metadata;
    let selectedTrackDurationMs = 0;
    if (config?.gapRemovedMediaKind === 'audio' && metadata?.audio_tracks?.length > 1) {
      // A container may outlast the selected audio track; use the matching cache.
      const audioTrack = metadata.selected_audio_track
        ?? metadata.audio_tracks.find((track) => track.default)?.audio_index
        ?? config.gapRemovedMediaAudioTrack ?? 0;
      const payload = preview?.active
        ? [MaweBoot.DATA.waveform, MaweBoot.DATA.waveform_reapeaks].find((value) =>
          value && (value.audio_track ?? 0) === audioTrack && value.duration_ms > 0)
        : waveform?.getPayload(audioTrack);
      selectedTrackDurationMs = payload?.duration_ms || 0;
    }
    // For ordinary media the actual duration wins over any partial peak bucket.
    const durationMs = selectedTrackDurationMs || (Number.isFinite(mediaDuration) && mediaDuration > 0
      ? Math.round(mediaDuration * 1000) : 0) || waveform?.sourceDurationMs || 0;
    if (!durationMs) {
      MaweHint.flashHint(MAWE_I18N.t('ui.media.duration.is.unavailable.import.media.before.exporting'), 'invalid');
      return null;
    }
    const intervals = AsrEditorUtils.buildGapRemovedIntervals(durationMs, removed);
    if (!intervals.length) {
      MaweHint.flashHint(MAWE_I18N.t('ui.removing.silence.would.leave.no.media.to.export'), 'warning');
      return null;
    }
    return { durationMs, intervals, removed };
  }

  function buildDynamicCaptionExportData(segments, gapRemoved) {
    const colorContext = Array.isArray(segments) ? segments : [];
    const projected = cleanupSegments(colorContext, { includeTextCuts: gapRemoved });
    const source = projected.map((segment) => ({
      ...segment,
      text: MaweSpeakerLabels.subtitleExportText(segment, colorContext),
    }));
    const sourceDurationMs = MawePreviewAudio?.originalDurationMs || MaweCoreState.waveformEditor?.sourceDurationMs
      || Math.round(Number(MaweCoreState.player?.duration) * 1000)
      || MaweBoot.DATA.waveform?.duration_ms
      || 0;
    if (!gapRemoved) {
      return { segments: source, durationMs: sourceDurationMs };
    }
    const context = gapRemovedExportContext();
    if (!context) return null;
    const durationMs = context.intervals.reduce(
      (total, interval) => total + Math.max(0, interval.end - interval.start),
      0,
    );
    return {
      segments: AsrEditorUtils.buildGapRemovedDynamicSegments(source, context.removed),
      durationMs,
    };
  }

  function gapRemovedMediaReference() {
    return String(MaweBoot.DATA.media || '').trim();
  }

  function buildGapRemovedFfconcat() {
    const context = gapRemovedExportContext();
    if (!context) return null;
    const media = gapRemovedMediaReference();
    if (!media) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.media.filename.is.unavailable.import.media.before.exporting'), 'invalid');
      return null;
    }
    return AsrEditorUtils.buildFfconcat(media, context.intervals);
  }

  function buildGapRemovedRegionsJson() {
    const context = gapRemovedExportContext();
    if (!context) return null;
    const keptRegions = context.intervals.map((interval, index) => ({
      index,
      start_ms: interval.start,
      end_ms: interval.end,
      duration_ms: interval.end - interval.start,
    }));
    const keptDurationMs = keptRegions.reduce((sum, region) => sum + region.duration_ms, 0);
    return JSON.stringify({
      schema: 'moy.asr.gap_removed_keep_regions.v1',
      source: 'moys-asr-workflow',
      media: gapRemovedMediaReference(),
      time_unit: 'milliseconds',
      source_duration_ms: context.durationMs,
      kept_duration_ms: keptDurationMs,
      removed_duration_ms: context.durationMs - keptDurationMs,
      kept_regions: keptRegions,
    }, null, 2);
  }



  function currentAssVideoResolution() {
    const metadata = AsrEditorUtils.normalizeMediaMetadata(MaweBoot.DATA.media_metadata);
    if (metadata?.video_width && metadata?.video_height) {
      return { width: metadata.video_width, height: metadata.video_height };
    }
    const width = Number(MaweCoreState.player?.videoWidth);
    const height = Number(MaweCoreState.player?.videoHeight);
    if (MaweCoreState.player?.tagName === 'VIDEO'
      && Number.isInteger(width) && width > 0
      && Number.isInteger(height) && height > 0) {
      return { width, height };
    }
    return null;
  }



  function assExportOptions(appearance = MaweAppearance.getSubtitleAppearance()) {
  const resolution = currentAssVideoResolution();
  const library = AsrEditorUtils.normalizeAssStyleLibrary(getAssStyleLibrary());
  const profileId = library.assignments?.assExportProfileId || 'ass';
  const assProfile = AsrEditorUtils.assProfileForId(library, profileId);
  const resolve = track => AsrEditorUtils.resolveTrackStyle?.(MaweBoot.DATA, track, library)?.style;
  const assStyle = resolve(AsrEditorUtils.getMainTrack(MaweBoot.DATA))
    || AsrEditorUtils.assStyleForId(library, assProfile.styleId);
  const assExtensionStyle = resolve(AsrEditorUtils.getExtensionTrack(MaweBoot.DATA))
    || AsrEditorUtils.assStyleForId(library, library.assignments?.assExtensionStyleId || 'ass-extension');
  const assOverlayStyle = resolve(AsrEditorUtils.getOverlayTrack(MaweBoot.DATA));
  return {
    title: MaweBoot.PROJECT_NAME || MaweBoot.FILENAME_BASE || 'MAW',
    mediaMetadata: MaweTimeline.normalizeMediaMetadata(MaweBoot.DATA.media_metadata),
    playResX: resolution?.width,
    playResY: resolution?.height,
    colorStyles: MaweColors.COLOR_PALETTE,
    appearance,
    assProfile,
    measureAssRun: MaweAssCanvas?.measureRun,
    assStyle,
    assExtensionStyle,
    assOverlayStyle,
    cueStyles: MaweBoot.DATA.cue_styles,
    assEmphasisSyntax: MaweSettings.EDITOR_SETTINGS.assEmphasisSyntax,
    assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    assUnderlineEnabled: MaweSettings.EDITOR_SETTINGS.assUnderlineEnabled,
    assStrikeEnabled: MaweSettings.EDITOR_SETTINGS.assStrikeEnabled,
    assSmallTextEnabled: MaweSettings.EDITOR_SETTINGS.assSmallTextEnabled,
    assLargeTextEnabled: MaweSettings.EDITOR_SETTINGS.assLargeTextEnabled,
    assCommentEnabled: MaweSettings.EDITOR_SETTINGS.assCommentEnabled,
    assItalicEnabled: MaweSettings.EDITOR_SETTINGS.assItalicEnabled,
  };
}



  function buildAss({ preview = false, onAssPlan = null, allowAssPlanDiagnostics = false, pngEventNames = false,
    alignFirstStart = MaweSettings.EDITOR_SETTINGS.exportStartAtZero } = {}) {
  if (!preview) AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA, 'all');
  const speakerOptions = MaweSpeakerLabels.speakerLabelExportOptions();
  if (preview) {
    const settings = MaweSpeakerLabels.getSpeakerLabelSettings();
    speakerOptions.speakerLabelsEnabled = (Array.isArray(MaweBoot.DATA.speakers) || settings.mapping_enabled) && settings.enabled;
  }
  const surface = preview ? 'preview' : 'export';
  const policy = AsrEditorUtils.TrackPolicy;
  const overlay = AsrEditorUtils.getOverlayTrack(MaweBoot.DATA);
  const extension = AsrEditorUtils.getExtensionTrack(MaweBoot.DATA);
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
  const overlaySegments = policy.isTrackEnabled(overlay, surface) ? overlay.segments : [];
  const extensionSegments = policy.isTrackEnabled(extension, surface) && (!preview || MaweDom.extensionOverlayToggle?.checked)
    ? cleanupSegments(extension.segments) : [];
  const projectedMain = preview ? cleanupPreviewSegments(main.segments) : cleanupMainSegments();
  const firstEnabledIndex = AsrEditorUtils.getSrtExportFirstIndex(
    projectedMain,
    alignFirstStart,
  );
  return AsrEditorUtils.buildAssPayload(!policy.isTrackEnabled(main, surface) || (preview && !MaweDom.overlayToggle.checked)
    ? [] : projectedMain, {
    ...assExportOptions(),
    pngEventNames,
    onAssPlan,
    allowAssPlanDiagnostics,
    // Export-only lead-in extension must not make a cue appear before its
    // actual start when checking the playback timeline.
    alignFirstStart: !preview && alignFirstStart,
    firstEnabledIndex,
    appearance: MaweAppearance.getSubtitleAppearance(),
    overlaySegments,
    extensionSegments,
    ...speakerOptions,
  });
}



  function buildExtensionSrt(track = MaweMultiSubtitleCore.getActiveExtensionTrack(), removed = []) {
    const gapRemoved = Array.isArray(removed) && removed.length > 0;
    const mapping = gapRemoved ? AsrGapRemoveCore.createGapTimeMapping(removed) : null;
    const segments = cleanupSegments(AsrEditorUtils.TrackPolicy.isTrackEnabled(track, 'export') ? track.segments : []);
    return AsrEditorUtils.buildSrtPayload(gapRemoved ? filterSegmentsInsideRemovedGaps(segments, mapping) : segments, {
      ...MaweSpeakerLabels.speakerLabelExportOptions(),
      assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
      mapTime: mapping?.mapTime,
      ensurePositiveDuration: gapRemoved,
      formatTime: MaweCueElements.fmtSrtTime,
    });
  }

  function buildBilingualSrt(removed = []) {
    AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA, 'main_and_extension');
    if (!AsrEditorUtils.TrackPolicy.isTrackEnabled(MaweMultiSubtitleCore.getActiveExtensionTrack(), 'export')) return '';
    const gapRemoved = Array.isArray(removed) && removed.length > 0;
    const { segments, overlaySet, overlaySegments } = cleanupMergedExportSegments({ includeTextCuts: gapRemoved });
    const mapping = gapRemoved ? AsrGapRemoveCore.createGapTimeMapping(removed) : null;
    const secondary = cleanupSegments(MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments || []);
    return AsrEditorUtils.buildBilingualSrtPayload(
      gapRemoved ? filterSegmentsInsideRemovedGaps(segments, mapping) : segments,
      gapRemoved ? filterSegmentsInsideRemovedGaps(secondary, mapping) : secondary, {
        alignFirstStart: MaweSettings.EDITOR_SETTINGS.exportStartAtZero,
        colorContextResolver: MaweExportContext.exportColorContextResolver(overlaySet, overlaySegments),
        ...MaweSpeakerLabels.speakerLabelExportOptions(),
        assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
        mapTime: mapping?.mapTime,
        ensurePositiveDuration: gapRemoved,
        formatTime: MaweCueElements.fmtSrtTime,
      });
  }



  // 完全位于已移除空隙内的字幕会被 mapGapRemovedTime 映射到同一时刻（开头
  // 空隙即输出第一帧堆叠），去空隙导出/烧录前整体丢弃；跨越切点的字幕维持
  // 原映射规则。
  function filterSegmentsInsideRemovedGaps(segments, mapping) {
    return (Array.isArray(segments) ? segments : [])
      .filter((segment) => segment
        && !mapping.containsRange(segment.start, segment.end));
  }

  function buildGapRemovedSrt({ alignFirstStart = MaweSettings.EDITOR_SETTINGS.exportStartAtZero } = {}) {
  AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA);
  const removed = MaweGapRemoveData.getRemovedGapRanges();
  if (!removed.length) {
    MaweHint.flashHint(MAWE_I18N.t('ui.no.silent.gaps.removed.yet.open.silent.gaps.and'), 'invalid');
    return null;
  }
  const { segments, overlaySet, overlaySegments } = cleanupMergedExportSegments({ includeTextCuts: true });
  const mapping = AsrGapRemoveCore.createGapTimeMapping(removed);
  const keptSegments = filterSegmentsInsideRemovedGaps(segments, mapping);
  const firstEnabledIndex = AsrEditorUtils.getSrtExportFirstIndex(
    keptSegments,
    alignFirstStart,
  );
  return AsrEditorUtils.buildSrtPayload(keptSegments, {
    alignFirstStart,
    firstEnabledIndex,
    mapTime: mapping.mapTime,
    ensurePositiveDuration: true,
    colorContextResolver: MaweExportContext.exportColorContextResolver(overlaySet, overlaySegments),
    ...MaweSpeakerLabels.speakerLabelExportOptions(),
    assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    formatTime: MaweCueElements.fmtSrtTime,
  });
}



  function buildGapRemovedAss({ onAssPlan = null, pngEventNames = false,
    alignFirstStart = MaweSettings.EDITOR_SETTINGS.exportStartAtZero } = {}) {
  AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA, 'all');
  const removed = MaweGapRemoveData.getRemovedGapRanges();
  if (!removed.length) {
    MaweHint.flashHint(MAWE_I18N.t('ui.no.silent.gaps.removed.yet.open.silent.gaps.and'), 'invalid');
    return null;
  }
  const mapping = AsrGapRemoveCore.createGapTimeMapping(removed);
  const mainSegments = filterSegmentsInsideRemovedGaps(AsrEditorUtils.TrackPolicy.isTrackEnabled(AsrEditorUtils.getMainTrack(MaweBoot.DATA), 'export') ? cleanupMainSegments({ includeTextCuts: true }) : [], mapping);
  const firstEnabledIndex = AsrEditorUtils.getSrtExportFirstIndex(
    mainSegments,
    alignFirstStart,
  );
  // 去空隙 ASS 与常规 ASS 同一三轨契约：叠加轨与副字幕也随导出，
  // 时间统一经 mapGapRemovedTime 压缩；完全在空隙内的字幕同样整体丢弃。
  // onAssPlan 透传给表情包烧录：排版计划与 ASS 文本同一份（收缩时间轴），
  // 字幕位置与表情包窗口天然一致。
  const { overlaySegments } = cleanupMergedExportSegments();
  const extension = AsrEditorUtils.getExtensionTrack(MaweBoot.DATA);
  const extensionSegments = cleanupSegments(AsrEditorUtils.TrackPolicy.isTrackEnabled(extension, 'export') ? extension.segments : []);
  return AsrEditorUtils.buildAssPayload(mainSegments, {
    ...assExportOptions(),
    pngEventNames,
    alignFirstStart,
    firstEnabledIndex,
    overlaySegments: filterSegmentsInsideRemovedGaps(overlaySegments, mapping),
    extensionSegments: filterSegmentsInsideRemovedGaps(extensionSegments, mapping),
    mapTime: mapping.mapTime,
    onAssPlan,
    ...MaweSpeakerLabels.speakerLabelExportOptions(),
  });
}



  function usedSubtitleColors() {
  const { segments, overlaySet, overlaySegments } = cleanupMergedExportSegments();
  const resolveColor = MaweExportContext.exportColorContextResolver(overlaySet, overlaySegments);
  if (MaweBoot.DATA.annotation_mode === 'speaker') {
    const colors = new Map();
    for (const segment of segments) {
      if (segment.disabled) continue;
      const color = AsrEditorUtils.effectiveSegmentColor(MaweBoot.DATA, segment, resolveColor(segment));
      const key = color?.value || 'default';
      if (!colors.has(key)) colors.set(key, color
        ? { name: key, value: key, label: MaweColors.COLOR_BY_NAME[color.name]?.label || key }
        : { name: 'default', label: '默认' });
    }
    return [...colors.values()];
  }
  const names = new Set(segments.filter((segment) => !segment.disabled).map((segment) => (
    AsrEditorUtils.effectiveSegmentColor(MaweBoot.DATA, segment, resolveColor(segment))?.name || 'default'
  )).filter((name) => name === 'default' || MaweColors.COLOR_BY_NAME[name]));
  return [
    ...MaweColors.COLOR_PALETTE.filter((color) => names.has(color.name)),
    ...(names.has('default') ? [{ name: 'default', label: '默认' }] : []),
  ];
}



  // The menu needs presence only. Stop at the first exportable color.
  function hasSubtitleColors() {
    const { segments, overlaySet, overlaySegments } = cleanupMergedExportSegments();
    const resolveColor = MaweExportContext.exportColorContextResolver(overlaySet, overlaySegments);
    return segments.some(segment => {
      if (segment.disabled) return false;
      const color = AsrEditorUtils.effectiveSegmentColor(MaweBoot.DATA, segment, resolveColor(segment));
      return MaweBoot.DATA.annotation_mode === 'speaker' ? Boolean(color?.value)
        : Boolean(color?.name && color.name !== 'default' && Object.hasOwn(MaweColors.COLOR_BY_NAME, color.name));
    });
  }

  function updateSubtitleExportUi() {
    const bilingual = AsrEditorUtils.TrackPolicy.isTrackEnabled(MaweMultiSubtitleCore.getActiveExtensionTrack(), 'export');
    const hasSecondary = MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments
      ?.some((segment) => segment && segment.disabled !== true && String(segment.text || '').trim());
    const mainItem = document.getElementById('download-full-srt');
    if (mainItem) mainItem.textContent = MAWE_I18N?.translateText?.(bilingual ? '主字幕 SRT' : 'SRT')
      || (bilingual ? '主字幕 SRT' : 'SRT');
    const hasColors = hasSubtitleColors();
    if (MaweDom.downloadColorSrtItem) MaweDom.downloadColorSrtItem.hidden = !hasColors;
    if (MaweDom.subtitleExportSeparator) MaweDom.subtitleExportSeparator.hidden = !(hasColors || bilingual);
    if (MaweDom.downloadGapRemovedColorSrtItem) MaweDom.downloadGapRemovedColorSrtItem.hidden = !hasColors;
    if (MaweDom.gapRemovedSubtitleExportSeparator) MaweDom.gapRemovedSubtitleExportSeparator.hidden = !hasColors;
    if (MaweDom.subtitleExportDropdown) MaweDom.subtitleExportDropdown.hidden = false;
    for (const item of [MaweDom.downloadMultiSrtButton, document.getElementById('download-bilingual-srt')]) {
      if (!item) continue;
      item.hidden = !bilingual;
      item.classList.toggle('disabled', !hasSecondary);
      item.setAttribute('aria-disabled', String(!hasSecondary));
    }
  }



  function safeColorExportFilenameSuffix(value, fallback) {
    const normalized = String(value ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, '_')
      .replace(/[\\/:*?"<>|]/g, '_')
      .replace(/[. ]+$/g, '')
      .trim();
    return normalized || fallback;
  }



  function colorExportFilenameSuffix(color, speakerSettings = MaweSpeakerLabels.getSpeakerLabelSettings()) {
    const colorSuffix = MAWE_I18N?.exportTag?.(color.name) || color.name;
    if (MaweSettings.EDITOR_SETTINGS.exportSpeakerNamesAsSuffix && MaweBoot.DATA.annotation_mode === 'speaker') {
      const names = (MaweBoot.DATA.speakers || []).filter(speaker => speaker.color.toLowerCase() === color.value?.toLowerCase())
        .map(speaker => speaker.name).filter(Boolean);
      return safeColorExportFilenameSuffix([...new Set(names)].join('_'), colorSuffix);
    }
    if (!MaweSettings.EDITOR_SETTINGS.exportSpeakerNamesAsSuffix
        || speakerSettings.mapping_enabled !== true
        || color.name === 'default') {
      return colorSuffix;
    }
    return safeColorExportFilenameSuffix(speakerSettings.names?.[color.name], colorSuffix);
  }

  MaweExportSrt = Object.freeze({
    cleanupSegments,
    cleanupMainSegments,
    cleanupPreviewSegment,
    cleanupPreviewSegments,
    setCleanupProjectionCacheEnabled,
    isCleanupProjectionCacheEnabled,
    currentAssVideoResolution,
    assExportOptions,
    buildAss,
    buildExtensionSrt,
    buildBilingualSrt,
    buildGapRemovedSrt,
    buildGapRemovedAss,
    usedSubtitleColors,
    updateSubtitleExportUi,
    safeColorExportFilenameSuffix,
    colorExportFilenameSuffix,
    get EXPORT_KEEP_DISABLED_PLACEHOLDER() { return EXPORT_KEEP_DISABLED_PLACEHOLDER; },
    set EXPORT_KEEP_DISABLED_PLACEHOLDER(v) { EXPORT_KEEP_DISABLED_PLACEHOLDER = v; },
    buildSrt,
    captureVideoSrt,
    downloadColorSrts,
    gapRemovedExportContext,
    buildDynamicCaptionExportData,
    gapRemovedMediaReference,
    buildGapRemovedFfconcat,
    buildGapRemovedRegionsJson
  });
}
