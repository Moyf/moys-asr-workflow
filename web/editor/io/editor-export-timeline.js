import { MawePreviewAudio } from '../media/editor-preview-audio.js';
import { AsrGapRemoveCore } from '../../shared/gap-remove-core.js';
import { stickerRevisionFields, timelineHasSticker, stickerRevisionError } from './editor-sticker-revision.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { MaweTimeline } from '../cues/editor-timeline.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweColors } from '../styles/editor-colors.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweDisplaySettings } from '../ui/editor-display-settings.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweWorkspaces } from '../ui/editor-workspaces.js';
import { MaweExportSrt } from './editor-export-srt.js';
import { MaweProjectMediaInputs } from './editor-project-media-inputs.js';
import { MaweProjectSave } from './editor-project-save.js';
import { MaweExportContext } from './editor-wiring-export-context.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export let MaweExportTimeline;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
export function initExportTimelineModule() {
  // 时间线导出：工作区 JSON、Resolve/OTIO/otioz 与下载拷贝工具。
  // 由 split-cluster codemod 自 editor.js 拆出。
  function buildWorkspaceJson() {
    const workspace = buildCurrentWorkspaceData();
    return JSON.stringify(workspace || {}, null, 2);
  }



  function buildCurrentWorkspaceData() {
    const workspace = MaweCoreState.waveformEditor?.getLayoutData?.() || MaweBoot.DATA.workspace;
    if (!workspace) return workspace;
    const stored = MaweBoot.DATA.workspace || {};
    const selectedPreset = MaweWorkspaces.currentServerWorkspaceName
      ? `saved:${MaweWorkspaces.currentServerWorkspaceName}`
      : MaweWorkspaces.currentBuiltinWorkspaceName || MaweWorkspaces.workspacePresetSelect?.value || workspace.preset;
    return { ...stored, ...workspace, selectedPreset,
      waveformSettings: { ...stored.waveformSettings, ...workspace.waveformSettings },
      editorDisplay: { ...stored.editorDisplay, ...MaweDisplaySettings.getEditorDisplaySettings() } };
  }



  function buildResolveJson() {
    const groupStickers = AsrEditorUtils.subtitleGroupRanges(MaweBoot.DATA, 'sticker', { trackIds: AsrEditorUtils.TrackPolicy.selectTracks(MaweBoot.DATA, 'all', 'export').map(track => track.id) })
      .filter(range => range.enabled).map(range => ({
        ...AsrEditorUtils.cloneJsonValue(range.source),
        group_id: range.id, start_ms: range.start, end_ms: range.end,
        abs_path: MaweSelection.stickerAbsPath(range.source),
      }));
    const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
    const segments = (AsrEditorUtils.TrackPolicy.isTrackEnabled(main, 'export') ? MaweExportSrt.cleanupMainSegments() : []).map((seg, idx) => {
      const groupSticker = !seg.disabled
        ? AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, seg, 'sticker') : null;
      const sticker = groupSticker ? { ...groupSticker, start: seg.start, end: seg.end } : null;
      if (sticker) {
        const absPath = MaweSelection.stickerAbsPath(sticker);
        if (absPath) sticker.abs_path = absPath;
      }
      const groupColor = AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, seg, 'color');
      const displayColor = AsrEditorUtils.effectiveSegmentColor(MaweBoot.DATA, seg, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
      const colorName = displayColor?.name || null;
      return {
        idx,
        start_ms: seg.start,
        end_ms: seg.end,
        text: MaweSpeakerLabels.subtitleExportText(seg, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments),
        color: MaweBoot.DATA.annotation_mode === 'speaker' ? displayColor : groupColor || null,
        color_ref: null,
        resolve_color: colorName,
        sticker: null,
        sticker_group_id: seg.sticker_group_id,
        color_group_id: MaweBoot.DATA.annotation_mode === 'speaker' ? undefined : seg.color_group_id,
        sticker_ref: null,
      };
    });
    const colorCount = segments.filter(s => s.resolve_color || s.color?.value).length;
    const stickerCount = groupStickers?.length || segments.filter(s => s.sticker).length;
    if (!colorCount && !stickerCount) {
      MaweHint.flashHint(MAWE_I18N.t('ui.there.are.no.colors.or.stickers.configured.for.resolve'), 'invalid');
      return null;
    }
    return JSON.stringify({
      schema: groupStickers ? 'moy.asr_subtitle_editor.resolve.v2' : 'moy.asr_subtitle_editor.resolve.v1',
      ...(groupStickers ? { stickers: groupStickers, subtitle_groups: MaweBoot.DATA.subtitle_groups } : {}),
      source: 'moys-asr-workflow',
      filename_base: MaweBoot.FILENAME_BASE,
      media: MaweBoot.DATA.media || '',
      sticker_root: MaweBoot.STICKER_ROOT || '',
      color_palette: MaweColors.COLOR_PALETTE,
      segments,
    }, null, 2);
  }


  const OTIO_STICKER_FPS = 60;



  function otioTime(frames, fps = OTIO_STICKER_FPS) {
    return {
      OTIO_SCHEMA: 'RationalTime.1',
      rate: fps,
      value: Number(frames),
    };
  }



  function otioTimeRange(startFrames, durationFrames, fps = OTIO_STICKER_FPS) {
    return {
      OTIO_SCHEMA: 'TimeRange.1',
      duration: otioTime(durationFrames, fps),
      start_time: otioTime(startFrames, fps),
    };
  }



  function msToOtioFrames(ms, fps = OTIO_STICKER_FPS) {
    return Math.round(ms / 1000 * fps);
  }



  function mediaStartOtioFrames() {
    const reference = MaweBoot.DATA.media_time_reference;
    const sampleRate = Number(reference?.sample_rate);
    const samples = Number(reference?.time_reference_samples);
    if (!Number.isFinite(sampleRate) || sampleRate <= 0
        || !Number.isFinite(samples) || samples < 0) {
      return 0;
    }
    return samples / sampleRate * OTIO_STICKER_FPS;
  }



  const OTIO_MARKER_COLORS = Object.freeze({
    yellow: 'YELLOW',
    green: 'GREEN',
    red: 'RED',
    purple: 'PURPLE',
    // OTIO has no gray marker enum; BLACK distinguishes it from unassigned WHITE.
    blue: 'BLUE', orange: 'ORANGE', cyan: 'CYAN', magenta: 'MAGENTA', gray: 'BLACK',
  });


  const OTIO_DEFAULT_MARKER_COLOR = 'WHITE';

  // 工程「标记与区段」色板（见 web/shared/utils/markers.js）→ OTIO 命名色。
  // Lavender 在 OTIO 中归并为 PURPLE；保留历史工程色值的映射。
  const MARKER_HEX_TO_OTIO_COLORS = Object.freeze({
    '#3e63dd': 'BLUE',
    '#00a2c7': 'CYAN',
    '#46a758': 'GREEN',
    '#f5d90a': 'YELLOW',
    '#f5b81b': 'YELLOW',
    '#e5484d': 'RED',
    '#ef5da8': 'PINK',
    '#8e4ec6': 'PURPLE',
    '#b18be8': 'PURPLE',
    '#ffffff': 'WHITE',
    '#d6409f': 'MAGENTA',
    '#45a3f5': 'BLUE',
    '#a06e3b': 'ORANGE',
  });

  function otioMarkerColorForHex(hex) {
    if (typeof hex !== 'string') return OTIO_DEFAULT_MARKER_COLOR;
    return MARKER_HEX_TO_OTIO_COLORS[hex.trim().toLowerCase()] || OTIO_DEFAULT_MARKER_COLOR;
  }



  function buildGapRemovedSubtitleMarkers(interval, sourceStartFrame = 0, segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, colorContext = segments, gapRemoved = false) {
  const intervalStartMs = Math.max(0, Math.round(Number(interval?.start) || 0));
  const intervalEndMs = Math.max(
    intervalStartMs,
    Math.round(Number(interval?.end) || 0),
  );
  const clipStartFrame = msToOtioFrames(intervalStartMs);
  const clipEndFrame = msToOtioFrames(intervalEndMs);
  if (clipEndFrame <= clipStartFrame) return [];

  if (segments === AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments
      && !AsrEditorUtils.TrackPolicy.isTrackEnabled(AsrEditorUtils.getMainTrack(MaweBoot.DATA), 'export')) return [];
  const projectRetained = segments === AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments
    ? AsrGapRemoveCore.createCleanupRetainedProjector(MaweBoot.DATA.gap_remove, { includeTextCuts: gapRemoved })
    : null;
  return segments.flatMap((segment) => {
    if (!segment || segment.disabled) return [];
    const segmentStartMs = Number(segment.start);
    const segmentEndMs = Number(segment.end);
    if (!Number.isFinite(segmentStartMs) || !Number.isFinite(segmentEndMs)
        || segmentEndMs <= segmentStartMs
        || segmentEndMs <= intervalStartMs || segmentStartMs >= intervalEndMs) {
      return [];
    }
    const projected = projectRetained ? projectRetained([segment])[0] : segment;
    if (projected.disabled) return [];
    const startMs = Math.max(intervalStartMs, Number(projected.start));
    const endMs = Math.min(intervalEndMs, Number(projected.end));
    if (endMs <= startMs) return [];

    const markerStartFrame = sourceStartFrame + msToOtioFrames(startMs);
    const markerEndFrame = sourceStartFrame + msToOtioFrames(endMs);
    if (markerEndFrame <= markerStartFrame) return [];

    const displayColor = AsrEditorUtils.effectiveSegmentColor(MaweBoot.DATA, segment, colorContext);
    const colorName = displayColor?.name;
    return [{
      OTIO_SCHEMA: 'Marker.2',
      metadata: displayColor ? { maw: { display_color: displayColor.value } } : {},
      name: MaweSpeakerLabels.subtitleExportText(projected, colorContext),
      // 字幕来源的标记在备注里自明来源；名称本身即字幕内容。
      comment: 'MAW 字幕',
      color: OTIO_MARKER_COLORS[colorName] || otioMarkerColorForHex(displayColor?.value),
      marked_range: otioTimeRange(
        markerStartFrame,
        markerEndFrame - markerStartFrame,
      ),
    }];
  });
}


  // 工程「标记与区段」（MOSP markers 字段）→ OTIO Marker：名称写 name，
  // 备注写 comment（AI 复核原因已包含在 note 中）；单点标记按 1 帧写入
  // （与达芬奇自建 marker 一致），区段按起止帧写入。只导出与当前区间有
  // 交集的标记，坐标系处理与字幕标记一致。
  function buildMarkerFieldMarkers(interval, sourceStartFrame = 0, markers = MaweBoot.DATA.markers) {
    const intervalStartMs = Math.max(0, Math.round(Number(interval?.start) || 0));
    const intervalEndMs = Math.max(
      intervalStartMs,
      Math.round(Number(interval?.end) || 0),
    );
    if (intervalEndMs <= intervalStartMs) return [];
    if (!Array.isArray(markers)) return [];
    return markers.flatMap((marker) => {
      if (!marker) return [];
      const startMs = Number(marker.start);
      if (!Number.isFinite(startMs)) return [];
      const isRegion = AsrEditorUtils.markerKind(marker) === 'region';
      const entry = (rangeStartFrame, durationFrames) => ({
        OTIO_SCHEMA: 'Marker.2',
        metadata: {},
        name: String(marker.name || ''),
        comment: String(marker.note || ''),
        color: otioMarkerColorForHex(marker.color),
        marked_range: otioTimeRange(rangeStartFrame, durationFrames),
      });
      // 单点标记：位置落在区间内即导出，按 1 帧写入（与达芬奇自建 marker 一致）。
      if (!isRegion) {
        if (startMs < intervalStartMs || startMs > intervalEndMs) return [];
        return [entry(sourceStartFrame + msToOtioFrames(startMs), 1)];
      }
      const endMs = Number(marker.end);
      const clippedStart = Math.max(intervalStartMs, startMs);
      const clippedEnd = Math.min(intervalEndMs, Math.max(startMs, endMs));
      if (clippedEnd <= clippedStart) return [];
      const markerStartFrame = sourceStartFrame + msToOtioFrames(clippedStart);
      const markerEndFrame = sourceStartFrame + msToOtioFrames(clippedEnd);
      return [entry(markerStartFrame, Math.max(1, markerEndFrame - markerStartFrame))];
    });
  }



  function stickerTargetUrl(absPath) {
    let value = String(absPath || '');
    if (!value) return '';
    if (/^file:\/\//i.test(value)) {
      try {
        // Older projects can store file URLs with raw %, # and ? in the path.
        const escaped = value.replace(/%(?![0-9a-f]{2})/gi, '%25')
          .replaceAll('#', '%23').replaceAll('?', '%3F');
        const url = new URL(escaped);
        const pathname = decodeURIComponent(url.pathname);
        value = url.hostname ? `//${url.hostname}${pathname}` : pathname.replace(/^\/(?=[A-Za-z]:\/)/, '');
      } catch {
        return value;
      }
    }
    if (/^(?:[A-Za-z]:|\\\\)/.test(value)) value = value.replace(/\\/g, '/');
    // Resolve looks up escaped characters literally. Use an absolute filesystem
    // path when a file URL would require escaping, including literal %, # and ?.
    if (encodeURI(value) !== value || /[?#]/.test(value)) return value;
    if (value.startsWith('//')) return `file:${value}`;
    if (/^[A-Za-z]:/.test(value)) return `file:///${value}`;
    return `file:///${value.replace(/^\/+/, '')}`;
  }



  function mediaTargetUrl() {
    // Browser-local replacements have no native path. Neither the old server
    // binding nor a not-yet-updated currentSrc may identify the replacement.
    if (MaweProjectMediaInputs.currentMediaBlobUrl) return '';
    const media = String(MaweBoot.DATA.media || '');
    if (/^(?:file:\/\/|[A-Za-z]:[\\/]|\/|\\\\)/i.test(media)) {
      return stickerTargetUrl(media);
    }
    // Portable projects keep a relative media reference. The localhost host
    // already resolved its source; this binding is cleared on project import.
    const boundMedia = String(MaweBoot.SERVER_CONFIG?.autoLoadedMediaPath || '');
    if (/^(?:file:\/\/|[A-Za-z]:[\\/]|\/|\\\\)/i.test(boundMedia)) {
      return stickerTargetUrl(boundMedia);
    }
    const current = String(MaweCoreState.player?.currentSrc || '').trim();
    if (/^file:\/\//i.test(current)) return stickerTargetUrl(current);
    return '';
  }



  function buildTimelineMediaClip(
    interval, index, kind, targetUrl, sourceStartFrame, sourceDurationFrames,
    {
      includeSubtitleMarkers = false,
      includeMarkerRegions = false,
      gapRemoved = false,
      audioTrack = null,
      audioTrackIndex = 0,
      clipName = '',
    } = {},
  ) {
    const startFrame = msToOtioFrames(interval.start);
    const endFrame = msToOtioFrames(interval.end);
    const durationFrames = Math.max(1, endFrame - startFrame);
    const audioMetadata = otioAudioTrackMetadata(audioTrack, audioTrackIndex);
    const clipMetadata = {
      ...(gapRemoved ? {
        moy: {
          gap_remove_source_start_ms: interval.start,
          gap_remove_source_end_ms: interval.end,
          gap_remove_sequence_index: index,
          ...(audioMetadata.moy || {}),
        },
      } : audioMetadata),
      ...resolveOtioClipMetadata(kind, audioTrack, audioTrackIndex, index + 1),
    };
    return {
      OTIO_SCHEMA: 'Clip.2',
      metadata: clipMetadata,
      name: clipName || `${kind} ${index + 1}`,
      source_range: otioTimeRange(sourceStartFrame + startFrame, durationFrames),
      effects: [],
      markers: [
        ...(includeSubtitleMarkers
          ? buildGapRemovedSubtitleMarkers(interval, sourceStartFrame, undefined, undefined, gapRemoved)
          : []),
        ...(includeMarkerRegions
          ? buildMarkerFieldMarkers(interval, sourceStartFrame)
          : []),
      ],
      enabled: true,
      color: null,
      media_references: {
        DEFAULT_MEDIA: {
          OTIO_SCHEMA: 'ExternalReference.1',
          metadata: audioMetadata,
          name: clipName,
          available_range: otioTimeRange(sourceStartFrame, sourceDurationFrames),
          available_image_bounds: null,
          target_url: targetUrl,
        },
      },
      active_media_reference_key: 'DEFAULT_MEDIA',
    };
  }



  function buildTimelineOtio({
  gapRemoved = false,
  includeStickers = false,
  includeSubtitleMarkers = true,
  includeMarkerRegions = true,
} = {}) {
  const removed = gapRemoved ? MaweGapRemoveData.getRemovedGapRanges() : [];
  if (gapRemoved && !removed.length) {
    MaweHint.flashHint(MAWE_I18N.t('ui.no.silent.gaps.removed.yet.open.silent.gaps.and'), 'invalid');
    return null;
  }
   const durationMs = MawePreviewAudio?.originalDurationMs || MaweCoreState.waveformEditor?.sourceDurationMs || Math.round(Number(MaweCoreState.player?.duration) * 1000) || 0;
  if (!durationMs) {
    MaweHint.flashHint(MAWE_I18N.t('ui.media.duration.is.unavailable.import.media.before.exporting.otio'), 'invalid');
    return null;
  }
  const targetUrl = mediaTargetUrl();
  if (!targetUrl) {
    MaweHint.flashHint(MAWE_I18N.t('ui.an.absolute.media.path.is.required.open.the.project'), 'invalid');
    return null;
  }
  const intervals = gapRemoved
    ? AsrEditorUtils.buildGapRemovedIntervals(durationMs, removed)
    : [{ start: 0, end: durationMs }];
  if (!intervals.length) {
    MaweHint.flashHint(
      gapRemoved ? '移除静音空隙后没有剩余媒体，无法导出 OTIO' : '媒体时长不可用，无法导出 OTIO',
      'warning',
    );
    return null;
  }
  const sourceDurationFrames = Math.max(1, msToOtioFrames(durationMs));
  const sourceStartFrame = mediaStartOtioFrames();
  const mediaMetadata = MaweTimeline.normalizeMediaMetadata(MaweBoot.DATA.media_metadata);
  const audioMetadata = Array.isArray(mediaMetadata?.audio_tracks)
    ? mediaMetadata.audio_tracks : null;
  const clipName = otioMediaName(targetUrl);
  const audioEntries = audioMetadata === null
    ? [{ audioTrack: null, index: 0 }]
    : audioMetadata.map((audioTrack, index) => ({ audioTrack, index }));
  const audioSpecs = audioEntries.length || MaweCoreState.player?.tagName !== 'AUDIO'
    ? audioEntries.map(({ audioTrack, index }) => ({
      name: otioAudioTrackName(audioTrack, index, audioEntries.length),
      kind: 'Audio',
      audioTrack,
      audioTrackIndex: index,
    }))
    : [{ name: '音频', kind: 'Audio', audioTrack: null, audioTrackIndex: 0 }];
  const trackSpecs = MaweCoreState.player?.tagName === 'AUDIO'
    ? audioSpecs
    : [{ name: '视频', kind: 'Video', audioTrack: null, audioTrackIndex: 0 }, ...audioSpecs];
  const tracks = trackSpecs.map((track, trackIndex) => ({
    OTIO_SCHEMA: 'Track.1',
    metadata: {
      ...otioAudioTrackMetadata(track.audioTrack, track.audioTrackIndex),
      ...resolveOtioTrackMetadata(track.kind, track.audioTrack),
    },
    name: track.name,
    source_range: null,
    effects: [],
    markers: [],
    enabled: true,
    color: null,
    children: intervals.map((interval, index) => buildTimelineMediaClip(
      interval,
      index,
      track.kind,
      targetUrl,
      sourceStartFrame,
      sourceDurationFrames,
      {
        includeSubtitleMarkers: includeSubtitleMarkers && (
          track.kind === 'Video'
          || (track.kind === 'Audio' && MaweCoreState.player?.tagName === 'AUDIO' && trackIndex === 0)
        ),
        includeMarkerRegions: includeMarkerRegions && (
          track.kind === 'Video'
          || (track.kind === 'Audio' && MaweCoreState.player?.tagName === 'AUDIO' && trackIndex === 0)
        ),
        gapRemoved,
        audioTrack: track.audioTrack,
        audioTrackIndex: track.audioTrackIndex,
        clipName,
      },
    )),
    kind: track.kind,
  }));
  // 勾选「时间线包含表情包」时，把表情包作为叠加视频轨合并进同一个 OTIO 时间线；
  // 没有表情包时静默跳过，仅保留时间线本体。
  if (includeStickers) {
    const collected = collectStickerOtioEntries(removed);
    if (collected.error) {
      MaweHint.flashHint(collected.error, 'warning');
      return null;
    }
    if (collected.entries.length) {
      const stickerTrack = buildStickerOtioTrack(collected.entries);
      if (stickerTrack.error) {
        MaweHint.flashHint(stickerTrack.error, 'warning');
        return null;
      }
      tracks.push(stickerTrack.track);
    }
  }
  // 叠加轨独立导出：字幕以「叠加字幕」标记轨写入（与主轨 clip 标记分开），
  // 表情包在「叠加表情」视频轨（与主轨表情包轨分开）；轨道为空时静默跳过。
  const overlaySegments = AsrEditorUtils.TrackPolicy.isTrackEnabled(AsrEditorUtils.getOverlayTrack(MaweBoot.DATA), 'export')
    ? (AsrEditorUtils.getOverlayTrack(MaweBoot.DATA)?.segments || []) : [];
  if (overlaySegments.length) {
    if (includeSubtitleMarkers) {
      const overlayMarkerTrack = MaweExportContext.buildOverlaySubtitleOtioTrack(overlaySegments, intervals, sourceStartFrame);
      if (overlayMarkerTrack.children.length) tracks.push(overlayMarkerTrack);
    }
    if (includeStickers) {
      const collected = collectStickerOtioEntries(removed, overlaySegments);
      if (collected.error) {
        MaweHint.flashHint(collected.error, 'warning');
        return null;
      }
      if (collected.entries.length) {
        const stickerTrack = buildStickerOtioTrack(collected.entries, '叠加表情');
        if (stickerTrack.error) {
          MaweHint.flashHint(stickerTrack.error, 'warning');
          return null;
        }
        tracks.push(stickerTrack.track);
      }
    }
  }
  const metadata = {
    moy: {
      source_media: targetUrl,
      ...(audioMetadata !== null ? {
        audio_tracks: audioMetadata.map((audioTrack, index) => ({
          ...otioAudioTrackMetadata(audioTrack, index).moy,
        })),
      } : {}),
      ...(gapRemoved ? {
        gap_remove_schema: MaweSettings.GAP_REMOVE_SCHEMA,
        removed_gaps_ms: removed,
      } : {}),
    },
    Resolve_OTIO: {
      'Resolve OTIO Meta Version': '1.0',
    },
  };
  return JSON.stringify({
    OTIO_SCHEMA: 'Timeline.1',
    metadata,
    name: gapRemoved ? `${MaweBoot.FILENAME_BASE}_去空隙` : MaweBoot.FILENAME_BASE,
    global_start_time: otioTime(0),
    tracks: {
      OTIO_SCHEMA: 'Stack.1',
      metadata: {},
      name: 'tracks',
      source_range: null,
      effects: [],
      markers: [],
      enabled: true,
      color: null,
      children: tracks,
    },
  }, null, 4);
}



  function buildSourceOtio() {
    return buildTimelineOtio({
      gapRemoved: false,
      includeStickers: MaweSettings.EDITOR_SETTINGS.otioExportIncludeStickers,
      includeSubtitleMarkers: MaweSettings.EDITOR_SETTINGS.otioExportIncludeMarkers,
      includeMarkerRegions: MaweSettings.EDITOR_SETTINGS.otioExportIncludeMarkerRegions,
    });
  }



  function buildGapRemovedOtio() {
    return buildTimelineOtio({
      gapRemoved: true,
      includeStickers: MaweSettings.EDITOR_SETTINGS.otioExportIncludeStickers,
      includeSubtitleMarkers: MaweSettings.EDITOR_SETTINGS.otioExportIncludeMarkers,
      includeMarkerRegions: MaweSettings.EDITOR_SETTINGS.otioExportIncludeMarkerRegions,
    });
  }



  function stickerOtioName(sticker, absPath) {
    if (sticker?.name) return sticker.name;
    if (sticker?.filename) return sticker.filename.replace(/\.[^.]+$/, '');
    return String(absPath || 'sticker').split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
  }



  function buildStickerOtio() {
    // 传空数组而非 null：函数体内用 removed.length 判断是否走去空隙映射分支，
    // 空数组 .length===0（falsy）正确退化为原始时间线，且避免 null.length 崩溃。
    const collected = collectStickerOtioEntries([], undefined, { allGroups: true });
    if (collected.error) {
      MaweHint.flashHint(collected.error, 'warning');
      return null;
    }
    if (!collected.entries.length) {
      MaweHint.flashHint(MAWE_I18N.t('ui.there.are.no.stickers.to.export.as.otio'), 'invalid');
      return null;
    }
    const result = buildStickerOtioTimeline(collected.entries, `${MaweBoot.FILENAME_BASE}_表情包`);
    if (result.error) {
      MaweHint.flashHint(result.error, 'warning');
      return null;
    }
    return result.json;
  }



  // 收集表情包条目；当传入 removed gaps 时，把每条表情包的时间映射到去空隙后的时间线，
  // 并跳过完全落在空隙内、映射后时长归零的条目。removed 为空数组时退化为原始时间线。
  // 表情包必须有真实磁盘路径（服务器 OTIO/OTIOZ 均按 sticker_rel 读盘）。
  function collectStickerOtioEntries(removed, segments = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, { allGroups = false } = {}) {
  const role = segments === AsrEditorUtils.getOverlayTrack(MaweBoot.DATA)?.segments ? 'overlay' : 'main';
  const selectedTrack = role === 'overlay' ? AsrEditorUtils.getOverlayTrack(MaweBoot.DATA) : AsrEditorUtils.getMainTrack(MaweBoot.DATA);
  if (!allGroups && !AsrEditorUtils.TrackPolicy.isTrackEnabled(selectedTrack, 'export')) return { entries: [] };
  segments = AsrEditorUtils.subtitleGroupRanges(MaweBoot.DATA, 'sticker', { trackIds: AsrEditorUtils.TrackPolicy.selectTracks(MaweBoot.DATA, 'all', 'export').map(track => track.id) })
    .filter(range => range.enabled && (allGroups || range.track === role))
    .map(range => ({ start: range.start, end: range.end, sticker: range.source }));
  const mapTime = removed.length ? AsrGapRemoveCore.createGapTimeMapping(removed).mapTime : null;
  const entries = [];
  for (let idx = 0; idx < segments.length; idx++) {
    const seg = segments[idx];
    if (seg.disabled) continue;
    const sticker = seg.sticker;
    if (!sticker) continue;
    const absPath = MaweSelection.stickerAbsPath(sticker);
    if (!absPath) {
      return { error: '表情包缺少真实磁盘路径；请先设置实际表情包根目录后再导出 OTIO' };
    }
    // Continuous group ranges include disabled members while any member is enabled.
    const origStart = seg.start;
    const origEnd = seg.end;
    if (origEnd <= origStart) continue;
    const startMs = mapTime ? mapTime(origStart) : origStart;
    const endMs = mapTime ? mapTime(origEnd) : origEnd;
    // 映射后归零说明整张表情包都在被移除的空隙内，丢弃
    if (endMs <= startMs) continue;
    entries.push({
      idx,
      startMs,
      endMs,
      absPath,
      sticker_rel: sticker.rel || '',
      name: stickerOtioName(sticker, absPath),
    });
  }
  return { entries };
}



  function buildStickerOtioTimeline(stickers, timelineName) {
    const result = buildStickerOtioTrack(stickers);
    if (result.error) return result;
    return {
      json: JSON.stringify({
        OTIO_SCHEMA: 'Timeline.1',
        metadata: {},
        name: timelineName,
        global_start_time: otioTime(0),
        tracks: {
          OTIO_SCHEMA: 'Stack.1',
          metadata: {},
          name: 'tracks',
          source_range: null,
          effects: [],
          markers: [],
          enabled: true,
          color: null,
          children: [result.track],
        },
      }, null, 4),
    };
  }



  function buildGapRemovedStickerOtio() {
    const removed = MaweGapRemoveData.getRemovedGapRanges();
    if (!removed.length) {
      MaweHint.flashHint(MAWE_I18N.t('ui.no.silent.gaps.removed.yet.open.silent.gaps.and'), 'invalid');
      return null;
    }
    const collected = collectStickerOtioEntries(removed, undefined, { allGroups: true });
    if (collected.error) {
      MaweHint.flashHint(collected.error, 'warning');
      return null;
    }
    if (!collected.entries.length) {
      MaweHint.flashHint(MAWE_I18N.t('ui.no.stickers.fall.within.the.kept.ranges.a.gap'), 'invalid');
      return null;
    }
    const result = buildStickerOtioTimeline(collected.entries, `${MaweBoot.FILENAME_BASE}_去空隙表情包`);
    if (result.error) {
      MaweHint.flashHint(result.error, 'warning');
      return null;
    }
    return result.json;
  }



  // OTIOZ 打包：前端把 timeline 交给服务器，服务器读盘打包 zip（content.otio + version.txt + media/*）。
  // 需要 server-editor 模式 + 已绑定工程 + 已校验的表情包根目录（与便携文件夹导出同源）。
  async function exportStickerOtoz(kind, buildTimeline, filename, description) {
    const tr = (s) => MAWE_I18N?.translateText?.(s) || s;
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    const payload = buildTimeline();
    if (!payload) return;
    const timeline = JSON.parse(payload);
    const revision = stickerRevisionFields(MaweBoot.SERVER_CONFIG, timelineHasSticker(timeline));
    if (!MaweBoot.SERVER_CONFIG?.canOtozStickerExport || !MaweBoot.SERVER_CONFIG?.otiozStickerExportUrl) {
      MaweHint.flashHint(MAWE_I18N.t('ui.cannot.export.sticker.otioz.here.requires.server.editor.with'), 'warning');
      return;
    }
    MaweHint.flashHint(MAWE_I18N.t('ui.generating.sticker.otioz.bundle.2'));
    try {
      const response = await MaweHost.server.fetch(MaweBoot.SERVER_CONFIG.otiozStickerExportUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestToken: MaweBoot.SERVER_CONFIG.requestToken,
          kind,
          timeline,
          ...revision,
        }),
      });
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(stickerRevisionError(err.error, MAWE_I18N?.language) || err.error || `服务器返回 ${response.status}`);
      }
      const blob = await response.blob();
      MaweHint.flashHint(MAWE_I18N.t('ui.otioz.generated.images.are.packed.into.the.zip'), 'success');
      await downloadFile(blob, filename, 'application/zip', {
        desc: description, types: { 'application/zip': ['.otioz'] }
      });
    } catch (error) {
      MaweHint.flashHint(`表情包 OTIOZ 导出失败：${error.message || error}`, 'warning', { error });
    }
  }



  async function exportTimelineOtioz(kind, buildTimeline, filename, description) {
    const tr = (s) => MAWE_I18N?.translateText?.(s) || s;
    if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
    const payload = buildTimeline();
    if (!payload) return false;
    const timeline = JSON.parse(payload);
    const revision = stickerRevisionFields(MaweBoot.SERVER_CONFIG, timelineHasSticker(timeline));
    if (!MaweBoot.SERVER_CONFIG?.canOtozTimelineExport || !MaweBoot.SERVER_CONFIG?.otiozTimelineExportUrl) {
      MaweHint.flashHint(MAWE_I18N.t('ui.cannot.export.timeline.otioz.here.requires.server.editor.with'), 'warning');
      return false;
    }
    MaweHint.flashHint(MAWE_I18N.t('ui.generating.timeline.otioz.bundle'));
    try {
      const response = await MaweHost.server.fetch(MaweBoot.SERVER_CONFIG.otiozTimelineExportUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestToken: MaweBoot.SERVER_CONFIG.requestToken,
          kind,
          timeline,
          ...revision,
        }),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        throw new Error(stickerRevisionError(error.error, MAWE_I18N?.language) || error.error || `服务器返回 ${response.status}`);
      }
      const blob = await response.blob();
      MaweHint.flashHint(MAWE_I18N.t('ui.timeline.otioz.generated.media.is.packed.into.the.zip'), 'success');
      return Boolean(await downloadFile(blob, filename, 'application/zip', {
        desc: description, types: { 'application/zip': ['.otioz'] },
      }));
    } catch (error) {
      MaweHint.flashHint(`${MAWE_I18N.t('ui.timeline.otioz.export.failed')}：${error.message || error}`, 'warning', { error });
      return false;
    }
  }



  const TIMELINE_OTIOZ_BUTTONS = ['download-otioz', 'download-gap-removed-otioz'];



  function updateTimelineOtiozExportButtons() {
    const available = Boolean(
      MaweBoot.SERVER_CONFIG?.canOtozTimelineExport && MaweBoot.SERVER_CONFIG?.otiozTimelineExportUrl,
    );
    TIMELINE_OTIOZ_BUTTONS.forEach((id) => {
      const button = document.getElementById(id);
      if (!button) return;
      if (!button.dataset.originalTitle) button.dataset.originalTitle = button.dataset.title || button.title;
      button.classList.toggle('sticker-disabled', !available);
      button.setAttribute('aria-disabled', available ? 'false' : 'true');
      button.title = available
        ? button.dataset.originalTitle
        : MAWE_I18N.t('ui.server.packaging.is.unavailable.open.the.project.via.server.2');
    });
  }



  // 表情包导出的两种交付格式：
  //   .otio（original 模式，引用本机路径）始终可用
  //   .otioz（服务器打包 zip）需要 server-editor + 已绑定工程文件，否则灰显并说明原因
  const STICKER_OTIOZ_BUTTONS = ['download-sticker-otioz', 'download-gap-removed-sticker-otioz'];



  function updateStickerExportButtons() {
    const serverOk = !!(MaweBoot.SERVER_CONFIG?.canOtozStickerExport && MaweBoot.SERVER_CONFIG?.otiozStickerExportUrl);
    // title 只写中文原文，i18n 的 translateAttributes 会按当前语言翻译（避免双真源）
    const apply = (ids, disabled, reason) => {
      ids.forEach((id) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (!el.dataset.originalTitle) el.dataset.originalTitle = el.dataset.title || el.title;
        el.classList.toggle('sticker-disabled', disabled);
        el.setAttribute('aria-disabled', disabled ? 'true' : 'false');
        el.title = disabled ? reason : el.dataset.originalTitle;
      });
    };
    apply(
      STICKER_OTIOZ_BUTTONS, !serverOk,
      '服务器打包模式不可用：请以 server-editor 打开并绑定工程文件后再导出 OTIOZ',
    );
  }



  // 灰显按钮的点击拦截：给出原因指引而非静默失败。
  function stickerExportBlocked(id) {
    const el = document.getElementById(id);
    if (el && el.classList.contains('sticker-disabled')) {
      const msg = `当前模式不可用：${el.dataset.title || el.title || '请使用另一种导出格式'}`;
      MaweHint.flashHint(MAWE_I18N?.translateText?.(msg) || msg);
      return true;
    }
    return false;
  }



  async function downloadFile(content, filename, mime, accept, { usePicker = true, detailed = false, separateFrame = false, projectCopy = false, beforeWrite = null } = {}) {
    const isSrt = filename.toLowerCase().endsWith('.srt');
    const fileContent = isSrt
      ? new Uint8Array([0xEF, 0xBB, 0xBF, ...new TextEncoder().encode(String(content))])
      : content;
    // 优先尝试 File System Access API（弹出保存路径选择对话框）
    if (usePicker && MaweHost.files.hasSavePicker()) {
      try {
        const handle = await MaweHost.files.pickSaveFile({
          suggestedName: filename,
          types: accept ? [{ description: accept.desc, accept: accept.types }] : undefined,
        });
        if (beforeWrite && !await beforeWrite()) return detailed ? { status: 'stale' } : false;
        await MaweHost.files.writeBlob(handle, () => new Blob([fileContent], { type: mime + ';charset=utf-8' }),
          projectCopy ? { projectMode: 'new' } : undefined);
        return detailed ? { status: 'saved' } : true;
      } catch (e) {
        // 用户取消保存对话框 — 静默退出，不回退
        if (e && e.name === 'AbortError') return detailed ? { status: 'cancelled' } : false;
        if (detailed) return { status: 'failed' };
        if (projectCopy) {
          // Never turn an explicit file conflict into a different download.
          const message = e?.message || '写入失败，工程未保存。';
          MaweHint.flashHint(MAWE_I18N?.translateText?.(message) || message, 'warning');
          return false;
        }
        // 其他错误（如安全限制、unsupported 文件类型）：回退到 anchor 下载
      }
    }
    // 兜底：传统 anchor 下载（不弹路径选择）
    if (beforeWrite && !await beforeWrite()) return detailed ? { status: 'stale' } : false;
    const blob = new Blob([fileContent], { type: mime + ';charset=utf-8' });
    MaweHost.files.downloadBlob(blob, filename, { separateFrame });
    return detailed ? { status: 'dispatched' } : true;
  }



  // === 标题区：媒体名点击复制 / 工程文件名点击复制 ===
  function copyText(text, hint) {
    navigator.clipboard.writeText(text).then(
      () => MaweHint.flashHint(hint || `已复制：${text}`, 'success'),
      () => { /* 降级：exec */ document.execCommand('copy'); MaweHint.flashHint(hint || `已复制：${text}`, 'success'); }
    );
  }



  function otioAudioTrackMetadata(audioTrack, fallbackIndex = 0) {
    if (!audioTrack || !Number.isInteger(audioTrack.stream_index) || audioTrack.stream_index < 0) {
      return {};
    }
    const audioIndex = otioAudioTrackIndex(audioTrack, fallbackIndex);
    const metadata = {
      audio_track_index: audioIndex,
      audio_stream_index: audioTrack.stream_index,
    };
    for (const field of ['codec', 'language', 'title']) {
      if (audioTrack[field]) metadata[field] = audioTrack[field];
    }
    if (Number.isInteger(audioTrack.channels) && audioTrack.channels > 0) {
      metadata.channels = audioTrack.channels;
    }
    if (Number.isInteger(audioTrack.sample_rate) && audioTrack.sample_rate > 0) {
      metadata.sample_rate = audioTrack.sample_rate;
    }
    if (audioTrack.default === true) metadata.default = true;
    return { moy: metadata };
  }



  function otioAudioTrackIndex(audioTrack, fallbackIndex = 0) {
    return Number.isInteger(audioTrack?.audio_index) && audioTrack.audio_index >= 0
      ? audioTrack.audio_index : fallbackIndex;
  }



  function otioAudioTrackName(audioTrack, index, total) {
    if (total <= 1) return '音频';
    const details = [audioTrack?.title, audioTrack?.language]
      .filter((value, detailIndex, values) => value && values.indexOf(value) === detailIndex)
      .join(' · ');
    return `音频 ${index + 1}${details ? ` · ${details}` : ''}`;
  }



  function otioMediaName(targetUrl) {
    const raw = String(targetUrl || '').replace(/\/+$/, '');
    return raw.split('/').pop() || '';
  }



  function resolveOtioAudioType(audioTrack) {
    if (audioTrack?.channels === 1) return 'Mono';
    if (audioTrack?.channels === 2) return 'Stereo';
    return null;
  }



  function resolveOtioTrackMetadata(kind, audioTrack) {
    if (kind === 'Video') {
      return { Resolve_OTIO: { Locked: false } };
    }
    const audioType = resolveOtioAudioType(audioTrack);
    return {
      Resolve_OTIO: {
        ...(audioType ? { 'Audio Type': audioType } : {}),
        Locked: false,
        SoloOn: false,
      },
    };
  }



  function resolveOtioClipMetadata(kind, audioTrack, audioTrackIndex, linkGroupId = 1) {
    const resolveMetadata = { 'Link Group ID': linkGroupId };
    if (kind === 'Audio') {
      const sourceTrackId = otioAudioTrackIndex(audioTrack, audioTrackIndex);
      const channels = Number.isInteger(audioTrack?.channels) && audioTrack.channels > 0
        ? audioTrack.channels : 0;
      if (channels > 0) {
        resolveMetadata.Channels = Array.from({ length: channels }, (_, sourceChannelId) => ({
          'Source Channel ID': sourceChannelId,
          'Source Track ID': sourceTrackId,
        }));
      }
    }
    return { Resolve_OTIO: resolveMetadata };
  }



  // 把表情包条目构建为一条可放进任意时间线 Stack 的单层视频轨（Gap 填充 + 图片 Clip）。
  // stickers 会被就地排序；时间重叠时返回 { error }，由调用方决定中止还是跳过。
  function buildStickerOtioTrack(stickers, trackName = '表情包') {
  stickers.sort((a, b) => (a.startMs - b.startMs) || (a.endMs - b.endMs) || (a.idx - b.idx));
  const children = [];
  let cursor = 0;
  for (const sticker of stickers) {
    const startFrame = msToOtioFrames(sticker.startMs);
    const endFrame = msToOtioFrames(sticker.endMs);
    const durationFrames = Math.max(1, endFrame - startFrame);
    if (startFrame < cursor) {
      return { error: `表情包时间重叠，无法导出单轨 OTIO：${sticker.name}` };
    }
    if (startFrame > cursor) {
      children.push({
        OTIO_SCHEMA: 'Gap.1',
        metadata: {},
        name: '',
        source_range: otioTimeRange(0, startFrame - cursor),
        effects: [],
        markers: [],
        enabled: true,
        color: null,
      });
    }
    children.push({
      OTIO_SCHEMA: 'Clip.2',
      metadata: {
        moy: {
          asr_segment_index: sticker.idx,
          start_ms: Math.round(sticker.startMs),
          end_ms: Math.round(sticker.endMs),
          sticker_rel: sticker.sticker_rel,
        },
      },
      name: sticker.name,
      source_range: otioTimeRange(0, durationFrames),
      effects: [],
      markers: [],
      enabled: true,
      color: null,
      media_references: {
        DEFAULT_MEDIA: {
          OTIO_SCHEMA: 'ExternalReference.1',
          metadata: {},
          name: '',
          available_range: null,
          available_image_bounds: null,
          target_url: sticker.targetUrl || stickerTargetUrl(sticker.absPath),
        },
      },
      active_media_reference_key: 'DEFAULT_MEDIA',
    });
    cursor = startFrame + durationFrames;
  }
  return {
    track: {
      OTIO_SCHEMA: 'Track.1',
      metadata: {},
      name: trackName,
      source_range: null,
      effects: [],
      markers: [],
      enabled: true,
      color: null,
      children,
      kind: 'Video',
    },
  };
}



  // 时间线 OTIO / OTIOZ 导出选项：两个 OTIO 子菜单（原始 / 去空隙）共享同一份设置，
  // 任一处勾选立即持久化并同步另一处；导出时由 buildSourceOtio / buildGapRemovedOtio 读取。
  const OTIO_EXPORT_OPTION_KEYS = {
    srt: 'otioExportIncludeSrt',
    stickers: 'otioExportIncludeStickers',
    markers: 'otioExportIncludeMarkers',
    markerRegions: 'otioExportIncludeMarkerRegions',
  };


  const otioExportOptionInputs = [
    ...document.querySelectorAll('input[data-otio-export-option]'),
  ];



  function syncOtioExportOptionInputs() {
    otioExportOptionInputs.forEach((input) => {
      const key = OTIO_EXPORT_OPTION_KEYS[/** @type {HTMLElement} */ (input).dataset.otioExportOption];
      if (key) /** @type {HTMLInputElement} */ (input).checked = Boolean(MaweSettings.EDITOR_SETTINGS[key]);
    });
  }

  MaweExportTimeline = Object.freeze({
    otioAudioTrackMetadata,
    otioAudioTrackIndex,
    otioAudioTrackName,
    otioMediaName,
    resolveOtioAudioType,
    resolveOtioTrackMetadata,
    resolveOtioClipMetadata,
    buildStickerOtioTrack,
    OTIO_EXPORT_OPTION_KEYS,
    otioExportOptionInputs,
    syncOtioExportOptionInputs,
    buildWorkspaceJson,
    buildCurrentWorkspaceData,
    buildResolveJson,
    OTIO_STICKER_FPS,
    otioTime,
    otioTimeRange,
    msToOtioFrames,
    mediaStartOtioFrames,
    OTIO_MARKER_COLORS,
    OTIO_DEFAULT_MARKER_COLOR,
    MARKER_HEX_TO_OTIO_COLORS,
    otioMarkerColorForHex,
    buildGapRemovedSubtitleMarkers,
    buildMarkerFieldMarkers,
    stickerTargetUrl,
    mediaTargetUrl,
    buildTimelineMediaClip,
    buildTimelineOtio,
    buildSourceOtio,
    buildGapRemovedOtio,
    stickerOtioName,
    buildStickerOtio,
    collectStickerOtioEntries,
    buildStickerOtioTimeline,
    buildGapRemovedStickerOtio,
    exportStickerOtoz,
    exportTimelineOtioz,
    TIMELINE_OTIOZ_BUTTONS,
    updateTimelineOtiozExportButtons,
    STICKER_OTIOZ_BUTTONS,
    updateStickerExportButtons,
    stickerExportBlocked,
    downloadFile,
    copyText
  });
}
