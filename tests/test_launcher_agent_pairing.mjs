import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../web/launcher/boot/launcher-settings-startup.js', import.meta.url), 'utf8');
const url = 'http://127.0.0.1:8250/?lang=en';

function projectForm(media = {hasMedia: true, mediaExists: true}) {
  const controls = new Map();
  const calls = [];
  const element = () => ({
    value: '', children: [], closedBy: 'any',
    classList: {add() {}, remove() {}, toggle() {}},
    addEventListener(name, handler) { this[name] = handler; },
    append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; },
    querySelector: element, prepend() {}, setAttribute() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
    focus() { document.activeElement = this; },
  });
  const $ = id => {
    if (!controls.has(id)) controls.set(id, element());
    return controls.get(id);
  };
  const document = {getElementById: $, createElement: element, createElementNS: element};
  const state = {lang: 'en', serverStarting: false, serverStopping: false};
  const context = vm.createContext({
    $, document, state, window: element(), launcherRuntime: {}, SERVER_STARTING_TEXT: {en: 'Starting'},
    serverRestartProjectPath: null, serverStatusRequest: 0,
    languagePayload: () => ({guiLang: 'en', uiLocale: 'en'}),
    showPage() {}, t: key => key, errText: code => code,
    showErrorNotice: message => calls.push([message]),
    async bridge(method, payload) {
      if (method === 'get_recent_projects') {
        return {ok: true, entries: [{name: 'Recent', path: 'recent.mosp', exists: true}]};
      }
      calls.push([method, payload]);
      if (method === 'check_server_media') return media;
      return {ok: false, agentPairingError: 'cancelled'};
    },
  });
  for (const file of ['forms/launcher-form-sync.js', 'forms/launcher-media-form.js',
    'server/launcher-media-server.js', 'boot/launcher-projects-ui.js']) {
    vm.runInContext(readFileSync(new URL(`../web/launcher/${file}`, import.meta.url), 'utf8'), context);
  }
  vm.runInContext(source, context);
  Object.assign(context, {
    clearErrors() {}, setError() {}, syncFlvHints() {}, applyErrorResult() {},
    fail: (field, message) => calls.push([field, message]),
    renderServerButton: () => vm.runInContext('launcherProjects.renderServer()', context),
  });
  context.initializeLauncherProjects();
  context.renderServerButton();
  return {$, state, calls, document, context, settle: () => new Promise(resolve => setImmediate(resolve))};
}

test('selected project pairing is secondary, requires a path and prevents blur or duplicate startup', async () => {
  const html = readFileSync(new URL('../web/launcher/index.html', import.meta.url), 'utf8');
  const dialog = html.match(/<dialog id="serviceDialog"[^]*?<\/dialog>/)[0];
  assert.match(dialog, /id="projectOpenSelectedAgent" class="ghost" type="button" data-i18n="agent_open_editor"/);
  const {$, state, calls, settle} = projectForm();
  const pair = $('projectOpenSelectedAgent');
  $('projectChoose').click();
  assert.equal(pair.disabled, true);
  assert.equal($('projectOpenAgentEditor').disabled, false);
  $('jsonPath').value = ' picked.mosp ';
  $('jsonPath').input();
  assert.equal(pair.disabled, false);
  let prevented = false;
  $('projectOpenSelected').mousedown({button: 0, preventDefault() { prevented = true; }});
  assert.equal(prevented, true);
  $('serviceSettings').click();
  assert.equal($('serviceDialog').open, true);
  pair.click();
  assert.equal($('serviceDialog').open, false);
  assert.equal(pair.disabled, true);
  assert.equal($('projectOpenSelected').disabled, true);
  $('projectOpenAgentEditor').click();
  await settle();
  assert.deepEqual(calls.map(([method]) => method), ['check_server_media', 'start_server_with_agent']);
  assert.equal(calls[1][1].jsonPath, 'picked.mosp');
  assert.equal(pair.disabled, false);
  state.serverStopping = true;
  $('jsonPath').input();
  assert.equal(pair.disabled, true);
});

test('recent project fill allows pairing, while both ordinary open actions stay unpaired', async () => {
  const {$, context, calls, settle} = projectForm();
  await context.loadRecentProjects();
  const [, ordinary, more] = $('recentProjectList').children[0].children.at(-1).children;
  more.click();
  $('projectMenuActions').children[0].click();
  assert.equal($('projectPathField').hidden, false);
  assert.equal($('projectOpenSelectedAgent').disabled, false);
  $('projectOpenSelectedAgent').click();
  await settle();
  $('projectChoose').click();
  $('projectOpenSelected').click();
  await settle();
  ordinary.click();
  await settle();
  const starts = calls.filter(([method]) => method.startsWith('start_server'));
  assert.deepEqual(starts.map(([method]) => method), ['start_server_with_agent', 'start_server', 'start_server']);
  assert.ok(starts.every(([, payload]) => payload.jsonPath === 'recent.mosp'));
});

test('selected pairing restores focus and reports invalid project or missing media before launch', async () => {
  for (const [media, field, error] of [
    [{field: 'jsonPath', code: 'missing'}, 'jsonPath', 'missing'],
    [{hasMedia: false}, 'serverMediaPath', 'server_media_missing'],
  ]) {
    const {$, calls, document, settle} = projectForm(media);
    $('projectChoose').click();
    $('jsonPath').value = 'test.mosp';
    $('jsonPath').input();
    $('projectOpenSelectedAgent').click();
    await settle();
    assert.equal($('projectPathField').hidden, false);
    assert.equal(document.activeElement, $(field));
    assert.deepEqual(calls.map(([method]) => method), ['check_server_media', field]);
    assert.equal(calls.at(-1)[1], error);
  }
});

async function launch(response, state = {}, browser = {ok: true}, agentPairing = true) {
  const events = [];
  const context = vm.createContext({
    state, serverRestartProjectPath: '', serverStatusRequest: 0, launcherProjects: null,
    $: () => ({value: '', classList: {add() {}, remove() {}}}),
    clearErrors() {}, renderServerButton() {}, showPage() {}, setServerStatus() {}, resetServerMediaSelection() {},
    t: key => key, serverPayload: () => ({jsonPath: ''}),
    showErrorNotice: message => events.push(message),
    applyErrorResult: result => events.push(result.code),
    startServerStatusMonitor: () => events.push('monitor'),
    async bridge(method, payload) {
      events.push(method);
      if (method === 'open_url') {
        assert.equal(payload.url, url);
        assert.equal(payload.editor, true);
        return browser;
      }
      assert.equal(payload.allowBlank, true);
      assert.equal(payload.blank, true);
      return response;
    },
  });
  vm.runInContext(source, context);
  await context.openServerEditor({allowBlank: true, agentPairing});
  assert.ok(!state.serverStarting);
  return events;
}

test('pairing opens a fresh browser even after a disconnect and surfaces browser failure', async () => {
  const expected = ['start_server_with_agent', 'monitor', 'open_url'];
  assert.deepEqual(await launch({ok: true, url}), expected);
  assert.deepEqual(await launch({ok: true, url}, {}, {ok: false, code: 'editor_browser_failed'}),
    [...expected, 'editor_browser_failed']);
});

test('existing editors cannot be replaced or reused for pairing', async () => {
  for (const state of [{serverRunning: true}, {detectedServerUrl: url}]) {
    assert.deepEqual(await launch(null, state), ['agent_pairing_running']);
  }
  assert.deepEqual(await launch({ok: true, url, serverAlreadyRunning: true}),
    ['start_server_with_agent', 'agent_pairing_running']);
});

test('denial, native errors and startup failures never fall back to ordinary launch', async () => {
  const start = 'start_server_with_agent';
  assert.deepEqual(await launch({ok: false, agentPairingError: 'cancelled'}), [start]);
  assert.deepEqual(await launch({ok: false, agentPairingError: 'unavailable'}), [start, 'agent_pairing_unavailable']);
  assert.deepEqual(await launch({ok: false, code: 'server_start_failed'}), [start, 'server_start_failed']);
  assert.deepEqual(await launch({ok: true, url, agentPairingError: 'display_failed'}),
    [start, 'agent_pairing_display_failed', 'monitor', 'open_url']);
  assert.deepEqual(await launch({ok: false, code: 'server_start_failed'}, {}, undefined, false),
    ['start_server', 'server_start_failed']);
});
