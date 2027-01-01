import { saveReceipt } from './helpers/editor-save-receipt.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';
import { runtimeProject, projectModel } from './helpers/runtime-project.mjs';

const source = readFileSync(new URL('../web/editor/io/editor-project-save.js', import.meta.url), 'utf8');
import { invokedInitModuleSource } from './helpers/init-module-source.mjs';

function fixture({accept = true, failure = new TypeError('Failed to fetch'), replacement = false} = {}) {
  const calls = {build: [], posted: [], downloaded: [], errors: [], saved: 0, confirmed: 0};
  const data = runtimeProject([], { media: replacement ? 'replacement.mp4' : '../clip.mp4' });
  const context = vm.createContext({
    Blob,
    TypeError,
    document: {getElementById: () => null},
    confirm: () => {calls.confirmed += 1; return accept;},
    MaweProjectMediaInputs: {nativeMediaPath: ''},
    MaweBoot: {DATA: data, SERVER_CONFIG: {saveUrl: '/api/project', contentRevision: 'initial'}, FILENAME_BASE: 'captions'},
    MaweSettings: {EDITOR_SETTINGS: {projectBackupEnabled: false}},
    MaweInlineEdit: {}, MaweDom: {}, MaweCuePanel: {commitCuePanelEdit() {}},
    MaweHistory: {}, MaweAppearance: {},
    MaweCoreState: {container: {querySelectorAll: () => []}},
    MaweProjectLoad: {projectBindingEpoch: 0},
    MaweServerSave: {serverProjectSavingEnabled: () => true, showProjectSaveError(error) {calls.errors.push(error);}},
    MaweJsonRepair: {buildServerProject() { return JSON.parse(this.buildJson()); }, buildJson(options) {
      calls.build.push(options?.forFileExport === true);
      const media = options?.forFileExport && !replacement ? 'D:/demo/clip.mp4' : data.media;
      return JSON.stringify({...data, media});
    }},
    MaweHost: {server: {fetch: async (_url, request) => {
      calls.posted.push(JSON.parse(request.body));
      if (failure) throw failure;
      return {ok: true, json: async () => saveReceipt(context.MaweBoot.SERVER_CONFIG, 'captions.mosp')};
    }}},
    MaweExportTimeline: {downloadFile: async (body, filename) => {
      calls.downloaded.push({project: JSON.parse(body), filename});
      return true;
    }},
    MaweHint: {flashHint() {}},
  });
  context.window = context;
  context.AsrEditorUtils = projectModel;
  vm.runInContext(invokedInitModuleSource('editor/state/editor-state.js', 'initMaweState'), context);
  const state = context.MaweState;
  context.MaweState = { ...state, markSaved() { calls.saved += 1; state.markSaved(); } };
  vm.runInContext(invokedInitModuleSource('editor/io/editor-project-save.js', 'initMaweProjectSave'), context);
  return {context, calls, save: options => context.MaweProjectSave.saveProjectToServer(options)};
}

for (const entry of ['current', 'server', 'handle', 'backup']) {
  test(`${entry} silent save does not flush a held waveform drag`, async () => {
    const {context, calls} = fixture({failure: null});
    let scheduled = 0, flushed = 0;
    context.MaweSettings.EDITOR_SETTINGS.projectBackupEnabled = true;
    context.MaweServerSave.scheduleAutoSaveFlush = () => { scheduled++; };
    context.MaweCuePanel.commitCuePanelEdit = () => { flushed++; };
    context.MaweCoreState.waveformEditor = {drag: {pointerId: 7}};
    if (entry === 'handle') context.MaweServerSave.projectFileHandle = {name: 'saved.mosp'};
    const save = entry === 'current' ? () => context.MaweProjectSave.saveCurrentProject({silent: true})
      : entry === 'handle' ? () => context.MaweProjectSave.saveProjectToHandle({silent: true})
        : () => context.MaweProjectSave.saveProjectToServer({silent: true, backupOnly: entry === 'backup'});
    assert.equal(await save(), false);
    assert.equal(scheduled, entry === 'backup' ? 0 : 1);
    assert.equal(flushed, 0);
    assert.deepEqual(calls.build, []);
    assert.deepEqual(calls.posted, []);
  });
}

test('explicit export settles ASS but neither binds the copy nor marks the project saved', async () => {
  const {context: c, calls} = fixture();
  const order = [];
  const boundHandle = {name: 'original.mosp'};
  c.MaweServerSave.projectFileHandle = boundHandle;
  c.MaweAssCuePosition = {dragging: true, commitDrag() { order.push('gesture'); this.dragging = false; }};
  c.MaweCuePanel.commitCuePanelEdit = () => order.push('text');
  assert.equal(await c.MaweProjectSave.exportProjectToFile(), true);
  assert.deepEqual(order, ['gesture', 'text']);
  assert.equal(calls.downloaded.length, 1);
  assert.equal(calls.saved, 0);
  assert.equal(c.MaweServerSave.projectFileHandle, boundHandle);
});

for (const entry of ['current', 'server', 'handle', 'save-as', 'migration']) {
  test(`${entry} finishes a held waveform drag before flushing`, async () => {
    const {context, calls} = fixture({failure: null});
    const order = [];
    const drag = {pointerId: 7, changed: true, lastPointerPosition: {clientX: 120, clientY: 45}};
    context.MaweCoreState.waveformEditor = {drag, endCueDrag(event) {
      order.push('end');
      assert.equal(event.type, 'pointerup');
      assert.equal(event.pointerId, 7);
      assert.equal(event.clientX, 120);
      assert.equal(event.clientY, 45);
      this.drag = null;
    }};
    context.MaweCuePanel.commitCuePanelEdit = () => { order.push('flush'); };
    context.MaweHost.files = {hasSavePicker: () => false, writeBlob: async (_handle, build) => { build(); }};
    if (entry === 'handle') context.MaweServerSave.projectFileHandle = {name: 'saved.mosp'};
    if (entry === 'migration') context.MaweServerSave.requiresMigrationSaveAs = true;
    if (entry === 'server') await context.MaweProjectSave.saveProjectToServer();
    else if (entry === 'handle') await context.MaweProjectSave.saveProjectToHandle();
    else if (entry === 'save-as') await context.MaweProjectSave.saveProjectAsToFile();
    else await context.MaweProjectSave.saveCurrentProject();
    assert.deepEqual(order, ['end', 'flush']);
    assert.equal(calls.build.length, 1);
    if (entry === 'migration' || entry === 'save-as') assert.equal(calls.downloaded.length, 1);
  });
}

test('an unchanged waveform gesture is cancelled without triggering a click', async () => {
  const {context} = fixture({failure: null});
  let eventType;
  context.MaweCoreState.waveformEditor = {drag: {pointerId: 7, changed: false}, endCueDrag(event) {
    eventType = event.type;
    this.drag = null;
  }};
  assert.equal(await context.MaweProjectSave.saveCurrentProject(), true);
  assert.equal(eventType, 'pointercancel');
});

test('saving without a destination leaves the held waveform gesture alone', async () => {
  const {context, calls} = fixture({failure: null});
  context.MaweServerSave.serverProjectSavingEnabled = () => false;
  context.MaweCoreState.waveformEditor = {drag: {pointerId: 7, changed: true}, endCueDrag() {
    assert.fail('drag must remain active when there is no save destination');
  }};
  assert.equal(await context.MaweProjectSave.saveCurrentProject(), false);
  assert.deepEqual(calls.posted, []);
});

test('a migration or busy save does not finish or reschedule a held waveform drag', async () => {
  for (const condition of ['migration', 'save', 'checkpoint']) {
    const {context, calls} = fixture({failure: null});
    let scheduled = 0;
    context.MaweCoreState.waveformEditor = {drag: {pointerId: 7}, endCueDrag() { assert.fail('drag must remain active'); }};
    context.MaweServerSave.scheduleAutoSaveFlush = () => { scheduled++; };
    if (condition === 'migration') context.MaweServerSave.requiresMigrationSaveAs = true;
    if (condition === 'save') context.MaweServerSave.projectSaveInFlight = true;
    if (condition === 'checkpoint') context.MaweServerSave.projectCheckpointInFlight = true;
    assert.equal(await context.MaweProjectSave.saveCurrentProject({silent: condition === 'migration'}), false);
    assert.equal(scheduled, 0);
    assert.deepEqual(calls.build, []);
  }
});

test('save-as finishes a new drag started while the writable is pending', async () => {
  const {context} = fixture({failure: null});
  const order = [];
  let release;
  context.MaweCuePanel.commitCuePanelEdit = () => { order.push('flush'); };
  context.MaweHost.files = {
    hasSavePicker: () => true,
    pickSaveFile: async () => ({name: 'saved.mosp'}),
    writeBlob: async (_handle, build) => {
      await new Promise(resolve => { release = resolve; });
      build();
    },
  };
  context.MaweServerSave.configureServerSaveControls = () => {};
  context.MaweServerSave.scheduleAutoSave = () => {};
  const pending = context.MaweProjectSave.saveProjectAsToFile();
  await new Promise(resolve => setImmediate(resolve));
  context.MaweCoreState.waveformEditor = {
    drag: {pointerId: 8},
    endCueDrag() { order.push('end'); this.drag = null; },
  };
  release();
  await pending;
  assert.deepEqual(order, ['flush', 'end', 'flush']);
});

test('connection recovery finishes a drag started after the server request', async () => {
  const {context, calls} = fixture();
  const order = [];
  let fail;
  context.MaweHost.server.fetch = () => new Promise((_resolve, reject) => { fail = reject; });
  const build = context.MaweJsonRepair.buildJson;
  context.MaweJsonRepair.buildJson = options => { order.push('build'); return build(options); };
  const pending = context.MaweProjectSave.saveCurrentProject();
  context.MaweCoreState.waveformEditor = {
    drag: {pointerId: 8},
    endCueDrag() { order.push('end'); this.drag = null; },
  };
  fail(new TypeError('offline'));
  await pending;
  assert.deepEqual(order, ['build', 'end', 'build']);
  assert.equal(calls.downloaded.length, 1);
});

test('connection-loss recovery downloads use a file-export reference without changing server saves', async () => {
  const {context, calls, save} = fixture();
  assert.equal(await save(), false);
  assert.equal(calls.posted[0].project.media, '../clip.mp4');
  assert.equal(calls.downloaded[0].project.media, 'D:/demo/clip.mp4');
  assert.equal(calls.downloaded[0].filename, 'captions.mosp');
  assert.deepEqual(calls.build, [false, true]);
  assert.equal(calls.errors.length, 1);
  assert.equal(calls.saved, 0);
  assert.equal(context.MaweBoot.DATA.media, '../clip.mp4');
  assert.equal(context.MaweServerSave.projectSaveInFlight, false);
});

for (const target of ['server', 'handle', 'download']) {
  test(`local v2 validation failure preserves dirty state and avoids ${target} writes`, async () => {
    const { context, calls } = fixture({ failure: null });
    const detail = '$.tracks[0].segments[1].start: must be >= previous segment end';
    context.MaweState.beginProjectSession();
    context.MaweState.establishProjectCheckpoint();
    context.MaweBoot.DATA.media = 'edited.mp4';
    context.MaweState.markProjectDirty();
    context.MaweJsonRepair.buildJson = () => { throw new Error(detail); };
    context.MaweHost.files = {
      hasSavePicker: () => false,
      writeBlob: async () => { assert.fail('invalid project must never be written'); },
    };
    if (target === 'handle') context.MaweServerSave.projectFileHandle = { name: 'captions.mosp' };
    const result = target === 'download'
      ? await context.MaweProjectSave.saveProjectAsToFile()
      : await context.MaweProjectSave.saveCurrentProject();
    assert.equal(result, false);
    assert.deepEqual(calls.errors, [detail]);
    assert.equal(calls.posted.length, 0);
    assert.equal(calls.downloaded.length, 0);
    assert.equal(calls.confirmed, 0);
    assert.equal(calls.saved, 0);
    assert.equal(context.MaweState.hasProjectChanges(), true);
    assert.equal(Boolean(context.MaweServerSave.projectSaveInFlight), false);
  });
}

test('recovery respects browser-local replacement media rather than the old native source', async () => {
  const {calls, save} = fixture({replacement: true});
  await save();
  assert.deepEqual(calls.build, [false, true]);
  assert.equal(calls.downloaded[0].project.media, 'replacement.mp4');
});

test('silent autosave failures never prompt or start a recovery download', async () => {
  const {calls, save} = fixture();
  assert.equal(await save({silent: true}), false);
  assert.equal(calls.confirmed, 0);
  assert.equal(calls.downloaded.length, 0);
  assert.deepEqual(calls.build, [false]);
});

test('declining recovery leaves the project unsaved and does not build an export copy', async () => {
  const {calls, save} = fixture({accept: false});
  assert.equal(await save(), false);
  assert.equal(calls.confirmed, 1);
  assert.equal(calls.saved, 0);
  assert.equal(calls.downloaded.length, 0);
  assert.deepEqual(calls.build, [false]);
});

test('successful server saves keep their project-relative reference', async () => {
  const {calls, save} = fixture({failure: null});
  assert.equal(await save(), true);
  assert.equal(calls.posted[0].project.media, '../clip.mp4');
  assert.equal(calls.downloaded.length, 0);
  assert.equal(calls.saved, 1);
  assert.deepEqual(calls.build, [false]);
});

test('a converted media receipt adopts the next binding without detaching the audio', async () => {
  const {context, calls, save} = fixture({failure: null});
  Object.assign(context.MaweBoot.SERVER_CONFIG, {bindingGeneration: 1, sourceMediaId: 'old', projectSwitchPageId: 'page'});
  context.MaweServerSave.adoptServerProjectBinding = result => { calls.binding = result; };
  context.MawePreviewAudio = {rebindAfterSave: old => { calls.previous = old; }};
  context.MaweHost.server.fetch = async (_url, options) => {
    const request = JSON.parse(options.body);
    const {bindingGeneration, sourceMediaId, contentRevision} = request;
    return {ok: true, json: async () => ({...saveReceipt(request, 'captions.mosp'),
      previousBinding: {bindingGeneration, sourceMediaId, contentRevision},
      bindingGeneration: 2, sourceMediaId: 'new', sourceDetached: false})};
  };
  assert.equal(await save(), true);
  assert.equal(calls.binding.bindingGeneration, 2);
  assert.equal(calls.binding.sourceMediaId, 'new');
  assert.equal(calls.previous.sourceMediaId, 'old');
  assert.equal(context.MaweBoot.SERVER_CONFIG.sourceMediaId, 'new');
});

test('changing only the timed-text view during a save keeps the newer preference dirty', async () => {
  const {context, save} = fixture({failure: null});
  // Use the content checkpoint owner; markSaved being called no longer means
  // the current bytes match the request's acknowledged snapshot.
  context.window = context;
  vm.runInContext(invokedInitModuleSource('editor/state/editor-state.js', 'initMaweState'), context);
  context.MaweState.beginProjectSession();
  context.MaweState.establishProjectCheckpoint();
  let finish;
  context.MaweHost.server.fetch = async () => new Promise(resolve => { finish = resolve; });
  context.MaweBoot.DATA.timed_text_edit_view = 'single';
  const pending = save();
  context.MaweBoot.DATA.timed_text_edit_view = 'rows';
  finish({ok: true, json: async () => saveReceipt(context.MaweBoot.SERVER_CONFIG, 'captions.mosp')});
  assert.equal(await pending, true);
  assert.equal(context.MaweState.hasProjectChanges(), true);
  context.MaweBoot.DATA.timed_text_edit_view = 'single';
  assert.equal(context.MaweState.hasProjectChanges(), false);
  context.MaweBoot.DATA.timed_text_edit_view = 'rows';
  context.MaweHost.server.fetch = async () => ({ok: true, json: async () => saveReceipt(context.MaweBoot.SERVER_CONFIG, 'captions.mosp')});
  assert.equal(await save(), true);
  assert.equal(context.MaweState.hasProjectChanges(), false);
});

test('non-connection errors do not trigger the recovery-download branch', async () => {
  const {calls, save} = fixture({failure: new Error('Invalid project')});
  assert.equal(await save(), false);
  assert.equal(calls.confirmed, 0);
  assert.equal(calls.downloaded.length, 0);
  assert.deepEqual(calls.build, [false]);
});

test('all pending-load save entrances refuse before writing or opening a picker', async () => {
  const {context, calls} = fixture({failure: null});
  Object.defineProperty(context.MaweState, 'projectLoadPending', { get: () => true, configurable: true });
  context.MaweServerSave.projectFileHandle = {name: 'old.mosp'};
  for (const method of ['saveProjectToServer', 'saveProjectToHandle', 'saveCurrentProject', 'saveProjectAsToFile']) {
    assert.equal(await context.MaweProjectSave[method](), false);
  }
  assert.equal(await context.MaweProjectSave.saveProjectToServer({silent: true, backupOnly: true}), false);
  assert.deepEqual(calls.build, []);
  assert.deepEqual(calls.posted, []);
  assert.equal(calls.saved, 0);
});

test('old server success and failure never mark a newly opened project or offer its recovery download', async () => {
  for (const failure of [false, true]) {
    const {context, calls, save} = fixture();
    let release;
    context.MaweHost.server.fetch = () => new Promise((resolve, reject) => {
      release = () => failure ? reject(new TypeError('offline'))
        : resolve({ok: true, json: async () => saveReceipt(context.MaweBoot.SERVER_CONFIG, 'old.mosp')});
    });
    const pending = save();
    context.MaweProjectLoad.projectBindingEpoch++;
    release();
    assert.equal(await pending, false);
    assert.equal(calls.saved, 0);
    assert.equal(calls.confirmed, 0);
    assert.equal(calls.errors.length, 0);
  }
});

test('old handle write completes only for its captured content and cannot rename a new project', async () => {
  const {context, calls} = fixture();
  let release;
  context.MaweServerSave.projectFileHandle = {name: 'old.mosp'};
  context.MaweHost.files = {writeBlob: async (handle, build) => {
    assert.equal(handle.name, 'old.mosp');
    assert.ok(build());
    await new Promise(resolve => { release = resolve; });
  }};
  const pending = context.MaweProjectSave.saveProjectToHandle();
  context.MaweProjectLoad.projectBindingEpoch++;
  context.MaweServerSave.projectFileHandle = null;
  release();
  assert.equal(await pending, false);
  assert.equal(calls.saved, 0);
});

test('save-as picker completing after a project switch cannot write or take its handle', async () => {
  const {context, calls} = fixture();
  let release;
  let writes = 0;
  context.MaweHost.files = {hasSavePicker: () => true,
    pickSaveFile: () => new Promise(resolve => {release = resolve;}),
    writeBlob: () => {writes++;},
  };
  const pending = context.MaweProjectSave.saveProjectAsToFile();
  context.MaweProjectLoad.projectBindingEpoch++;
  release({name: 'stale.mosp'});
  assert.equal(await pending, false);
  assert.equal(writes, 0);
  assert.equal(calls.saved, 0);
});

// 脏态指示器事件层：模拟浏览器环境（window/document/setInterval 存在），
// 验证 markProjectDirty 事件即时刷新指示器，且 1s 轮询退化为 O(1) epoch 比较。
function indicatorFixture() {
  const listeners = new Set();
  const state = {epoch: 0, unsaved: false, textDiffers: false};
  const textChecks = [];
  let tick = null;
  let recomputes = 0;
  let fullChecks = 0;
  const jsonEl = {
    classList: {
      contains: name => name === 'empty' ? false : jsonEl._classes.has(name),
      add: name => jsonEl._classes.add(name),
      remove: name => jsonEl._classes.delete(name),
      toggle(name, value) {
        recomputes += 1;
        if (value) jsonEl._classes.add(name); else jsonEl._classes.delete(name);
      },
    },
    _classes: new Set(),
    textContent: 'captions.mosp',
    title: '',
  };
  const project = runtimeProject();
  const context = vm.createContext({
    window: {},
    document: {getElementById: () => jsonEl, addEventListener() {}},
    setInterval: (fn) => { tick = fn; return 7; },
    confirm: () => false,
    MaweBoot: {DATA: project, SERVER_CONFIG: {saveUrl: '/api/project', contentRevision: 'initial'}, FILENAME_BASE: 'captions'},
    MaweSettings: {EDITOR_SETTINGS: {projectBackupEnabled: false}},
    MaweInlineEdit: {}, MaweDom: {}, MaweCuePanel: {commitCuePanelEdit() {}},
    MaweHistory: {}, MaweAppearance: {},
    MaweCoreState: {container: {querySelectorAll: () => []}},
    MaweState: {
      projectCheckpoint: (value = project) => JSON.stringify(projectModel.snapshotProjectContent(value)),
      projectEpoch: 0,
      noteSavedSegments() {},
      markSaved() {},
      savedCueTextDiffers(index, {cachedOnly}) {
        textChecks.push({index, cachedOnly});
        return state.textDiffers;
      },
      onProjectDirtyChange(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      getProjectDirtyEpoch: () => state.epoch,
    },
    MaweServerSave: {
      serverProjectSavingEnabled: () => true,
      showProjectSaveError() {},
      hasUnsavedProjectChanges() {
        fullChecks += 1;
        return state.unsaved;
      },
    },
    MaweJsonRepair: {buildServerProject: () => structuredClone(project), buildJson: () => JSON.stringify(project)},
    MaweHost: {server: {fetch: async () => ({ok: true, json: async () => saveReceipt(context.MaweBoot.SERVER_CONFIG, 'captions.mosp')})}},
    MaweHint: {flashHint() {}},
  });
  context.window = context;
  vm.runInContext(invokedInitModuleSource('editor/io/editor-project-save.js', 'initMaweProjectSave'), context);
  return {
    listeners,
    jsonEl,
    state,
    fireDirtyEvent() { state.epoch += 1; for (const listener of [...listeners]) listener(state.epoch); },
    bumpEpochOnly() { state.epoch += 1; },
    runTick() { assert.ok(tick, 'poll must be scheduled in a browser-like environment'); tick(); },
    recomputeCount: () => recomputes,
    fullCheckCount: () => fullChecks,
    textChecks,
    batch: (edit, index) => context.MaweProjectSave.batchDirtyIndicatorUpdates(edit, index),
    save: options => context.MaweProjectSave.saveProjectToServer(options),
    markSaved: () => context.MaweProjectSave.markProjectSaved('captions.mosp', null),
  };
}

test('a panel operation consolidates indicator checks and still notifies other subscribers', () => {
  const view = indicatorFixture();
  const seen = [];
  view.listeners.add(epoch => seen.push(epoch));
  const checksBefore = view.fullCheckCount();
  const result = view.batch(() => {
    view.fireDirtyEvent();
    view.batch(() => view.fireDirtyEvent());
    view.state.unsaved = true;
    view.fireDirtyEvent();
    assert.equal(view.fullCheckCount(), checksBefore);
    return 'committed';
  });
  assert.equal(result, 'committed');
  assert.deepEqual(seen, [1, 2, 3]);
  assert.equal(view.fullCheckCount(), checksBefore + 1);
  assert.equal(view.jsonEl._classes.has('dirty'), true);
  assert.throws(() => view.batch(() => {
    view.fireDirtyEvent();
    throw new Error('edit failed');
  }), /edit failed/);
  view.fireDirtyEvent();
  assert.equal(view.fullCheckCount(), checksBefore + 3);
});

test('typing and the next poll skip the full check while saved text proves the edit', () => {
  const view = indicatorFixture();
  const checksBefore = view.fullCheckCount();
  view.state.textDiffers = true;
  view.batch(() => view.fireDirtyEvent(), 4);
  view.runTick();
  assert.equal(view.jsonEl._classes.has('dirty'), true);
  assert.deepEqual(view.textChecks, [{index: 4, cachedOnly: false}, {index: 4, cachedOnly: true}]);
  const hint = { trackId: 'secondary', index: 4 };
  for (let i = 0; i < 128; i++) view.batch(() => view.fireDirtyEvent(), hint);
  assert.equal(view.textChecks.at(-1).index, hint);
  view.runTick();
  assert.deepEqual(view.textChecks.at(-1), { index: hint, cachedOnly: true });
  assert.equal(view.fullCheckCount(), checksBefore);
  view.fireDirtyEvent();
  assert.equal(view.fullCheckCount(), checksBefore, 'a later event rechecks the saved text first');
  view.state.textDiffers = false;
  view.runTick();
  assert.equal(view.fullCheckCount(), checksBefore + 1);
  assert.equal(view.jsonEl._classes.has('dirty'), false);
});

test('dirty events refresh the unsaved indicator immediately and drive it from markProjectSaved', () => {
  const view = indicatorFixture();
  assert.equal(view.listeners.size, 1, 'save module must register exactly one dirty listener');
  assert.equal(view.recomputeCount(), 1, 'initial server-page wiring must render the indicator once after the save facade is available');
  view.runTick();
  assert.equal(view.recomputeCount(), 1, 'unchanged epoch must not recompute (O(1) poll, baseline set at registration)');
  view.fireDirtyEvent();
  assert.equal(view.recomputeCount(), 2, 'dirty event must refresh the indicator synchronously');
  assert.equal(view.jsonEl._classes.has('dirty'), false, 'stub reports a clean project');
  view.markSaved();
  assert.equal(view.recomputeCount(), 3, 'successful save must refresh the indicator directly');
});

test('the O(1) poll self-heals when an epoch bump was missed by the event path', () => {
  const view = indicatorFixture();
  view.bumpEpochOnly();
  view.runTick();
  assert.equal(view.recomputeCount(), 2, 'epoch change without an event must still trigger one recompute after initial rendering');
  view.runTick();
  assert.equal(view.recomputeCount(), 2, 'second tick with the same epoch stays idle');
});

test('the indicator dot reflects the dirty state reported by the save module on every refresh', () => {
  const view = indicatorFixture();
  view.state.unsaved = true;
  view.fireDirtyEvent();
  assert.equal(view.jsonEl._classes.has('dirty'), true);
  assert.match(view.jsonEl.title, /有未保存的修改/);
  view.state.unsaved = false;
  view.fireDirtyEvent();
  assert.equal(view.jsonEl._classes.has('dirty'), false);
  assert.doesNotMatch(view.jsonEl.title, /有未保存的修改/);
});
