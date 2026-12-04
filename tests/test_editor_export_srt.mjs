import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import { loadEditorModule, prepareEditorModule } from './helpers/editor-module-loader.mjs';
import { initModuleSource } from './helpers/init-module-source.mjs';
import { createWaveformModule } from '../web/editor/media/waveform/media.js';

await prepareEditorModule('shared/editor-utils.js');

function fixture(segments, overlaySegments = [], alignFirstStart = false) {
  const saves = [];
  const context = { window: {},
    MaweBoot: { DATA: { segments }, FILENAME_BASE: 'project' },
    MaweSettings: { EDITOR_SETTINGS: { exportStartAtZero: alignFirstStart,
      exportColorUnified: false, assSpecialSymbolRule: 'both' } },
    MaweGapRemoveData: { getRemovedGapRanges: () => [{ start: 2000, end: 3000, removed: true }] },
    MaweInlineEdit: { editingState: null },
    MaweColors: { COLOR_PALETTE: [{ name: 'red', label: '红' }, { name: 'blue', label: '蓝' }],
      COLOR_BY_NAME: { red: {}, blue: {} } },
    MaweSpeakerLabels: { getSpeakerLabelSettings: () => ({}), speakerLabelExportOptions: () => ({}) },
    MaweCueElements: { fmtSrtTime: time => `${time}ms` },
    MaweHint: { flashHint() {} },
    MaweHost: { files: { hasSavePicker: () => false } },
    MaweExportTimeline: { async downloadFile(content, filename) { saves.push({ content, filename }); return true; } },
    overlayTrackVisible: () => true, getOverlayTrack: () => ({ segments: overlaySegments }),
  };
  loadEditorModule(context, 'shared/editor-utils.js');
  context.MULTI_SUBTITLE_UTILS = context.window.AsrEditorUtils;
  context.document = { getElementById: () => null };
  vm.runInNewContext(initModuleSource('editor/io/editor-wiring-export-context.js'), context);
  vm.runInNewContext(initModuleSource('editor/io/editor-export-srt.js'), context);
  return { saves, api: context.window.MaweExportSrt, context };
}

test('gap export distinguishes the loaded media, waveform cache and selected audio track lengths', () => {
  const { api, context } = fixture([]);
  const player = { duration: 1359.893333 };
  const waveformEditor = Object.defineProperties({
    player,
    payload: { duration_ms: 1359900 },
    options: { getSegments: () => [{ end: 2_500_000 }] },
  }, createWaveformModule({}));
  context.MaweCoreState = { player, waveformEditor };
  const result = api.gapRemovedExportContext();
  assert.equal(result.durationMs, 1359893);
  assert.equal(result.intervals.at(-1).end, 1359893);
  player.duration = NaN;
  assert.equal(api.gapRemovedExportContext().durationMs, 1359900);
  context.MaweBoot.SERVER_CONFIG = { gapRemovedMediaKind: 'audio', gapRemovedMediaAudioTrack: 1 };
  context.MaweBoot.DATA.media_metadata = {
    selected_audio_track: 1, audio_tracks: [{ audio_index: 0, default: true }, { audio_index: 1 }],
  };
  player.duration = 2000;
  waveformEditor.reapeaksPayload = { duration_ms: 1234567, audio_track: 1 };
  assert.equal(waveformEditor.sourceDurationMs, 2000000);
  assert.ok(waveformEditor.durationMs > 2_500_000);
  assert.equal(api.gapRemovedExportContext().durationMs, 1234567);
  assert.equal(api.gapRemovedExportContext().intervals.at(-1).end, 1234567);
});

test('a subtitle-only timeline does not supply media ranges to gap exports', () => {
  const { api, context } = fixture([{ start: 1000, end: 15000, text: 'Subtitle tail' }]);
  const player = { duration: NaN };
  const waveformEditor = Object.defineProperties({
    player,
    options: { getSegments: () => context.MaweBoot.DATA.segments },
  }, createWaveformModule({}));
  context.MaweCoreState = { player, waveformEditor };
  assert.ok(waveformEditor.durationMs > 15000);
  assert.equal(api.gapRemovedExportContext(), null);
  assert.equal(api.buildGapRemovedFfconcat(), null);
  assert.equal(api.buildGapRemovedRegionsJson(), null);
});

test('color gap-removed SRT filters the first removed cue before choosing the shared zero-start index', async () => {
  const { saves, api } = fixture([
    { start: 2200, end: 2800, text: 'removed first', color: { name: 'red' } },
    { start: 3500, end: 4000, text: 'kept first', color: { name: 'blue' } },
  ], [], true);
  await api.downloadColorSrts(true);
  assert.equal(saves.find(save => save.filename.endsWith('_red.srt')).content, '');
  assert.equal(saves.find(save => save.filename.endsWith('_blue.srt')).content,
    '1\n0ms --> 3000ms\nkept first\n');
  assert.equal(saves.some(save => save.content.includes('removed first')), false);
  // The ordinary color export still includes the cue and retains its original end.
  saves.length = 0;
  await api.downloadColorSrts(false);
  assert.equal(saves.find(save => save.filename.endsWith('_red.srt')).content,
    '1\n0ms --> 2800ms\nremoved first\n');
});

test('color gap-removed SRT keeps cut-crossing cues and resolves filtered color heads in each original track', async () => {
  const segments = [
    { start: 1800, end: 2200, text: 'cross entry', color: { name: 'red' } },
    { start: 2200, end: 2800, text: 'removed main head', color: { name: 'red' } },
    { start: 2800, end: 3200, text: 'cross exit', color: { name: 'blue' } },
    { start: 3100, end: 3500, text: 'main member', color_ref: { name: 'red', headIdx: 1 } },
  ];
  const overlay = [
    { start: 2400, end: 2600, text: 'removed overlay head', color: { name: 'blue' } },
    { start: 3400, end: 3600, text: 'overlay member', color_ref: { name: 'blue', headIdx: 0 } },
  ];
  const snapshot = JSON.stringify({ segments, overlay });
  const { saves, api } = fixture(segments, overlay);
  await api.downloadColorSrts(true);
  assert.equal(saves.find(save => save.filename.endsWith('_red.srt')).content,
    '1\n1800ms --> 2000ms\ncross entry\n\n2\n2100ms --> 2500ms\nmain member\n');
  assert.equal(saves.find(save => save.filename.endsWith('_blue.srt')).content,
    '1\n2000ms --> 2200ms\ncross exit\n\n2\n2400ms --> 2600ms\noverlay member\n');
  assert.equal(saves.some(save => save.content.includes('removed')), false);
  assert.equal(JSON.stringify({ segments, overlay }), snapshot);
});

test('gap-removed ASS keeps the burn clock and layout callback together despite zero-start file preference', () => {
  const { api, context } = fixture([
    { start: 2200, end: 2800, text: 'removed first' },
    { start: 3500, end: 4000, text: 'kept first' },
  ], [], true);
  context.MaweBoot.DATA.media_metadata = { video_width: 1920, video_height: 1080 };
  context.MaweAppearance = { getSubtitleAppearance: () => ({}) };
  context.MaweTimeline = { normalizeMediaMetadata: value => value };
  context.ASS_STYLE_LIBRARY = context.window.AsrEditorUtils.defaultAssStyleLibrary();
  context.activeExtensionSegments = () => [];

  let plan;
  const ass = api.buildGapRemovedAss({ alignFirstStart: false, onAssPlan: value => { plan = value; } });
  const events = ass.split('\n').filter(line => line.startsWith('Dialogue:'));
  assert.ok(events.length > 0);
  assert.ok(events.every(line => line.includes(',0:00:02.50,0:00:03.00,')), events.join('\n'));
  assert.equal(ass.includes('removed first'), false);
  assert.ok(plan?.slices.length > 0, 'the real ASS exporter must return its mapped layout plan');
  assert.equal(Math.min(...plan.slices.map(slice => slice.start)), 2500);
  assert.equal(Math.max(...plan.slices.map(slice => slice.end)), 3000);
});
