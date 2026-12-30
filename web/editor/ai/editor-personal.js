import { writeEditorPreference } from '../boot/editor-preferences.js';
import { MaweState } from '../state/editor-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweAiSettings } from './editor-ai-settings.js';
import { aiLibrary } from './editor-ai-library.js';
import { wireLearning } from './editor-learning.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { hotwords, projectWords, setProjectWords, allowEpisodeWords, taskHotwordScope } from './editor-hotwords.js';

const pref = 'mawe.ai.personal';
const tr = message => MAWE_I18N.translateText(message);
const el = id => document.getElementById(id);
const kinds = ['memory', 'hotwords'];

function choices() {
  try {
    const value = JSON.parse(localStorage.getItem(pref));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }
  catch { return {}; }
}

// Only the approved version IDs are mirrored to WebView preferences. The
// server resolves their contents for each task, never from a project or chat.
export function personalRevisions(provider) {
  const result = {};
  if (!provider?.personalScope || !MaweAiSettings.aiEnabled()) return result;
  const saved = choices();
  for (const kind of kinds) {
    const entry = saved[kind];
    if (entry?.revision && (entry.scope === provider.personalScope
        || (Array.isArray(entry.scopes) && entry.scopes.includes(provider.personalScope)))) result[kind] = entry.revision;
  }
  return result;
}

export function wirePersonal(changed) {
  const dialog = /** @type {HTMLDialogElement} */ (el('personal-dialog'));
  const field = /** @type {HTMLTextAreaElement} */ (el('personal-text'));
  const share = /** @type {HTMLInputElement} */ (el('personal-share'));
  const suggest = /** @type {HTMLInputElement} */ (el('personal-suggest'));
  const save = /** @type {HTMLButtonElement} */ (el('personal-save'));
  const status = el('personal-status');
  const panel = el('personal-scope');
  const example = el('personal-example');
  example?.addEventListener('click', () => hotwords.fillExample(field));
  const picker = hotwords.picker(panel, field, {
    count: () => MAWE_I18N.t('ui.ai.topic.count'), missing: () => MAWE_I18N.t('ui.ai.topic.missing'),
    empty: () => MAWE_I18N.t('ui.ai.topic.empty'),
  });
  const episode = /** @type {HTMLInputElement} */ (el('personal-episode'));
  const episodeLabel = el('personal-episode-label');
  const shareEdit = /** @type {HTMLInputElement} */ (el('personal-share-edit'));
  function syncEpisode() {
    episodeLabel.hidden = panel.hidden || !picker.words.value.trim();
    episode.disabled = !share.checked && !shareEdit.checked;
  }
  picker.words.addEventListener('input', syncEpisode);
  share.onchange = syncEpisode;
  shareEdit.onchange = syncEpisode;
  let ticket = 0, saving = false;
  const learning = wireLearning(() => choices().suggest !== false, kinds => {
    const next = choices();
    for (const kind of kinds) delete next[kind];
    writeEditorPreference(pref, JSON.stringify(next));
    changed();
  });

  function render(purpose) {
    const active = personalRevisions(MaweAiSettings.selectedProvider(undefined, purpose));
    for (const kind of kinds) el('moy-' + kind).classList.toggle('is-shared', !!active[kind]);
    el('moy-sharing').textContent = (active.memory && active.hotwords ? MAWE_I18N.t('ui.ai.personal.both')
      : active.memory ? MAWE_I18N.t('ui.ai.personal.note') : active.hotwords ? MAWE_I18N.t('ui.ai.personal.terms') : MAWE_I18N.t('ui.ai.personal.off'));
  }
  function count() {
    if (example) example.hidden = !dialog.classList.contains('is-vocabulary') || field.disabled || !!field.value.trim();
    el('personal-count').textContent = field.value.length + ' / ' + field.maxLength;
    save.disabled = field.disabled || field.value.length > field.maxLength;
  }
  field.oninput = count;
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => {
    if (dialog.open) return;
    ticket++;
    field.value = '';
    picker.reset(null);
    episode.checked = false;
    save.onclick = null;
  };
  dialog.addEventListener('keydown', event => event.stopPropagation());
  el('personal-close').onclick = el('personal-cancel').onclick = () => { if (!saving) dialog.close(); };

  async function open(kind, addition = '', done = () => {}) {
    if (dialog.open) return;
    const request = ++ticket;
    const memory = kind === 'memory';
    const project = MaweBoot.DATA;
    dialog.classList.toggle('is-vocabulary', !memory);
    panel.hidden = episodeLabel.hidden = true;
    episode.checked = false;
    field.maxLength = memory ? 2000 : 20000;
    const provider = MaweAiSettings.selectedProvider(undefined, 'chat');
    const edit = MaweAiSettings.selectedProvider();
    const scope = provider?.personalScope, editScope = edit?.personalScope;
    const separate = scope !== editScope;
    el('personal-share-label').textContent = (separate ? MAWE_I18N.t('ui.ai.personal.chat.share') : MAWE_I18N.t('ui.ai.personal.share'));
    el('personal-edit-label').hidden = !separate;
    el('personal-edit-model').textContent = separate && edit ? MaweAiSettings.modelLabel(edit) : '';
    shareEdit.disabled = true;
    shareEdit.checked = false;
    el('personal-title').textContent = memory ? MAWE_I18N.t('ui.ai.personal.title') : MAWE_I18N.t('ui.ai.personal.words') + ' · ' + MAWE_I18N.t('ui.ai.topic.topic');
    el('personal-file').textContent = memory ? 'xiaomo/Memory.md' : 'xiaomo/global-hotwords.txt';
    el('personal-help').textContent = (memory
      ? MAWE_I18N.t('ui.ai.personal.help')
      : MAWE_I18N.t('ui.ai.topic.library'));
    field.placeholder = memory ? MAWE_I18N.t('ui.ai.personal.example') : hotwords.example;
    el('personal-model').textContent = provider && MaweAiSettings.modelLabel(provider) || MAWE_I18N.t('ui.ai.lab.check.settings');
    field.disabled = share.disabled = save.disabled = true;
    share.checked = false;
    field.value = '';
    count();
    el('personal-suggest-field').hidden = !memory;
    suggest.checked = choices().suggest !== false;
    status.textContent = MAWE_I18N.t('ui.ai.personal.loading');
    dialog.showModal();
    try {
      const doc = await aiLibrary('get_' + kind);
      if (!dialog.open || ticket !== request) return;
      field.value = doc.text;
      if (addition && !memory) field.value = hotwords.appendToLibrary(doc.text, [{ value: addition }]);
      if (addition && memory && !doc.text.split('\n').includes(addition)) {
        field.value = [doc.text, addition].filter(Boolean).join('\n');
      }
      const append = field.value !== doc.text;
      field.disabled = false;
      share.disabled = !scope || !provider.model;
      shareEdit.disabled = !separate || !editScope || !edit?.model;
      shareEdit.checked = separate && !!editScope && personalRevisions(edit)[kind] === doc.revision;
      share.checked = !!scope && personalRevisions(provider)[kind] === doc.revision;
      if (!memory && project && project === MaweBoot.DATA && !MaweState.projectLoadPending) {
        panel.hidden = false;
        picker.reset(projectWords());
        episode.checked = !!(taskHotwordScope(provider).words || taskHotwordScope(edit).words);
        syncEpisode();
      }
      count();
      status.textContent = addition ? (append ? MAWE_I18N.t('ui.ai.personal.draft') : MAWE_I18N.t('ui.ai.personal.same')) : '';
      field.focus();
      if (append) {
        const pos = memory ? field.value.length - addition.length : field.value.indexOf(addition);
        field.setSelectionRange(pos, pos + addition.length);
      }
      field.scrollTop = memory ? field.scrollHeight : 0;
      dialog.scrollTop = 0;
      save.onclick = async () => {
        if (saving || !dialog.open || ticket !== request) return;
        if ((share.checked && scope !== MaweAiSettings.selectedProvider(undefined, 'chat')?.personalScope)
            || ((shareEdit.checked || (!separate && share.checked)) && editScope !== MaweAiSettings.selectedProvider()?.personalScope)) {
          status.textContent = MAWE_I18N.t('ui.ai.settings.changed');
          return;
        }
        saving = true;
        panel.inert = episode.disabled = true;
        field.disabled = suggest.disabled = shareEdit.disabled = share.disabled = save.disabled = true;
        try {
          const saved = await aiLibrary('save_' + kind, { text: field.value, revision: doc.revision });
          const next = choices();
          if (memory) next.suggest = suggest.checked;
          const scopes = [share.checked && scope, shareEdit.checked && editScope].filter(Boolean);
          let changedProject = false;
          if (!panel.hidden && project === MaweBoot.DATA && !MaweState.projectLoadPending) {
            changedProject = setProjectWords(picker.read());
            allowEpisodeWords(episode.checked ? scopes : []);
          }
          if ((saved.text || (!panel.hidden && episode.checked && picker.words.value.trim())) && scopes.length)
            next[kind] = { scopes, revision: saved.revision };
          else delete next[kind];
          writeEditorPreference(pref, JSON.stringify(next));
          if (memory && !suggest.checked) learning.reset();
          dialog.close();
          done();
          changed();
          MaweHint.flashHint((changedProject ? MAWE_I18N.t('ui.ai.topic.changed') : MAWE_I18N.t('ui.ai.jev.saved')), 'success');
        } catch (error) {
          status.textContent = tr(error.message);
        } finally {
          saving = field.disabled = suggest.disabled = save.disabled = false;
          share.disabled = !scope || !provider.model;
          shareEdit.disabled = !separate || !editScope || !edit?.model;
          panel.inert = false;
          syncEpisode();
        }
      };
    } catch (error) {
      if (ticket === request) status.textContent = tr(error.message);
    }
  }

  for (const kind of kinds) el('moy-' + kind).onclick = () => open(kind);
  el('project-topic-open').onclick = () => open('hotwords');
  window.addEventListener('storage', event => {
    if (event.key !== pref) return;
    if (choices().suggest === false) learning.reset();
    changed();
  });
  const reset = () => {
    allowEpisodeWords([]);
    learning.reset();
    if (dialog.open && !saving) dialog.close();
  };
  MaweState.observeProjectLoad(reset);
  document.addEventListener('mawe:ai-enabled-changed', reset);
  return { render, open };
}
