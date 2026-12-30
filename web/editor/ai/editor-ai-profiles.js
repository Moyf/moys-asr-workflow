import { MaweAiSettings } from './editor-ai-settings.js';
import { reasoningChoices, syncReasoningSelect } from '../../shared/llm-reasoning.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';

// Only the three task-specific fields are saved. Never copy a key or change
// the shared provider while browsing models for another purpose.
export function wireAiProfiles() {
  const field = id => document.getElementById('ai-purpose' + id);
  const purpose = /** @type {HTMLSelectElement} */ (field(''));
  const provider = /** @type {HTMLSelectElement} */ (field('-provider'));
  const effort = /** @type {HTMLSelectElement} */ (field('-effort'));
  const model = /** @type {HTMLInputElement} */ (field('-model'));
  const save = /** @type {HTMLButtonElement} */ (field('-save'));
  const refresh = /** @type {HTMLButtonElement} */ (field('-refresh'));
  const status = field('-status'), list = field('-list');
  const drafts = new Map();
  let busy = false, catalog;
  const settings = () => MaweAiSettings.serverSettings;
  const entry = () => settings()?.providers?.find(item => item.id === (provider.value || settings().providerId));
  function sync(saved = undefined, changed = false) {
    const item = entry();
    if (!item) {
      model.disabled = effort.disabled = refresh.disabled = save.disabled = true;
      status.textContent = MAWE_I18N.t('ui.ai.lab.check.settings');
      return;
    }
    const choices = reasoningChoices(item.id, item.baseUrl, model.value, catalog?.efforts);
    syncReasoningSelect(effort, choices, saved, changed);
    model.disabled = effort.disabled = refresh.disabled = busy || !provider.value;
    save.disabled = busy || Boolean(provider.value && !model.value.trim());
    status.textContent = [item.label, item.baseUrl, item.apiKeyRequired && !item.hasApiKey ? MAWE_I18N.t('ui.no.key.configured') : ''].filter(Boolean).join(' · ');
  }
  function loadModel(profile = null) {
    catalog = null;
    list.replaceChildren();
    const item = entry();
    model.value = profile?.model ?? item?.model ?? '';
    sync(profile?.reasoningMode ?? item?.reasoningMode);
  }
  function render() {
    if (busy || !settings()) return;
    const key = purpose.value;
    const profile = drafts.has(key) ? drafts.get(key) : settings().profiles?.[key];
    provider.replaceChildren(new Option(MAWE_I18N.t('ui.ai.personal.inherit'), ''),
      ...(settings().providers || []).map(item => new Option(item.label, item.id)));
    provider.value = profile?.providerId || '';
    effort.replaceChildren(...Array.from(document.querySelectorAll('#ai-reasoning-select option'), item => item.cloneNode(true)));
    loadModel(profile);
    if (profile?.invalid) status.textContent = MAWE_I18N.t('ui.ai.personal.invalid.profile');
  }
  function rememberDraft() {
    drafts.set(purpose.value, provider.value ? {
      providerId: provider.value, model: model.value.trim(), reasoningMode: effort.value,
    } : null);
  }
  async function request(saving) {
    if (busy) return;
    busy = true;
    for (const control of [purpose, provider, model, effort, save, refresh]) control.disabled = true;
    let message = '';
    try {
      if (saving) {
        rememberDraft();
        await MaweAiSettings.saveSettings({ purpose: purpose.value, profile: drafts.get(purpose.value) });
        drafts.delete(purpose.value);
        message = MAWE_I18N.t('ui.ai.jev.saved');
      } else {
        catalog = await MaweAiSettings.modelCatalog(provider.value);
        list.replaceChildren(...catalog.models.map(id => new Option(id, id)));
        message = MAWE_I18N.t('ui.ai.personal.pulled') + ' · ' + catalog.models.length;
      }
    } catch (error) { message = error.message; }
    finally {
      busy = purpose.disabled = provider.disabled = false;
      if (saving) render();
      else sync();
      status.textContent = message;
    }
  }
  purpose.onchange = render;
  provider.onchange = () => { loadModel(); rememberDraft(); };
  model.oninput = () => { sync(undefined, true); rememberDraft(); };
  effort.onchange = rememberDraft;
  save.onclick = () => request(true);
  refresh.onclick = () => request(false);
  document.addEventListener('mawe:ai-settings-updated', () => {
    if (!drafts.has(purpose.value)) render();
  });
}
