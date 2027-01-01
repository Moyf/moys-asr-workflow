import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { invokedInitModuleSource } from './helpers/init-module-source.mjs';
import { exposeWindowGlobals } from './helpers/vm-window-globals.mjs';

test('single-track render uses the canonical main track and imported cue builder', () => {
  const cues = [{ id: 'cue', start: 100, end: 400, text: 'hello' }];
  const project = { schema: 'moy.asr.project.v2', tracks: [{ role: 'main', segments: cues }], bilingual: { display_mode: 'main' } };
  const rendered = [], built = [];
  const noop = () => {};
  const context = {
    document: { addEventListener: noop, getElementById: () => null,
      createDocumentFragment: () => ({ children: [], appendChild(el) { this.children.push(el); } }) },
    MaweBoot: { DATA: project },
    AsrEditorUtils: { getMainTrack: value => value.tracks.find(track => track.role === 'main') },
    MaweCoreState: { container: { querySelector: () => null, replaceChildren: noop, appendChild: el => rendered.push(el) } },
    MaweMultiSubtitleCore: { multiSubtitleVisible: () => false },
    MaweCueListAnchor: { cueListScroll: { mutationAnchor: null } },
    MaweStickerOverlay: { stickerOverlayDataVersion: 0 },
    MaweDom: { searchEl: { value: '' }, totalCountEl: { textContent: '' } },
    MaweDisplaySettings: { applyCueListDisplaySettings: noop, updateMultiSubtitleUi: noop },
    MaweSelection: { selectedIdxs: new Set() },
    MaweMediaPlayback: { syncPlayerPlaceholder: noop },
    MaweExportSrt: { updateSubtitleExportUi: noop },
    MaweGapRemoveUi: { updateGapRemoveDisableHint: noop },
    syncProjectTimebaseAndBindingOffsets: noop,
    captureCueListRenderAnchor: () => null,
    invalidateCueListVisualAnchorRestore: noop,
    overlayTrackVisible: () => false,
    buildCueEl: (cue, index) => { built.push({ cue, index }); return { id: cue.id }; },
    refreshColorFilterUi: noop, applySearch: noop, updateMultiSelectionClasses: noop,
    refreshTimedTextEditButton: noop, restoreCueListRenderAnchor: noop,
    scheduleOnboarding: noop,
  };
  context.window = context;
  vm.createContext(exposeWindowGlobals(context));
  vm.runInContext(invokedInitModuleSource('editor/cues/editor-cue-panel.js', 'initMaweCuePanel'), context);
  context.MaweCuePanel.renderAll();
  assert.equal(built.length, 1);
  assert.equal(built[0].cue, cues[0]);
  assert.equal(built[0].index, 0);
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].children[0].id, 'cue');
  assert.equal(context.MaweDom.totalCountEl.textContent, 1);
});

test('secondary input passes the edited track and highlights the entire track once per transaction', () => {
  const noop = () => {};
  const segment = { id: 'shared', start: 0, end: 1000, text: 'a' };
  const track = { id: 'en', segments: [segment] };
  const listeners = {};
  const field = { addEventListener(type, fn) { listeners[type] = fn; } };
  let began = true, all = 0, notifications = 0;
  const context = {
    MaweDom: { cuePanelText: field, cuePanelTotalLength: {}, cuePanelCharsPerSecond: {} },
    MaweCoreState: {}, MaweState: { markProjectDirty: noop },
    MaweViewUpdates: { invalidate: noop },
    MaweCueListAnchor: { cueListScroll: {}, captureCueListRenderAnchor: noop, restoreCueListRenderAnchor: noop },
    MaweMultiSubtitleCore: {
      markMultiSubtitleDirty() { all++; notifications++; },
      markMultiSubtitleStateDirty() { notifications++; },
      getExtensionSubtitleSplitMode: () => 'word',
    },
    MaweProjectSave: { batchDirtyIndicatorUpdates(edit, hint) {
      assert.equal(hint.trackId, track.id);
      assert.equal(hint.index, 0);
      edit();
    } },
    AsrEditorUtils: { cueMetrics: () => ({ totalLength: 1, charsPerSecond: 1 }) },
    getCurrentCuePanelTarget: () => ({ kind: 'extension', segment, track, trackId: track.id, index: 0 }),
    getCuePanelTextElement: () => null,
    ensureCuePanelUndo: () => began,
    captureCuePanelTextEditSnapshot: noop, splitCuePanelAtCursor: noop,
  };
  context.window = context;
  vm.createContext(exposeWindowGlobals(context));
  vm.runInContext(invokedInitModuleSource('editor/cues/editor-wiring-cue-panel.js', 'initMaweCuePanelWiring'), context);
  for (const value of ['b', 'c', 'd']) {
    field.value = value;
    listeners.input();
    began = false;
  }
  assert.equal(all, 1);
  assert.equal(notifications, 3);
  assert.equal(segment.text, 'd');
  began = true;
  field.value = 'e';
  listeners.input();
  assert.equal(all, 2);
});
