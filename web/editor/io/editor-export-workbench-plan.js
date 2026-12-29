import { AsrEditorUtils as utils } from '../../shared/editor-utils.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweAudioProcessing } from '../media/editor-audio-processing.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { htmlSubtitleEnabled } from '../styles/editor-html-subtitles.js';
import { MaweAssFontAliases } from '../styles/editor-wiring-ass-font-aliases.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { MaweExportSrt } from './editor-export-srt.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweProjectMediaInputs } from './editor-project-media-inputs.js';
import { MaweBurnVideoExport } from './editor-wiring-burn-video.js';
import { makeWorkbenchManifest, sameWorkbenchBinding, sourceFrameRate, summarizeWorkbenchAssFonts,
  WORKBENCH_FPS, workbenchAsset, workbenchFpsForSource } from './export-workbench-plan.js';

export function workbenchSourceRate() {
  return sourceFrameRate(MaweBoot.DATA.media_metadata);
}

export function workbenchSelection() {
  return utils.TrackPolicy.isTrackEnabled(utils.getExtensionTrack(MaweBoot.DATA), 'export');
}

function buildStamp() {
  return [
    MaweState.projectLoadGeneration, MaweState.getProjectDirtyEpoch(), MaweProjectLoad.projectBindingEpoch,
    MaweBoot.DATA.media, MaweBoot.DATA.media_metadata, MaweBoot.FILENAME_BASE, MaweBoot.SERVER_CONFIG?.bindingGeneration,
    MaweBoot.SERVER_CONFIG?.sourceMediaId, MaweBoot.SERVER_CONFIG?.autoLoadedMediaPath,
    MaweSettings.EDITOR_SETTINGS.assMode, MaweSettings.EDITOR_SETTINGS.exportStartAtZero, MaweBoot.DATA.preview?.html_style,
    MaweBoot.DATA.gap_remove, MaweBoot.DATA.bilingual?.active_track_id, MaweAudioProcessing.settings().gain_db,
    MaweBoot.STICKER_ROOT, MaweProjectMediaInputs.currentMediaBlobUrl,
  ];
}

export function isWorkbenchPlanCurrent(plan) {
  return Boolean(plan && !MaweState.projectLoadPending && sameWorkbenchBinding(plan.stamp, buildStamp()));
}

function sourcePath() {
  const config = MaweBoot.SERVER_CONFIG;
  const player = MaweCoreState.player;
  if (MaweProjectMediaInputs.currentMediaBlobUrl || !config?.sourceMediaId || !player?.currentSrc) return '';
  const url = new URL(player.currentSrc);
  if (url.origin !== location.origin || url.pathname !== '/media') return '';
  // Only use the server's resolved source path, not the project reference or
  // the browser's playback rendition, which may be a different file.
  const path = String(config.autoLoadedMediaPath || '').trim();
  return /^(?:[A-Za-z]:[\\/]|\/|\\\\)/.test(path) ? path : '';
}

function trackRows(selection, includeOverlay = true) {
  return utils.TrackPolicy.selectTracks(MaweBoot.DATA, selection, 'export', { includeOverlay }).map(
    track => Object.freeze({ id: track.id, role: track.role, name: track.name || '' }));
}

function readDuration() {
  const ms = MaweCoreState.waveformEditor?.sourceDurationMs
    || Math.round(Number(MaweCoreState.player?.duration) * 1000);
  return Number.isSafeInteger(ms) && ms > 0 ? ms : null;
}

async function readBoundWorkbenchSource(sourceRevision = null) {
  const config = MaweBoot.SERVER_CONFIG;
  const response = await MaweHost.server.fetch('/api/exports/workbench-source', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ requestToken: config.requestToken, bindingGeneration: config.bindingGeneration,
      sourceMediaId: config.sourceMediaId, sourceRevision }),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok || value.ok !== true) throw new Error(value.code || 'source-probe-unavailable');
  return value;
}

export async function canWriteWorkbenchPlan(plan) {
  if (!isWorkbenchPlanCurrent(plan)) return false;
  if (plan.sourceRevision) {
    try { await readBoundWorkbenchSource(plan.sourceRevision); }
    catch { return false; }
  }
  return isWorkbenchPlanCurrent(plan);
}

function resolveFps(options, source, rateEvidence) {
  if (rateEvidence === 'rates-disagree') throw new Error('source-cadence-ambiguous');
  const sourceRate = workbenchFpsForSource(source);
  if (source?.hasRatio && !sourceRate) throw new Error('unsupported-fps');
  if (!WORKBENCH_FPS.includes(options.fps)) throw new Error('select-fps');
  if (sourceRate && options.fps !== sourceRate) throw Object.assign(new Error('fps-mismatch'), { sourceRate });
  if (options.confirmFps !== true) throw new Error('confirm-fps');
  return utils.resolveExportFrameProfile(options.fps);
}

function snapshotTimeline(mode, duration, intervals, profile, { alignFirstStart = false } = {}) {
  let cursor = 0;
  const mapping = intervals.map(({ start, end }) => {
    const row = Object.freeze({ sourceStartMs: start, sourceEndMs: end,
      outputStartMs: cursor, outputEndMs: cursor + end - start });
    cursor = row.outputEndMs;
    return row;
  });
  return Object.freeze({
    mode,
    sourceDurationMs: duration,
    outputDurationMs: duration == null ? null : cursor,
    intervals: Object.freeze(mapping),
    frameRate: profile ? Object.freeze({ numerator: profile.numerator, denominator: profile.denominator,
      dropFrame: false, sourceConfirmedByUser: true, sourceCadence: 'not-verified' }) : null,
    alignFirstStart,
  });
}

function assPreflight(build) {
  let assPlan = null;
  MaweAssFontAliases.beginReplacementCapture();
  let content, replacements;
  try { content = build(plan => { assPlan = plan; }); }
  finally {
    MaweAssFontAliases.endReplacementCapture();
    replacements = MaweAssFontAliases.takeReplacementNotice();
  }
  return { content, fonts: summarizeWorkbenchAssFonts(assPlan, MaweAssFontAliases, replacements) };
}

function immutableRequest(request) {
  const copy = structuredClone(request);
  function freeze(value) {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
  }
  freeze(copy);
  return copy;
}

function addTextFile(outputs, key, filename, format, tracks, content) {
  if ((format === 'ass' ? /^Dialogue: /m.test(content || '') : Boolean(content?.trim())) && tracks.length) {
    outputs.push(workbenchAsset(key, filename, format, tracks, content));
  }
}

export async function prepareEditorExportPlan(options) {
  const { intent, mode } = options;
  if (!['resolve', 'subtitles', 'styled', 'video'].includes(intent)
      || !['source', 'gap_removed'].includes(mode)) throw new Error('invalid-plan');
  if (MaweState.projectLoadPending) throw new Error('project-changed');
  const stamp = buildStamp();
  const project = MaweBoot.DATA;
  const gap = mode === 'gap_removed';
  const useHtml = intent === 'video' && htmlSubtitleEnabled();
  const useAss = intent === 'styled' || (intent === 'video' && !useHtml && MaweSettings.EDITOR_SETTINGS.assMode === true);
  const videoIntent = intent === 'resolve' || intent === 'video';
  const path = videoIntent ? sourcePath() : null;
  if (videoIntent && (!path || !MaweBoot.SERVER_CONFIG?.canBurnVideoExport)) throw new Error('no-bound-video');
  const source = videoIntent ? await readBoundWorkbenchSource() : null;
  if (!sameWorkbenchBinding(stamp, buildStamp()) || MaweState.projectLoadPending) throw new Error('project-changed');
  if (videoIntent && (!source?.revision || !source.durationMs)) throw new Error('no-media-duration');
  const sourceRate = sourceFrameRate(source?.mediaMetadata);
  const duration = videoIntent ? source.durationMs : readDuration();
  const removed = gap ? MaweGapRemoveData.getRemovedGapRanges() : [];
  if (gap && !removed.length) throw new Error('no-cuts');
  if (gap && !duration) throw new Error('no-media-duration');
  let intervals = gap ? utils.buildGapRemovedIntervals(duration, removed)
    : duration ? [{ start: 0, end: duration }] : [];
  if (gap && (!intervals.length || intervals.reduce((sum, r) => sum + r.end - r.start, 0) >= duration)) {
    throw new Error('no-usable-cuts');
  }

  if (useAss) {
    await MaweAssFontAliases.ensureCoverage();
    await MaweAssFontAliases.whenReady();
    if (!sameWorkbenchBinding(stamp, buildStamp()) || MaweState.projectLoadPending) throw new Error('project-changed');
  }
  // Names and actual bytes/requests freeze together before any save prompt.
  const base = utils.buildExportNames(MaweBoot.FILENAME_BASE).baseName + (gap ? '_gap-removed' : '');
  const outputs = [];
  const notes = [];
  let profile = null;
  let request = null;
  let burnHtmlUpload = null;
  /** @type {ReturnType<typeof summarizeWorkbenchAssFonts> | Readonly<{ mode: 'not-embedded' | 'server-burn-style' | 'html-canvas', consumerRendering?: string }>} */
  let fonts = Object.freeze({ mode: 'not-embedded' });
  /** @type {Readonly<{ mode: 'none' | 'xml-source-first' | 'all-source-streams', gainDb?: number,
    * knownSourceTracks?: number, sourceTrack?: number, declaredChannels?: number, declaredSampleRate?: number }>} */
  let audio = Object.freeze({ mode: 'none' });
  const alignFirstStart = ['subtitles', 'styled'].includes(intent) && MaweSettings.EDITOR_SETTINGS.exportStartAtZero === true;
  const includeSecondary = options.includeSecondary === true;
  if (includeSecondary && !workbenchSelection()) throw new Error('no-secondary');

  if (intent === 'resolve') {
    if (source.nonzeroTimecode) throw new Error('source-timecode');
    profile = resolveFps(options, sourceRate, source.rateEvidence);
    // XML native text is Premiere-specific. SRTs use the same mapped cues as
    // the XML timeline, not the SRT menu's independent start-at-zero setting.
    const { audio_tracks: audioTracks, ...videoMetadata } = source.mediaMetadata || {};
    const exportPlan = utils.buildProjectExportPlan({
      ...project, media: path, gaps: removed,
      media_metadata: videoMetadata,
    }, {
      timelineMode: mode, fps: profile.name, durationMs: duration, baseName: base,
      ...MaweSpeakerLabels.speakerLabelExportOptions(),
      assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
    });
    intervals = exportPlan.keptIntervals;
    let boundaryMs = 0, frame = 0;
    for (const [index, interval] of intervals.entries()) {
      boundaryMs += interval.end - interval.start;
      const end = exportPlan.frameForMs(boundaryMs, index === intervals.length - 1 ? 'ceil' : 'floor');
      if (end <= frame) throw new Error('sub-frame-clip');
      frame = end;
    }
    const firstAudio = audioTracks?.find(track => track.audio_index === 0);
    const sourceAudio = audioTracks?.length === 0 ? null : { channels: firstAudio?.channels, sampleRate: firstAudio?.sample_rate };
    outputs.push(workbenchAsset('timeline', base + '.xml', 'xml', [],
      utils.serializeFcp7Xml(exportPlan, { nativeTextObjects: false, includeStickers: false, sourceAudio })));
    const textOutputs = [
      ['main', base + '.srt', trackRows('main', false)],
      ...(includeSecondary ? [['extension', base + '_secondary.srt', trackRows('extension', false)]] : []),
    ];
    for (const [selection, name, tracks] of textOutputs) {
      addTextFile(outputs, selection, name, 'srt', tracks, utils.serializeMappedSrt(exportPlan, { subtitleTracks: selection }));
    }
    if (outputs.length === 1) throw new Error('no-subtitles');
    if (!outputs.some(output => output.key === 'main')) notes.push('main-empty');
    if (includeSecondary && !outputs.some(output => output.key === 'extension')) notes.push('secondary-empty');
    audio = Object.freeze(sourceAudio === null ? { mode: 'none', knownSourceTracks: 0 }
      : { mode: 'xml-source-first', sourceTrack: 1, knownSourceTracks: audioTracks?.length ?? null,
        declaredChannels: firstAudio?.channels || 2, declaredSampleRate: firstAudio?.sample_rate || 48000 });
    if (sourceAudio && (!sourceAudio.channels || !sourceAudio.sampleRate)) notes.push('xml-audio-fallback');
    notes.push('resolve-import', 'resolve-text-and-stickers', 'source-link');
    if (!exportPlan.media.width || !exportPlan.media.height) notes.push('xml-dimensions-fallback');
    if (exportPlan.warnings.some(w => ['fully_removed_cue', 'invalid_cue', 'clamped_cue_to_duration'].includes(w.code))) {
      notes.push('xml-trimmed-cues');
    }
  } else if (intent === 'subtitles') {
    utils.TrackPolicy.assertExportable(project, 'main');
    addTextFile(outputs, 'main', base + '.srt', 'srt', trackRows('main'),
      gap ? MaweExportSrt.buildGapRemovedSrt() : MaweExportSrt.buildSrt());
    if (includeSecondary) addTextFile(outputs, 'extension', base + '_secondary.srt', 'srt',
      trackRows('extension'), MaweExportSrt.buildExtensionSrt(utils.getExtensionTrack(project), removed));
    if (!outputs.length) throw new Error('no-subtitles');
    if (includeSecondary && !outputs.some(output => output.key === 'extension')) notes.push('secondary-empty');
    notes.push('plain-subtitles');
  } else if (intent === 'styled') {
    const { content, fonts: evidence } = assPreflight(onAssPlan => gap
      ? MaweExportSrt.buildGapRemovedAss({ onAssPlan }) : MaweExportSrt.buildAss({ onAssPlan }));
    fonts = evidence;
    addTextFile(outputs, 'styled', base + '.ass', 'ass', trackRows('all'), content);
    if (!outputs.length) throw new Error('no-subtitles');
    notes.push('ass-renderer');
  } else {
    const burn = await MaweBurnVideoExport.prepareWorkbenchRequest({ gapRemoved: gap,
      intervals, observeAss: onAssPlan => {
        const result = assPreflight(onAssPlan);
        fonts = result.fonts;
        return result.content;
      },
    });
    if (!sameWorkbenchBinding(stamp, buildStamp()) || MaweState.projectLoadPending) throw new Error('project-changed');
    if (!burn) throw new Error('no-bound-video');
    // Keep the renderer closure beside the immutable data. Only the manifest
    // crosses the JSON boundary, with rasterized frames uploaded separately.
    const { htmlLayers, ...payload } = burn.request;
    burnHtmlUpload = htmlLayers?.upload || null;
    request = immutableRequest({ ...payload, workbenchSourceRevision: source.revision });
    if (gap) {
      // The encoder, not a caption-only duration estimate, supplies the plan.
      intervals = request.intervals.map(({ startMs, endMs }) => ({ start: startMs, end: endMs }));
    }
    const tracks = trackRows(useAss || useHtml ? 'all' : 'main');
    const hasContent = useHtml ? burnHtmlUpload && request.htmlFrames?.count > 0
      : useAss ? /^Dialogue: /m.test(request.ass || '') : request.srt?.trim();
    if (!tracks.length || !hasContent) throw new Error('no-subtitles');
    if (useHtml) fonts = Object.freeze({ mode: 'html-canvas' });
    else if (!useAss) fonts = Object.freeze({ mode: 'server-burn-style', consumerRendering: 'unverified' });
    audio = Object.freeze({ mode: 'all-source-streams', gainDb: MaweAudioProcessing.settings().gain_db || 0,
      knownSourceTracks: source.mediaMetadata?.audio_tracks?.length ?? null });
    outputs.push(workbenchAsset('video', base + '_subtitled.mp4', 'mp4', tracks, null));
    notes.push('burn-style', 'burn-frame-quantization');
  }
  const timeline = snapshotTimeline(mode, duration, intervals, profile, { alignFirstStart });
  const manifest = makeWorkbenchManifest({ intent, timeline, audio, fonts, outputs, notes });
  return Object.freeze({ manifest, outputs: Object.freeze(outputs), stamp: Object.freeze(stamp),
    basename: base, burnRequest: request, burnHtmlUpload, sourceRevision: source?.revision || null });
}
