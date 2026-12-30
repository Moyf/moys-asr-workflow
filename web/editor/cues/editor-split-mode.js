import { MAWE_I18N } from '../../shared/editor-i18n.js';
// 拆分模式：快捷键提示、合并/接续模式 UI 与主字幕拆分类型绑定。
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweDisplaySettings } from '../ui/editor-display-settings.js';
import { MaweDom } from '../ui/editor-dom.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { splitVariantLabel } from './editor-shortcuts.js';
let MaweSplitMode;
export let mergeJoinModeSwitch;
export function initMaweSplitMode() {
  function refreshSplitKeyHelp() {
    const label = MaweDisplaySettings.splitKeyLabel();
    const splitKey = splitVariantLabel('b');
    if (MaweDom.helpSplitKey) MaweDom.helpSplitKey.textContent = label;
    if (MaweDom.helpShortcutSplitKey) MaweDom.helpShortcutSplitKey.textContent = splitKey;
    if (MaweDom.helpWaveformSplitKey) MaweDom.helpWaveformSplitKey.textContent = splitKey;
    const quickSplit = document.getElementById('help-quick-split-key');
    const quickConfirm = document.getElementById('help-quick-confirm-key');
    if (quickSplit) quickSplit.textContent = label;
    if (quickConfirm) quickConfirm.textContent = MaweDisplaySettings.confirmKeyLabel();
    if (MaweDom.cuePanelSplitKey) MaweDom.cuePanelSplitKey.textContent = label;
    if (MaweDom.cueEditorSplitKey) MaweDom.cueEditorSplitKey.textContent = label;
    if (MaweDom.cueEditorConfirmKey) MaweDom.cueEditorConfirmKey.textContent = MaweDisplaySettings.confirmKeyLabel();
  }


  // 「合并字幕时插入字符」旁的提示：显示当前主字幕拆分类型（自动检测或已指定），
  // 并提供一键切换。手动指定的类型存入 EDITOR_SETTINGS.mainSplitModeOverride
  // （工程设置，与多重字幕开关无关），通过 主轨 split_mode_override 保存，
  // 与多重字幕菜单的「主字幕语言」互为镜像。
  const mergeJoinModeHint = document.getElementById('merge-join-mode-hint');


  const mergeJoinModeText = document.getElementById('merge-join-mode-text');


  mergeJoinModeSwitch = document.getElementById('merge-join-mode-switch');


  function isConfiguredMainSplitModeOverride(value) {
    return value === 'word' || value === 'continuous';
  }


  function refreshMergeJoinModeHint() {
    if (!mergeJoinModeHint || !mergeJoinModeText || !mergeJoinModeSwitch) return;
    const text = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.map((item) => item?.text || '').join('\n');
    if (!text) {
      mergeJoinModeHint.hidden = true;
      return;
    }
    const detected = AsrEditorUtils.detectSubtitleSplitMode(text);
    const override = MaweSettings.EDITOR_SETTINGS.mainSplitModeOverride;
    const hasPinned = isConfiguredMainSplitModeOverride(override);
    mergeJoinModeHint.hidden = false;
    // 提示不区分「自动检测」与「手动指定」：统一展示当前生效类型；
    // 用户觉得不对就自己点按钮换。
    const effective = hasPinned ? override : detected;
    const other = effective === 'continuous' ? 'word' : 'continuous';
    mergeJoinModeText.textContent = `当前字幕为「${MaweMultiSubtitleCore.splitModeLabel(effective)}」${MaweMultiSubtitleCore.splitModeExample(effective)}`;
    // 按钮 title 给出目标类型的语言说明，帮助用户选择。
    mergeJoinModeSwitch.textContent = `切换为${MaweMultiSubtitleCore.splitModeLabel(other)}`;
    mergeJoinModeSwitch.title = other === 'word'
      ? MAWE_I18N.t('ui.word.based.latin.script.languages.such.as.english.where')
      : MAWE_I18N.t('ui.character.based.languages.such.as.chinese.and.japanese.split');
    mergeJoinModeSwitch.dataset.targetMode = other;
  }


  function setMainSubtitleSplitModeBinding(mode) {
    const next = MaweMultiSubtitleCore.isConfiguredSubtitleSplitMode(mode) ? mode : null;
    if (!next || next === MaweSettings.EDITOR_SETTINGS.mainSplitModeOverride) return;
    return MaweCommands.run('切换主字幕语言', (command) => {
      // 工程内的 main_split_mode 立即生效并随工程保存，
      // 保证多重字幕菜单与保存后的工程文件读到同一类型。
      MaweSettings.updateEditorSettings({ mainSplitModeOverride: next });
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).split_mode_override = next;
      MaweMultiSubtitleCore.markMultiSubtitleDirty();
      // renderAll → updateMultiSubtitleUi 会回写多重字幕下拉框并刷新本提示。
      command.commit({ cueList: true, waveform: 'none' });
    });
  }

  MaweSplitMode = Object.freeze({
    refreshSplitKeyHelp,
    mergeJoinModeHint,
    mergeJoinModeText,
    mergeJoinModeSwitch,
    isConfiguredMainSplitModeOverride,
    refreshMergeJoinModeHint,
    setMainSubtitleSplitModeBinding
  });
}

export function refreshSplitKeyHelp(...args) { return MaweSplitMode.refreshSplitKeyHelp(...args); }
export function isConfiguredMainSplitModeOverride(...args) { return MaweSplitMode.isConfiguredMainSplitModeOverride(...args); }
export function refreshMergeJoinModeHint(...args) { return MaweSplitMode.refreshMergeJoinModeHint(...args); }
export function setMainSubtitleSplitModeBinding(...args) { return MaweSplitMode.setMainSubtitleSplitModeBinding(...args); }
