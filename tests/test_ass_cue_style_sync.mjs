import assert from 'node:assert/strict';
import test from 'node:test';
import { loadEditorModule } from './helpers/editor-module-loader.mjs';

const context = { window: {} };
loadEditorModule(context, 'shared/editor-utils.js');
const h = context.window.AsrEditorUtils;

function style(overrides = {}) {
  return h.normalizeAssStyle({ id: 'red', name: '红色宋体', fontName: 'SimSun', primaryColor: '#ff0000', ...overrides });
}

function project(saved = style()) {
  const snapshot = JSON.parse(JSON.stringify(saved));
  return { tracks: [
    { id: 'main', role: 'main', segments: [{ id: 'm1', start: 0, end: 1000, text: '主', assStyle: { ...snapshot } }] },
    { id: 'ext', role: 'secondary', segments: [{ id: 'e1', start: 0, end: 1000, text: '副', assStyle: { ...snapshot } }] },
    { id: 'overlay', role: 'overlay', segments: [{ id: 'o1', start: 0, end: 1000, text: '叠', assStyle: { ...snapshot } }] },
  ] };
}

test('cue style content keys ignore a rename but retain the style identity', () => {
  assert.equal(h.assStyleContentKey(style()), h.assStyleContentKey(style({ name: '红宋' })));
  assert.notEqual(h.assStyleContentKey(style()), h.assStyleContentKey(style({ fontSize: 42 })));
  assert.notEqual(h.assStyleContentKey(style()), h.assStyleContentKey(style({ id: 'blue' })));
});

test('style edits follow matching cue snapshots on all v2 tracks', () => {
  const before = style();
  const after = style({ fontSize: before.fontSize + 4 });
  const { updates, changed } = h.planAssStyleCueSync(
    h.assStyleCueGroups(project(before)), { styles: [before] }, { styles: [after] }, new Map(),
  );
  assert.equal(changed.size, 1);
  assert.equal(updates.length, 3);
  assert.ok(updates.every(({ style: next }) => next.fontSize === after.fontSize));
});

test('pre-existing divergent snapshots stay independent but are offered for explicit refresh', () => {
  const before = style();
  const after = style({ fontSize: before.fontSize + 4 });
  const stale = project(style({ fontSize: 30 }));
  const groups = h.assStyleCueGroups(stale);
  assert.equal(h.planAssStyleCueSync(groups, { styles: [before] }, { styles: [after] }, new Map()).updates.length, 0);
  assert.equal(h.planAssStyleCueRefresh(groups, { styles: [after] }).length, 3);
});
