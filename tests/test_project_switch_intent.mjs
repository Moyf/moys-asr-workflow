import { fixtureMessages } from './helpers/fixture-messages.mjs';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import test from 'node:test';
import { runtimeProject, projectModel } from './helpers/runtime-project.mjs';
import { invokedInitModuleSource } from './helpers/init-module-source.mjs';

const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
const response = result => ({ ok: true, json: async () => ({ ok: true, ...result }) });

function fixture(transport) {
  const calls = [], hints = [];
  let detached = 0, reloads = 0;
  const context = vm.createContext({
    MAWE_I18N: fixtureMessages('zh'),
    document: { getElementById: () => null },
    MaweBoot: { DATA: runtimeProject(), SERVER_CONFIG: {
      canSave: true, attachUrl: '/api/project/attach', projectSwitchPageId: 'page-a',
      requestToken: 'page-token', bindingGeneration: 1, sourceMediaId: 'original',
    } },
    MaweProjectLoad: { projectBindingEpoch: 0, detachServerProjectSaving() { detached++; } },
    MaweHint: { flashHint: message => hints.push(message) },
    MaweHost: { server: { fetch(url, options) {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      return transport(url, body);
    } } },
    window: { AsrEditorUtils: projectModel, location: { reload() { reloads++; } } },
  });
  context.window.MaweBoot = context.MaweBoot;
  vm.runInContext(invokedInitModuleSource('editor/state/editor-state.js', 'initMaweState'), context);
  context.MaweState = context.window.MaweState;
  vm.runInContext(invokedInitModuleSource('editor/io/editor-server-save.js', 'initMaweServerSave'), context);
  return { context, calls, hints, state: context.MaweState, api: context.window.MaweServerSave,
    detached: () => detached, reloads: () => reloads };
}

test('a desktop project drop sends only its matching ticket to the local server', async () => {
  const f = fixture(async url => response(url.endsWith('/attach') ? { bindingGeneration: 2, sourceMediaId: 'opened' } : {}));
  const files = [{ name: '无媒体.mosp' }];
  const host = new EventTarget();
  const posts = [];
  Object.assign(f.context, { setTimeout, clearTimeout });
  f.context.window.chrome = { webview: host };
  host.postMessageWithAdditionalObjects = (event, objects) => {
    posts.push([event, objects]);
    for (const name of ['another.mosp', files[0].name]) {
      host.dispatchEvent(new MessageEvent('message', { data: { type: 'mawe-project-drop', name, ticket: name + '-ticket' } }));
    }
  };
  f.state.beginProjectLoad();
  assert.equal(await f.api.attachProjectToServer(files[0].name, {}, { droppedFiles: files }), true);
  assert.deepEqual(posts, [['FilesDropped', files]]);
  const body = f.calls.at(-1).body;
  assert.equal(body.dropTicket, '无媒体.mosp-ticket');
  assert.equal('droppedFiles' in body, false);
  assert.equal('project' in body, false);
  assert.equal(body.fileName, files[0].name);
  assert.equal(f.detached(), 1);
  assert.equal(f.reloads(), 1);
});

test('a superseded desktop drop cannot attach after a later project load', async () => {
  const sent = deferred();
  const f = fixture(async () => response({}));
  const host = new EventTarget();
  host.postMessageWithAdditionalObjects = () => sent.resolve();
  Object.assign(f.context, { setTimeout, clearTimeout });
  f.context.window.chrome = { webview: host };
  f.state.beginProjectLoad();
  const old = f.api.attachProjectToServer('a.mosp', {}, { droppedFiles: [{ name: 'a.mosp' }] });
  await sent.promise;
  f.state.beginProjectLoad();
  host.dispatchEvent(new MessageEvent('message', { data: { type: 'mawe-project-drop', name: 'a.mosp', ticket: 'late' } }));
  assert.equal(await old, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.some(call => call.url.endsWith('/attach')), false);
  assert.equal(f.reloads(), 0);
});

test('only an explicit rejection for the original binding restores local protocol scope', async () => {
  for (const [kind, proof, allowed] of [
    ['validated', { notApplied: true, bindingGeneration: 1, sourceMediaId: 'original' }, true],
    ['foreign binding', { notApplied: true, bindingGeneration: 2, sourceMediaId: 'other' }, false],
    ['plain error', {}, false],
    ['network loss', null, false],
  ]) {
    const f = fixture(async url => {
      if (url === '/api/project/switch-intent') return response({});
      if (proof === null) throw new Error('network lost');
      return { ok: false, status: 400, json: async () => ({ ok: false, ...proof }) };
    });
    f.state.beginProjectLoad();
    assert.equal(await f.api.attachProjectToServer('local.mosp', {}), false, kind);
    const scope = await f.api.localProtocolScope();
    assert.equal(Boolean(scope), allowed, kind);
    if (scope) assert.equal(scope.sourceMediaId, 'original', kind);
  }
});

test('a failed protocol open uses the reconciled generation until the next switch', async () => {
  const f = fixture(async (url, body) => {
    if (url.endsWith('/switch-intent')) return response({});
    if (body.action === 'open') return { ok: false, json: async () => ({ error: 'moved' }) };
    assert.equal(body.action, 'result');
    return response({ applied: false, bindingGeneration: 1, sourceMediaId: 'original', switchGeneration: 2 });
  });
  await assert.rejects(f.api.openProtocolProject('missing'), /moved/);
  assert.equal((await f.api.localProtocolScope()).switchGeneration, 2);
  f.state.beginProjectLoad();
  assert.equal((await f.api.localProtocolScope()).switchGeneration, 3);
});

test('local-only loads notify immediately while an older attach is still blocked', async () => {
  const entered = deferred(), release = deferred();
  const f = fixture(async url => {
    if (url === '/api/project/switch-intent') return response({});
    entered.resolve();
    await release.promise;
    return response({ bindingGeneration: 2, sourceMediaId: 'old-attach' });
  });
  f.state.beginProjectLoad();
  const old = f.api.attachProjectToServer('a.mosp', {});
  await entered.promise;
  f.state.beginProjectLoad(); // portable B does not call attach
  assert.deepEqual(f.calls.map(c => c.url), [
    '/api/project/switch-intent', '/api/project/attach', '/api/project/switch-intent',
  ]);
  assert.equal(f.calls[2].body.switchGeneration, 2);
  assert.equal(f.calls[1].body.switchGeneration, 1);
  assert.equal(await old, false);
  release.resolve();
  await Promise.resolve();
  assert.equal(f.reloads(), 0);
});

test('attach waits for its intent acknowledgement and carries the matching page and generation', async () => {
  const acknowledged = deferred(), attached = deferred();
  const f = fixture(async url => {
    if (url === '/api/project/switch-intent') { await acknowledged.promise; return response({}); }
    attached.resolve();
    return response({ bindingGeneration: 2, sourceMediaId: 'attached' });
  });
  f.state.beginProjectLoad();
  const opening = f.api.attachProjectToServer('a.mosp', {});
  await Promise.resolve();
  assert.equal(f.calls.length, 1);
  acknowledged.resolve();
  await attached.promise;
  assert.equal(await opening, true);
  assert.equal(f.calls[1].body.switchPageId, 'page-a');
  assert.equal(f.calls[1].body.switchGeneration, 1);
  assert.equal(f.calls[1].body.bindingGeneration, 1);
});

test('failed invalidation detaches server saving and never sends or retries an attach', async () => {
  const f = fixture(async () => { throw new TypeError('offline'); });
  f.state.beginProjectLoad();
  assert.equal(await f.api.attachProjectToServer('a.mosp', {}), false);
  assert.equal(f.calls.length, 1);
  assert.equal(f.detached(), 1);
  assert.equal(f.hints.length, 1);
  assert.equal(f.reloads(), 0);
});

test('a later explicit open recovers when an accepted intent response was lost', async () => {
  let serverGeneration = -1;
  const f = fixture(async (url, body) => {
    if (url === '/api/project/switch-intent') {
      serverGeneration = body.switchGeneration;
      if (serverGeneration === 1) throw new TypeError('accepted response lost');
      return response({});
    }
    assert.equal(body.switchGeneration, serverGeneration);
    return response({ bindingGeneration: 2, sourceMediaId: 'recovered' });
  });
  f.state.beginProjectLoad();
  assert.equal(await f.api.attachProjectToServer('a.mosp', {}), false);
  assert.equal(serverGeneration, 1);
  assert.equal(f.calls.length, 1);
  assert.equal(f.detached(), 1);
  assert.equal(f.reloads(), 0);
  f.state.beginProjectLoad(); // Only another explicit open starts recovery.
  assert.equal(await f.api.attachProjectToServer('b.mosp', {}), true);
  assert.equal(serverGeneration, 2);
  assert.deepEqual(f.calls.map(c => c.url), [
    '/api/project/switch-intent', '/api/project/switch-intent', '/api/project/attach',
  ]);
  assert.equal(f.reloads(), 1);
});

test('late failed notification cannot detach or warn in a newer local project', async () => {
  const old = deferred();
  const f = fixture(async (_url, body) => {
    if (body.switchGeneration === 1) { await old.promise; throw new TypeError('old failure'); }
    return response({});
  });
  f.state.beginProjectLoad();
  f.state.beginProjectLoad();
  old.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.detached(), 0);
  assert.deepEqual(f.hints, []);
});
