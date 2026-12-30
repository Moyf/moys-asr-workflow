import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { fixtureMessages } from './helpers/fixture-messages.mjs';
import { invokedInitModuleSource, plainModuleSource } from './helpers/init-module-source.mjs';
import { initEditorUtils, AsrEditorUtils } from '../web/shared/editor-utils.js';

test('stale popup mute button cannot act on another project with the same marker ID', () => {
  initEditorUtils();
  let epoch = 1, reads = 0, toggles = 0, hints = 0, toggledMarker = null;
  let marker = { id: 'same', start: 100, end: 200, note: '[AI] test', review: { status: 'pending' } };
  class Element {
    constructor() { this.children = []; this.dataset = {}; this.listeners = new Map(); this.style = { setProperty() {} }; this.classList = { toggle() {}, add() {}, remove() {} }; this.isConnected = true; }
    append(...children) { for (const child of children) this.appendChild(child); }
    appendChild(child) { child.parentElement = this; this.children.push(child); return child; }
    remove() { this.isConnected = false; if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this); }
    addEventListener(name, callback) { this.listeners.set(name, callback); }
    removeEventListener(name) { this.listeners.delete(name); }
    setAttribute() {} focus() {} contains(node) { return node === this; }
    getBoundingClientRect() { return { left: 0, top: 0, height: 12 }; }
    querySelectorAll() { return []; }
  }
  const context = {
    document: { createElement: () => new Element(), getElementById: () => null, addEventListener() {}, removeEventListener() {} },
    ResizeObserver: class { observe() {} disconnect() {} }, AsrEditorUtils,
    MaweDom: {}, MaweFloatingPanel: null, MaweCoreState: {}, MAWE_I18N: fixtureMessages('zh'),
    MaweMarkerEditing: { findMarker(id) { reads++; return marker.id === id ? marker : null; }, getMarkers: () => [marker] },
    MaweGapRemoveData: { getGapRemoveData: () => null },
    MaweGapRemoveUi: { toggleAiCleanupReviewMute(value) { toggles++; toggledMarker = value; return { changed: true, muted: true }; } },
    MaweHint: { flashHint() { hints++; } },
  };
  context.window = context;
  context.markerEditing = context.MaweMarkerEditing;
  vm.createContext(context);
  vm.runInContext(invokedInitModuleSource('editor/markers/editor-markers-panel.js', 'initMaweMarkersPanel'), context);
  vm.runInContext(plainModuleSource('editor/media/waveform/markers.js'), context);
  const methods = context.createWaveformModule({ clamp: (v, a, b) => Math.min(b, Math.max(a, v)), roundMs: Math.round });
  const content = new Element();
  const editor = { content, getMarkers: () => [marker], options: { getProjectEpoch: () => epoch },
    syncMarkerQuickEdit() {}, positionMarkerQuickEdit() {},
    openMarkerQuickEdit: methods.openMarkerQuickEdit.value, closeMarkerQuickEdit: methods.closeMarkerQuickEdit.value };
  context.MaweCoreState.waveformEditor = editor;
  const anchor = new Element();
  editor.openMarkerQuickEdit('same', anchor);
  const old = editor.markerQuickEdit.element.children[2].children.find(child => child.dataset.aiCleanupReviewMute === 'same');
  assert.ok(old, 'real factory must produce the popup mute button');
  const oldClick = old.listeners.get('click');
  marker = { ...marker, name: 'project B' }; epoch++;
  editor.openMarkerQuickEdit('same', anchor);
  const newSession = editor.markerQuickEdit;
  reads = toggles = hints = 0;
  oldClick();
  assert.equal(reads, 0, 'stale callback must not read project B');
  assert.equal(toggles, 0);
  assert.equal(hints, 0);
  assert.equal(editor.markerQuickEdit, newSession);

  const validButton = newSession.element.children[2].children.find(child => child.dataset.aiCleanupReviewMute === 'same');
  validButton.listeners.get('click')();
  assert.equal(toggles, 1, 'current popup still toggles its marker');
  assert.equal(toggledMarker, marker);
  assert.equal(hints, 1);
  const priorClick = validButton.listeners.get('click');
  editor.openMarkerQuickEdit('same', anchor); // Same project, newer popup session.
  const latest = editor.markerQuickEdit;
  reads = toggles = hints = 0;
  priorClick();
  assert.equal(reads, 0, 'an older session must not read even within the same project');
  assert.equal(toggles, 0);
  assert.equal(hints, 0);
  assert.equal(editor.markerQuickEdit, latest);

  const sidebar = context.MaweMarkersPanel.createAiCleanupReviewMuteButton('same');
  reads = toggles = hints = 0;
  sidebar.listeners.get('click')();
  assert.equal(toggles, 1, 'shared sidebar factory remains usable without a popup guard');
  assert.equal(toggledMarker, marker);
  assert.equal(hints, 1);
});
