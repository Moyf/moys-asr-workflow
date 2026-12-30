import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { writeEditorPreference } from '../boot/editor-preferences.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { alignSelectedExtensionSubtitleRanges } from '../cues/editor-binding-align.js';
import { renderCurrentCuePanel, renderAll } from '../cues/editor-cue-panel.js';
import { MaweSegmentOps } from '../cues/editor-segment-ops.js';
import { refreshSplitKeyHelp, mergeJoinModeSwitch, setMainSubtitleSplitModeBinding } from '../cues/editor-split-mode.js';
import { MaweTimeline } from '../cues/editor-timeline.js';
import { MaweWordTiming } from '../cues/editor-word-timing.js';
import { MaweMultiImport } from '../io/editor-multi-import.js';
import { MaweJklPlayback } from '../media/editor-jkl.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweMediaStep } from '../media/editor-media-step.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { syncTrackControls } from '../state/editor-project-settings.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweAppearance } from '../styles/editor-appearance.js';
import { MaweAssManagerWiring } from '../styles/editor-wiring-ass-manager.js';
import { MaweAssStorageWiring } from '../styles/editor-wiring-ass-storage.js';
import { MaweDisplaySettings } from './editor-display-settings.js';
import { MaweDom } from './editor-dom.js';
import { MaweHint } from './editor-hint.js';
import { MaweNinja } from './editor-ninja.js';
import { MaweSettingsPanels } from './editor-settings-panels.js';
import { getMaweDomPanels } from './editor-dom-panels.js';
import { getOverlayTrack } from '../cues/overlay-track.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { initEditorPerformanceDiagnostics } from './editor-performance-diagnostics.js';

export function initMaweSettingsInitWiring(pickExtensionSubtitle) {
'use strict';

initEditorPerformanceDiagnostics();





// 浮窗尺寸：与帮助窗口一致，仅在用户拖过右下角缩放手柄后持久化；
// 未缩放时保持 CSS 默认宽度/自动高度。


if (MaweDom.editorSettingsPanel) {
  new ResizeObserver(() => {
    if (!MaweDom.editorSettingsPanel.classList.contains('show')) return;
    if (!MaweDom.editorSettingsPanel.style.width && !MaweDom.editorSettingsPanel.style.height) return;
    clearTimeout(MaweSettingsPanels.editorSettingsPanelSizeSaveTimer);
    MaweSettingsPanels.editorSettingsPanelSizeSaveTimer = setTimeout(() => {
      const rect = MaweDom.editorSettingsPanel.getBoundingClientRect();
      try {
        writeEditorPreference(MaweDom.EDITOR_SETTINGS_WINDOW_SIZE_KEY, JSON.stringify({
          width: Math.round(rect.width), height: Math.round(rect.height),
        }));
      } catch (_) {
        // file:// 隐私模式下 localStorage 可能被拒；缩放本身仍可用。
      }
    }, 250);
  }).observe(MaweDom.editorSettingsPanel);
}




































getMaweDomPanels().overlayTrackToggle?.addEventListener('change', () => {
  const next = getMaweDomPanels().overlayTrackToggle.checked;
  MaweCommands.run('切换叠加字幕', command => {
    const overlay = next ? AsrEditorUtils.ensureOverlayTrack(MaweBoot.DATA) : getOverlayTrack();
    if (!overlay) return;
    if (next) MaweAssManagerWiring?.initializeProjectStyles?.();
    overlay.enabled = next;
    if (!next) MaweSelection.pruneHiddenSelections();
    overlay._dirty = true;
    command.commit({ cueList: true, waveform: 'full' });
  });
  if (next) {
    MaweHint.flashHint(MAWE_I18N.t('ui.overlapping.subtitles.enabled.to.create.an.overlay.subtitle.hold'), 'success');
  }
});

document.querySelector('.track-visibility-settings')?.addEventListener('change', event => {
  const input = event.target;
  const row = input.closest('.track-visibility-row');
  if (!row) return;
  if (!input.dataset.trackField) return;
  const role = row.dataset.trackRole;
  if (input.dataset.trackField === 'enabled') {
    const existing = role === 'secondary' ? MaweDom.multiSubtitleToggle : getMaweDomPanels().overlayTrackToggle;
    if (existing && existing.checked !== input.checked) existing.click();
    syncTrackControls();
    return;
  }
  const track = MaweBoot.DATA.tracks.find(item => item.role === role);
  if (!track) return;
  MaweCommands.run(input.dataset.trackField === 'preview' ? '切换轨道预览' : '切换轨道导出', command => {
    if (input.dataset.trackField === 'preview') track.preview_visible = input.checked;
    else track.export = { ...track.export, enabled: input.checked };
    track._dirty = true;
    command.commit({ cueList: true, waveform: 'full', preview: 'refresh' });
  });
});














// macOS 用 ⌘（Cmd）替代 Ctrl；Win/Linux 仍显示 Ctrl。






// 把帮助面板等静态 <kbd data-mod-key> 与「拆分按键」下拉选项文本按平台替换。




// 切换语言时 i18n 会重置动态文本节点，需重新套用当前拆分按键提示和目标轨道标签。
document.addEventListener('mawe:languagechange', () => {
  refreshSplitKeyHelp();
  renderCurrentCuePanel();
  MaweTimeline.refreshTimelineSettingsUi();
  MaweMediaPlayback.refreshMediaSeekStepHelp();
  MaweMediaPlayback.refreshMediaSeekControlLabels();
  MaweAssStorageWiring.updateAssStyleLibrarySummary();
  MaweAssManagerWiring.updateAssStyleLibraryStatus();
  MaweAssManagerWiring.updateAssStylePreviewModeHints();
});

MaweDom.splitKeySel.value = MaweSettings.EDITOR_SETTINGS.splitKey;
if (MaweDom.splitUseWordTimestampsToggle) MaweDom.splitUseWordTimestampsToggle.checked = MaweSettings.EDITOR_SETTINGS.splitUseWordTimestamps;
const quickEditSplitFocusNextToggle = document.getElementById('quick-edit-split-focus-next');
if (quickEditSplitFocusNextToggle) quickEditSplitFocusNextToggle.checked = MaweSettings.EDITOR_SETTINGS.quickEditSplitFocusNext;
const quickEditAfterMergeToggle = document.getElementById('quick-edit-after-merge');
if (quickEditAfterMergeToggle) quickEditAfterMergeToggle.checked = MaweSettings.EDITOR_SETTINGS.quickEditAfterMerge;
const mergeIdenticalCaptions = /** @type {HTMLInputElement|null} */ (document.getElementById("merge-identical-captions"));
if (mergeIdenticalCaptions) {
  mergeIdenticalCaptions.checked = MaweSettings.EDITOR_SETTINGS.mergeIdenticalCaptions !== false;
  mergeIdenticalCaptions.addEventListener("change", () => {
    MaweSettings.updateEditorSettings({ mergeIdenticalCaptions: mergeIdenticalCaptions.checked });
  });
}
if (MaweDom.multiSubtitleSplitAutoSubmit) MaweDom.multiSubtitleSplitAutoSubmit.checked = MaweSettings.EDITOR_SETTINGS.splitAutoSubmit;
MaweDisplaySettings.applyPlatformKeyLabels();
refreshSplitKeyHelp();
if (MaweDom.mergeJoinTextContinuousInput) MaweDom.mergeJoinTextContinuousInput.value = MaweSettings.EDITOR_SETTINGS.mergeJoinTextContinuous;
if (MaweDom.mergeJoinTextWordInput) MaweDom.mergeJoinTextWordInput.value = MaweSettings.EDITOR_SETTINGS.mergeJoinTextWord;
// 「合并字幕时插入字符」旁的提示：显示当前主字幕拆分类型（自动检测或已指定），
// 并提供一键切换。手动指定的类型存入 EDITOR_SETTINGS.mainSplitModeOverride
// （本地偏好，多重字幕开关无关），同时同步 主轨 split_mode_override，
// 与多重字幕菜单的「主字幕语言」互为镜像。






mergeJoinModeSwitch?.addEventListener('click', () => {
  setMainSubtitleSplitModeBinding(mergeJoinModeSwitch.dataset.targetMode);
});
MaweSegmentOps.syncAutoMergePanelInputs();
MaweDom.overlayToggle.checked = MaweSettings.EDITOR_SETTINGS.overlayEnabled;
if (MaweDom.extensionOverlayToggle) MaweDom.extensionOverlayToggle.checked = false;
MaweDom.exportStartAtZeroToggle.checked = MaweSettings.EDITOR_SETTINGS.exportStartAtZero;
if (MaweDom.selectGroupMembersToggle) MaweDom.selectGroupMembersToggle.checked = MaweSettings.EDITOR_SETTINGS.selectGroupMembers;
if (MaweDom.exportColorUnifiedToggle) MaweDom.exportColorUnifiedToggle.checked = MaweSettings.EDITOR_SETTINGS.exportColorUnified;
if (MaweDom.exportSpeakerLabelsToggle) MaweDom.exportSpeakerLabelsToggle.checked = MaweSettings.EDITOR_SETTINGS.exportSpeakerLabels;
if (MaweDom.exportSpeakerNamesAsSuffixToggle) {
  MaweDom.exportSpeakerNamesAsSuffixToggle.checked = MaweSettings.EDITOR_SETTINGS.exportSpeakerNamesAsSuffix;
}
if (MaweDom.autoSaveProjectToggle) MaweDom.autoSaveProjectToggle.checked = MaweSettings.EDITOR_SETTINGS.autoSaveProject;
if (MaweDom.autoSaveIntervalInput) MaweDom.autoSaveIntervalInput.value = String(MaweSettings.EDITOR_SETTINGS.autoSaveIntervalSeconds);
if (MaweDom.stickerOverlayToggle) MaweDom.stickerOverlayToggle.checked = MaweSettings.EDITOR_SETTINGS.stickerOverlayEnabled;
if (MaweDom.safeAreaGuidesToggle) MaweDom.safeAreaGuidesToggle.checked = MaweSettings.EDITOR_SETTINGS.safeAreaGuidesEnabled;
if (MaweDom.clickBehaviorSelect) MaweDom.clickBehaviorSelect.value = MaweSettings.EDITOR_SETTINGS.clickBehavior;
if (MaweDom.stickerBurnModeSelect) MaweDom.stickerBurnModeSelect.value = MaweSettings.EDITOR_SETTINGS.stickerBurnMode === 'cue-left' ? 'cue-left' : 'fixed';
if (MaweDom.clickTargetSelect) MaweDom.clickTargetSelect.value = MaweSettings.EDITOR_SETTINGS.clickTarget;
if (getMaweDomPanels().pauseOnMouseClickToggle) getMaweDomPanels().pauseOnMouseClickToggle.checked = MaweSettings.EDITOR_SETTINGS.pauseOnMouseClick;
if (MaweDom.keyboardOperationReferenceSelect) {
  MaweDom.keyboardOperationReferenceSelect.value = MaweSettings.EDITOR_SETTINGS.keyboardOperationReference;
}
if (MaweJklPlayback.jklPlaybackModeSelect) MaweJklPlayback.jklPlaybackModeSelect.value = MaweSettings.EDITOR_SETTINGS.jklPlaybackMode;
if (MaweDom.hoverSeekPreviewToggle) MaweDom.hoverSeekPreviewToggle.checked = MaweSettings.EDITOR_SETTINGS.hoverSeekPreview;
if (MaweDom.mediaSeekStepInput) MaweDom.mediaSeekStepInput.value = String(MaweSettings.EDITOR_SETTINGS.mediaSeekStepMs);
if (MaweDom.cueMoveStepInput) MaweDom.cueMoveStepInput.value = String(MaweSettings.EDITOR_SETTINGS.cueMoveStepMs);
if (MaweDom.timelineTimebaseSelect) MaweDom.timelineTimebaseSelect.value = MaweTimeline.projectTimebase().unit;
if (MaweDom.timelineFpsInput) MaweDom.timelineFpsInput.value = String(MaweTimeline.projectTimebase().fps);
if (MaweDom.timelineSnapToFrameToggle) MaweDom.timelineSnapToFrameToggle.checked = MaweSettings.EDITOR_SETTINGS.timelineSnapToFrame;
if (MaweDom.timelineTimecodeSeparatorInput) {
  MaweDom.timelineTimecodeSeparatorInput.value = MaweTimeline.normalizeTimelineTimecodeSeparator(
    MaweSettings.EDITOR_SETTINGS.timelineTimecodeSeparator,
  );
}
if (MaweDom.autoSnapAdjacentCuesToggle) {
  MaweDom.autoSnapAdjacentCuesToggle.checked = MaweSettings.EDITOR_SETTINGS.autoSnapAdjacentCues;
}
if (MaweDom.allowCueDragOverlapToggle) {
  MaweDom.allowCueDragOverlapToggle.checked = MaweSettings.EDITOR_SETTINGS.allowCueDragOverlap;
}
if (MaweDom.adjacentBoundaryModeSelect) MaweDom.adjacentBoundaryModeSelect.value = MaweSettings.EDITOR_SETTINGS.adjacentBoundaryMode;
MaweTimeline.refreshAdjacentBoundaryModeUi();
if (MaweDom.cueEditorCancelOnEscapeToggle) {
  MaweDom.cueEditorCancelOnEscapeToggle.checked = MaweSettings.EDITOR_SETTINGS.cueEditorCancelOnEscape;
}
MaweTimeline.refreshTimelineSettingsUi();
MaweMediaPlayback.refreshMediaSeekStepHelp();
MaweMediaStep.refreshMediaSeekInputStep();
MaweMediaPlayback.refreshMediaSeekControlLabels();
MaweNinja.applyNinjaSettings();

if (MaweDom.waveformShapeSourceSelect) {
  MaweDom.waveformShapeSourceSelect.value = MaweSettings.EDITOR_SETTINGS.waveShapeSource;
  MaweDom.waveformShapeSourceSelect.addEventListener('change', () => {
    MaweSettings.EDITOR_SETTINGS.waveShapeSource = MaweDom.waveformShapeSourceSelect.value === 'reapeaks' ? 'reapeaks' : 'self';
    MaweSettings.saveEditorSettings(MaweSettings.EDITOR_SETTINGS);
    if (MaweCoreState.waveformEditor) MaweCoreState.waveformEditor.render();
  });
}
MaweDisplaySettings.applyCueListDisplaySettings({ preserveCueListScroll: false });
MaweDisplaySettings.applyCueEditorDisplaySettings();
MaweDom.multiSubtitleToggle?.addEventListener('change', () => {
  const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
  const next = MaweDom.multiSubtitleToggle.checked;
  const promptImportSecondSrt = next && !MaweMultiSubtitleCore.getActiveExtensionTrack()?.segments.length;
  return MaweCommands.run(next ? '开启双语字幕' : '关闭双语字幕', (command) => {
    const track = next ? MaweMultiSubtitleCore.ensureEmptyExtensionTrack(multi)
      : MaweMultiSubtitleCore.getActiveExtensionTrack();
    if (track) track.enabled = next;
    if (!next) MaweSelection.pruneHiddenSelections();
    multi._dirty = true;
    // 开关会改变波形是否需要副字幕 lane，因此这里才执行完整波形重建。
    command.commit({ cueList: true, waveform: 'full', preview: 'refresh' });
    // 先启用空副轨；快速导入询问只决定是否立即选择 SRT。
    if (!promptImportSecondSrt || !editorDialogs.confirm(MaweMultiSubtitleCore.MULTI_SUBTITLE_IMPORT_PROMPT)) return;
    pickExtensionSubtitle();
  });
});
document.getElementById('multi-subtitle-import')?.addEventListener('click', pickExtensionSubtitle);
MaweDom.multiSubtitleDisplayMode?.addEventListener('change', () => {
  const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
  const next = MaweDom.multiSubtitleDisplayMode.value;
  const previous = multi.bilingual.display_mode;
  multi.bilingual.display_mode = previous;
  return MaweCommands.run('切换双语字幕列表', (command) => {
    multi.bilingual.display_mode = AsrEditorUtils.MULTI_SUBTITLE_DISPLAY_MODES.has(next) ? next : 'both';
    multi._dirty = true;
    // 三种显示模式的行 DOM 结构互不相同，列表只能全量重建（长工程会明显卡顿）。
    // 这里不同步重建：先提交变更并让下拉框状态上屏，下一帧再重建列表，
    // 避免同一次 change 里既做视觉反馈又扛整表重建。
    command.commit({ cueList: false, waveform: 'none' });
    requestAnimationFrame(() => renderAll({ waveform: 'none' }));
  });
});
MaweDom.multiSubtitleMainLanguageMode?.addEventListener('change', () => {
  const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
  const next = MaweMultiSubtitleCore.isConfiguredSubtitleSplitMode(MaweDom.multiSubtitleMainLanguageMode.value)
    ? MaweDom.multiSubtitleMainLanguageMode.value : 'word';
  if (AsrEditorUtils.getMainTrack(multi).split_mode_override === next
      && MaweSettings.EDITOR_SETTINGS.mainSplitModeOverride === next) return;
  return MaweCommands.run('切换主字幕语言', (command) => {
    AsrEditorUtils.getMainTrack(multi).split_mode_override = next;
    // 与设置面板的类型提示共用同一个手动指定偏好，两个入口互为镜像。
    MaweSettings.updateEditorSettings({ mainSplitModeOverride: next });
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    command.commit({ cueList: true, waveform: 'none' });
  });
});
MaweDom.multiSubtitleExtensionLanguageMode?.addEventListener('change', () => {
  const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
  if (!track) return;
  const next = MaweMultiSubtitleCore.isConfiguredSubtitleSplitMode(MaweDom.multiSubtitleExtensionLanguageMode.value)
    ? MaweDom.multiSubtitleExtensionLanguageMode.value : 'word';
  if (track.split_mode === next) return;
  return MaweCommands.run('切换副字幕语言', (command) => {
    track.split_mode = next;
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    command.commit({ cueList: true, waveform: 'none' });
  });
});
MaweDom.multiSubtitleExtensionRowHeight?.addEventListener('change', () => {
  const next = MaweSettings.normalizeMultiSubtitleRowHeight(MaweDom.multiSubtitleExtensionRowHeight.value);
  MaweSettings.updateEditorSettings({ multiSubtitleRowHeight: next });
  MaweDisplaySettings.applyWaveformModeRowHeight();
});
// 字词码预设：写入偏好；字词时间码已启用时立即应用到波形，几何确实变化后
// 把视口滚回播放头所在行（值未变时既不重渲染也不滚动）。
MaweDom.wordTimingRowHeight?.addEventListener('change', () => {
  const next = MaweSettings.normalizeMultiSubtitleRowHeight(MaweDom.wordTimingRowHeight.value);
  MaweSettings.updateEditorSettings({ wordTimingRowHeight: next });
  MaweDisplaySettings.applyWaveformModeRowHeight();
});
MaweDom.wordTimingSecondsPerRow?.addEventListener('change', () => {
  const next = Number(MaweDom.wordTimingSecondsPerRow.value);
  const before = MaweSettings.EDITOR_SETTINGS.wordTimingSecondsPerRow;
  MaweSettings.updateEditorSettings({ wordTimingSecondsPerRow: next });
  if (MaweWordTiming?.enabled === true) MaweDisplaySettings.applyWordTimingSecondsPerRow();
});
// 波形工具栏的「双语 / 重叠」快捷开关：复用工程设置开关的 change 逻辑。
document.getElementById('multi-subtitle-quick-toggle')?.addEventListener('click', () => {
  MaweDom.multiSubtitleToggle?.click();
});
document.getElementById('overlay-quick-toggle')?.addEventListener('click', () => {
  getMaweDomPanels().overlayTrackToggle?.click();
});
MaweDom.multiSubtitleCrossTrackSnapToggle?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ crossTrackSnap: MaweDom.multiSubtitleCrossTrackSnapToggle.checked });
});
MaweDom.multiSubtitleSelectBoundPairToggle?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ selectBoundSubtitlePair: MaweDom.multiSubtitleSelectBoundPairToggle.checked });
});
MaweDom.multiSubtitleAutoSyncDurationToggle?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ multiSubtitleAutoSyncDuration: MaweDom.multiSubtitleAutoSyncDurationToggle.checked });
});
MaweDom.multiSubtitleShowTrackBadgesToggle?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ multiSubtitleShowTrackBadges: MaweDom.multiSubtitleShowTrackBadgesToggle.checked });
  MaweCoreState.waveformEditor?.render?.();
});
MaweDom.multiSubtitleSwapButton?.addEventListener('click', () => {
  MaweMultiImport.swapMainAndExtensionSubtitles();
});
MaweDom.multiSubtitleAlignButton?.addEventListener('click', () => {
  alignSelectedExtensionSubtitleRanges();
});
MaweAppearance.applySubtitleAppearance();
MaweAppearance.applyExtensionSubtitleAppearance();
MaweAssManagerWiring.syncAssModeControl();
MaweAssManagerWiring.syncAssStyleManager();
void MaweAssStorageWiring.loadAssStyleLibrary();
// 开/关由 createFloatingPanel 的 manageButton 点击切换接管，这里只负责标签页与关闭按钮。
}
