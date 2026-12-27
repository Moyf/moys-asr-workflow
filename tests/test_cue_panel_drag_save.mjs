import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { invokedInitModuleSource } from './helpers/init-module-source.mjs';

function fixture() {
  const segments = [
    { start: 5100, end: 10100, text: 'First' },
    { start: 10100, end: 18000, text: 'Second' },
    { start: 25000, end: 30000, text: 'Third' },
  ];
  const posted = [];
  const dragEndEvents = [];
  let scheduledFlushes = 0;
  const cuePanel = {
    cuePanelText: { value: 'Second' },
    cuePanelStart: { value: '10.100' },
    cuePanelDuration: { value: '7.900' },
  };
  const waveform = {
    durationMs: 30000,
    drag: null,
    endCueDrag(event) {
      assert.equal(event.pointerId, this.drag.pointerId);
      assert.ok(event.type === 'pointerup' || event.type === 'pointercancel');
      dragEndEvents.push(event.type);
      this.drag = null;
      if (event.type === 'pointercancel') segments[0].end = segments[1].start = 10100;
      // The waveform wiring refreshes the panel after committing or restoring the model.
      cuePanel.cuePanelStart.value = (segments[1].start / 1000).toFixed(3);
      cuePanel.cuePanelDuration.value = ((segments[1].end - segments[1].start) / 1000).toFixed(3);
    },
  };
  const holdBoundary = () => {
    waveform.drag = { kind: 'resize-boundary', started: true, changed: true, pointerId: 1 };
    segments[0].end = segments[1].start = 10200;
  };
  const noop = () => {};
  const context = vm.createContext({
    document: { activeElement: null, addEventListener: noop, getElementById: () => null },
    MaweBoot: { DATA: { segments }, SERVER_CONFIG: { saveUrl: '/api/project' } },
    MaweCoreState: { waveformEditor: waveform, container: { querySelectorAll: () => [] } },
    MaweDom: cuePanel,
    MaweCuePanelState: { currentCuePanelIdx: 1, currentCuePanelKind: 'main', resetCuePanelEditState: noop },
    projectTimebase: () => ({ unit: 'milliseconds' }),
    timelineMinimumDurationMs: () => 100,
    timelineTimingAdapter: () => ({ fromMs: Number, getStart: s => s.start, getEnd: s => s.end }),
    syncTextChange: noop,
    MaweMultiSubtitleCore: { syncBoundExtensionForMain: noop, syncBindingOffsets: noop, markMultiSubtitleDirty: noop },
    MaweCommands: { begin: () => ({ commit: noop }) },
    MaweViewUpdates: { invalidate: noop },
    MaweState: { markProjectDirty: noop, segmentsFingerprint: () => JSON.stringify(segments), noteSavedSegments: noop, markSaved: noop },
    MaweInlineEdit: {}, MaweHistory: {}, MaweAppearance: {},
    MaweSettings: { EDITOR_SETTINGS: { projectBackupEnabled: false } },
    MaweProjectLoad: { projectBindingEpoch: 0 },
    MaweServerSave: {
      serverProjectSavingEnabled: () => true,
      acceptSavedBinding: noop,
      scheduleAutoSaveFlush: () => { scheduledFlushes += 1; },
      showProjectSaveError: error => { throw error; },
    },
    MaweJsonRepair: { buildJson: () => JSON.stringify({ segments }) },
    MaweHost: { server: { fetch: async (_url, request) => {
      posted.push(JSON.parse(request.body).project);
      return { ok: true, json: async () => ({ ok: true, filename: 'test.mosp' }) };
    } } },
    MaweHint: { flashHint: noop },
  });
  vm.runInContext(invokedInitModuleSource('editor/cues/editor-cue-panel.js', 'initMaweCuePanel'), context);
  vm.runInContext(invokedInitModuleSource('editor/io/editor-project-save.js', 'initMaweProjectSave'), context);
  return { context, waveform, holdBoundary, cuePanel, posted, dragEndEvents, getScheduledFlushes: () => scheduledFlushes };
}

const ranges = project => project.segments.map(({ start, end }) => [start, end]);

test('manual save finishes a held boundary edit before flushing stale panel timing', async () => {
  const { context, waveform, holdBoundary, cuePanel, posted, dragEndEvents } = fixture();
  holdBoundary();
  assert.equal(cuePanel.cuePanelDuration.value, '7.900');
  assert.equal(await context.MaweProjectSave.saveProjectToServer(), true);
  assert.deepEqual(dragEndEvents, ['pointerup']);
  assert.equal(waveform.drag, null);
  assert.equal(posted.length, 1);
  assert.deepEqual(ranges(posted[0]), [[5100, 10200], [10200, 18000], [25000, 30000]]);

  // Ordinary panel input must still be committed when there is no active gesture.
  cuePanel.cuePanelDuration.value = '8.000';
  assert.equal(await context.MaweProjectSave.saveProjectToServer(), true);
  assert.equal(posted[1].segments[1].end, 18200);
});

for (const [type, boundary] of [['pointerup', 10200], ['pointercancel', 10100]]) {
  test(`silent save waits until ${type} before writing the resulting boundary`, async () => {
    const { context, waveform, holdBoundary, posted, dragEndEvents, getScheduledFlushes } = fixture();
    holdBoundary();
    assert.equal(await context.MaweProjectSave.saveProjectToServer({ silent: true }), false);
    assert.equal(getScheduledFlushes(), 1);
    assert.deepEqual(posted, []);
    assert.deepEqual(dragEndEvents, []);

    waveform.endCueDrag({ type, pointerId: 1 });
    assert.equal(await context.MaweProjectSave.saveProjectToServer({ silent: true }), true);
    assert.equal(posted.length, 1);
    assert.deepEqual(ranges(posted[0]), [[5100, boundary], [boundary, 18000], [25000, 30000]]);
  });
}
