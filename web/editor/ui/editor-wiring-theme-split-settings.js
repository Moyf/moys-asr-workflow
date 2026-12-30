import { MaweSegmentOps } from '../cues/editor-segment-ops.js';
import { refreshSplitKeyHelp } from '../cues/editor-split-mode.js';
import { renderSplitTrimSymbolGrid, refreshSplitTrimExtraInput, splitTrimSymbolsReset } from '../cues/editor-split-trim.js';
import { MaweProcessing } from '../cues/editor-text-presets.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweDom } from './editor-dom.js';
import { MaweFloatingPanel } from './editor-floating-panel.js';
import { MaweHint } from './editor-hint.js';
import { MaweTheme } from './editor-theme.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export let MaweSubtitleJoinSettings;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
export function initMaweThemeSplitSettingsWiring() {
MaweTheme.applyEditorAccentColor(MaweSettings.EDITOR_SETTINGS.accentColor, { rerenderWaveform: false });
MaweTheme.applyTheme(MaweSettings.EDITOR_SETTINGS.theme, { rerenderWaveform: false });
const toastPositionSelect = /** @type {HTMLSelectElement} */ (document.getElementById('editor-toast-position'));
const toastPosition = MaweHint.applyHintPosition(MaweSettings.EDITOR_SETTINGS.toastPosition);
if (toastPositionSelect) {
  toastPositionSelect.value = toastPosition;
  toastPositionSelect.addEventListener('change', () => {
    const value = MaweHint.applyHintPosition(toastPositionSelect.value);
    MaweSettings.updateEditorSettings({ toastPosition: value });
    toastPositionSelect.value = value;
    MaweHint.flashHint(MAWE_I18N.t('ui.notification.position.updated'), 'success');
  });
}
MaweDom.editorThemeOptions.forEach((option) => {
  option.addEventListener('click', () => {
    const next = MaweTheme.normalizeEditorTheme(option.dataset.editorTheme);
    MaweSettings.updateEditorSettings({ theme: next });
    MaweTheme.applyTheme(next);
  });
});
MaweDom.editorAccentOptions.forEach((option) => {
  option.addEventListener('click', () => {
    if (MaweTheme.pendingEditorAccentCustomColor !== null) MaweTheme.flushEditorAccentCustomColor();
    const next = MaweSettings.normalizeEditorAccentColor(option.dataset.editorAccent);
    MaweSettings.updateEditorSettings({ accentColor: next });
    MaweTheme.applyEditorAccentColor(next);
  });
});
MaweDom.editorAccentCustomInput?.addEventListener('input', () => {
  const customColor = MaweSettings.normalizeEditorAccentCustomColor(MaweDom.editorAccentCustomInput.value);
  if (MaweDom.editorAccentCustomValue) MaweDom.editorAccentCustomValue.textContent = customColor;
  MaweTheme.scheduleEditorAccentCustomColor(customColor);
});
MaweDom.editorAccentCustomInput?.addEventListener('change', () => {
  MaweTheme.flushEditorAccentCustomColor(MaweDom.editorAccentCustomInput.value);
});


if (MaweTheme.editorSystemThemeMedia?.addEventListener) {
  MaweTheme.editorSystemThemeMedia.addEventListener('change', MaweTheme.refreshEditorSystemTheme);
} else {
  MaweTheme.editorSystemThemeMedia?.addListener?.(MaweTheme.refreshEditorSystemTheme);
}
MaweDom.splitKeySel.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ splitKey: MaweDom.splitKeySel.value });
  refreshSplitKeyHelp();
});
MaweDom.splitUseWordTimestampsToggle?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ splitUseWordTimestamps: MaweDom.splitUseWordTimestampsToggle.checked });
});
document.getElementById('quick-edit-split-focus-next')?.addEventListener('change', (event) => {
  MaweSettings.updateEditorSettings({ quickEditSplitFocusNext: /** @type {HTMLInputElement} */ (event.currentTarget).checked });
});
document.getElementById('quick-edit-after-merge')?.addEventListener('change', (event) => {
  MaweSettings.updateEditorSettings({ quickEditAfterMerge: /** @type {HTMLInputElement} */ (event.currentTarget).checked });
});
MaweDom.multiSubtitleSplitAutoSubmit?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ splitAutoSubmit: MaweDom.multiSubtitleSplitAutoSubmit.checked });
});
if (MaweDom.mergeJoinTextContinuousInput) MaweDom.mergeJoinTextContinuousInput.addEventListener('input', () => {
  MaweSettings.updateEditorSettings({ mergeJoinTextContinuous: MaweDom.mergeJoinTextContinuousInput.value });
});
if (MaweDom.mergeJoinTextWordInput) MaweDom.mergeJoinTextWordInput.addEventListener('input', () => {
  MaweSettings.updateEditorSettings({ mergeJoinTextWord: MaweDom.mergeJoinTextWordInput.value });
});
// 拆分移除符号：前 5 个高频符号用勾选 chip，其余走「其他符号」自由文本框
// （空格分隔）；两者合并后即时持久化并同步给共享工具层。










renderSplitTrimSymbolGrid();
refreshSplitTrimExtraInput();
splitTrimSymbolsReset?.addEventListener('click', () => {
  const defaults = AsrEditorUtils.setSplitTrimSymbols(
    [...AsrEditorUtils.DEFAULT_SPLIT_TRIM_SYMBOLS],
  );
  MaweSettings.updateEditorSettings({ splitTrimSymbols: defaults });
  renderSplitTrimSymbolGrid();
  refreshSplitTrimExtraInput();
});
// Keep the open form as a draft. Only the explicit save buttons persist it.
(() => {
  const panel = MaweDom.autoMergePanel;
  const status = document.getElementById('auto-merge-settings-status');
  const saveUser = /** @type {HTMLButtonElement} */ (document.getElementById('auto-merge-user-save'));
  const saveProject = /** @type {HTMLButtonElement} */ (document.getElementById('auto-merge-project-save'));
  const inherit = /** @type {HTMLButtonElement} */ (document.getElementById('auto-merge-project-reset'));
  let session = 0;
  let reading = false;
  let writing = false;
  let edited = false;

  function showStatus(message = '') {
    const scope = MaweProcessing.projectOverride('join') ? MAWE_I18N.t('ui.this.project.uses.its.own.join.default') : MAWE_I18N.t('ui.this.project.inherits.the.user.default');
    const storage = MaweProcessing.portable ? MAWE_I18N.t('ui.join.defaults.are.stored.in.this.browser.only') : '';
    status.textContent = [scope, storage, message].filter(Boolean).join(' · ');
    inherit.disabled = reading || writing || !MaweProcessing.projectOverride('join');
    saveUser.disabled = reading || writing;
    saveProject.disabled = reading;
    if (MaweDom.autoMergeRunButton) MaweDom.autoMergeRunButton.disabled = reading;
  }

  async function open() {
    const current = ++session;
    edited = false;
    reading = true;
    MaweSegmentOps.syncAutoMergePanelInputs();
    showStatus(MAWE_I18N.t('ui.loading.user.settings'));
    const ok = await MaweProcessing.refresh();
    if (current !== session) return;
    reading = false;
    if (!edited) MaweSegmentOps.syncAutoMergePanelInputs();
    showStatus(ok ? '' : MAWE_I18N.t('ui.could.not.load.user.settings'));
  }

  MaweDom.autoMergeCloseButton?.addEventListener('click', () => MaweFloatingPanel.autoMergeFloatingPanel.close());
  MaweDom.autoMergeRunButton?.addEventListener('click', MaweSegmentOps.autoMergeSegments);
  panel.addEventListener('input', () => { edited = true; });
  panel.addEventListener('change', () => {
    edited = true;
    MaweSegmentOps.syncAutoMergePanelInputs(MaweSegmentOps.readAutoMergePanelInputs());
  });
  saveUser.addEventListener('click', async () => {
    const join = MaweSegmentOps.readAutoMergePanelInputs();
    const current = session;
    writing = true;
    showStatus();
    const outcome = await MaweProcessing.update((draft) => { draft.join = join; });
    writing = false;
    if (current !== session) {
      showStatus();
      return;
    }
    showStatus(outcome === 'saved' ? MAWE_I18N.t('ui.user.settings.saved')
      : outcome === 'conflict' ? MAWE_I18N.t('ui.another.window.updated.the.settings.your.draft.is.intact') : MAWE_I18N.t('ui.could.not.save.user.settings'));
  });
  saveProject.addEventListener('click', () => {
    MaweProcessing.setProjectOverride('join', MaweSegmentOps.readAutoMergePanelInputs());
    showStatus();
  });
  inherit.addEventListener('click', () => {
    MaweProcessing.setProjectOverride('join', undefined);
    MaweSegmentOps.syncAutoMergePanelInputs();
    showStatus();
  });
  MaweState.observeProjectLoad(() => {
    session++;
    MaweFloatingPanel.autoMergeFloatingPanel.close();
  });
  document.addEventListener('mawe:languagechange', () => {
    if (MaweFloatingPanel.autoMergeFloatingPanel.isOpen()) showStatus();
  });
  MaweSubtitleJoinSettings = Object.freeze({ open });


})();

MaweDom.autoMergePanel?.querySelectorAll('input[type="number"]').forEach((input) => {
  input.addEventListener('wheel', (event) => {
    if (!event.deltaY) return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    try {
      if (event.deltaY < 0) input.stepUp();
      else input.stepDown();
    } catch (_) {
      return;
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }, { passive: false });
});

MaweDom.subtitleExtendCloseButton?.addEventListener('click', () => MaweFloatingPanel.subtitleExtendFloatingPanel.close());
MaweDom.subtitleExtendRunButton?.addEventListener('click', MaweSegmentOps.extendSubtitleRanges);
MaweDom.subtitleExtendPanel?.querySelectorAll('input[type="number"]').forEach((input) => {
  input.addEventListener('wheel', (event) => {
    if (!event.deltaY) return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    try {
      if (event.deltaY < 0) input.stepUp();
      else input.stepDown();
    } catch (_) {
      return;
    }
  }, { passive: false });
});
}
