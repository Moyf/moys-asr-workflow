import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL(`../web/launcher/${name}`, import.meta.url), 'utf8');

test('recent list refresh waits for project readiness, repeats after restart and retries a failed read', async () => {
  let reads = 0;
  let ok = true;
  const context = vm.createContext({
    serverStatusMonitorState: 'connected', serverStatusMonitorFailureCount: 0,
    SERVER_STATUS_MONITOR_FAILURE_THRESHOLD: 2,
    loadRecentProjects: async () => { reads++; return {ok}; },
  });
  vm.runInContext(source('server/launcher-server-monitor.js'), context);
  const healthy = status => vm.runInContext(`handleServerStatusMonitorHealthy({url: 'http://127.0.0.1:8250/', pid: 123, startupStatus: '${status}'})`, context);
  healthy('loading');
  healthy('loading');
  assert.equal(reads, 0);
  healthy('ready');
  await Promise.resolve();
  healthy('ready');
  assert.equal(reads, 1, 'healthy heartbeats must not rebuild the list repeatedly');
  healthy('loading');
  ok = false;
  healthy('ready');
  await Promise.resolve();
  ok = true;
  healthy('ready');
  await Promise.resolve();
  assert.equal(reads, 3);
});

test('older recent-list responses cannot overwrite a newer refresh; bridge failures are contained', async () => {
  const pending = [];
  const rendered = [];
  const workbench = [];
  const element = () => ({
    value: '', addEventListener() {}, querySelector() { return this; },
    classList: {add() {}, toggle() {}}, setAttribute() {}, append() {}, replaceChildren() {},
  });
  const document = {
    createElementNS: element,
    createElement: tag => tag === 'strong' ? {set textContent(name) { rendered.push(name); }} : element(),
    getElementById: element,
  };
  const context = vm.createContext({
    renderWorkbenchRecent: projects => workbench.push(projects[0]?.name ?? null),
    document, window: element(), state: {}, launcherRuntime: {}, t: key => key,
    bridge: () => new Promise((resolve, reject) => pending.push({resolve, reject})),
  });
  vm.runInContext(source('boot/launcher-projects-ui.js'), context);
  vm.runInContext(source('server/launcher-media-server.js'), context);
  vm.runInContext('initializeLauncherProjects()', context);
  const first = vm.runInContext('loadRecentProjects()', context);
  const second = vm.runInContext('loadRecentProjects()', context);
  pending[1].resolve({ok: true, entries: [{name: 'new', path: 'new.mosp', exists: true}]});
  assert.equal((await second).ok, true);
  pending[0].resolve({ok: true, entries: [{name: 'old', path: 'old.mosp', exists: true}]});
  assert.equal((await first).ok, true);
  assert.deepEqual(rendered, ['new']);
  assert.deepEqual(workbench, ['new']);
  const failed = vm.runInContext('loadRecentProjects()', context);
  pending[2].reject(new Error('bridge unavailable'));
  assert.equal((await failed).ok, false);
  assert.deepEqual(workbench, ['new', null]);
  const disabled = vm.runInContext('loadRecentProjects()', context);
  pending[3].resolve({ok: true, enabled: false, entries: [{name: 'private', path: 'private.mosp', exists: true}]});
  assert.equal((await disabled).ok, true);
  assert.deepEqual(workbench, ['new', null, null]);
});
