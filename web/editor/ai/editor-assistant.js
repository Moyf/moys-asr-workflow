import { writeEditorPreference } from '../boot/editor-preferences.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweState } from '../state/editor-state.js';
import { MaweSettingsPanels } from '../ui/editor-settings-panels.js';
import { MaweHint } from '../ui/editor-hint.js';
import { openAgentTask } from '../io/editor-agent-bridge.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweAiSettings } from './editor-ai-settings.js';
import { MaweAiTasks } from './editor-ai-tasks.js';
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';
import { MaweAiStructureTasks } from './editor-ai-structure-tasks.js';
import { projectAiContext } from './editor-project-context.js';
import { aiLibrary } from './editor-ai-library.js';
import { personalRevisions, wirePersonal } from './editor-personal.js';
import { taskHotwordScope } from './editor-hotwords.js';
import { runCombo } from './editor-ai-combo.js';
import { wireFullCheck } from './editor-full-check.js';
import { MaweDom } from '../ui/editor-dom.js';
import { openTextProcessModal } from '../cues/editor-text-process.js';

const el = id => document.getElementById('moy-' + id);
const input = id => /** @type {HTMLInputElement} */ (el(id));
const button = id => /** @type {HTMLButtonElement} */ (el(id));
const text = (id, value) => { el(id).textContent = value; };
const notify = error => text('status', MAWE_I18N.feedback(error));
const modes = {
  check: () => [],
  chat: () => [MAWE_I18N.t('ui.ai.lab.chat.question'), MAWE_I18N.t('ui.ai.lab.chat.send'), MAWE_I18N.t('ui.ai.lab.chat.example')],
  edit: () => [MAWE_I18N.t('ui.ai.lab.edit.instruction'), MAWE_I18N.t('ui.ai.lab.edit.suggest'), MAWE_I18N.t('ui.ai.lab.edit.example')],
  combo: () => [MAWE_I18N.t('ui.ai.lab.combo.extra'), MAWE_I18N.t('ui.ai.lab.combo.run'), MAWE_I18N.t('ui.ai.lab.combo.example')],
};

export function wireMoyAssistant(openSettings) {
  const dialog = el('dialog');
  const master = /** @type {HTMLInputElement} */ (document.getElementById('ai-feature-toggle'));
  if (!dialog) return () => {};
  const editor = /** @type {HTMLTextAreaElement} */ (el('input'));
  const preset = /** @type {HTMLSelectElement} */ (el('preset'));
  const tabs = /** @type {NodeListOf<HTMLButtonElement>} */ (dialog.querySelectorAll('[data-moy-mode]'));
  const quick = /** @type {NodeListOf<HTMLButtonElement>} */ (dialog.querySelectorAll('[data-moy-run]'));
  const check = wireFullCheck(close, modelScope);
  const personal = wirePersonal(() => {
    // Replies or cached suggestions can reflect earlier private context.
    if (scopeKey && scopeKey !== modelScope()) {
      scopeKey = modelScope();
      version++;
      pending = false;
      history = [];
      renderChat();
      check.reset();
    }
    personal.render(mode === 'chat' ? 'chat' : 'edit');
  });
  const modeKey = 'mawe.ai.assistant.mode';
  let mode = 'edit', targets = [], cues = [], binding = null;
  try {
    const saved = localStorage.getItem(modeKey);
    if (Object.hasOwn(modes, saved)) mode = saved;
  } catch { /* Keep the in-memory tab when storage is unavailable. */ }
  let history = [], scopeKey = '', draft = { chat: '', edit: '', combo: '', check: '' };
  let pending = false, comparison = true, version = 0, presetRead = 0;
  function syncAssistant() {
    const enabled = MaweAiSettings.aiEnabled();
    if (master) master.checked = enabled;
    button('assistant').hidden = !enabled;
    if (button('assistant').hidden) { check.reset(); close(); }
  }
  document.addEventListener('mawe:ai-enabled-changed', syncAssistant);
  syncAssistant();
  // Allow for a running task and pending reviews at the same time.
  new ResizeObserver(([entry]) => {
    document.body.style.setProperty('--moy-dock-height', Math.ceil(entry.contentRect.height) + 'px');
  }).observe(el('dock'));

  function renderChat() {
    const list = el('messages');
    list.replaceChildren();
    for (const entry of history) {
      const message = document.createElement('p');
      message.dataset.role = entry.role;
      message.textContent = entry.text;
      list.append(message);
      if (entry.action) {
        const action = entry.action;
        const control = document.createElement('button');
        control.type = 'button';
        control.className = 'moy-chat-action';
        const withinSelection = action.scope === 'selection';
        control.textContent = action.type === 'find' ? MAWE_I18N.t('ui.ai.personal.tool.find') + ' · ' + action.find
          : (withinSelection ? MAWE_I18N.t('ui.ai.personal.tool.selection') : MAWE_I18N.t('ui.ai.personal.tool.all')) + ' · ' + action.find + ' → ' + action.replacement;
        control.onclick = () => {
          if (MaweState.projectLoadPending || !MaweAiSettings.aiEnabled()) return;
          if (action.type === 'find') {
            close();
            MaweDom.searchEl.value = action.find;
            MaweDom.searchEl.dispatchEvent(new Event('input', { bubbles: true }));
            MaweDom.searchEl.focus();
            return;
          }
          const indices = [...MaweState.selection.indices('main')];
          if (withinSelection && !indices.length) { text('status', MAWE_I18N.t('ui.ai.lab.selection.empty')); return; }
          close();
          void openTextProcessModal({ replaceSelection: withinSelection ? indices : undefined, replacementDraft: action });
        };
        list.append(control);
      }
      if (entry.references?.length) {
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = MAWE_I18N.t('ui.ai.lab.chat.guides');
        details.append(summary);
        for (const ref of entry.references) {
          const heading = document.createElement('strong');
          heading.textContent = ref.section;
          const excerpt = document.createElement('div');
          excerpt.textContent = ref.text;
          details.append(heading, excerpt);
        }
        list.append(details);
      }
    }
    list.scrollTop = list.scrollHeight;
    button('clear-chat').hidden = !history.length;
    el('examples').hidden = Boolean(history.length);
  }
  function reset() {
    version++;
    history = [];
    draft = { chat: '', edit: '', combo: '', check: '' };
    editor.value = '';
    pending = false;
    scopeKey = '';
    binding = null;
    preset.value = '';
    input('preset-name').value = '';
    el('save-fields').hidden = true;
    renderChat();
  }
  function update() {
    showModel();
    personal.render(mode === 'chat' ? 'chat' : 'edit');
    const checking = mode === 'check';
    dialog.dataset.mode = mode;
    for (const selector of ['.moy-input', '#moy-disclosure', '#moy-status', '#moy-submit']) {
      dialog.querySelector(selector).toggleAttribute('hidden', checking);
    }
    button('context').hidden = mode === 'chat' || checking;
    dialog.querySelector('.moy-scope').toggleAttribute('hidden', mode === 'chat' || checking);
    const enabled = cues.length > 0 && cues.length <= 80;
    tabs.forEach(tab => tab.setAttribute('aria-pressed', String(tab.dataset.moyMode === mode)));
    for (const key of Object.keys(modes)) el(key).hidden = mode !== key;
    quick.forEach(control => {
      const independent = ['ai-proofread', 'ai-bold', 'ai-translate'].includes(control.dataset.moyRun);
      control.disabled = pending || !cues.length || cues.length > (independent ? 800 : 80);
    });
    if (checking) return;
    const share = mode !== 'chat' && Boolean(projectAiContext());
    const [question, submit, placeholder] = modes[mode]();
    text('question-label', question);
    editor.placeholder = placeholder;
    editor.disabled = pending;
    for (const example of el('examples').querySelectorAll('button')) example.disabled = pending || Boolean(editor.value.trim());
    const chat = mode === 'chat';
    button('submit').disabled = pending || (!enabled && !chat);
    button('clear-chat').disabled = pending;
    button('submit').setAttribute('aria-label', pending ? MAWE_I18N.t('ui.ai.lab.chat.wait') : submit);
    el('max-field').hidden = !input('resegment').checked;
    el('disclosure').textContent = chat
      ? MAWE_I18N.t('ui.ai.lab.chat.privacy')
      : MAWE_I18N.t('ui.ai.lab.edit.privacy')
        + ' ' + (share ? MAWE_I18N.t('ui.ai.lab.context.on') : MAWE_I18N.t('ui.ai.lab.context.off'));
    if (!chat && cues.length > 80) text('status', MAWE_I18N.t('ui.ai.lab.selection.limit'));
    else if (!enabled && !chat) text('status', MAWE_I18N.t('ui.ai.lab.selection.empty'));
  }
  function switchMode(next) {
    draft[mode] = editor.value;
    if (mode !== next) {
      mode = next;
      try { writeEditorPreference(modeKey, mode); } catch { /* Session only. */ }
    }
    editor.value = draft[mode];
    text('status', '');
    update();
    if (mode === 'check') check.open();
    else if (mode === 'combo') void refreshPresets(preset.value);
    else editor.focus();
  }
  function parameters() {
    return { proofread: input('proofread').checked, resegment: input('resegment').checked,
      bold: input('bold').checked, maxChars: input('max').valueAsNumber || 0,
      customPrompt: editor.value.trim(), generateComparison: comparison };
  }
  async function refreshPresets(selected) {
    const ticket = ++presetRead;
    try {
      const { presets } = await aiLibrary('list_combo_presets');
      if (ticket !== presetRead) return;
      preset.replaceChildren(new Option(MAWE_I18N.t('ui.ai.lab.preset.choose'), ''));
      for (const item of presets) {
        const option = new Option(item.name, item.name);
        option.dataset.aiPreviewContent = '';
        option.disabled = !item.valid;
        preset.add(option);
      }
      preset.value = selected;
    } catch (error) { notify(error); }
  }
  preset.addEventListener('change', async () => {
    const name = preset.value;
    const ticket = ++presetRead;
    if (!name) return;
    try {
      const { parameters: saved } = await aiLibrary('get_combo_preset', { name });
      if (ticket !== presetRead || dialog.hidden || mode !== 'combo') return;
      for (const key of ['proofread', 'resegment', 'bold']) input(key).checked = saved[key];
      input('max').value = saved.maxChars;
      editor.value = saved.customPrompt;
      comparison = saved.generateComparison;
      input('preset-name').value = name;
      text('status', '');
      update();
    } catch (error) { notify(error); }
  });
  button('preset-save').onclick = () => {
    el('save-fields').hidden = !el('save-fields').hidden;
    if (!el('save-fields').hidden) input('preset-name').focus();
  };
  button('preset-confirm').onclick = async () => {
    const name = input('preset-name').value.trim();
    if (!name) { text('status', MAWE_I18N.t('ui.ai.lab.preset.name')); return; }
    const data = { name, parameters: parameters() };
    try {
      let saved = await aiLibrary('save_combo_preset', data);
      if (saved.code === 'exists') {
        if (!window.confirm(MAWE_I18N.t('ui.ai.lab.preset.overwrite'))) return;
        saved = await aiLibrary('save_combo_preset', { ...data, overwrite: true });
      }
      await refreshPresets(saved.name);
      el('save-fields').hidden = true;
      text('status', MAWE_I18N.t('ui.ai.lab.preset.saved'));
    } catch (error) { notify(error); }
  };
  input('resegment').onchange = update;
  tabs.forEach(tab => { tab.onclick = () => switchMode(tab.dataset.moyMode); });
  editor.addEventListener('input', () => {
    if (mode === 'chat') update();
  });
  for (const example of el('examples').querySelectorAll('button')) {
    example.onclick = () => {
      if (!pending && !editor.value.trim()) editor.value = example.textContent;
      update();
      editor.focus();
    };
  }
  button('context').onclick = () => { close(); MaweSettingsPanels.openEditorSettingsAtTab('editor-settings-tab-project-ai'); };
  button('model').onclick = button('settings').onclick = () => { close(); openSettings(); };
  button('clear-chat').onclick = () => { history = []; renderChat(); };
  button('close').onclick = () => close();
  function close() {
    if (dialog.hidden) return;
    const restore = dialog.contains(document.activeElement);
    selectionObserver.disconnect();
    dialog.hidden = true;
    button('assistant').setAttribute('aria-expanded', 'false');
    presetRead++;
    if (restore && !button('assistant').hidden) button('assistant').focus({ preventScroll: true });
  }
  const current = () => binding && MaweAiTextTasks.taskContextCurrent(binding) && cues.every(cue => {
    const active = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[cue.index];
    return active === cue.segment && active.text === cue.text;
  });
  const ready = () => {
    if (current()) return true;
    text('status', MAWE_I18N.t('ui.ai.lab.assistant.changed'));
    return false;
  };
  quick.forEach(control => {
    control.onclick = () => {
      if (!ready()) return;
      const kind = control.dataset.moyRun;
      close();
      if (kind === 'ai-suggest-split') MaweAiStructureTasks.runSuggestSplit(targets);
      else if (kind === 'align') MaweAiStructureTasks.runTimecodeItems(targets, true);
      else if (kind === 'external') {
        const track = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
        openAgentTask(cues.map(c => ({ track_id: track.id, segment_id: c.segmentId })), editor.value.trim());
      } else MaweAiTextTasks.runTextTask(kind, targets);
    };
  });
  async function submit() {
    if (mode === 'check' || pending || button('submit').disabled || (mode !== 'chat' && !ready())) return;
    const question = editor.value.trim();
    const remember = mode === 'chat' && question.match(/^(?:(?:请|請)?(?:帮我|幫我)?(?:记住|記住)[：:，,]?|remember(?:[：:]|\s)|覚えて[：:])\s*(.+)$/isu);
    if (remember && remember[1].trim()) {
      void personal.open('memory', '- ' + remember[1].trim(), () => {
        draft.chat = '';
        editor.value = '';
        update();
      });
      return;
    }
    if (mode === 'chat' && /^(?:(?:请|請)?(?:帮我|幫我)?(?:检查|檢查)(?:一下)?(?:全部|所有|全片)?字幕|全[盘盤](?:字幕)?(?:检查|檢查)|(?:please )?check (?:all |my )?subtitles|字幕をチェック)[。！!.]?$/iu.test(question)) {
      editor.value = '';
      switchMode('check');
      tabs.forEach(tab => { if (tab.dataset.moyMode === 'check') tab.focus(); });
      return;
    }
    if (mode !== 'combo' && !question) { editor.focus(); return; }
    if (mode === 'combo') {
      const options = parameters();
      if (!options.proofread && !options.resegment && !options.bold) { text('status', MAWE_I18N.t('ui.ai.lab.combo.none')); return; }
      if (options.resegment && !input('max').checkValidity()) { input('max').reportValidity(); return; }
      close();
      runCombo(cues, options).catch(error => MaweHint.flashHint(error.message, 'invalid'));
      return;
    }
    if (mode === 'edit') {
      close();
      MaweAiTextTasks.runTextTask('ai-instruct', targets, { instruction: question });
      return;
    }
    const token = version;
    pending = true;
    text('status', '');
    update();
    try {
      const payload = { question, history: history.slice(-8).map(({ role, text }) => ({ role, text })) };
      const result = await MaweAiTasks.begin('ai-chat', payload, 'AI 助手 小墨同学');
      if (version !== token) return;
      history = [...history, { role: 'user', text: question },
        { role: 'assistant', text: String(result.answer), references: result.references, action: result.action }].slice(-32);
      draft.chat = '';
      if (mode === 'chat') editor.value = '';
      renderChat();
      if (dialog.hidden) MaweHint.flashHint(MAWE_I18N.t('ui.ai.lab.assistant.reply'), 'success');
    } catch (error) {
      if (version === token) notify(error);
    } finally {
      if (version === token) { pending = false; update(); }
    }
  }
  button('submit').onclick = submit;
  dialog.addEventListener('keydown', event => {
    event.stopPropagation();
    if (!event.isComposing && event.key === 'Escape') {
      event.preventDefault();
      close();
      return;
    }
    if (!event.isComposing && (event.ctrlKey || event.metaKey) && event.key === 'Enter' && event.target === editor) {
      event.preventDefault();
      void submit();
    }
  });
  function modelScope() {
    return JSON.stringify(['chat', 'edit'].map(purpose => {
      const item = MaweAiSettings.selectedProvider(undefined, purpose);
      const revisions = personalRevisions(item);
      return [item?.id, item?.model, item?.baseUrl, item?.reasoningMode, revisions, revisions.hotwords && taskHotwordScope(item)];
    }));
  }
  function showModel() {
    const item = MaweAiSettings.selectedProvider(undefined, mode === 'chat' ? 'chat' : 'edit');
    el('model-name').textContent = item && MaweAiSettings.modelLabel(item) || MAWE_I18N.t('ui.ai.lab.check.settings');
  }
  document.addEventListener('mawe:ai-settings-updated', () => {
    if (dialog.hidden) return;
    showModel();
    const next = modelScope();
    if (scopeKey === next) return;
    if (mode === 'check') check.open();
    // Keep unsent input but never carry a conversation to a different endpoint.
    scopeKey = next;
    version++;
    pending = false;
    history = [];
    renderChat();
    update();
    text('status', MAWE_I18N.t('ui.ai.settings.changed'));
  });
  function bindSelection(indices, follow = false) {
    targets = [...indices].sort((a, b) => a - b);
    cues = MaweAiTextTasks.collectTaskCues(targets);
    const key = modelScope();
    if (scopeKey && scopeKey !== key) reset();
    if (follow && mode !== 'chat') text('status', '');
    scopeKey = key;
    binding = MaweAiTextTasks.captureTaskContext();
    el('count').textContent = MAWE_I18N.t('ui.ai.lab.selected') + ' · ' + cues.length;
    showModel();
    el('excerpt').textContent = cues.slice(0, 3).map(cue => cue.text).join('\n').slice(0, 220)
      + (cues.length > 3 ? '…' : '');
  }
  // The editor refreshes this counter even when a different selection has the
  // same size. Observe only while visible, without polling the waveform.
  const selectionObserver = new MutationObserver(() => {
    if (dialog.hidden || MaweState.projectLoadPending) return;
    bindSelection(MaweState.selection.indices('main'), true);
    if (mode === 'check') check.selectionChanged();
    update();
  });
  const open = (indices = MaweState.selection.indices('main'), initialMode = mode) => {
    if (!MaweAiSettings.aiEnabled()) { openSettings(); return; }
    bindSelection(indices);
    dialog.hidden = false;
    button('assistant').setAttribute('aria-expanded', 'true');
    selectionObserver.observe(document.getElementById('sel-count'), { childList: true });
    switchMode(initialMode);
    if (initialMode === 'combo') preset.focus();
  };
  button('assistant').onclick = () => dialog.hidden ? open() : close();
  MaweState.observeProjectLoad(() => { check.reset(); close(); reset(); });
  return open;
}
