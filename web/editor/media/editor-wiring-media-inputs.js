import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { isSpaceKey } from '../cues/editor-keyboard-targets.js';
import { MaweSplitCore } from '../cues/editor-split-core.js';
import { bindFileInputAction } from '../io/editor-file-input-action.js';
import { MaweLoadingProgress } from '../io/editor-loading-progress.js';
import { MaweMultiImport } from '../io/editor-multi-import.js';
import { MaweProjectLoad } from '../io/editor-project-load.js';
import { MaweProjectMediaInputs } from '../io/editor-project-media-inputs.js';
import { MaweProjectSave } from '../io/editor-project-save.js';
import { MaweServerSave } from '../io/editor-server-save.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweState } from '../state/editor-state.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweMediaLoad } from './editor-media-load.js';
import { getMaweDomPanels } from '../ui/editor-dom-panels.js';

export function initMaweMediaInputsWiring() {
// === 加载媒体 ===
// 通过浏览器文件选择器选本地媒体（视频/音频），用 blob URL 替换播放器源。
// 如果媒体类型与当前播放器标签不一致（video<->audio），会原地替换整个 <video>/<audio> 元素。
// 「加载字幕（.srt）」与「加载歌词（.lrc）」共用一套导入流程与确认文案逻辑。
function openSubtitleImportInput(pickFile, confirmMessage, waitForResult) {
  return pickFile(waitForResult, () => {
    MaweMultiSubtitleCore.pendingSrtImportAsExtension = false;
    return !MaweServerSave.hasUnsavedProjectChanges() || editorDialogs.confirm(confirmMessage);
  });
}

// 两个隐藏 input 的 change 走同一导入：副字幕导入标记优先，否则替换主轨
// （openSubtitleFile 内部按扩展名分流 SRT / LRC 解析）。
async function importSubtitleFromInput(event) {
  const file = event.target.files?.[0];
  const importAsExtension = MaweMultiSubtitleCore.pendingSrtImportAsExtension;
  MaweMultiSubtitleCore.pendingSrtImportAsExtension = false;
  if (!file) return false;
  const name = file.name.toLowerCase();
  if (name.endsWith('.ass') || name.endsWith('.ssa')) {
    MaweHint.flashHint('编辑器不支持导入 ASS/SSA 字幕。可在 Launcher 的「烧录字幕」中使用。', 'warning');
    return false;
  }
  const isSubtitle = MaweDragDrop.isSrtFile(file) || MaweDragDrop.isLrcFile(file);
  const isSecondaryProject = importAsExtension && (name.endsWith('.json') || name.endsWith('.mosp'));
  if (!isSubtitle && !isSecondaryProject) {
    MaweHint.flashHint(importAsExtension
      ? '请选择 SRT、LRC、JSON 或 MOSP 文件。'
      : '请选择 SRT 或 LRC 字幕文件。', 'warning');
    return false;
  }
  if (importAsExtension) {
    try {
      const segments = await MaweLoadingProgress.parseSubtitleImportFile(file);
      await MaweMultiImport.showMultiSubtitleImportChoice(file, segments);
    } catch (error) {
      MaweHint.flashHint(`导入字幕失败：${error.message || error}`, 'warning', { error });
    }
    return false;
  }
  return MaweMultiImport.openSubtitleFile(file);
}
const pickSubtitleFile = bindFileInputAction(MaweProjectMediaInputs.loadSrtFileInput, importSubtitleFromInput);
const pickLyricsFile = bindFileInputAction(MaweProjectMediaInputs.loadLrcFileInput, importSubtitleFromInput);
const importSubtitles = waitForResult => openSubtitleImportInput(
  pickSubtitleFile, '当前有未保存的改动，是否确定加载字幕？将替换当前字幕。', waitForResult,
);
const importLyrics = waitForResult => openSubtitleImportInput(
  pickLyricsFile, '当前有未保存的改动，是否确定加载歌词？将替换当前字幕。', waitForResult,
);
document.getElementById('load-srt')?.addEventListener('click', () => importSubtitles(false));
document.getElementById('load-lrc')?.addEventListener('click', () => importLyrics(false));

MaweDom.multiSubtitleImportResultCancel?.addEventListener('click', MaweMultiImport.closeMultiSubtitleImportModal);
MaweDom.multiSubtitleImportExtension?.addEventListener('click', MaweMultiImport.prepareMultiSubtitleImport);
MaweDom.multiSubtitleImportReplace?.addEventListener('click', () => {
  const pending = MaweMultiImport.pendingMultiImport;
  if (!pending) return;
  if (pending.projectImport) {
    pending.choice = 'open-project';
    pending.match = null;
    MaweDom.multiSubtitleImportReplace?.setAttribute('aria-pressed', 'true');
    MaweDom.multiSubtitleImportExtension?.setAttribute('aria-pressed', 'false');
    MaweMultiImport.renderProjectImportPreview(pending);
    if (MaweDom.multiSubtitleImportResultConfirm) MaweDom.multiSubtitleImportResultConfirm.disabled = false;
    return;
  }
  if (pending.existingTrackId) {
    MaweMultiImport.prepareMultiSubtitleImport();
    return;
  }
  pending.choice = 'replace-main';
  pending.match = null;
  if (MaweDom.multiSubtitleImportReplace) MaweDom.multiSubtitleImportReplace.setAttribute('aria-pressed', 'true');
  if (MaweDom.multiSubtitleImportExtension) MaweDom.multiSubtitleImportExtension.setAttribute('aria-pressed', 'false');
  MaweMultiImport.renderMainImportPreview(pending);
  if (MaweDom.multiSubtitleImportResultConfirm) MaweDom.multiSubtitleImportResultConfirm.disabled = false;
});
MaweDom.multiSubtitleImportResultConfirm?.addEventListener('click', async () => {
  const pending = MaweMultiImport.pendingMultiImport;
  if (!pending?.choice) return;
  if (pending.choice === 'open-project') {
    const { projectFile, projectMediaFile } = pending;
    MaweMultiImport.closeMultiSubtitleImportModal();
    const opened = await MaweMultiImport.openProjectFile(projectFile, { suppressMediaPrompt: Boolean(projectMediaFile) });
    if (opened && projectMediaFile) await MaweMediaLoad.loadMediaFile(projectMediaFile);
    return;
  }
  if (pending.choice === 'replace-main') {
    const { segments, file } = pending;
    MaweMultiImport.closeMultiSubtitleImportModal();
    MaweProjectLoad.replaceMainTrack(segments, file.name, { overlaySegments: segments.overlaySegments || [] });
    return;
  }
  MaweMultiImport.commitMultiSubtitleImport();
});
MaweDom.multiSubtitleImportModal?.addEventListener('click', (event) => {
  if (event.target === MaweDom.multiSubtitleImportModal) MaweMultiImport.closeMultiSubtitleImportModal();
});
MaweDom.multiSubtitleSplitCancel?.addEventListener('click', MaweSplitCore.closeLinkedSplitModal);
getMaweDomPanels().multiSubtitleSplitDuplicate?.addEventListener('click', () => MaweSplitCore.confirmLinkedSplit({ duplicateText: true }));
MaweDom.multiSubtitleSplitConfirm?.addEventListener('click', MaweSplitCore.confirmLinkedSplit);
MaweDom.multiSubtitleSplitModal?.addEventListener('click', (event) => {
  if (event.target === MaweDom.multiSubtitleSplitModal) MaweSplitCore.closeLinkedSplitModal();
});
// 鼠标点击 lane 会自然聚焦；这里同步 keyboardLane，供失焦后的 WASD 回退使用。
MaweDom.multiSubtitleSplitMainText?.addEventListener('focus', () => {
  if (MaweSplitCore.pendingLinkedSplit) MaweSplitCore.pendingLinkedSplit.keyboardLane = 'main';
});
MaweDom.multiSubtitleSplitText?.addEventListener('focus', () => {
  if (MaweSplitCore.pendingLinkedSplit) MaweSplitCore.pendingLinkedSplit.keyboardLane = 'extension';
});
document.addEventListener('keydown', (event) => {
  if (MaweShortcuts.isNativeDialogOpen()) return;
  if (event.key !== 'Escape' || !MaweDom.multiSubtitleImportModal?.classList.contains('show')) return;
  event.preventDefault();
  event.stopPropagation();
  MaweMultiImport.closeMultiSubtitleImportModal();
}, true);
// 拆分弹窗的键盘流：Tab 切换主/副 lane，WASD 或方向键移动 ✂️，
// Space 确认/取消确认断点；捕获阶段拦截，避免触发全局的选字幕与播放快捷键。
document.addEventListener('keydown', (event) => {
  if (MaweShortcuts.isNativeDialogOpen()) return;
  if (!MaweDom.multiSubtitleSplitModal?.classList.contains('show')) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    MaweSplitCore.closeLinkedSplitModal();
    return;
  }
  const state = MaweSplitCore.pendingLinkedSplit;
  if (!state) return;
  // 焦点在弹窗内原生控件（复选框/按钮）上时保留其自身键盘行为。
  const target = event.target instanceof Element ? event.target : null;
  const onNativeControl = Boolean(
    target?.closest('button, input, select, textarea, a, [contenteditable]'),
  );
  if (event.key === 'Tab' && !onNativeControl) {
    const current = MaweSplitCore.splitKeyboardActiveLane(state);
    const nextLane = MaweSplitCore.splitKeyboardSwitchLane(state, current);
    if (!nextLane || nextLane === current) return;
    event.preventDefault();
    event.stopPropagation();
    MaweSplitCore.focusSplitLane(state, nextLane);
    return;
  }
  if (!event.repeat
      && (event.key === 'Enter' || event.key === 'b' || event.key === 'B')
      && !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)) {
    event.preventDefault();
    event.stopPropagation();
    MaweSplitCore.confirmLinkedSplit();
    return;
  }
  if (isSpaceKey(event)) {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if (onNativeControl || event.repeat) return;
    const lane = MaweSplitCore.splitKeyboardActiveLane(state);
    if (!lane || !MaweSplitCore.splitLaneVisible(lane)) return;
    event.preventDefault();
    event.stopPropagation();
    MaweSplitCore.toggleSplitLaneKeyboardLock(state, lane);
    return;
  }
  const key = event.key.toLowerCase();
  const horizontal = key === 'a' || event.key === 'ArrowLeft' ? -1
    : key === 'd' || event.key === 'ArrowRight' ? 1 : 0;
  const vertical = key === 'w' || event.key === 'ArrowUp' ? -1
    : key === 's' || event.key === 'ArrowDown' ? 1 : 0;
  if (!horizontal && !vertical) return;
  if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
  const lane = MaweSplitCore.splitKeyboardActiveLane(state);
  if (!lane) return;
  if (!MaweSplitCore.splitLaneKeyboardInteractive(state, lane)) {
    // ⌚️ 时间码锚定的主轨静默忽略；Space/点击锁定的 lane 闪烁边缘并提示先解锁。
    if (!event.repeat && MaweSplitCore.splitLaneLocked(state, lane)) MaweSplitCore.flashSplitLaneBlockedFeedback(lane);
    return;
  }
  const nextOffset = vertical
    ? MaweSplitCore.verticalSplitLaneOffset(state, lane, vertical)
    : MaweSplitCore.stepSplitLaneOffset(state, lane, horizontal);
  if (!Number.isFinite(nextOffset)) return;
  event.preventDefault();
  event.stopPropagation();
  MaweSplitCore.updateLinkedSplitPreview(nextOffset, lane);
}, true);









const pickMediaFile = bindFileInputAction(MaweProjectMediaInputs.loadMediaFileInput, async e => {
  const file = e.target.files?.[0];
  if (!file) return false;
  if (!MaweProjectMediaInputs.pendingProjectMediaSelection) {
    const checkpoint = MaweProjectLoad.ensureProjectCheckpointForImport(file);
    const generation = MaweState.projectLoadGeneration;
    const mediaGeneration = MaweMediaLoad.mediaLoadGeneration;
    if (!await checkpoint || generation !== MaweState.projectLoadGeneration
        || mediaGeneration !== MaweMediaLoad.mediaLoadGeneration) return false;
  }
  MaweProjectMediaInputs.pendingProjectMediaSelection = null;
  const imported = await MaweMediaLoad.loadMediaFile(file);
  if (imported) {
    MaweServerSave.projectImportDirty = true;
    if (MaweServerSave.projectSaveTargetEnabled()) await MaweProjectSave.saveCurrentProject({ silent: true });
  }
  return imported;
});

MaweProjectMediaInputs.loadMediaFileInput.addEventListener('cancel', () => {
  MaweProjectMediaInputs.pendingProjectMediaSelection = null;
});

const importMedia = waitForResult => pickMediaFile(waitForResult, () => {
  MaweProjectMediaInputs.pendingProjectMediaSelection = null;
});
document.getElementById('load-media')?.addEventListener('click', () => importMedia(false));
MaweDom.projectMediaSelectButton.addEventListener('click', () => pickMediaFile(false, () => {
  // This path is finishing an already loaded project, not importing into a new one.
  MaweProjectMediaInputs.closeProjectMediaModal(false);
}));
return {
  importMedia: () => importMedia(true),
  importSubtitles: () => importSubtitles(true),
  importLyrics: () => importLyrics(true),
  pickExtensionSubtitle: () => pickSubtitleFile(false, () => {
    MaweMultiSubtitleCore.pendingSrtImportAsExtension = true;
  }),
};
}
