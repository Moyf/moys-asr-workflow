import { wireAiActivity } from './editor-ai-activity.js';
// AI 功能接线：设置面板事件、进度浮条取消按钮与 MaweAi 公共门面。
// 门面（aiEnabled / appendContextMenu / begin）供右键菜单与后续任务入口
// 统一调用；各能力分别委托给 MaweAiSettings 与 MaweAiTasks。
import { MaweSettings } from '../state/editor-settings.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweSettingsPanels } from '../ui/editor-settings-panels.js';
import { wireProjectAiContext } from './editor-project-context.js';
import { wireSuggestionDrafts } from './editor-ai-drafts.js';
import { MaweAiPreview } from './editor-ai-preview.js';
import { wireMoyAssistant } from './editor-assistant.js';
import { MaweAiSettings } from './editor-ai-settings.js';
import { MaweAiTasks } from './editor-ai-tasks.js';
import { MaweAiStructureTasks } from './editor-ai-structure-tasks.js';
import { wireEditorSpeechRange } from './editor-speech-range.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { wireJevSettings } from '../../shared/jev-settings.js';
import { wireAiProfiles } from './editor-ai-profiles.js';

export let MaweAi;

export function initMaweAiWiring() {



  const element = (id) => document.getElementById(id);


  function setStatus(message, isError = false) {
    const status = element('ai-settings-status');
    if (!status) return;
    status.textContent = message || '';
    status.classList.toggle('is-error', Boolean(isError));
  }


  function openSettings() {
    MaweSettingsPanels.openEditorSettingsAtTab('editor-settings-tab-ai');
    refreshSettingsPanel();
  }


  // 拉取服务端设置并填充面板；file:// 或失败时在状态行说明原因。
  async function refreshSettingsPanel() {
    if (!MaweAiSettings.serverAvailable()) {
      setStatus('AI 设置仅在本地服务器版编辑器可用（当前通过 file:// 打开）', true);
      return;
    }
    try {
      const settings = await MaweAiSettings.fetchSettings({ force: true });
      if (settings && !MaweAiSettings.hasDraft) {
        setStatus('');
      }
    } catch (error) {
      setStatus(error.message || String(error), true);
    }
  }


  // 读表单 → 保存 → 回显掩码；测试连接 / 拉取模型都先走这一步，
  // 确保后端用到的是面板上看到的值。
  async function saveCurrentForm() {
    const form = MaweAiSettings.readFormValues();
    const settings = await MaweAiSettings.saveSettings(form);
    MaweAiSettings.fillSettingsPanel();
    MaweAiSettings.clearApiKeyInput();
    return settings;
  }


  function wireSettingsControls() {
    wireAiProfiles();
    document.addEventListener('mawe:ai-preference-error', () => {
      MaweHint.flashHint(MAWE_I18N.t('ui.ai.jev.prefs'), 'warning');
    });
    const refreshJev = wireJevSettings(jev => MaweAiSettings.saveSettings({ jev }));
    const saving = () => element('ai-settings-save')?.matches(':disabled');
    document.addEventListener('mawe:ai-settings-updated', () => {
      refreshJev(MaweAiSettings.serverSettings?.jev, false, MaweAiSettings.serverSettings?.providers);
      if (!saving() && !MaweAiSettings.hasDraft) MaweAiSettings.fillSettingsPanel();
    });
    window.addEventListener('focus', () => {
      if (MaweAiSettings.serverAvailable() && !saving()) void refreshSettingsPanel();
    });
    for (const id of ['ai-provider-select', 'ai-base-url-input', 'ai-model-input', 'ai-api-key-input', 'aiBatchDefault', 'aiBatchProvider', 'aiBatchReduce', 'ai-reasoning-select']) {
      for (const event of ['input', 'change']) element(id)?.addEventListener(event, MaweAiSettings.markEdited);
    }
    element('editor-settings-tab-ai')?.addEventListener('mawe:settings-tab-activated', () => {
      if (!MaweAiSettings.serverSettings) void refreshSettingsPanel();
    });
    const toggle = /** @type {HTMLInputElement | null} */ (element('ai-feature-toggle'));
    if (toggle) {
      toggle.checked = MaweSettings.EDITOR_SETTINGS.aiEnabled === true;
      toggle.addEventListener('change', () => {
        MaweAiSettings.savePreference('aiEnabled', toggle.checked);
        MaweHint.flashHint((toggle.checked ? MAWE_I18N.t('ui.built.in.ai.features.enabled') : MAWE_I18N.t('ui.built.in.ai.features.disabled.revoke.authorization.separately.to.stop')), 'success');
      });
    }

    const providerSelect = /** @type {HTMLSelectElement | null} */ (element('ai-provider-select'));
    providerSelect?.addEventListener('change', () => {
      MaweAiSettings.applyProviderSelection(providerSelect.value);
    });

    element('ai-model-input')?.addEventListener('input', () => MaweAiSettings.syncReasoning(undefined, true));
    element('ai-base-url-input')?.addEventListener('input', () => {
      MaweAiSettings.fillModelDatalist([]);
      MaweAiSettings.syncReasoning(undefined, true);
    });

    // All three actions save the shared form before continuing. Keep its
    // provider and credentials stable until both save and follow-up finish.
    function bindSettingsAction(id, action) {
      element(id)?.addEventListener('click', async () => {
        const fields = ['ai-provider-select', 'ai-base-url-input', 'ai-model-input', 'ai-api-key-input',
          'aiBatchDefault', 'aiBatchProvider', 'aiBatchReduce', 'ai-reasoning-select', 'ai-settings-save', 'ai-settings-test', 'ai-models-refresh']
          .map(name => /** @type {HTMLInputElement|HTMLSelectElement|HTMLButtonElement|null} */ (element(name)))
          .filter(control => control && !control.disabled);
        fields.forEach(control => { control.disabled = true; });
        try {
          await action(await saveCurrentForm());
        } catch (error) {
          setStatus(error.message || String(error), true);
        } finally {
          fields.forEach(control => { control.disabled = false; });
        }
      });
    }

    bindSettingsAction('ai-settings-save', () => {
      setStatus('已保存；编辑器与 Launcher 工具箱共用这份配置。', false);
    });
    bindSettingsAction('ai-settings-test', async settings => {
      setStatus(`正在用 ${settings.model || '当前模型'} 测试连接…`, false);
      const result = await MaweAiTasks.begin('test-connection', {}, '测试 AI 连接');
      setStatus(`连接成功：${result.model || settings.model || '当前模型'}`, false);
    });
    bindSettingsAction('ai-models-refresh', async settings => {
      setStatus('正在拉取模型列表…', false);
      const models = await MaweAiSettings.fetchModels(settings.providerId);
      MaweAiSettings.fillModelDatalist(models);
      setStatus(`已拉取 ${models.length} 个模型，输入模型时可从下拉列表选择。`, false);
    });

    element('ai-task-progress-cancel')?.addEventListener('click', () => {
      MaweAiTasks.cancelCurrent();
    });
    element('ai-task-progress-retry')?.addEventListener('click', () => {
      MaweAiTasks.retryCurrent();
    });
  }


  wireSettingsControls();
  wireEditorSpeechRange();
  wireProjectAiContext();
  const openAssistant = wireMoyAssistant(openSettings);
  wireSuggestionDrafts(MaweAiPreview);
  wireAiActivity();
  // 启动即预取一次设置：右键菜单与后续任务入口可用 provider 列表判断状态；
  // file:// 打开时 fetchSettings 返回 null，静默跳过。
  if (MaweAiSettings.serverAvailable()) {
    void refreshSettingsPanel();
  }



  // 公共门面：右键菜单等外部模块只感知 MaweAi，不直接依赖两个子门面。
  MaweAi = Object.freeze({
    aiEnabled: () => MaweAiSettings.aiEnabled(),
    tryAutoMerge: MaweAiStructureTasks.tryAutoMerge,
    serverAvailable: () => MaweAiSettings.serverAvailable(),
    canFillTiming: targets => Boolean(MaweAiStructureTasks?.missingTimingTargets(targets).length),
    fillTiming: targets => MaweAiStructureTasks?.runTimecodeItems(targets, true),
    openSettings,
    openAssistant,
    appendContextMenu: (container, targets) => MaweAiTasks.appendContextMenu(container, targets),
    begin: (kind, payload, label) => MaweAiTasks.begin(kind, payload, label),
  });
}
