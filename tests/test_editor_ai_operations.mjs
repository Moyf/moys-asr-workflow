import { fixtureMessages } from './helpers/fixture-messages.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { createEditorAiOperations } from '../web/editor/ai/editor-ai-operations.js';
import { initRealEditorUtils } from './helpers/init-real-editor-utils.mjs';

const utils = initRealEditorUtils();
function fixture() {
  const cue = { id: 'same', start: 100, end: 900, text: '你好', items: [
    { text: '你', start: 100, end: 500 }, { text: '好', start: 500, end: 900 },
  ] };
  const state = { project: { schema: 'moy.asr.project.v2', subtitle_groups: { next_id: 1, color: [], sticker: [] }, bindings: [], tracks: [
    { id: 'main', role: 'main', segments: [cue] },
    { id: 'other', role: 'secondary', segments: [{ ...structuredClone(cue), text: '别处' }] },
  ], markers: [] }, projectEpoch: 1, projectLoadGeneration: 1, editing: {}, panel: {}, runtime: {} };
  const env = { boot: { STICKER_ROOT: 'private-root', STICKER_URL_PREFIX: '/stickers', SERVER_CONFIG: { stickerRevision: 'rev1', stickerRootUrl: '/root', requestToken: 'token' }, STICKERS: [
    { name: 'folder/笑脸', filename: '笑脸.png', rel: 'folder/笑脸.png', width: 20, height: 20 },
  ] }, colors: { COLOR_BY_NAME: { red: { name: 'red', value: '#f07f6f' }, blue: { name: 'blue', value: '#61a7fa' } } },
  overlay: { stickerAssetRevision: 0 }, host: { server: { fetch: async () => ({ ok: true, json: async () => ({ ok: true, stickerRevision: 'rev1' }) }) } } };
  const api = createEditorAiOperations(() => state, () => utils, () => env);
  const target = { track_id: 'main', segment_id: 'same' };
  return { state, cue, api, target, env, captured: api.captureCue(target) };
}

test('capture is immutable and uses both track and cue IDs', () => {
  const { api, captured, cue } = fixture();
  assert.equal(api.captureCue({ track_id: 'missing', segment_id: 'same' }), null);
  assert.deepEqual(api.describeCue(captured), { id: 'same', start: 100, end: 900, text: '你好',
    words: [{ id: 'w0', text: '你' }, { id: 'w1', text: '好' }] });
  assert.ok(Object.isFrozen(captured.cue.items[0]));
  cue.items[0].text = '改';
  assert.equal(captured.cue.items[0].text, '你');
});

test('replacement synchronizes timed words and preserves independent fields', () => {
  const { api, captured, cue, target } = fixture();
  cue.speaker = 'speaker';
  const op = { target, action: 'replace_text', text: '你棒' };
  assert.equal(api.inspectOperation(op, captured).status, 'ok');
  assert.equal(api.applyOperation(op, captured), true);
  assert.equal(cue.items[1].text, '棒');
  assert.equal(cue.speaker, 'speaker');
  assert.equal(api.applyOperation(op, captured), false);
  assert.equal(api.applyOperation({ target, action: 'add_review', reason: '核对' }, captured), true);
});

test('markers use the existing format and add without rewriting existing data', () => {
  const { api, captured, state, target } = fixture();
  const old = { id: 'marker-001', start: 10, custom: { preserved: true } };
  state.project.markers.push(old);
  assert.equal(api.applyOperation({ target, action: 'add_marker', name: '标记' }, captured), true);
  assert.equal(api.applyOperation({ target, action: 'add_review', reason: '请复核' }, captured), true);
  assert.equal(state.project.markers[0], old);
  assert.deepEqual(state.project.markers[1], { id: 'marker-002', start: 100, name: '标记', color: '#3e63dd', note: '' });
  assert.equal(state.project.markers[2].end, 900);
  assert.deepEqual(state.project.markers[2].review, { status: 'pending', reason: '请复核' });
  assert.match(state.project.markers[2].note, /^\[AI\]/);
});

test('conflicts protect drafts, changed text, replaced cues, timing and project sessions', () => {
  for (const change of [
    f => { f.cue.text = '新字'; },
    f => { f.cue.items[0].text = '新'; },
    f => { f.cue.start++; },
    f => { f.state.project.tracks[0].segments[0] = structuredClone(f.cue); },
    f => { f.state.projectEpoch++; },
    f => { f.state.editing.editingState = {}; },
  ]) {
    const f = fixture(); change(f);
    const op = { target: f.target, action: 'replace_text', text: '再见' };
    assert.equal(f.api.inspectOperation(op, f.captured).status, 'conflict');
    assert.equal(f.api.applyOperation(op, f.captured), false);
  }
});

test('replacement does not invalidate existing scoped cleanup', () => {
  const { state, api, captured, target } = fixture();
  state.project.gap_remove = { provenance: { sources: { ai_cleanup: [{ cleanup_scope: { segment_id: 'same' } }] } } };
  assert.equal(api.inspectOperation({ target, action: 'replace_text', text: '再见' }, captured).reason, 'cleanup_scope_exists');
});

test('ambiguous timed word update warns without silently rewriting words', () => {
  const { api, cue, captured, target } = fixture();
  const op = { target, action: 'replace_text', text: '再见大家' };
  assert.equal(api.inspectOperation(op, captured).status, 'warning');
  assert.equal(api.applyOperation(op, captured), true);
  assert.deepEqual(cue.items.map(item => item.text), ['你', '好']);
});

test('palette assignment targets only the cue and ignores unrelated text and time', () => {
  const { api, state, cue, captured, target } = fixture();
  cue.text = '用户修改'; cue.start = 150;
  const op = { target, action: 'set_color', color: '#F07F6F' };
  assert.equal(api.inspectOperation(op, captured).status, 'ok');
  assert.equal(api.applyOperation(op, captured), true);
  assert.deepEqual(utils.getSubtitleGroupValue(state.project, cue, 'color'), { name: 'red', value: '#f07f6f' });
  assert.equal(state.project.tracks[1].segments[0].color_group_id, undefined);
  assert.equal(api.applyOperation(op, captured), false);
});

test('shared subtitle groups and bound color changes cannot expand scope', () => {
  for (const kind of ['color', 'sticker']) {
    const f = fixture();
    f.state.project.subtitle_groups[kind].push({ id: `${kind}-x`, value: { name: 'old', value: '#000000' } });
    f.cue[`${kind}_group_id`] = `${kind}-x`;
    f.state.project.tracks[1].segments[0][`${kind}_group_id`] = `${kind}-x`;
    const captured = f.api.captureCue(f.target);
    const op = kind === 'color' ? { target: f.target, action: 'set_color', color: '#f07f6f' }
      : { target: f.target, action: 'bind_sticker', assetId: f.api.listAssets()[0].id };
    assert.equal(f.api.inspectOperation(op, captured).reason, 'group_has_other_members');
    assert.equal(f.api.applyOperation(op, captured), false);
    assert.equal(f.state.project.subtitle_groups[kind][0].value.name, 'old');
  }
  const f = fixture();
  f.state.project.bindings.push({ source: f.target, target: { track_id: 'other', segment_id: 'same' } });
  const op = { target: f.target, action: 'set_color', color: '#f07f6f' };
  assert.equal(f.api.inspectOperation(op, f.captured).reason, 'bound_color_targets');
  assert.equal(f.api.applyOperation(op, f.captured), false);
});

test('asset IDs are opaque, resolve locally, and expire on library replacement', async () => {
  const f = fixture();
  let release;
  f.env.root = { whenReady: () => new Promise(resolve => { release = resolve; }) };
  const pending = f.api.prepareAssets();
  release();
  const [asset] = await pending;
  assert.match(asset.id, /^[a-f0-9]{32}$/);
  assert.equal(asset.name, '笑脸');
  assert.deepEqual(f.api.listAssets(), [asset]);
  assert.match(f.api.resolveAssetPreview(asset.id), /^\/stickers\//);
  assert.ok(!JSON.stringify(asset).includes('private-root'));
  const op = { target: f.target, action: 'bind_sticker', assetId: asset.id };
  assert.equal(f.api.applyOperation(op, f.captured), true);
  assert.deepEqual(utils.getSubtitleGroupValue(f.state.project, f.cue, 'sticker'), f.env.boot.STICKERS[0]);
  f.env.boot.STICKERS[0] = { ...f.env.boot.STICKERS[0] };
  assert.equal(f.api.resolveAssetPreview(asset.id), '');
  assert.equal(f.api.inspectOperation(op, f.captured).reason, 'asset_unavailable');
  assert.notEqual(f.api.listAssets()[0].id, asset.id);
});

test('unsafe local paths and unknown colors cannot be submitted as assets or colors', () => {
  const f = fixture();
  f.env.boot.STICKERS.push({ name: 'escape', rel: '../escape.png' }, { name: 'bad', rel: 'C:\\bad.png' });
  assert.equal(f.api.listAssets().length, 1);
  assert.equal(f.api.inspectOperation({ target: f.target, action: 'bind_sticker', assetId: '../escape.png' }, f.captured).reason, 'asset_unavailable');
  assert.equal(f.api.inspectOperation({ target: f.target, action: 'set_color', color: '#123456' }, f.captured).reason, 'color_not_in_palette');
  f.env.boot.STICKER_URL_PREFIX = 'file:///secret';
  assert.deepEqual(f.api.listAssets(), []);
});

test('relevant group and palette changes conflict; unrelated draft does not block', () => {
  const f = fixture();
  const op = { target: f.target, action: 'set_color', color: '#f07f6f' };
  f.state.editing.extensionEditingState = { trackId: 'other', index: 0 };
  assert.equal(f.api.inspectOperation(op, f.captured).status, 'ok');
  f.env.colors.COLOR_BY_NAME.red.value = '#123456';
  assert.equal(f.api.inspectOperation(op, f.captured).reason, 'palette_changed');
  const g = fixture();
  const old = g.captured;
  utils.assignSubtitleGroup(g.state.project, g.state.project.tracks[0].segments, [0], 'color', { name: 'blue', value: '#61a7fa' });
  assert.equal(g.api.inspectOperation(op, old).reason, 'color_changed');
});

test('same-cue independent edits coexist and existing individual groups can be replaced', () => {
  const f = fixture();
  const red = { target: f.target, action: 'set_color', color: '#f07f6f' };
  const blue = { target: f.target, action: 'set_color', color: '#61a7fa' };
  assert.equal(f.api.applyOperation(red, f.captured), true);
  const id = f.cue.color_group_id;
  assert.equal(f.api.applyOperation({ target: f.target, action: 'replace_text', text: '你棒' }, f.captured), true);
  assert.equal(f.api.applyOperation(blue, f.captured), true);
  assert.equal(f.cue.color_group_id, id);
  assert.equal(utils.getSubtitleGroupValue(f.state.project, f.cue, 'color').name, 'blue');
  assert.equal(f.cue.text, '你棒');
});

test('marker depends only on cue start, review does not depend on word timing', () => {
  const f = fixture();
  f.cue.text = '新文字'; f.cue.end = 800;
  f.state.editing.editingState = { idx: 0 };
  assert.equal(f.api.inspectOperation({ target: f.target, action: 'add_marker', name: '标记' }, f.captured).status, 'ok');
  const g = fixture();
  g.cue.items[0].start = 110;
  assert.equal(g.api.inspectOperation({ target: g.target, action: 'add_review', reason: '复核' }, g.captured).status, 'ok');
});

test('library root changes invalidate IDs and speaker mode does not silently assign speakers', () => {
  const f = fixture();
  const asset = f.api.listAssets()[0];
  f.env.boot.STICKER_ROOT = 'other-private-root';
  assert.equal(f.api.resolveAssetPreview(asset.id), '');
  f.state.project.annotation_mode = 'speaker';
  assert.equal(f.api.inspectOperation({ target: f.target, action: 'set_color', color: '#f07f6f' }, f.captured).reason, 'speaker_mode');
});

test('one synchronous cue reader rejects duplicate IDs and detects later edits', () => {
  const f = fixture();
  const read = f.api.createCueReader();
  const captured = read(f.target);
  assert.deepEqual(captured, f.api.captureCue(f.target));
  assert.deepEqual(f.api.describeCue(captured), f.api.describeCue(f.captured));
  f.cue.text = '另一个';
  assert.equal(f.api.inspectOperation({ target: f.target, action: 'replace_text', text: '再见' }, captured).reason, 'text_changed');
  f.state.projectEpoch++;
  assert.equal(read(f.target), null);
  const dup = fixture();
  dup.state.project.tracks[0].segments.push(structuredClone(dup.cue));
  assert.equal(dup.api.createCueReader()(dup.target), null);
  assert.equal(dup.api.captureCue(dup.target), null);
  dup.state.project.tracks.push({ id: 'other', role: 'secondary', segments: [] });
  assert.equal(dup.api.createCueReader()({ track_id: 'other', segment_id: 'same' }), null);
});

test('large reader samples project-wide gap, palette and groups once', () => {
  const f = fixture(), project = f.state.project;
  project.tracks[0].segments = Array.from({ length: 600 }, (_, i) => ({
    id: `cue-${i}`, start: i * 10, end: i * 10 + 10, text: '字', items: [], color_group_id: 'color-1',
  }));
  const many = Array.from({ length: 500 }, (_, i) => ({ start: i * 10, end: i * 10 + 5 }));
  let gapReads = 0, paletteReads = 0, groupReads = 0;
  Object.defineProperty(project, 'gap_remove', { get() { gapReads++; return { gaps: many }; } });
  Object.defineProperty(f.env.colors, 'COLOR_BY_NAME', { get() { paletteReads++; return { red: { name: 'red', value: '#f07f6f' } }; } });
  Object.defineProperty(project.subtitle_groups, 'color', { get() { groupReads++; return [{ id: 'color-1', value: { name: 'red', value: '#f07f6f' } }]; } });
  const read = f.api.createCueReader();
  for (let i = 0; i < 600; i++) assert.equal(f.api.describeCue(read({ track_id: 'main', segment_id: `cue-${i}` })).id, `cue-${i}`);
  assert.deepEqual([gapReads, paletteReads, groupReads], [1, 1, 1]);
});

test('review reasons enforce 300 UTF-16 units and preserve non-BMP boundaries', () => {
  for (const [reason, valid] of [['x'.repeat(300), true], ['x'.repeat(301), false],
    ['x'.repeat(298) + '😀', true], ['x'.repeat(299) + '😀', false]]) {
    const f = fixture(), op = { target: f.target, action: 'add_review', reason };
    assert.equal(f.api.applyOperation(op, f.captured), valid);
    if (valid) assert.equal(f.state.project.markers[0].review.reason, reason);
    else assert.equal(f.api.inspectOperation(op, f.captured).reason, 'invalid_value');
  }
});

test('overlong asset names are not silently shortened', () => {
  const f = fixture();
  f.env.boot.STICKERS.push({ name: 'x'.repeat(119) + '😀', rel: 'long.png' });
  assert.equal(f.api.listAssets().length, 1);
});

test('long cue titles use a complete fallback instead of truncating a surrogate', () => {
  const f = fixture(); f.cue.text = 'x'.repeat(119) + '😀';
  const captured = f.api.captureCue(f.target);
  assert.equal(f.api.applyOperation({ target: f.target, action: 'add_review', reason: '检查' }, captured), true);
  assert.equal(f.state.project.markers[0].name, 'AI 复核');
});

test('asset verification detects another window and stale responses cannot invalidate a new library', async () => {
  const f = fixture(), [asset] = f.api.listAssets();
  assert.match(f.api.resolveAssetPreview(asset.id), /stickerRevision=rev1/);
  let payload;
  f.env.host.server.fetch = async (_url, options) => { payload = JSON.parse(options.body); return { ok: false, json: async () => ({ ok: false }) }; };
  assert.equal(await f.api.verifyAssetSelection([asset.id]), false);
  assert.deepEqual(payload, { requestToken: 'token', checkRevision: 'rev1' });
  assert.equal(f.api.inspectOperation({ target: f.target, action: 'bind_sticker', assetId: asset.id }, f.captured).reason, 'asset_unavailable');
  f.env.overlay.stickerAssetRevision++;
  const [next] = f.api.listAssets();
  let complete;
  f.env.host.server.fetch = () => new Promise(resolve => { complete = resolve; });
  const waiting = f.api.verifyAssetSelection([next.id]);
  f.env.boot.SERVER_CONFIG.stickerRevision = 'rev2';
  const [newAsset] = f.api.listAssets();
  complete({ ok: false, json: async () => ({ ok: false }) });
  assert.equal(await waiting, false);
  assert.ok(f.api.resolveAssetPreview(newAsset.id).includes('stickerRevision=rev2'));
});

test('asset preparation bounds root and verification waits and recovers without exposing unchecked assets', async () => {
  const f = fixture(); let releaseRoot, calls = 0;
  f.env.root = { whenReady: () => new Promise(resolve => { releaseRoot = resolve; }) };
  f.env.host.server.fetch = async () => { calls++; return { ok: true, json: async () => ({ ok: true, stickerRevision: 'rev1' }) }; };
  const started = Date.now();
  assert.deepEqual(await f.api.prepareAssets(), []);
  assert.ok(Date.now() - started < 3000);
  assert.deepEqual(f.api.listAssets(), []);
  releaseRoot(); await Promise.resolve();
  assert.equal(calls, 0);
  f.env.root = { whenReady: async () => {} };
  assert.equal((await f.api.prepareAssets()).length, 1);
  let releaseFetch;
  f.env.host.server.fetch = () => new Promise(resolve => { releaseFetch = resolve; });
  assert.deepEqual(await f.api.prepareAssets(), []);
  assert.deepEqual(f.api.listAssets(), []);
  releaseFetch({ ok: true, json: async () => ({ ok: true, stickerRevision: 'rev1' }) });
  await Promise.resolve();
  assert.deepEqual(f.api.listAssets(), []);
  f.env.host.server.fetch = async () => ({ ok: true, json: async () => ({ ok: true, stickerRevision: 'rev1' }) });
  assert.equal((await f.api.prepareAssets()).length, 1);
});

test('empty asset library skips verification request', async () => {
  const f = fixture(); f.env.boot.STICKERS.length = 0;
  let calls = 0;
  f.env.host.server.fetch = async () => { calls++; throw new Error('unexpected'); };
  assert.deepEqual(await f.api.prepareAssets(), []);
  assert.deepEqual(f.api.listAssets(), []);
  assert.equal(calls, 0);
});

test('failed preparation hides stale assets and reloading permits recovery', async () => {
  const f = fixture();
  f.env.host.server.fetch = async () => ({ ok: false, json: async () => ({ ok: false }) });
  assert.deepEqual(await f.api.prepareAssets(), []);
  assert.deepEqual(f.api.listAssets(), []);
  f.env.overlay.stickerAssetRevision++;
  f.env.host.server.fetch = async () => ({ ok: true, json: async () => ({ ok: true, stickerRevision: 'rev1' }) });
  assert.equal((await f.api.prepareAssets()).length, 1);
});

test('superseded precheck cannot invalidate a later successful preparation', async () => {
  const f = fixture(); let release;
  f.env.host.server.fetch = () => new Promise(resolve => { release = resolve; });
  const previous = f.api.prepareAssets();
  await Promise.resolve();
  f.env.host.server.fetch = async () => ({ ok: true, json: async () => ({ ok: true, stickerRevision: 'rev1' }) });
  const current = f.api.prepareAssets();
  assert.deepEqual(await previous, []);
  assert.equal((await current).length, 1);
  release?.({ ok: false, json: async () => ({ ok: false }) });
  await Promise.resolve();
  assert.equal(f.api.listAssets().length, 1);
});

test('real sticker root queue settles after failed read and accepts a later directory', async () => {
  const script = readFileSync(new URL('../web/editor/io/editor-sticker-root.js', import.meta.url), 'utf8')
    .replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const nodes = new Map();
  const boot = { DATA: {}, STICKER_ROOT: 'old', STICKER_URL_PREFIX: '/stickers',
    STICKERS: [{ name: 'old', rel: 'old.png' }], SERVER_CONFIG: { stickerRootUrl: '/root', stickerRevision: 'rev1' } };
  let stored = 'old', releaseSlow, signalStarted;
  const slowStarted = new Promise(resolve => { signalStarted = resolve; });
  const context = vm.createContext({ Promise, MAWE_I18N: fixtureMessages('zh'), document: { getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, {}); return nodes.get(id);
  } }, MaweBoot: boot, MaweHost: { storage: { getItem: () => stored, setItem: (_key, val) => { stored = val; } },
    server: { fetch: async (_url, options) => {
      const path = JSON.parse(options.body).path;
      if (path === 'uncertain') throw new Error('network interrupted');
      if (path === 'slow') return await new Promise(resolve => { releaseSlow = resolve; signalStarted(); });
      return path === 'bad' ? { ok: false, status: 400, json: async () => ({ error: 'invalid' }) }
        : { ok: true, json: async () => ({ ok: true, root: path, count: 1, stickerRevision: 'rev1', stickers: [{ name: 'new', rel: 'new.png' }] }) };
    } } }, MaweStickerOverlay: { stickerAssetRevision: 0 }, MaweAssFrame: {},
  MaweExportTimeline: { updateStickerExportButtons() {} }, MaweServerSave: { scheduleAutoSave() {} }, renderAll() {} });
  vm.runInContext(`${script}\ninitStickerRootModule(); globalThis.root = MaweStickerRoot;`, context);
  const f = fixture(); f.env.boot = boot; f.env.root = context.root; f.env.overlay = context.MaweStickerOverlay;
  const old = f.api.listAssets()[0];
  await context.root.applyRoot('default', 'bad');
  assert.equal((await f.api.prepareAssets())[0].id, old.id);
  const slow = context.root.applyRoot('default', 'slow');
  await Promise.resolve();
  assert.deepEqual(f.api.listAssets(), []);
  assert.equal(f.api.inspectOperation({ target: f.target, action: 'bind_sticker', assetId: old.id }, f.captured).reason, 'asset_unavailable');
  await slowStarted;
  releaseSlow({ ok: false, status: 400, json: async () => ({ error: 'invalid' }) });
  await slow;
  assert.equal((await f.api.prepareAssets())[0].name, 'old');
  await context.root.applyRoot('default', 'uncertain');
  assert.deepEqual(await f.api.prepareAssets(), []);
  assert.equal(f.api.resolveAssetPreview(old.id), '');
  await context.root.applyRoot('default', 'new');
  assert.equal((await f.api.prepareAssets())[0].name, 'new');
  assert.equal(f.api.resolveAssetPreview(old.id), '');
  assert.equal(f.api.inspectOperation({ target: f.target, action: 'bind_sticker', assetId: old.id }, f.captured).reason, 'asset_unavailable');
});
