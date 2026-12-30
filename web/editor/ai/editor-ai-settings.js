import { fillBatchSettings, readBatchSettings } from '../../shared/llm-batches.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { reasoningChoices, syncReasoningSelect } from '../../shared/llm-reasoning.js';
// AI 设置：编辑器侧供应商/模型/密钥面板与 /api/ai/settings 读写。
// 后端（maw.editor_ai）与 Launcher 工具箱共享同一份 .env 配置，改一处两边
// 同步；api_key 只保存、只以掩码回显，本模块不持有密钥原文。file:// 打开
// 时无 requestToken，AI 服务端能力整体不可用，这里提供统一可用性判断。
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweSettings } from '../state/editor-settings.js';

export let MaweAiSettings;

export function initMaweAiSettings() {



  const AI_SETTINGS_URL = '/api/ai/settings';
  const AI_MODELS_URL = '/api/ai/models';



  // 最近一次 GET/POST /api/ai/settings 返回的设置视图（含 providers 列表）。
  let serverSettings = null;
  let loadPromise = null;
  let revision = 0;
  let draft = false;

  function selectedProvider(settings = serverSettings, purpose = 'edit') {
    const profile = settings?.profiles?.[purpose];
    if (profile?.invalid) return undefined;
    const provider = settings?.providers?.find(item => item.id === (profile?.providerId || settings.providerId));
    return profile && provider ? { ...provider, ...profile } : provider;
  }

  function modelLabel(item = selectedProvider()) {
    return item?.model ? [item.label || item.id, item.model].join(' · ') : '';
  }

  function decisionLabel(config) {
    const item = serverSettings?.providers?.find(provider => provider.id === config.provider);
    return (item?.label || (config.provider === 'bailian' ? 'Alibaba Cloud' : 'TypeSafe')) + ' · ' + config.model;
  }

  function acceptSettings(body) {
    serverSettings = body;
    document.dispatchEvent?.(new CustomEvent('mawe:ai-settings-updated'));
    return body;
  }



  // Server preferences survive new WebView profiles and changing localhost ports.
  const config = MaweBoot.SERVER_CONFIG;
  if (typeof config?.aiPreferences?.aiEnabled === 'boolean') {
    MaweSettings.EDITOR_SETTINGS.aiEnabled = config.aiPreferences.aiEnabled;
  }
  let preferenceWrite = Promise.resolve();
  function savePreference(name, value) {
    const patch = { [name]: value };
    MaweSettings.updateEditorSettings(patch);
    if (!config?.settingsUrl || !config.requestToken) return;
    preferenceWrite = preferenceWrite.then(async () => {
      const response = await MaweHost.server.fetch(config.settingsUrl, {
        method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestToken: config.requestToken, aiPreferences: patch }),
      });
      if (!response.ok || !(await response.json()).ok) throw new Error();
    }).catch(() => { document.dispatchEvent(new Event('mawe:ai-preference-error')); });
  }

  function aiEnabled() {
    return MaweSettings.EDITOR_SETTINGS.aiEnabled === true;
  }


  function serverAvailable() {
    return Boolean(MaweBoot.SERVER_CONFIG?.requestToken);
  }


  function ensureServerAvailable() {
    if (serverAvailable()) return;
    throw new Error('AI 功能仅在本地服务器版编辑器可用（当前通过 file:// 打开）');
  }


  async function fetchSettings({ force = false } = {}) {
    if (!serverAvailable()) return null;
    if (serverSettings && !force) return serverSettings;
    if (loadPromise && !force) return loadPromise;
    const request = ++revision;
    loadPromise = MaweHost.server.fetch(AI_SETTINGS_URL, { cache: 'no-store' })
      .then(async (response) => {
        const body = await response.json();
        if (!response.ok || !body?.ok) throw new Error(MAWE_I18N.feedback(body) || `读取 AI 设置失败（HTTP ${response.status}）`);
        return body;
      })
      .then((body) => {
        if (request !== revision) return loadPromise || serverSettings;
        return acceptSettings(body);
      })
      .finally(() => { if (request === revision) loadPromise = null; });
    return loadPromise;
  }


  // 保存设置；payload 缺省字段不覆盖服务端现值（apiKey=null 表示保留密钥）。
  async function saveSettings(payload = {}) {
    ensureServerAvailable();
    const response = await MaweHost.server.fetch(AI_SETTINGS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken, ...payload }),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok) {
      throw new Error(MAWE_I18N.feedback(body) || `保存 AI 设置失败（HTTP ${response.status}）`);
    }
    ++revision;
    loadPromise = null;
    if (!('jev' in payload || 'purpose' in payload)) draft = false;
    return acceptSettings(body);
  }


  // 拉取供应商的可用模型列表（OpenAI 兼容 /models）；失败抛可读错误。
  async function modelCatalog(providerId) {
    ensureServerAvailable();
    const response = await MaweHost.server.fetch(AI_MODELS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken, providerId }),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body?.ok) {
      throw new Error(MAWE_I18N.feedback(body) || `拉取模型列表失败（HTTP ${response.status}）`);
    }
    const models = Array.isArray(body.models) ? body.models : [];
    return { models, efforts: body.reasoningEfforts };
  }

  async function fetchModels(providerId = null) {
    const url = field('ai-base-url-input')?.value.trim();
    catalog = { providerId, url, ...await modelCatalog(providerId) };
    syncReasoning();
    return catalog.models;
  }



  const element = (id) => document.getElementById(id);
  const field = (id) => /** @type {HTMLInputElement | HTMLSelectElement | null} */ (element(id));


  function apiKeyStatusText(entry) {
    if (!entry) return '';
    if (entry.hasApiKey) return `已保存：${entry.maskedApiKey}`;
    if (entry.apiKeyRequired) return '未配置密钥';
    return '该供应商可免密钥访问';
  }


  let catalog;
  function syncReasoning(saved = undefined, modelChanged = false) {
    const select = element('ai-reasoning-select');
    if (!select) return;
    const id = field('ai-provider-select')?.value;
    const url = field('ai-base-url-input')?.value.trim();
    const model = field('ai-model-input')?.value || '';
    const current = catalog && catalog.providerId === id && catalog.url === url;
    const choices = reasoningChoices(id, url, model, current ? catalog.efforts : null);
    syncReasoningSelect(select, choices, saved, modelChanged);
    const note = element('ai-reasoning-note');
    if (note) note.hidden = choices.source !== 'manual';
  }

  // 按供应商切换时展示该槽位的配置；只改表单，点「保存设置」才写入。
  // 未提交的密钥不跨供应商：切换即清空，避免 A 的密钥被保存进 B 并发往 B 地址。
  function applyProviderSelection(providerId, refreshGlobal = false) {
    const data = serverSettings;
    if (!data) return;
    const entry = (data.providers || []).find((provider) => provider.id === providerId) || null;
    clearApiKeyInput();
    const baseUrlInput = field('ai-base-url-input');
    const modelInput = field('ai-model-input');
    if (baseUrlInput) baseUrlInput.value = entry?.baseUrl || '';
    if (modelInput) modelInput.value = entry?.model || '';
    if (catalog?.providerId !== providerId || catalog?.url !== entry?.baseUrl) catalog = null;
    fillModelDatalist(catalog?.models || []);
    syncReasoning(entry?.reasoningMode || 'off');
    const batchLabels = {
      ai_batch_count: MAWE_I18N.t('ui.ai.batch.count', '{n}'),
      ai_batch_serial: MAWE_I18N.t('ui.ai.batch.serial'),
      ai_batch_inherit: MAWE_I18N.t('ui.ai.batch.inherit'),
    };
    fillBatchSettings(entry, id => batchLabels[id], refreshGlobal);
    const keyStatus = element('ai-api-key-status');
    if (keyStatus) keyStatus.textContent = apiKeyStatusText(entry);
  }


  // 用服务端当前值填充整个面板（供应商下拉 + 各输入框 + 密钥状态）。
  function fillSettingsPanel() {
    const data = serverSettings;
    if (!data) return;
    const select = element('ai-provider-select');
    if (select) {
      select.innerHTML = '';
      for (const provider of data.providers || []) {
        const option = document.createElement('option');
        option.value = provider.id;
        option.textContent = provider.label;
        option.selected = provider.id === data.providerId;
        select.appendChild(option);
      }
    }
    applyProviderSelection(data.providerId, true);
  }


  // 读取面板当前表单值；空 API Key 转成 null 表示「保持现值不变」。
  function readFormValues() {
    const apiKey = String(field('ai-api-key-input')?.value || '').trim();
    return {
      providerId: String(field('ai-provider-select')?.value || '').trim(),
      baseUrl: String(field('ai-base-url-input')?.value || '').trim(),
      model: String(field('ai-model-input')?.value || '').trim(),
      reasoningMode: String(field('ai-reasoning-select')?.value || '').trim(),
      ...readBatchSettings(),
      apiKey: apiKey || null,
    };
  }


  function clearApiKeyInput() {
    const input = field('ai-api-key-input');
    if (input) input.value = '';
  }


  // 把模型列表写入 datalist；去重并跳过非法值。
  function fillModelDatalist(models) {
    const datalist = element('ai-model-datalist');
    if (!datalist) return;
    datalist.innerHTML = '';
    for (const model of models) {
      if (typeof model !== 'string' || !model.trim()) continue;
      const option = document.createElement('option');
      option.value = model.trim();
      datalist.appendChild(option);
    }
  }


  MaweAiSettings = Object.freeze({
    selectedProvider,
    modelLabel,
    decisionLabel,
    markEdited() { draft = true; },
    get hasDraft() { return draft; },
    aiEnabled, savePreference, flushPreferences: () => preferenceWrite,
    serverAvailable,
    ensureServerAvailable,
    fetchSettings,
    saveSettings,
    fetchModels,
    modelCatalog,
    fillSettingsPanel,
    applyProviderSelection,
    syncReasoning,
    readFormValues,
    clearApiKeyInput,
    fillModelDatalist,
    get serverSettings() { return serverSettings; },
  });
}
