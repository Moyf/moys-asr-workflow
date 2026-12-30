import { writeEditorPreference } from '../boot/editor-preferences.js';
import { MaweState } from '../state/editor-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweAiSettings } from './editor-ai-settings.js';
import { aiLibrary } from './editor-ai-library.js';
import { wireLearning } from './editor-learning.js';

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
  const shareEdit = /** @type {HTMLInputElement} */ (el('personal-share-edit'));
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
    el('moy-sharing').textContent = tr(active.memory && active.hotwords ? '附带记忆和相关热词'
      : active.memory ? '发送时附带记忆' : active.hotwords ? '按需附带相关热词' : '未附带个人资料');
  }
  function count() {
    el('personal-count').textContent = field.value.length + ' / ' + field.maxLength;
    save.disabled = field.disabled || field.value.length > field.maxLength;
  }
  field.oninput = count;
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  dialog.onclose = () => {
    if (dialog.open) return;
    ticket++;
    field.value = '';
    save.onclick = null;
  };
  dialog.addEventListener('keydown', event => event.stopPropagation());
  el('personal-close').onclick = el('personal-cancel').onclick = () => { if (!saving) dialog.close(); };

  async function open(kind, addition = '', done = () => {}) {
    if (dialog.open) return;
    const request = ++ticket;
    const memory = kind === 'memory';
    field.maxLength = memory ? 2000 : 20000;
    const provider = MaweAiSettings.selectedProvider(undefined, 'chat');
    const edit = MaweAiSettings.selectedProvider();
    const scope = provider?.personalScope, editScope = edit?.personalScope;
    const separate = scope !== editScope;
    el('personal-share-label').textContent = tr(separate ? '问答时发送给此模型' : '随小墨问答和内置字幕处理发送给此模型');
    el('personal-edit-label').hidden = !separate;
    el('personal-edit-model').textContent = separate && edit ? MaweAiSettings.modelLabel(edit) : '';
    shareEdit.disabled = true;
    shareEdit.checked = false;
    el('personal-title').textContent = tr(memory ? '小墨的记忆' : '全局热词');
    el('personal-file').textContent = memory ? 'xiaomo/Memory.md' : 'xiaomo/global-hotwords.txt';
    el('personal-help').textContent = tr(memory
      ? '跨工程保存在本机。可以记录用户 ID、口癖、排版和剪辑偏好。请勿填写密钥。'
      : '每行一个词，可写成「[游戏] 芙宁娜 | 福宁娜」。转写只填标准写法，问答和校对只发送匹配的标准词。');
    field.placeholder = tr(memory ? '例如，我叫阿墨。保留“好家伙”，英文缩写用大写。' : '例如，达芬奇');
    el('personal-model').textContent = provider && MaweAiSettings.modelLabel(provider) || tr('请检查 AI 设置');
    field.disabled = share.disabled = save.disabled = true;
    share.checked = false;
    field.value = '';
    count();
    el('personal-suggest-field').hidden = !memory;
    suggest.checked = choices().suggest !== false;
    status.textContent = tr('正在读取…');
    dialog.showModal();
    try {
      const doc = await aiLibrary('get_' + kind);
      if (!dialog.open || ticket !== request) return;
      const lines = doc.text.split('\n');
      const append = addition && !lines.includes(addition);
      field.value = append ? [doc.text, addition].filter(Boolean).join('\n') : doc.text;
      field.disabled = false;
      share.disabled = !scope || !provider.model;
      shareEdit.disabled = !separate || !editScope || !edit?.model;
      shareEdit.checked = separate && !!editScope && personalRevisions(edit)[kind] === doc.revision;
      share.checked = !!scope && personalRevisions(provider)[kind] === doc.revision;
      count();
      status.textContent = addition ? tr(append ? '已填入草稿，确认写法后再保存。' : '这条内容已经记住了。') : '';
      field.focus();
      if (append) field.setSelectionRange(field.value.length - addition.length, field.value.length);
      field.scrollTop = field.scrollHeight;
      save.onclick = async () => {
        if (saving || !dialog.open || ticket !== request) return;
        if ((share.checked && scope !== MaweAiSettings.selectedProvider(undefined, 'chat')?.personalScope)
            || ((shareEdit.checked || (!separate && share.checked)) && editScope !== MaweAiSettings.selectedProvider()?.personalScope)) {
          status.textContent = tr('AI 配置已更新，请确认后重试。');
          return;
        }
        saving = true;
        field.disabled = suggest.disabled = shareEdit.disabled = share.disabled = save.disabled = true;
        try {
          const saved = await aiLibrary('save_' + kind, { text: field.value, revision: doc.revision });
          const next = choices();
          if (memory) next.suggest = suggest.checked;
          const scopes = [share.checked && scope, shareEdit.checked && editScope].filter(Boolean);
          if (saved.text && scopes.length) next[kind] = { scopes, revision: saved.revision };
          else delete next[kind];
          writeEditorPreference(pref, JSON.stringify(next));
          if (memory && !suggest.checked) learning.reset();
          dialog.close();
          done();
          changed();
          MaweHint.flashHint(tr('已保存到本机'), 'success');
        } catch (error) {
          status.textContent = tr(error.message);
        } finally {
          saving = field.disabled = suggest.disabled = save.disabled = false;
          share.disabled = !scope || !provider.model;
          shareEdit.disabled = !separate || !editScope || !edit?.model;
        }
      };
    } catch (error) {
      if (ticket === request) status.textContent = tr(error.message);
    }
  }

  for (const kind of kinds) el('moy-' + kind).onclick = () => open(kind);
  window.addEventListener('storage', event => {
    if (event.key !== pref) return;
    if (choices().suggest === false) learning.reset();
    changed();
  });
  const reset = () => {
    learning.reset();
    if (dialog.open && !saving) dialog.close();
  };
  MaweState.observeProjectLoad(reset);
  document.addEventListener('mawe:ai-enabled-changed', reset);
  return { render, open };
}
