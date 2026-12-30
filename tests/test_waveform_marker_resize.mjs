import assert from 'node:assert/strict';
import test from 'node:test';
import { createWaveformModule } from '../web/editor/media/waveform/render.js';
import { createWaveformModule as createMarkerModule } from '../web/editor/media/waveform/markers.js';
import { initEditorUtils } from '../web/shared/editor-utils.js';
import { initEditorI18n } from '../web/shared/editor-i18n.js';

test('forced multi-row redraw retains a focused marker draft', () => {
  const document = { activeElement: null };
  const content = {
    style: {}, children: [],
    getBoundingClientRect: () => ({ left: 10, top: 20 }),
    replaceChildren() { for (const child of [...this.children]) child.remove(); },
    appendChild(child) { child.parentElement = this; child.isConnected = true; this.children.push(child); return child; },
  };
  function element() {
    return { parentElement: null, isConnected: false,
      remove() {
        if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
        this.parentElement = null; this.isConnected = false;
        if (document.activeElement?.parentElement === this) document.activeElement = null;
      } };
  }
  const oldRow = element();
  const popup = element();
  const input = { parentElement: popup, value: 'unsaved marker name' };
  content.appendChild(oldRow);
  content.appendChild(popup);
  document.activeElement = input;
  const markerAnchor = { getBoundingClientRect: () => ({ left: 150, top: 40, height: 12 }) };
  const row = { dataset: { rowIndex: '0' }, querySelectorAll: () => [markerAnchor] };
  markerAnchor.dataset = { markerId: 'marker-001' };
  const methods = createWaveformModule({ MULTI_ROW_BUFFER: 1, ROW_GAP: 0,
    clamp: (value, min, max) => Math.min(max, Math.max(min, value)), computeGroupBadges: () => [], formatCompact: String });
  const editor = {
    content, settings: { secondsPerRow: 6 }, durationMs: 6000, scroll: { scrollTop: 0, clientHeight: 100 },
    renderedRows: [oldRow], markerQuickEdit: { markerId: 'marker-001', element: popup, anchor: {} },
    options: { getSegments: () => [] }, isMultiMode: () => true, getTimelineRowHeight: () => 100,
    computeGroupBadgesCached: () => [], createMultiRow: () => row,
    appendTimelineRow(created) { content.appendChild(created); return created; },
    measureCanvasRows() {}, measureThumbnailView() {}, drawRow() {}, syncThumbnailView() {}, updatePlayback() {},
    positionMarkerQuickEdit() { this.repositioned = true; }, closeMarkerQuickEdit() { popup.remove(); this.markerQuickEdit = null; },
  };
  methods.renderMultiVisible.value.call(editor, true);
  assert.equal(popup.isConnected, true, 'the existing editor must stay mounted');
  assert.equal(document.activeElement, input, 'the input must retain focus');
  assert.equal(input.value, 'unsaved marker name');
  assert.equal(editor.repositioned, true, 'anchor must be refreshed after row geometry changes');
  assert.deepEqual(editor.markerQuickEdit.anchor, { left: 140, top: 20, height: 12 });
});

test('after redraw the actual marker Enter handler commits once and closes', t => {
  initEditorUtils();
  const previousWindow = globalThis.window;
  globalThis.window = {};
  try { initEditorI18n(); }
  finally { globalThis.window = previousWindow; }
  const oldDocument = globalThis.document;
  const oldObserver = globalThis.ResizeObserver;
  t.after(() => { globalThis.document = oldDocument; globalThis.ResizeObserver = oldObserver; });
  const document = { activeElement: null, inputs: [], addEventListener() {}, removeEventListener() {} };
  class Element {
    constructor(tag = 'div') {
      this.tag = tag; this.children = []; this.dataset = {}; this.style = { setProperty() {} };
      this.listeners = new Map(); this.isConnected = false; this.classList = { toggle() {}, add() {}, remove() {} };
    }
    append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
    appendChild(node) { node.parentElement = this; node.isConnected = this.isConnected; this.children.push(node); return node; }
    remove() {
      if (document.activeElement && this.contains(document.activeElement)) {
        const focused = document.activeElement;
        focused.listeners?.get('change')?.();
        focused.listeners?.get('blur')?.();
        document.activeElement = null;
      }
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(child => child !== this);
      this.parentElement = null; this.isConnected = false;
    }
    contains(node) { return node === this || this.children.some(child => child.contains?.(node)); }
    replaceChildren() { for (const child of [...this.children]) child.remove(); }
    addEventListener(name, fn) { this.listeners.set(name, fn); }
    removeEventListener(name) { this.listeners.delete(name); }
    setAttribute() {}
    focus() { document.activeElement = this; }
    getBoundingClientRect() { return { left: 10, top: 20, height: 12 }; }
    querySelectorAll() { return []; }
  }
  document.createElement = tag => { const node = new Element(tag); if (tag === 'input') document.inputs.push(node); return node; };
  globalThis.document = document;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  const content = new Element(); content.isConnected = true;
  const oldRow = new Element(); content.appendChild(oldRow);
  const marker = { id: 'marker-001', start: 100, name: 'old' };
  let currentMarker = marker;
  let projectEpoch = 1;
  const anchor = new Element(); anchor.dataset.markerId = marker.id;
  const row = new Element(); row.dataset.rowIndex = '0'; row.querySelectorAll = () => [anchor];
  const markerMethods = createMarkerModule({ clamp: (v, a, b) => Math.min(b, Math.max(a, v)), roundMs: Math.round });
  const renderMethods = createWaveformModule({ MULTI_ROW_BUFFER: 1, ROW_GAP: 0,
    clamp: (v, a, b) => Math.min(b, Math.max(a, v)), computeGroupBadges: () => [], formatCompact: String });
  let commits = 0;
  const editor = { content, settings: { secondsPerRow: 6 }, durationMs: 6000, scroll: { scrollTop: 0, clientHeight: 100 },
    renderedRows: [oldRow], options: { getSegments: () => [], getProjectEpoch: () => projectEpoch,
      onMarkerQuickEditFields: (_id, fields) => { commits++; currentMarker.name = fields.name; } },
    getMarkers: () => [currentMarker], isMultiMode: () => true, getTimelineRowHeight: () => 100,
    computeGroupBadgesCached: () => [], createMultiRow: () => row, appendTimelineRow(created) { return content.appendChild(created); },
    measureCanvasRows() {}, measureThumbnailView() {}, drawRow() {}, syncThumbnailView() {}, updatePlayback() {},
    syncMarkerQuickEdit() {}, positionMarkerQuickEdit() {},
    openMarkerQuickEdit: markerMethods.openMarkerQuickEdit.value, closeMarkerQuickEdit: markerMethods.closeMarkerQuickEdit.value,
    discardMarkerQuickEdit: markerMethods.discardMarkerQuickEdit.value };
  editor.openMarkerQuickEdit(marker.id, anchor);
  const input = document.inputs[0]; input.value = 'edited';
  renderMethods.renderMultiVisible.value.call(editor, true);
  assert.equal(document.activeElement, input);
  let prevented = false, stopped = false;
  input.listeners.get('keydown')({ key: 'Enter', preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } });
  assert.equal(marker.name, 'edited');
  assert.equal(commits, 1);
  assert.equal(editor.markerQuickEdit, null);
  assert.equal(prevented && stopped, true);

  // Discard on accepted project replacement must precede blur/change on removal.
  editor.openMarkerQuickEdit(marker.id, anchor);
  document.inputs.at(-1).value = 'discarded A input';
  editor.discardMarkerQuickEdit();
  assert.equal(marker.name, 'edited');
  assert.equal(commits, 1);

  // Switch projects without pointerdown; B deliberately reuses A's marker ID.
  editor.openMarkerQuickEdit(marker.id, anchor);
  const oldInput = document.inputs.at(-1); oldInput.value = 'A unsaved';
  const oldPopup = editor.markerQuickEdit.element;
  const staleEnter = oldInput.listeners.get('keydown');
  const staleChange = oldInput.listeners.get('change');
  const staleColor = oldPopup.children[1].children[0].listeners.get('click');
  const staleReview = oldPopup.children[2].children[0].listeners.get('click');
  const staleDelete = oldPopup.children[2].children.at(-1).listeners.get('click');
  currentMarker = { id: marker.id, start: 100, name: 'B untouched' };
  projectEpoch++;
  renderMethods.renderMultiVisible.value.call(editor, true);
  staleEnter({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  staleChange();
  assert.equal(currentMarker.name, 'B untouched', 'late A events must not write into B');
  editor.openMarkerQuickEdit(currentMarker.id, anchor);
  const newPopup = editor.markerQuickEdit;
  staleEnter({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  staleChange();
  staleColor(); staleReview(); staleDelete();
  assert.equal(editor.markerQuickEdit, newPopup, 'late A events must not close B editor');
  assert.equal(currentMarker.name, 'B untouched');
  assert.equal(commits, 1, 'late A controls must not publish any fields');
  // A cancelled project selection does not advance the project epoch or retire B.
  const newInput = document.inputs.at(-1); newInput.value = 'B still editable';
  newInput.listeners.get('keydown')({ key: 'Enter', preventDefault() {}, stopPropagation() {} });
  assert.equal(currentMarker.name, 'B still editable');
  assert.equal(commits, 2);
  editor.openMarkerQuickEdit(currentMarker.id, anchor);
  document.inputs.at(-1).value = 'B normal blur';
  editor.closeMarkerQuickEdit();
  assert.equal(currentMarker.name, 'B normal blur', 'ordinary close still commits a change caused by blur');
  assert.equal(commits, 3);
});

test('a multi-row region keeps the popup near the originally selected row', () => {
  const popup = { isConnected: true };
  const content = { style: {}, children: [popup], getBoundingClientRect: () => ({ left: 0, top: 0 }),
    appendChild(row) { this.children.push(row); return row; } };
  popup.parentElement = content;
  const anchor = top => ({ dataset: { markerId: 'region' }, getBoundingClientRect: () => ({ left: 30, top, height: 12 }) });
  const rows = [30, 230].map((top, index) => ({ dataset: { rowIndex: String(index) }, querySelectorAll: () => [anchor(top)] }));
  const methods = createWaveformModule({ MULTI_ROW_BUFFER: 1, ROW_GAP: 0,
    clamp: (value, min, max) => Math.min(max, Math.max(min, value)), computeGroupBadges: () => [], formatCompact: String });
  const editor = { content, settings: { secondsPerRow: 6 }, durationMs: 12000, scroll: { scrollTop: 0, clientHeight: 300 },
    renderedRows: [], markerQuickEdit: { markerId: 'region', element: popup, anchor: { left: 30, top: 220, height: 12 } },
    options: { getSegments: () => [] }, isMultiMode: () => true, getTimelineRowHeight: () => 100,
    computeGroupBadgesCached: () => [], createMultiRow: index => rows[index], appendTimelineRow: row => content.appendChild(row),
    measureCanvasRows() {}, measureThumbnailView() {}, drawRow() {}, syncThumbnailView() {}, updatePlayback() {},
    positionMarkerQuickEdit() {}, closeMarkerQuickEdit() { assert.fail('visible marker must remain open'); } };
  methods.renderMultiVisible.value.call(editor, true);
  assert.deepEqual(editor.markerQuickEdit.anchor, { left: 30, top: 230, height: 12 });
  content.children = [popup];
  for (const row of rows) row.querySelectorAll = () => [];
  let closed = 0;
  editor.closeMarkerQuickEdit = () => { closed++; editor.markerQuickEdit = null; };
  methods.renderMultiVisible.value.call(editor, true);
  assert.equal(closed, 1, 'an editor with no visible anchor must be closed');
  assert.equal(editor.markerQuickEdit, null);
});
