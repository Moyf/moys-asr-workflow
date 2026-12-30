import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import en from '../web/shared/locales/editor/en.json' with { type: 'json' };

const source = readFileSync(new URL('../web/editor/boot/editor-startup.js', import.meta.url), 'utf8');
const decision = source.slice(source.indexOf('let windowCloseOperation = null;'), source.indexOf('\nexport function initMaweStartup()'))
  .replace('const WINDOW_CLOSE_INTERNAL_TIMEOUT_MS = 15000;', 'const WINDOW_CLOSE_INTERNAL_TIMEOUT_MS = 40;');

function setup({ dirty = true, save = async () => true } = {}) {
  let dialog;
  const state = { dirty, saves: 0, flushes: 0, hints: [] };
  const server = {
    windowClosePending: false, projectSaveInFlight: false, projectCheckpointInFlight: false,
    hasUnsavedProjectChanges: () => state.dirty,
    scheduleAutoSaveFlush: () => { state.flushes++; },
  };
  function element(tag) {
    const node = { tag, style: {}, children: [], append(...children) { this.children.push(...children); },
      setAttribute() {}, remove() {}, addEventListener(name, fn) { this[name] = fn; },
      showModal() { this.open = true; }, close(value = '') { this.open = false; this.returnValue = value; this.closeEvent(); },
    };
    if (tag === 'dialog') {
      node.addEventListener = (_name, fn) => { node.closeEvent = fn; };
      dialog = node;
    }
    return node;
  }
  const context = { MaweServerSave: server, MaweState: {}, MaweCoreState: {}, MaweAssCuePosition: {},
    MaweHint: { flashHint(message) { state.hints.push(message); } }, timedTextEditHasUnappliedChanges: () => false,
    MaweAssStorageWiring: { flushBeforeWindowClose: async () => true }, MAWE_I18N: { language: 'en', t: id => en[id] },
    MaweProjectSave: { saveCurrentProject: async () => { state.saves++; return save(state); } },
    flushEditorPreferences: async () => {}, MaweAiSettings: { flushPreferences: async () => {} },
    document: { addEventListener() {}, body: { inert: false, append() {} }, createElement: element }, console, setTimeout, clearTimeout };
  const { request, cancel, ping } = vm.runInNewContext(`${decision}\n({ request: requestWindowClose, cancel: cancelWindowClose, ping: id => windowCloseOperation?.id === id && !windowCloseOperation.cancelled })`, context);
  return { state, server, context, request, cancel, ping, choose: value => dialog.close(value), getDialog: () => dialog };
}

test('clean closes directly; pending operation vetoes', async () => {
  const h = setup({ dirty: false });
  assert.equal(await h.request(), true);
  assert.equal(h.context.document.body.inert, true);
  assert.equal(h.getDialog(), undefined);
  const busy = setup();
  busy.server.projectSaveInFlight = true;
  assert.equal(await busy.request(), false);
});

test('cancel, discard and duplicate close', async () => {
  const h = setup();
  const first = h.request();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await h.request(), false);
  h.choose('cancel');
  assert.equal(await first, false);
  assert.equal(h.server.windowClosePending, false);
  const second = h.request();
  await new Promise(resolve => setImmediate(resolve));
  h.choose('discard');
  assert.equal(await second, true);
  assert.equal(h.state.saves, 0);
});

test('failed save can retry, successful save must leave no newer edits', async () => {
  let result = false;
  const h = setup({ save: async state => { if (result) state.dirty = false; return result; } });
  for (const expected of [false, true]) {
    result = expected;
    const pending = h.request();
    await new Promise(resolve => setImmediate(resolve));
    h.choose('save');
    assert.equal(await pending, expected);
  }
  assert.equal(h.state.saves, 2);
  const edited = setup({ save: async () => true });
  const pending = edited.request();
  await new Promise(resolve => setImmediate(resolve));
  edited.choose('save');
  assert.equal(await pending, false);
  assert.equal(edited.context.document.body.inert, false);
});

test('unconfirmed save and bridge errors retain the editor', async () => {
  for (const save of [async () => undefined, async () => { throw new Error('offline'); }]) {
    const h = setup({ save });
    const pending = h.request();
    await new Promise(resolve => setImmediate(resolve));
    h.choose('save');
    assert.equal(await pending, false);
    assert.equal(h.server.windowClosePending, false);
  }
});

test('unapplied text draft vetoes a clean project close', async () => {
  const h = setup({ dirty: false });
  h.context.timedTextEditHasUnappliedChanges = () => true;
  assert.equal(await h.request(), false);
  assert.equal(h.server.windowClosePending, false);
  assert.equal(h.context.document.body.inert, false);
});

test('cancelled tokens cannot close later or interfere with a new request', async () => {
  const h = setup();
  const first = h.request('old');
  await new Promise(resolve => setImmediate(resolve));
  h.cancel('old');
  assert.equal(await first, false);
  assert.equal(await h.request('old'), false);
  const second = h.request('new');
  await new Promise(resolve => setImmediate(resolve));
  h.cancel('old');
  h.choose('discard');
  assert.equal(await second, true);
  h.cancel('new');
  assert.equal(h.context.document.body.inert, false);
});

test('timeout during save never accepts the late completion or starts another save', async () => {
  let finish;
  const h = setup();
  h.context.MaweProjectSave.saveCurrentProject = () => {
    h.state.saves++;
    h.server.projectSaveInFlight = true;
    return new Promise(resolve => { finish = () => { h.server.projectSaveInFlight = false; h.state.dirty = false; resolve(true); }; });
  };
  const first = h.request('old');
  await new Promise(resolve => setImmediate(resolve));
  h.choose('save');
  await new Promise(resolve => setImmediate(resolve));
  h.cancel('old');
  assert.equal(await h.request('new'), false);
  assert.equal(h.state.saves, 1);
  finish();
  assert.equal(await first, false);
  assert.equal(h.server.windowClosePending, false);
});

test('live heartbeat cannot hide a hung internal flush; timeout warns and permits retry', async () => {
  const h = setup({ dirty: false });
  let calls = 0;
  h.context.MaweAssStorageWiring.flushBeforeWindowClose = () => ++calls === 1 ? new Promise(() => {}) : Promise.resolve(true);
  const first = h.request('hung');
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(h.ping('hung'), true);
  assert.equal(await first, false);
  assert.equal(h.server.windowClosePending, false);
  assert.match(h.state.hints.at(-1), /timed out/);
  assert.equal(await h.request('retry'), true);
  h.cancel('retry');
});

test('a user can keep the close dialog open longer than the internal deadline', async () => {
  const h = setup();
  const pending = h.request('waiting');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(h.ping('waiting'), true);
  assert.equal(h.server.windowClosePending, true);
  h.choose('discard');
  assert.equal(await pending, true);
});

test('waiting for a save destination does not consume the internal deadline', async () => {
  const h = setup();
  let choose;
  h.context.MaweProjectSave.saveCurrentProject = async ({ waitForUser }) => {
    const selected = await waitForUser(() => new Promise(resolve => { choose = resolve; }));
    if (!selected) return false;
    h.state.dirty = false;
    return true;
  };
  const pending = h.request('picker');
  await new Promise(resolve => setImmediate(resolve));
  h.choose('save');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(h.ping('picker'), true);
  choose(true);
  assert.equal(await pending, true);
});

test('hung project write times out without starting a concurrent write', async () => {
  const h = setup();
  h.context.MaweProjectSave.saveCurrentProject = () => {
    h.state.saves++;
    h.server.projectSaveInFlight = true;
    return new Promise(() => {});
  };
  const pending = h.request('write');
  await new Promise(resolve => setImmediate(resolve));
  h.choose('save');
  assert.equal(await pending, false);
  assert.equal(h.server.windowClosePending, false);
  assert.equal(await h.request('retry'), false);
  assert.equal(h.state.saves, 1);
  assert.match(h.state.hints[0], /timed out/);
});

test('a rejected internal flush reports failure and permits retry', async () => {
  const h = setup({ dirty: false });
  h.context.MaweAssStorageWiring.flushBeforeWindowClose = async () => { throw new Error('storage'); };
  assert.equal(await h.request('failed'), false);
  assert.equal(h.server.windowClosePending, false);
  assert.match(h.state.hints.at(-1), /Could not finish closing/);
  h.context.MaweAssStorageWiring.flushBeforeWindowClose = async () => true;
  assert.equal(await h.request('retry'), true);
  h.cancel('retry');
});

test('cancel releases a hung internal flush without letting its late result interfere', async () => {
  const h = setup({ dirty: false });
  let release;
  let calls = 0;
  h.context.MaweAssStorageWiring.flushBeforeWindowClose = () => ++calls === 1
    ? new Promise(resolve => { release = resolve; }) : Promise.resolve(true);
  const old = h.request('old');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.ping('old'), true);
  h.cancel('old');
  assert.equal(h.server.windowClosePending, false);
  assert.equal(h.state.flushes, 1);
  assert.equal(await old, false);
  assert.equal(await h.request('new'), true);
  release(true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.server.windowClosePending, true);
  assert.equal(h.ping('new'), true);
  assert.equal(h.state.flushes, 1);
  h.cancel('new');
  assert.equal(h.context.document.body.inert, false);
});

test('cancel before the internal task starts does not launch stale work', async () => {
  const h = setup({ dirty: false });
  let calls = 0;
  h.context.MaweAssStorageWiring.flushBeforeWindowClose = async () => { calls++; return true; };
  const pending = h.request('cancel-immediately');
  h.cancel('cancel-immediately');
  assert.equal(await pending, false);
  assert.equal(calls, 0);
  assert.equal(h.server.windowClosePending, false);
});

test('late completion and finally from the old request cannot release a new dialog', async () => {
  const h = setup();
  let finishOld;
  let calls = 0;
  h.context.MaweAssStorageWiring.flushBeforeWindowClose = () => ++calls === 1
    ? new Promise(resolve => { finishOld = resolve; }) : Promise.resolve(true);
  const old = h.request('old-dialog');
  await new Promise(resolve => setImmediate(resolve));
  h.cancel('old-dialog');
  const next = h.request('new-dialog');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.ping('new-dialog'), true);
  finishOld(true);
  assert.equal(await old, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.ping('new-dialog'), true);
  assert.equal(h.server.windowClosePending, true);
  h.choose('discard');
  assert.equal(await next, true);
});
