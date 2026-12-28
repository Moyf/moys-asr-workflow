import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createScopedUndoNotice } from '../web/editor/state/editor-scoped-undo.js';
import test from 'node:test';
import { loadEditorModule } from './helpers/editor-module-loader.mjs';

const utilsContext = { window: {}, TextDecoder };
loadEditorModule(utilsContext, 'shared/editor-utils.js');
const editorUtils = utilsContext.window.AsrEditorUtils;
import { createUtilsModule as createHistoryUtils } from '../web/shared/utils/history.js';
import { createUtilsModule as createDataUtils } from '../web/shared/utils/data.js';
import { createUtilsModule as createGroupUtils } from '../web/shared/utils/subtitle-groups.js';
import { initModuleSource, invokedInitModuleSource } from './helpers/init-module-source.mjs';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';
initRealEditorUtils();

const source = initModuleSource('editor/media/editor-audio-processing.js');
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
};
const clone = value => JSON.parse(JSON.stringify(value));
const result = (extra = {}) => ({ ok: true, status: 'measured', integratedLufs: -30, truePeakDbtp: -3,
  audioTrack: 0, measurementSource: 'preview', bindingGeneration: 1, sourceMediaId: 'source-a', ...extra });
const response = data => ({ ok: true, json: async () => data });
function fixture(transport = async () => response(result()), enqueue = queueMicrotask) {
  const calls = [], routes = [], contexts = [], nodes = new Map(), panels = [], gainNodes = [];
  function node() {
    const listeners = new Map(), classes = new Set();
    return { textContent: '', hidden: false, value: '', checked: false,
      classList: { contains: name => classes.has(name), toggle(name, value) {
        if (value) classes.add(name); else classes.delete(name);
      } },
      focus() { context.document.activeElement = this; }, select() {},
      get valueAsNumber() { return this.value === '' ? NaN : Number(this.value); },
      addEventListener(name, fn) { listeners.set(name, [...(listeners.get(name) || []), fn]); },
      emit(name, options = {}) { for (const fn of listeners.get(name) || []) fn({ target: this, ...options }); } };
  }
  const player = Object.assign(node(), { currentSrc: 'http://localhost/media', volume: .6, muted: false });
  class AudioContext {
    state = 'suspended'; destination = {}; resumes = 0; currentTime = 50;
    constructor() { contexts.push(this); }
    async resume() { this.resumes++; this.state = 'running'; }
    async close() { this.state = 'closed'; }
    createGain() {
      const events = [];
      const gain = { gain: { value: 1,
        cancelScheduledValues(time) { events.push(['cancel', time]); },
        setValueAtTime(value, time) { events.push(['set', value, time]); } },
        events, connect() {}, disconnect() {} };
      gainNodes.push(gain);
      return gain;
    }
    createMediaElementSource(media) {
      const route = { player: media, connected: false, connect(gain) { this.connected = true; this.gain = gain; },
        disconnect() { this.connected = false; } };
      routes.push(route); return route;
    }
  }
  const context = vm.createContext({ createScopedUndoNotice, queueMicrotask: enqueue, URL, AbortController, DOMException, setTimeout, clearTimeout, AudioContext,
    location: { href: 'http://localhost/', origin: 'http://localhost' },
    document: { getElementById(id) { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); }, addEventListener() {} },
    MaweBoot: { DATA: editorUtils.makeProject([]), SERVER_CONFIG: { requestToken: 'token', bindingGeneration: 1, sourceMediaId: 'source-a' } },
    MaweCoreState: { player }, MaweProjectLoad: { projectBindingEpoch: 0 },
    MaweFloatingPanel: { createFloatingPanel(options) {
      const panel = { open: () => options.onOpen(), close: () => options.onClose() };
      panels.push(panel); return panel;
    } },
    MaweServerSave: { configureServerSaveControls() {}, scheduleAutoSave() {} },
    MaweHost: { server: { fetch(url, options) { const body = JSON.parse(options.body); calls.push({ url, body, signal: options.signal }); return transport(body); } } },
  });
  context.window = context;
  context.AsrEditorUtils = editorUtils;
  vm.runInContext(invokedInitModuleSource('editor/state/editor-state.js', 'initMaweState'), context);
  context.MaweWordTiming = { clearSelection() {} };
  context.MaweHint = { flashHint() {} };
  context.MaweInlineEdit = {};
  context.createScopedUndoNotice = createScopedUndoNotice;
  vm.runInContext(invokedInitModuleSource('editor/state/editor-history.js', 'initMaweHistory'), context);
  vm.runInContext(source, context);
  context.MaweAudioProcessing.init();
  // Production media controls initialize audio before startup establishes the
  // content checkpoint. The defaults added by init are not a user edit.
  context.MaweState.beginProjectSession();
  context.MaweState.establishProjectCheckpoint();
  return { context, api: context.MaweAudioProcessing, state: context.MaweState, calls, routes, contexts, nodes, panels, player, node, gainNodes };
}

test('audio changes schedule undo notice refresh again after the first refresh', async () => {
  let refreshes = 0;
  const f = fixture(undefined, callback => queueMicrotask(() => { refreshes++; callback(); }));
  f.api.change({ gain_db: 6 });
  await Promise.resolve();
  assert.equal(refreshes, 1);
  f.api.change({ gain_db: -6 });
  await Promise.resolve();
  assert.equal(refreshes, 2);
});

test('gap audio automation uses a separate gate at unity project gain and preserves listening controls', async () => {
  const f = fixture();
  f.context.MaweGapPlayback = { needsAudioGate: () => true, refresh() {} };
  await f.api.applyPreview({ gesture: true });
  assert.equal(f.routes.length, 1);
  assert.equal(f.api.scheduleGapPlaybackMute(.1), true);
  assert.deepEqual(f.gainNodes[0].events.slice(-2), [['set', 1, 50], ['set', 0, 50.1]]);
  f.api.change({ gain_db: 6 }, { gesture: true });
  assert.ok(Math.abs(f.gainNodes[1].gain.value - 10 ** .3) < 1e-10);
  assert.deepEqual(f.gainNodes[0].events.slice(-2), [['set', 1, 50], ['set', 0, 50.1]]);
  f.api.setGapPlaybackMuted(false);
  assert.deepEqual(f.gainNodes[0].events.at(-1), ['set', 1, 50]);
  assert.equal(f.player.volume, .6);
  assert.equal(f.player.muted, false);
});

test('fixed gain captures each player once and closes replaced audio contexts', async () => {
  const f = fixture();
  await f.api.applyPreview();
  assert.equal(f.contexts.length, 0, 'unity gain does not take over native playback');
  f.api.change({ gain_db: 6 });
  assert.equal(f.routes.length, 0, 'a suspended context must not capture the element');
  await f.api.applyPreview({ gesture: true });
  assert.equal(f.routes.length, 1);
  assert.ok(Math.abs(f.routes[0].gain.gain.value - 10 ** .3) < 1e-10);
  assert.equal(f.player.volume, .6);
  f.api.change({ gain_db: -6 }, { gesture: true });
  f.api.bindPlayer(f.player);
  await f.api.applyPreview({ gesture: true });
  assert.equal(f.routes.length, 1);
  assert.equal(f.contexts[0].state, 'running');
  const replacement = Object.assign(f.node(), { currentSrc: 'blob:http://localhost/new' });
  f.context.MaweCoreState.player = replacement;
  f.api.bindPlayer(replacement);
  assert.equal(f.routes[0].connected, false);
  assert.equal(f.contexts[0].state, 'closed');
  assert.equal(f.contexts.length, 1, 'a replacement does not capture audio on load');
  await f.api.applyPreview({ gesture: true });
  assert.equal(f.routes.length, 2);
  assert.equal(f.contexts.length, 2);
  assert.ok(Math.abs(f.routes[1].gain.gain.value - 10 ** -.3) < 1e-10);
});

test('a pending resume and close on the previous player leave the replacement route intact', async () => {
  const f = fixture();
  f.api.change({ gain_db: 6 });
  const oldContext = f.contexts[0], resume = deferred(), close = deferred();
  oldContext.resume = () => resume.promise;
  oldContext.close = async () => { await close.promise; oldContext.state = 'closed'; };
  const pending = f.api.applyPreview({ gesture: true });
  assert.equal(f.routes.length, 0);

  const replacement = Object.assign(f.node(), { currentSrc: 'blob:http://localhost/new' });
  f.context.MaweCoreState.player = replacement;
  f.api.bindPlayer(replacement);
  const current = f.api.applyPreview({ gesture: true });
  assert.equal(f.contexts.length, 2);
  await current;
  assert.equal(f.routes.length, 1);
  assert.equal(f.routes[0].player, replacement);
  close.resolve();
  resume.reject(new Error('Previous context closed during resume'));
  await pending;
  assert.equal(oldContext.state, 'closed');
  assert.equal(f.contexts[1].state, 'running');
  assert.equal(f.api.scheduleGapPlaybackMute(.1), true);
  assert.equal(f.routes.length, 1);
  assert.equal(f.nodes.get('audio-gain-warning').textContent, '');
});

test('unsupported sources never create an irreversible silent media source', async () => {
  const f = fixture();
  for (const url of ['file:///C:/source.wav', 'https://other.example/source.mp3']) {
    f.player.currentSrc = url;
    f.api.change({ gain_db: 6 }, { gesture: true });
    await f.api.applyPreview({ gesture: true });
    assert.equal(f.routes.length, 0);
    assert.match(f.nodes.get('audio-gain-warning').textContent, /不支持增益预览/);
  }
});

test('normalization applies fixed peak-limited gain; manual gain remains unclamped by peaks', async () => {
  const f = fixture();
  await f.api.measure();
  assert.equal(f.api.normalizationGain(f.api.measurement), 2, 'peak headroom limits a requested +16 dB');
  f.api.normalizeToTarget();
  assert.equal(f.api.settings().gain_db, 2);
  assert.equal(f.nodes.get('audio-adjusted-lufs').textContent, '-28.0 LUFS');
  f.api.change({ gain_db: 7 });
  assert.equal(f.api.settings().gain_db, 7);
  assert.match(f.nodes.get('audio-gain-warning').textContent, /可能削波/);
  assert.equal(f.api.normalizationGain(result({ integratedLufs: -5, truePeakDbtp: -2 }), -23), -18);
  assert.equal(f.api.normalizationGain(result({ integratedLufs: -100, truePeakDbtp: -90 }), -23), 24);
});

test('unmeasurable and malformed loudness never appear as zero LUFS or enable normalization', async () => {
  for (const data of [result({ status: 'silence', integratedLufs: null, truePeakDbtp: null }),
    result({ status: 'no_audio', integratedLufs: null, truePeakDbtp: null }), result({ integratedLufs: null }),
    result({ status: 'error', error: 'C:/private/path.wav' })]) {
    const f = fixture(async () => response(data));
    await f.api.measure();
    assert.equal(f.api.normalizationGain(f.api.measurement), null);
    assert.equal(f.nodes.get('audio-normalize').disabled, true);
    assert.equal(f.nodes.get('audio-original-lufs').textContent, '—');
    assert.doesNotMatch(f.nodes.get('audio-measurement-status').textContent, /private/);
  }
});

test('project switches abort analysis and ignore late responses, even if the transport ignores abort', async () => {
  const wait = deferred(), f = fixture(async () => { await wait.promise; return response(result()); });
  const pending = f.api.measure();
  f.state.beginProjectLoad();
  assert.equal(f.calls[0].signal.aborted, true);
  f.api.loadProject({ gain_db: -9 });
  wait.resolve(); await pending;
  assert.equal(f.api.measurement, null);
  assert.equal(f.api.settings().gain_db, -9);
  assert.equal(f.nodes.get('audio-original-lufs').textContent, '—');
});

test('force is sent once; a server binding mismatch and local replacement cannot reuse an old measurement', async () => {
  let count = 0;
  const f = fixture(async () => response(result({ status: ++count === 1 ? 'measuring' : 'measured' })));
  await f.api.measure({ force: true });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].body.force, true);
  assert.equal(f.calls[1].body.force, undefined);
  f.context.MaweBoot.SERVER_CONFIG.bindingGeneration++;
  f.api.render();
  assert.equal(f.api.measurement, null);
  f.player.currentSrc = 'blob:http://localhost/local';
  await f.api.measure();
  assert.equal(f.calls.length, 2);
  f.api.change({ gain_db: 3 });
  assert.equal(f.api.settings().gain_db, 3, 'portable gain remains available');
});

test('a binding change during measurement re-enables measurement and a late result cannot replace the new result', async () => {
  const wait = deferred();
  const f = fixture(async body => {
    if (body.bindingGeneration === 1) { await wait.promise; return response(result()); }
    return response(result({ bindingGeneration: 2, sourceMediaId: 'source-b', integratedLufs: -18 }));
  });
  const old = f.api.measure();
  f.context.MaweBoot.SERVER_CONFIG.bindingGeneration = 2;
  f.context.MaweBoot.SERVER_CONFIG.sourceMediaId = 'source-b';
  f.api.render();
  assert.equal(f.calls[0].signal.aborted, true);
  assert.equal(f.api.measurementState, 'idle');
  assert.equal(f.nodes.get('audio-measure').disabled, false);
  await f.api.measure();
  assert.equal(f.api.measurement.integratedLufs, -18);
  wait.resolve(); await old;
  assert.equal(f.api.measurement.integratedLufs, -18);
});

test('audio edits participate in content checkpoints, share undo history, and load/reset normalized project settings', () => {
  const f = fixture();
  f.api.change({ gain_db: -4 });
  assert.equal(f.state.hasProjectChanges(), true);
  f.state.reconcileSegmentsDirty();
  assert.equal(f.state.hasProjectChanges(), true, 'subtitle reconciliation must not discard audio dirtiness');
  // noteSavedSegments now acknowledges all persisted content, including audio.
  f.state.noteSavedSegments(f.state.projectFingerprint());
  f.state.markSaved();
  assert.equal(f.state.hasProjectChanges(), false);
  f.context.MaweHistory.performUndo();
  assert.equal(f.api.settings().gain_db, 0);
  assert.equal(f.state.hasProjectChanges(), true, 'undo after save changes persisted audio');
  f.context.MaweHistory.performRedo();
  assert.equal(f.api.settings().gain_db, -4);
  assert.equal(f.state.hasProjectChanges(), false, 'redo returns to the saved audio content');
  const saved = JSON.parse(JSON.stringify({ audio_processing: f.api.settings() }));
  f.api.loadProject(saved.audio_processing);
  assert.equal(f.api.settings().gain_db, -4);
  assert.equal(f.state.changes.audioProcessingDirty, false);
  f.api.loadProject(undefined);
  assert.deepEqual(clone(f.api.settings()), { gain_db: 0, target_lufs: -14, peak_ceiling_dbtp: -1 });
  assert.deepEqual(clone(f.api.normalize({ gain_db: 100, target_lufs: Infinity, peak_ceiling_dbtp: 10 })),
    { gain_db: 24, target_lufs: -14, peak_ceiling_dbtp: -1 });
});

test('custom and saved preset references survive normalization while invalid inputs use the new default', () => {
  const f = fixture();
  for (const target of [-70, -23, -18.5, -16, -14, 0]) {
    f.api.loadProject({ gain_db: 18, target_lufs: target });
    assert.deepEqual(clone(f.api.settings()), { gain_db: 18, target_lufs: target, peak_ceiling_dbtp: -1 });
  }
  for (const target of [undefined, null, NaN, Infinity, -Infinity, -70.1, 0.1, '-18', true]) {
    assert.equal(f.api.normalize({ target_lufs: target }).target_lufs, -14);
  }
});

test('custom reference matching, dirty state and undo/redo keep the same target and fixed gain', async () => {
  const f = fixture(async () => response(result({ integratedLufs: -30, truePeakDbtp: -20 })));
  f.api.loadProject({ target_lufs: -23 });
  await f.api.measure();
  f.api.change({ target_lufs: -18.5 });
  assert.equal(f.state.hasProjectChanges(), true);
  assert.equal(f.api.normalizationGain(f.api.measurement), 11.5);
  assert.equal(f.nodes.get('audio-target-difference').textContent, '-11.5 LU');
  f.api.normalizeToTarget();
  assert.equal(f.api.settings().gain_db, 11.5);
  assert.equal(f.nodes.get('audio-target-difference').textContent, '0.0 LU');
  f.context.MaweHistory.performUndo();
  assert.equal(f.api.settings().gain_db, 0);
  assert.equal(f.api.settings().target_lufs, -18.5);
  f.context.MaweHistory.performUndo();
  assert.equal(f.api.settings().target_lufs, -23);
  f.context.MaweHistory.performRedo();
  f.context.MaweHistory.performRedo();
  assert.deepEqual(clone(f.api.settings()), { gain_db: 11.5, target_lufs: -18.5, peak_ceiling_dbtp: -1 });
});

function serializeProject(f, syncProjectTimebaseAndBindingOffsets = () => {}) {
  const context = f.context;
  Object.assign(context, {
    getOverlayTrack: () => null,
    MaweTimeline: { syncProjectTimebaseAndBindingOffsets, projectTimebase: () => ({ unit: 'milliseconds', fps: 30 }),
      normalizeMediaMetadata: () => null },
    MaweSettings: { EDITOR_SETTINGS: {} }, MaweProjectMediaInputs: {},
    MawePreviewGeometry: { getStickerGeometry: () => editorUtils.normalizePreviewGeometry(undefined, editorUtils.DEFAULT_STICKER_GEOMETRY) },
    MaweAppearance: { getPreviewGeometry: () => editorUtils.normalizePreviewGeometry(), getSubtitleAppearance: () => ({}) },
    MaweSpeakerLabels: { getSpeakerLabelSettings: () => ({}) },
    MaweExportTimeline: { buildCurrentWorkspaceData: () => null },
  });
  vm.runInContext(initModuleSource('editor/io/editor-json-repair.js'), context);
  return JSON.parse(context.MaweJsonRepair.buildJson());
}

test('server and file snapshots preserve the same JSON fields without sharing runtime data', () => {
  const f = fixture();
  f.context.MaweBoot.DATA.vendor = { included: [1, null], omitted: undefined };
  function sync(project, options) {
    assert.equal(project, f.context.MaweBoot.DATA);
    assert.equal(options.preferFrames, false);
    project.vendor.synced = true;
  }
  const saved = serializeProject(f, sync);
  assert.equal(saved.vendor.synced, true);
  delete f.context.MaweBoot.DATA.vendor.synced;
  const server = f.context.MaweJsonRepair.buildServerProject();
  assert.deepEqual(clone(server), saved);
  assert.deepEqual(saved.vendor, { included: [1, null], synced: true });
  server.vendor.included.push(2);
  assert.equal(f.context.MaweBoot.DATA.vendor.included.length, 2);
});

test('project serializer and reload preserve a custom reference and extended gain without persisting measurement', async () => {
  const f = fixture();
  await f.api.measure();
  f.api.change({ gain_db: 18, target_lufs: -18.5 });
  const saved = serializeProject(f);
  assert.deepEqual(saved.audio_processing, { gain_db: 18, target_lufs: -18.5, peak_ceiling_dbtp: -1 });
  assert.equal('integratedLufs' in saved.audio_processing, false);
  f.api.loadProject(saved.audio_processing);
  assert.deepEqual(clone(f.api.settings()), saved.audio_processing);
  assert.equal(f.api.measurement, null);
  assert.equal(f.state.changes.audioProcessingDirty, false);
});

test('project serializer fallback agrees with the missing-field -14 LUFS default', () => {
  const f = fixture();
  f.context.MaweAudioProcessing = undefined;
  assert.deepEqual(serializeProject(f).audio_processing, { gain_db: 0, target_lufs: -14, peak_ceiling_dbtp: -1 });
});

test('pure audio snapshots retain extension fields and ignore display-only target mode changes', () => {
  const f = fixture();
  serializeProject(f); // Install the production serializer and its real helpers.
  f.context.MaweBoot.DATA.audio_processing.vendor = { enabled: false, channels: [] };
  f.state.setSnapshotReader(f.context.MaweJsonRepair.projectSnapshot);
  f.state.establishProjectCheckpoint();
  const before = JSON.stringify(f.context.MaweBoot.DATA);
  const saved = f.context.MaweJsonRepair.projectSnapshot();
  assert.deepEqual(clone(saved.audio_processing.vendor), { enabled: false, channels: [] });
  assert.equal(JSON.stringify(f.context.MaweBoot.DATA), before, 'snapshot must not rewrite runtime audio settings');
  const select = f.nodes.get('audio-target');
  select.value = 'custom'; select.emit('change');
  assert.equal(f.state.hasProjectChanges(), false);
  f.context.MaweBoot.DATA.audio_processing.vendor.enabled = true;
  assert.equal(f.state.hasProjectChanges(), true, 'retained extension fields participate in content checkpoints');
});

test('custom controls commit valid values only and selecting a mode alone does not dirty the project', () => {
  const f = fixture(), select = f.nodes.get('audio-target'), input = f.nodes.get('audio-target-custom');
  select.value = 'custom'; select.emit('change');
  assert.equal(f.nodes.get('audio-target-custom-control').hidden, false);
  assert.equal(f.state.hasProjectChanges(), false);
  input.value = '-18.5'; input.emit('change');
  assert.equal(f.api.settings().target_lufs, -18.5);
  assert.equal(f.context.MaweHistory.editorHistory.undoLength(), 1);
  for (const invalid of ['', '-80', '2']) {
    input.value = invalid; input.emit('change');
    assert.equal(f.api.settings().target_lufs, -18.5);
    assert.equal(input.value, '-18.5');
  }
  assert.equal(f.context.MaweHistory.editorHistory.undoLength(), 1);
  f.context.MaweHistory.performUndo();
  assert.equal(f.api.settings().target_lufs, -14);
  select.value = '-23'; select.emit('change');
  assert.equal(f.nodes.get('audio-target-custom-control').hidden, true);
  assert.equal(f.api.settings().target_lufs, -23);
});

test('normal gain controls stay in the friendly range while extended project values are never silently clamped', () => {
  const f = fixture(), slider = f.nodes.get('audio-gain'), expanded = f.nodes.get('audio-gain-expanded');
  assert.equal(slider.min, '-6'); assert.equal(slider.max, '12');
  expanded.checked = true; expanded.emit('change');
  assert.equal(slider.min, '-60'); assert.equal(slider.max, '24');
  assert.equal(f.state.hasProjectChanges(), false);
  expanded.checked = false; expanded.emit('change');
  assert.equal(slider.min, '-6'); assert.equal(slider.max, '12');
  for (const gain of [18, -20]) {
    f.api.loadProject({ gain_db: gain });
    // This scenario opens a saved project, rather than editing the old project.
    f.state.beginProjectSession();
    f.state.establishProjectCheckpoint();
    assert.equal(slider.value, String(gain));
    assert.equal(expanded.checked, true); assert.equal(expanded.disabled, true);
    assert.equal(f.nodes.get('audio-gain-range-note').hidden, false);
    expanded.checked = false; expanded.emit('change');
    assert.equal(f.api.settings().gain_db, gain);
    assert.equal(expanded.checked, true);
    assert.equal(f.state.hasProjectChanges(), false);
  }
  f.api.change({ gain_db: 12 });
  assert.equal(expanded.disabled, false);
  expanded.checked = false; expanded.emit('change');
  f.nodes.get('audio-gain-up').emit('click');
  assert.equal(f.api.settings().gain_db, 12);
  f.api.change({ gain_db: -6 });
  f.nodes.get('audio-gain-down').emit('click');
  assert.equal(f.api.settings().gain_db, -6);
});

test('listening percentage follows player volume changes without changing project gain or dirty state', () => {
  const f = fixture();
  assert.equal(f.nodes.get('audio-listening-volume-value').textContent, '60%');
  f.player.volume = .37; f.player.emit('volumechange');
  assert.equal(f.nodes.get('audio-listening-volume-value').textContent, '37%');
  assert.equal(f.api.settings().gain_db, 0);
  assert.equal(f.state.hasProjectChanges(), false);
});

test('closing the floating panel commits a pending gain gesture once', () => {
  const f = fixture(), slider = f.nodes.get('audio-gain');
  slider.value = '-4'; slider.emit('input');
  f.panels[0].close();
  slider.emit('blur');
  assert.equal(f.context.MaweHistory.editorHistory.undoLength(), 1);
  f.context.MaweHistory.performUndo();
  assert.equal(f.api.settings().gain_db, 0);
});

test('one slider gesture creates one history entry', () => {
  const f = fixture(), slider = f.nodes.get('audio-gain');
  for (const gain of [-2, -4, -7]) { slider.value = String(gain); slider.emit('input'); }
  slider.emit('change'); slider.emit('blur');
  assert.equal(f.context.MaweHistory.editorHistory.undoLength(), 1);
  f.context.MaweHistory.performUndo();
  assert.equal(f.api.settings().gain_db, 0);
});
