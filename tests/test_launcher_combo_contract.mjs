import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createComboPresets } from '../web/launcher/combo-presets.js';

test('combo navigation, controls, and all language catalogs share keys', async () => {
  const [html, nav, post, base, tw, ja] = await Promise.all([
    'web/launcher/index.html', 'web/launcher/boot/launcher-postprocess-ui.js', 'web/launcher/postprocess.js',
    'web/launcher/i18n/launcher-strings.js', 'web/launcher/i18n/launcher-zh-TW.js', 'web/launcher/i18n/launcher-ja.js',
  ].map(path => readFile(path, 'utf8')));
  for (const id of ['comboProofread', 'comboResegment', 'comboBold', 'comboMaxChars', 'comboPresetSelect', 'comboPresetName', 'comboPresetSaveAs', 'comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete']) {
    assert.ok(html.includes(`id="${id}"`), id);
  }
  assert.ok(nav.includes('"toolboxComboTab", "toolbox_combo", "combo"'));
  assert.ok(post.includes('bridge("run_llm_postprocess"'));
  assert.ok(post.includes('comboOptions: { proofread:'));
  assert.ok(post.includes('if (operation === "combo") { comboPrompt = field.value; return; }'));
  assert.ok(post.includes('delete llmPrompts.combo'));
  assert.ok(post.includes('Array.from(p.customPrompt).length > 2000'));
  const catalogs = vm.runInNewContext(`${base}\n${tw}\n${ja}\nSTRINGS`);
  const keys = ['toolbox_combo', 'combo_tasks', 'combo_proofread', 'combo_resegment', 'combo_bold', 'combo_hint', 'combo_bold_hint', 'combo_preset_hint', 'combo_preset_exists', 'combo_preset', 'combo_preset_choose', 'combo_preset_name', 'combo_save_as', 'combo_update', 'combo_rename', 'combo_delete', 'combo_empty', 'combo_dirty', 'combo_overwrite', 'combo_update_confirm', 'combo_delete_confirm', 'combo_preset_error', 'combo_preset_stale', 'combo_preset_saved', 'combo_preset_loaded', 'combo_preset_deleted', 'combo_stats', 'combo_prompt'];
  for (const lang of ['zh', 'en', 'zh-TW', 'ja']) for (const key of keys) assert.ok(catalogs[lang][key], `${lang}:${key}`);
  for (const lang of ['zh', 'en', 'zh-TW', 'ja']) assert.ok(catalogs[lang].combo_stats.includes('{unattempted}'));
});

test('preset loading failure clears its target and confirmations identify the real selected name', async () => {
  class Element {
    constructor() { this.value = ''; this.disabled = false; this.textContent = ''; this.dataset = {}; this.handlers = {}; this.options = []; }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    emit(name) { this.handlers[name]?.(); }
    replaceChildren(...children) { this.options = children; }
    append(child) { this.options.push(child); }
  }
  const ids = ['comboPresetSelect', 'comboPresetName', 'comboPresetStatus', 'comboPresetSaveAs', 'comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete'];
  const el = Object.fromEntries(ids.map(id => [id, new Element()]));
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: () => new Element() };
  const initial = { proofread: true, resegment: false, bold: false, maxChars: 0, customPrompt: '', generateComparison: false };
  let state = { ...initial }, mode = 'ok';
  const calls = [], confirmations = [];
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const bridge = async (method, payload) => {
    calls.push({ method, payload });
    if (method === 'list_combo_presets') return { ok: true, presets: ['A', 'B'].map(name => ({ name, valid: true })) };
    if (method === 'get_combo_preset') {
      if (payload.name === 'B' && mode === 'throw') throw new Error('unavailable');
      if (payload.name === 'B' && mode === 'invalid') return { ok: false };
      return { ok: true, parameters: { ...initial, customPrompt: payload.name === 'B' ? '文'.repeat(1999) + '🪄' : '' } };
    }
    return { ok: true, name: payload.name };
  };
  try {
    const presets = createComboPresets({ $: id => el[id], t: key => `${key}: {name}`, bridge,
      confirm: async message => { confirmations.push(message); return true; }, parameters: () => ({ ...state }),
      apply: value => { if (mode === 'apply' && value.customPrompt) throw new Error('bad'); assert.ok(Array.from(value.customPrompt).length <= 2000); state = { ...value }; }, changed: () => {} });
    presets.activate(true); await tick();
    const select = async name => { el.comboPresetSelect.value = name; el.comboPresetSelect.emit('change'); await tick(); };
    await select('A');
    el.comboPresetName.value = 'B';
    el.comboPresetUpdate.emit('click'); await tick();
    assert.equal(calls.at(-1).payload.name, 'A');
    assert.ok(confirmations.at(-1).includes('A'));
    await select('B');
    assert.equal(state.customPrompt.length, 2001);
    assert.equal(el.comboPresetName.value, 'B');
    el.comboPresetDelete.emit('click'); await tick();
    assert.equal(calls.findLast(call => call.method === 'delete_combo_preset').payload.name, 'B');
    assert.ok(confirmations.at(-1).includes('B'));
    for (mode of ['throw', 'invalid', 'apply']) {
      await select('A'); await select('B');
      assert.equal(el.comboPresetSelect.value, '');
      assert.equal(el.comboPresetName.value, '');
      for (const id of ['comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete']) assert.equal(el[id].disabled, true);
    }
  } finally { globalThis.document = originalDocument; }
});

test('successful writes with failed or stale list refresh clear targets and report saved state', async () => {
  class Element {
    constructor() { this.value = ''; this.disabled = false; this.textContent = ''; this.dataset = {}; this.handlers = {}; this.options = []; }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    emit(name) { if (!this.disabled) this.handlers[name]?.(); }
    replaceChildren(...children) { this.options = children; }
    append(child) { this.options.push(child); }
  }
  const ids = ['comboPresetSelect', 'comboPresetName', 'comboPresetStatus', 'comboPresetSaveAs', 'comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete'];
  const oldDocument = globalThis.document;
  globalThis.document = { createElement: () => new Element() };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    for (const action of ['comboPresetSaveAs', 'comboPresetRename', 'comboPresetDelete']) for (const failure of ['return', 'throw', 'stale']) {
      const el = Object.fromEntries(ids.map(id => [id, new Element()]));
      const state = { proofread: true, resegment: false, bold: false, maxChars: 0, customPrompt: '保留', generateComparison: false };
      const calls = [], confirmations = [];
      let lists = 0, pending;
      const bridge = async (method, payload) => {
        calls.push({ method, payload });
        if (method === 'list_combo_presets') {
          if (++lists === 2) {
            if (failure === 'throw') throw new Error('offline');
            if (failure === 'stale') return new Promise(resolve => { pending = resolve; });
            return { ok: false };
          }
          return { ok: true, presets: [{ name: '工作$&流', valid: true }, { name: 'B', valid: true }] };
        }
        if (method === 'get_combo_preset') return { ok: true, parameters: { ...state } };
        return { ok: true, name: payload.name || payload.newName };
      };
      const p = createComboPresets({ $: id => el[id], t: key => `${key} {name}`, bridge,
        confirm: async message => { confirmations.push(message); return true; },
        parameters: () => ({ ...state }), apply: value => Object.assign(state, value), changed: () => {} });
      p.activate(true); await tick();
      el.comboPresetSelect.value = '工作$&流'; el.comboPresetSelect.emit('change'); await tick();
      el.comboPresetName.value = 'B'; el.comboPresetName.emit('input');
      el[action].emit('click'); await tick();
      if (failure === 'stale') { state.customPrompt = '手改保留'; p.edited(); pending({ ok: true, presets: [{ name: 'B', valid: true }] }); await tick(); }
      assert.equal(el.comboPresetSelect.value, '', `${action}/${failure}`);
      for (const id of ['comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete']) assert.equal(el[id].disabled, true);
      assert.ok(el.comboPresetStatus.textContent.includes(action === 'comboPresetDelete' ? 'combo_preset_deleted_refresh_failed' : 'combo_preset_saved_refresh_failed'));
      if (action === 'comboPresetDelete') assert.ok(confirmations[0].includes('工作$&流'));
      assert.equal(state.customPrompt, failure === 'stale' ? '手改保留' : '保留');
      const deletes = calls.filter(call => call.method === 'delete_combo_preset').length;
      el.comboPresetDelete.emit('click'); await tick();
      assert.equal(calls.filter(call => call.method === 'delete_combo_preset').length, deletes);
    }
  } finally { globalThis.document = oldDocument; }
});

test('confirmation interpolates special preset names literally for update and overwrite', async () => {
  class Element {
    constructor() { this.value = ''; this.disabled = false; this.textContent = ''; this.dataset = {}; this.handlers = {}; this.options = []; }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    emit(name) { if (!this.disabled) this.handlers[name]?.(); }
    replaceChildren(...children) { this.options = children; }
    append(child) { this.options.push(child); }
  }
  const ids = ['comboPresetSelect', 'comboPresetName', 'comboPresetStatus', 'comboPresetSaveAs', 'comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete'];
  const el = Object.fromEntries(ids.map(id => [id, new Element()]));
  const oldDocument = globalThis.document;
  globalThis.document = { createElement: () => new Element() };
  const state = { proofread: true, resegment: false, bold: false, maxChars: 0, customPrompt: '', generateComparison: false };
  const confirms = [], calls = [];
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    const bridge = async (method, payload) => {
      calls.push({ method, payload });
      if (method === 'list_combo_presets') return { ok: true, presets: [{ name: '工作$&流', valid: true }] };
      if (method === 'get_combo_preset') return { ok: true, parameters: state };
      if (method === 'save_combo_preset' && !payload.overwrite) return { ok: false, code: 'combo_preset_exists' };
      return { ok: true, name: payload.name };
    };
    const p = createComboPresets({ $: id => el[id], t: key => `${key} {name}`, bridge, confirm: async value => { confirms.push(value); return true; }, parameters: () => ({ ...state }), apply: () => {}, changed: () => {} });
    p.activate(true); await tick();
    el.comboPresetSelect.value = '工作$&流'; el.comboPresetSelect.emit('change'); await tick();
    el.comboPresetUpdate.emit('click'); await tick();
    assert.equal(confirms.at(-1), 'combo_update_confirm 工作$&流');
    el.comboPresetSaveAs.emit('click'); await tick();
    assert.equal(confirms.at(-1), 'combo_overwrite 工作$&流');
    assert.equal(calls.at(-2).payload.name, '工作$&流');
  } finally { globalThis.document = oldDocument; }
});

test('editing the form does not cancel a pending preset list and actions start disabled', async () => {
  class Element {
    constructor() { this.value = ''; this.disabled = false; this.textContent = ''; this.dataset = {}; this.handlers = {}; this.options = []; }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    replaceChildren(...children) { this.options = children; }
    append(child) { this.options.push(child); }
  }
  const ids = ['comboPresetSelect', 'comboPresetName', 'comboPresetStatus', 'comboPresetSaveAs', 'comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete'];
  const elements = Object.fromEntries(ids.map(id => [id, new Element()]));
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: () => new Element() };
  let release;
  const state = { proofread: true, resegment: true, bold: false, maxChars: 0, customPrompt: '', generateComparison: false };
  try {
    const presets = createComboPresets({ $: id => elements[id], t: key => key, bridge: () => new Promise(resolve => { release = resolve; }), confirm: async () => true, parameters: () => ({ ...state }), apply: () => {}, changed: () => {} });
    for (const id of ['comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete']) assert.equal(elements[id].disabled, true);
    assert.equal(elements.comboPresetSaveAs.disabled, true);
    elements.comboPresetName.value = 'named';
    elements.comboPresetName.handlers.input();
    assert.equal(elements.comboPresetSaveAs.disabled, false);
    state.proofread = false; state.resegment = false;
    presets.edited();
    assert.equal(elements.comboPresetSaveAs.disabled, true);
    state.proofread = true; state.resegment = true;
    presets.edited();
    presets.activate(true);
    state.customPrompt = 'manual edit';
    presets.edited();
    release({ ok: true, presets: [{ name: 'one', valid: true }, { name: 'two', valid: true }] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(elements.comboPresetSelect.options.length, 3);
    assert.equal(state.customPrompt, 'manual edit');
  } finally { globalThis.document = originalDocument; }
});

test('list failure while editing reports failure and leaves selection empty', async () => {
  class Element {
    constructor() { this.value = ''; this.disabled = false; this.textContent = ''; this.dataset = {}; this.handlers = {}; this.options = []; }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    replaceChildren(...children) { this.options = children; }
    append(child) { this.options.push(child); }
  }
  const ids = ['comboPresetSelect', 'comboPresetName', 'comboPresetStatus', 'comboPresetSaveAs', 'comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete'];
  const el = Object.fromEntries(ids.map(id => [id, new Element()]));
  const oldDocument = globalThis.document;
  globalThis.document = { createElement: () => new Element() };
  let release;
  const state = { proofread: true, resegment: false, bold: false, maxChars: 0, customPrompt: '', generateComparison: false };
  try {
    const p = createComboPresets({ $: id => el[id], t: key => key, bridge: () => new Promise(resolve => { release = resolve; }), confirm: async () => true, parameters: () => ({ ...state }), apply: () => {}, changed: () => {} });
    p.activate(true);
    state.customPrompt = '手改'; p.edited();
    release({ ok: false }); await new Promise(resolve => setImmediate(resolve));
    assert.equal(el.comboPresetStatus.textContent, 'combo_preset_list_error');
    assert.equal(el.comboPresetSelect.value, '');
    assert.equal(el.comboPresetDelete.disabled, true);
    assert.equal(state.customPrompt, '手改');
  } finally { globalThis.document = oldDocument; }
});

test('preset selection never executes work and ignores an obsolete load', async () => {
  class Element {
    constructor() { this.value = ''; this.disabled = false; this.textContent = ''; this.dataset = {}; this.handlers = {}; this.options = []; }
    addEventListener(name, callback) { this.handlers[name] = callback; }
    emit(name) { this.handlers[name]?.(); }
    replaceChildren(...children) { this.options = children; }
    append(child) { this.options.push(child); }
  }
  const ids = ['comboPresetSelect', 'comboPresetName', 'comboPresetStatus', 'comboPresetSaveAs', 'comboPresetUpdate', 'comboPresetRename', 'comboPresetDelete'];
  const elements = Object.fromEntries(ids.map(id => [id, new Element()]));
  const originalDocument = globalThis.document;
  globalThis.document = { createElement: () => new Element() };
  let state = { proofread: true, resegment: true, bold: false, maxChars: 0, customPrompt: '', generateComparison: false };
  let saved = null;
  let resolveLoad;
  let applied = 0;
  let approved = true;
  const calls = [];
  const bridge = async (method, payload) => {
    calls.push(method);
    if (method === 'list_combo_presets') return { ok: true, presets: saved ? [{ name: 'preset', valid: true }] : [] };
    if (method === 'save_combo_preset') { saved = structuredClone(payload.parameters); return { ok: true, name: 'preset' }; }
    if (method === 'get_combo_preset') return new Promise(resolve => { resolveLoad = () => resolve({ ok: true, parameters: saved }); });
    throw new Error('unexpected action');
  };
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    const presets = createComboPresets({ $: id => elements[id], t: key => key, bridge, confirm: async () => approved, parameters: () => ({ ...state }), apply: value => { state = value; applied += 1; }, changed: () => {} });
    presets.activate(true);
    await tick();
    elements.comboPresetName.value = 'preset';
    elements.comboPresetSaveAs.emit('click');
    await tick();
    elements.comboPresetSelect.value = '';
    elements.comboPresetSelect.emit('change');
    await tick();
    elements.comboPresetSelect.value = 'preset';
    elements.comboPresetSelect.emit('change');
    await tick();
    state.customPrompt = 'manual edit';
    presets.edited();
    resolveLoad();
    await tick();
    assert.equal(applied, 0);
    assert.equal(state.customPrompt, 'manual edit');
    assert.equal(elements.comboPresetStatus.textContent, 'combo_preset_stale');
    approved = false;
    const loads = calls.filter(method => method === 'get_combo_preset').length;
    elements.comboPresetSelect.value = 'preset';
    elements.comboPresetSelect.emit('change');
    await tick();
    assert.equal(calls.filter(method => method === 'get_combo_preset').length, loads);
    assert.equal(state.customPrompt, 'manual edit');
    assert.ok(!calls.includes('run_llm_postprocess'));
  } finally {
    globalThis.document = originalDocument;
  }
});
