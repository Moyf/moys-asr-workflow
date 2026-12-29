import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bindFileInputAction } from '../web/editor/io/editor-file-input-action.js';
import { createCommandRegistry } from '../web/editor/ui/editor-command-palette.js';
import { registerBuiltinCommands } from '../web/editor/ui/editor-command-defs.js';

const def = (id, extra = {}) => ({ id, title: id, category: '设置', run() {}, ...extra });
const ids = rows => rows.map(row => row.command.id);

test('validates and deduplicates definitions; a disposer only removes its own registration', () => {
  const palette = createCommandRegistry();
  const keywords = ['preferences'];
  const dispose = palette.register(def('settings.general', { keywords }));
  keywords.push('oops');
  assert.deepEqual(palette.list('oops'), []);
  assert.throws(() => palette.register(def('settings.general')), /Duplicate/);
  assert.throws(() => palette.register(def('invalid')), /Invalid/);
  assert.equal(palette.unregister('settings.general'), true);
  palette.register(def('settings.general'));
  assert.equal(dispose(), false);
  assert.deepEqual(ids(palette.list()), ['settings.general']);
});

test('ranks exact title ahead of fuzzy results and matches both languages, aliases and shortcuts', () => {
  const translate = text => ({ '保存工程': 'Save project', '另存为': 'Save as', '设置': 'Settings' })[text] ?? text;
  const palette = createCommandRegistry({ translate });
  palette.register(def('file.save-as', { title: '另存为', shortcut: 'Ctrl+Shift+S' }));
  palette.register(def('file.save', { title: '保存工程', shortcut: 'Ctrl+S', keywords: ['MOSP'] }));
  assert.equal(ids(palette.list('save project'))[0], 'file.save');
  for (const query of ['保工', 'ｓａｖｅｐｒｊ', 'settings MOSP', 'Cmd+S', '保存 ctrl+s']) {
    assert.equal(ids(palette.list(query))[0], 'file.save', query);
  }
  assert.deepEqual(palette.list('save something-impossible'), []);
});

test('matches the current Japanese or Traditional Chinese title and category without losing English search', () => {
  let language = 'ja';
  const text = {
    ja: { '打开工程': 'プロジェクトを開く', '文件': 'ファイル' },
    'zh-TW': { '打开工程': '開啟專案', '文件': '檔案' },
  };
  const palette = createCommandRegistry({
    translate: value => ({ '打开工程': 'Open project', '文件': 'File' })[value] ?? value,
    localeAliases: value => [text[language][value] ?? value],
  });
  palette.register(def('file.open', { title: '打开工程', category: '文件' }));
  assert.deepEqual(ids(palette.list('ファイル プロジェクトを開く')), ['file.open']);
  language = 'zh-TW';
  assert.deepEqual(ids(palette.list('檔案 開啟專案')), ['file.open']);
  assert.deepEqual(ids(palette.list('Open project')), ['file.open']);
});

test('filters availability, keeps provider ids unique and isolates provider errors', () => {
  const errors = [];
  const palette = createCommandRegistry({ reportError: error => errors.push(error.message) });
  let enabled = false;
  let providerRuns = 0;
  palette.register(def('file.open', { when: () => enabled }));
  palette.registerProvider(() => { throw new Error('unavailable'); });
  const dispose = palette.registerProvider(() => {
    providerRuns++;
    return [def('file.open'), def('project.dynamic')];
  });
  assert.equal(providerRuns, 0);
  assert.deepEqual(ids(palette.list()), ['project.dynamic']);
  enabled = true;
  assert.deepEqual(ids(palette.list()), ['file.open', 'project.dynamic']);
  dispose();
  assert.deepEqual(ids(palette.list()), ['file.open']);
  assert.deepEqual(errors, ['unavailable', 'unavailable', 'unavailable']);
});

test('recents persist bounded command ids without affecting nonempty search ranking', () => {
  let value = '{';
  const storage = { getItem: () => value, setItem: (_key, next) => { value = next; } };
  let palette = createCommandRegistry({ storage });
  for (let i = 0; i < 10; i++) palette.markUsed(`file.test-${i}`);
  palette.markUsed('file.test-8');
  assert.deepEqual(JSON.parse(value), [8, 9, 7, 6, 5, 4, 3, 2].map(i => `file.test-${i}`));
  palette = createCommandRegistry({ storage });
  palette.register(def('file.open', { title: 'Open' }));
  palette.register(def('file.test-8', { title: 'Reopen' }));
  assert.deepEqual(ids(palette.list()), ['file.test-8', 'file.open']);
  assert.deepEqual(ids(palette.list('open')), ['file.open', 'file.test-8']);
});

test('unique built-ins cover settings, help and common editing actions', () => {
  const commands = [];
  const targets = new Set();
  registerBuiltinCommands({ register(command) { commands.push(command); } }, {
    MaweSettingsPanels: { openEditorSettingsAtTab: id => targets.add(id) },
    MaweHelpPanel: { openHelpAtTab: id => targets.add('help-tab-' + id) },
  });
  const ids = new Set(commands.map(c => c.id));
  assert.equal(ids.size, commands.length);
  for (const action of ['edit.undo', 'edit.select-all', 'edit.offset', 'view.zoom-in', 'workspace.cinema',
    'export.srt', 'export.ass', 'export.txt', 'settings.developer', 'panel.text-timing']) assert.ok(ids.has(action), action);
  for (const command of commands) {
    if (/^(settings|help)\./.test(command.id) && !command.when) command.run();
  }
  const template = readFileSync(new URL('../web/editor-template.html', import.meta.url), 'utf8');
  for (const [, id] of template.matchAll(/id="((?:editor-settings-tab-|help-tab-(?!panel-))[\w-]+)"/g)) {
    assert.ok(targets.has(id), id);
  }
});

test('shortcut searches accept Ctrl and Cmd for every active binding and follow unbinding', () => {
  let binding = 'Cmd+Shift+Z / Cmd+Y';
  const registry = createCommandRegistry({ shortcutFor: () => binding });
  registry.register({ id: 'edit.redo', title: '重做', category: '编辑', shortcutId: 'redo', run() {} });
  for (const search of ['Ctrl+Y', 'Cmd+Y', 'Ctrl+Shift+Z']) {
    assert.equal(registry.list(search)[0].shortcut, binding);
  }
  binding = '';
  assert.deepEqual(registry.list('Ctrl+Y'), []);
});

test('color and speaker queries prioritize the project tab over the global palette', () => {
  const palette = createCommandRegistry();
  registerBuiltinCommands(palette, {
    MaweCoreState: {}, MaweState: {}, MaweServerSave: { projectSaveTargetEnabled: () => false },
    MaweMediaPlayback: { transportDuration: () => 0 },
  }, { getElementById: () => null, querySelector: () => null });
  for (const query of ['颜色', '说话', '说话人映射', '字幕颜色', 'speaker mapping']) {
    assert.equal(ids(palette.list(query))[0], 'settings.project-color', query);
  }
  assert.equal(ids(palette.list('自定义颜色'))[0], 'settings.subtitle-color');
});

test('explicit retries replace only waiting palette choices after a silent legacy click', async () => {
  const input = Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: { navigator: {} } },
    value: 'previous.mosp',
    click() { clicks++; },
  });
  let clicks = 0;
  let changes = 0;
  let finishChange;
  const pick = bindFileInputAction(input, () => {
    changes++;
    return new Promise(resolve => { finishChange = resolve; });
  });

  const ignoredPaletteChoice = pick(true);
  assert.equal(clicks, 1);
  assert.equal(input.value, '');
  const ignoredRetry = pick(true);
  assert.equal(clicks, 2);
  assert.equal(await ignoredPaletteChoice, false);
  pick(false);
  assert.equal(clicks, 3);
  assert.equal(await ignoredRetry, false);
  input.dispatchEvent(new Event('change'));
  assert.equal(pick(true), false);
  assert.equal(pick(false), false);
  assert.equal(clicks, 3);
  assert.equal(changes, 1);
  finishChange(true);
  await Promise.resolve();

  const paletteRetry = pick(true);
  input.dispatchEvent(new Event('change'));
  assert.equal(pick(true), false);
  assert.equal(pick(false), false);
  input.dispatchEvent(new Event('change'));
  assert.equal(changes, 2);
  finishChange(true);
  assert.equal(await paletteRetry, true);
});

test('built-in save and seek commands follow the editor capability and reuse its actions', async () => {
  const calls = [];
  let target = false;
  let duration = 0;
  const win = {
    MaweCoreState: {},
    MaweState: { projectLoadPending: false },
    MaweServerSave: { projectSaveTargetEnabled: () => target },
    MaweProjectSave: { saveCurrentProject: () => calls.push('save') },
    MaweMediaPlayback: { transportDuration: () => duration, seekMediaTo: time => calls.push(time) },
  };
  const registry = createCommandRegistry();
  registerBuiltinCommands(registry, win, { getElementById: () => null, querySelector: () => null });
  const get = id => registry.list().find(row => row.command.id === id)?.command;
  assert.equal(get('file.save'), undefined);
  assert.equal(get('playback.end'), undefined);
  win.MaweServerSave.requiresMigrationSaveAs = true;
  assert.ok(get('file.save'));
  win.MaweServerSave.requiresMigrationSaveAs = false;
  target = true;
  duration = 15;
  await get('file.save').run();
  get('playback.start').run();
  get('playback.end').run();
  assert.deepEqual(calls, ['save', 0, 15]);
  win.MaweServerSave.projectSaveInFlight = true;
  assert.equal(get('file.save'), undefined);
  assert.equal(get('file.save-as'), undefined);
});

test('unavailable actions explain prerequisites only on search and follow live control state', () => {
  const palette = createCommandRegistry();
  let ready = false;
  palette.register(def('edit.split', { when: () => ready, unavailableReason: 'Select one cue' }));
  assert.equal(palette.list().length, 0);
  const [blocked] = palette.list('split');
  assert.equal(blocked.disabledReason, 'Select one cue');
  assert.equal(palette.available(blocked.command), false);
  ready = true;
  assert.equal(palette.list()[0].disabledReason, '');
});
