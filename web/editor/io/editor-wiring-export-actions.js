import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { isTextEditingTarget } from '../cues/editor-keyboard-targets.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { commitCuePanelEdit } from '../cues/editor-cue-panel.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweSpeakerLabels } from '../styles/editor-speaker-labels.js';
import { MaweAssFontAliases } from '../styles/editor-wiring-ass-font-aliases.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweGapRemoveData } from '../ui/editor-gap-remove-data.js';
import { MaweGapRemoveUi } from '../ui/editor-gap-remove-ui.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweDomPanelsWiring } from '../ui/editor-wiring-dom-panels.js';
import { MaweDynamicExports } from './editor-dynamic-exports.js';
import { MaweExportSrt } from './editor-export-srt.js';
import { MaweExportTimeline } from './editor-export-timeline.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweProjectSave } from './editor-project-save.js';
import { MaweStickerOtioExport } from './editor-sticker-otio-export.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export let MaweGapRemovedMediaExport;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
let activeGapRemovedVideoTask;

export function initMaweExportActionsWiring() {
// === 工作区库：服务器版可把工作区（窗口布局 + 显示状态）保存到本机设置，跨工程复用 ===












// 覆盖可能只存导航状态（后端自动创建），没有布局数据；只有含 navigation
// 以外字段的覆盖才能作为布局来源，否则退回内置默认布局。






















// 应用一次下拉选择：saved:* 从本机库恢复；内置 id 优先用本机覆盖版，否则用默认定义。
// 工作区 = 窗口布局 + 显示状态，切换时同时恢复该工作区保存的显示开关。






function projectSaveFingerprint() {
  return MaweState.projectFingerprint();
}



// 保存正在输入的文字，但不结束行内编辑、不替换节点、不移动光标。
function flushInlineEditsForSave() {
  // 波形快速编辑气泡的待提交文字先落盘提交（幂等），气泡保持打开。
  MaweCoreState.waveformEditor?.commitCueQuickEdit?.();
  const state = MaweInlineEdit.editingState || MaweInlineEdit.extensionEditingState;
  if (!state) {
    // Start/duration changes are committed by their own input handlers.  Only
    // flush the panel here when text input has actually opened a pending undo
    // edit; otherwise stale display values can rewrite externally changed
    // timing and schedule a second save.
    if (!MaweDom.cuePanel?.contains(document.activeElement) && MaweCuePanelState.cuePanelUndoPushed) {
      commitCuePanelEdit();
    }
    return;
  }
  const extension = Boolean(MaweInlineEdit.extensionEditingState);
  const index = extension ? state.index : state.idx;
  const track = extension ? MaweMultiSubtitleCore.getExtensionTrack(state.trackId) : null;
  const segment = extension ? track?.segments[index] : AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index];
  const text = state.textEl.innerText.replace(/\r\n?/g, '\n').trimEnd();
  if (!segment || text === segment.text) return;
  return MaweCommands.run(extension ? '编辑副字幕' : '编辑文本', () => {
    segment.text = text;
    segment._dirty = true;
    state.original = text;
    state.el.classList.add('dirty');
    if (extension) {
      MaweMultiSubtitleCore.markMultiSubtitleDirty();
      MaweCoreState.waveformEditor?.refreshExtensionCueLabel(index, state.trackId);
    } else MaweCoreState.waveformEditor?.refreshCueLabel(index);
    MaweInlineEdit.syncCuePanelAfterInlineEdit(extension ? 'extension' : 'main', index, state.trackId);
  });
}





// 把当前工程写回页面持有的浏览器文件句柄（新建工程 / 另存为选定的目标）。


// 统一保存入口：句柄目标优先（最近一次新建/另存为选定的文件），否则写回服务器绑定工程。


// 另存为：打开系统文件浏览对话框把工程文件保存到用户选择的位置。
// 与「导出工程」的区别：保存成功后当前工程名跟随新文件（标题、导出默认名随之更新），
// 且后续 Ctrl(Cmd)+S / 自动保存都写回这个新选定的文件。














document.getElementById('download-fcp7-export')?.addEventListener('click', MaweDynamicExports.openFcp7ExportModal);
MaweDom.fcp7ExportNativeText?.addEventListener('change', () => {
  // 「导出字幕轨」只在写入原生文本时参与计划构建，未勾选时禁用以免造成可用的假象。
  MaweDom.fcp7ExportSubtitleTracks.disabled = !MaweDom.fcp7ExportNativeText.checked;
});
MaweDom.fcp7ExportCancel?.addEventListener('click', MaweDynamicExports.closeFcp7ExportModal);
MaweDom.fcp7ExportConfirm?.addEventListener('click', () => { void MaweDynamicExports.exportFcp7Xml(); });
MaweDom.fcp7ExportModal?.addEventListener('click', (event) => {
  if (event.target === MaweDom.fcp7ExportModal) MaweDynamicExports.closeFcp7ExportModal();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || MaweShortcuts.isNativeDialogOpen() || !MaweDom.fcp7ExportModal.classList.contains('show')) return;
  event.preventDefault();
  event.stopPropagation();
  MaweDynamicExports.closeFcp7ExportModal();
}, true);









const DYNAMIC_EXPORT_CUSTOM_SIZE_LIMITS = { min: 16, max: 7680 };

// 打开弹窗时让「合成尺寸」自动匹配工程媒体元数据（schema §1.1 的成对宽高）；
// 命中预设选项就选中，否则落到自定义并预填媒体尺寸；没有元数据时保持现状。
function applyMediaSizeToResolutionModal(select, customRow, widthInput, heightInput) {
  if (!select) return;
  const size = AsrEditorUtils?.exportVideoSize?.(MaweBoot.DATA) || null;
  if (size && widthInput && heightInput) {
    widthInput.value = size.width;
    heightInput.value = size.height;
  }
  const preset = size ? `${size.width}x${size.height}` : '';
  if (preset && select.querySelector(`option[value="${preset}"]`)) {
    select.value = preset;
  } else if (size) {
    select.value = 'custom';
  }
  if (customRow) customRow.hidden = select.value !== 'custom';
}

function dynamicExportCanvasSize(select, widthInput, heightInput, max = DYNAMIC_EXPORT_CUSTOM_SIZE_LIMITS.max, min = DYNAMIC_EXPORT_CUSTOM_SIZE_LIMITS.min) {
  if (select?.value !== 'custom') {
    const match = /^(\d+)x(\d+)$/u.exec(select?.value || '');
    if (!match) return { width: 1920, height: 1080 };
    return { width: Number(match[1]), height: Number(match[2]) };
  }
  const width = Number(widthInput?.value);
  const height = Number(heightInput?.value);
  if (!Number.isInteger(width) || width < min || width > max
    || !Number.isInteger(height) || height < min || height > max) {
    throw new Error((max === 8192 && min === 1 ? MAWE_I18N.t('ui.custom.image.width.and.height.must.be.integers.from')
        : max === 8192 ? MAWE_I18N.t('ui.custom.image.size.needs.integer.width.and.height.between') : MAWE_I18N.t('ui.custom.canvas.size.needs.integer.width.and.height.between')));
  }
  return { width, height };
}

function bindResolutionCustomSizeToggle(select, customRow) {
  select?.addEventListener('change', () => {
    if (customRow) customRow.hidden = select.value !== 'custom';
  });
}







document.getElementById('download-lottie')?.addEventListener('click', MaweDynamicExports.openLottieExportModal);
bindResolutionCustomSizeToggle(MaweDom.lottieExportResolution, MaweDomPanelsWiring.lottieExportCustomSize);
MaweDom.lottieExportCancel?.addEventListener('click', MaweDynamicExports.closeLottieExportModal);
MaweDom.lottieExportConfirm?.addEventListener('click', () => { void MaweDynamicExports.exportLottieDynamicCaptions(); });
MaweDom.lottieExportModal?.addEventListener('click', (event) => {
  if (event.target === MaweDom.lottieExportModal) MaweDynamicExports.closeLottieExportModal();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || MaweShortcuts.isNativeDialogOpen() || !MaweDom.lottieExportModal?.classList.contains('show')) return;
  event.preventDefault();
  event.stopPropagation();
  MaweDynamicExports.closeLottieExportModal();
}, true);















document.getElementById('download-ograf')?.addEventListener('click', MaweDynamicExports.openOgrafExportModal);
bindResolutionCustomSizeToggle(MaweDom.ografExportResolution, MaweDomPanelsWiring.ografExportCustomSize);
MaweDom.ografExportCancel?.addEventListener('click', MaweDynamicExports.closeOgrafExportModal);
MaweDom.ografExportConfirm?.addEventListener('click', () => { void MaweDynamicExports.exportOgrafDynamicCaptions(); });
MaweDom.ografExportModal?.addEventListener('click', (event) => {
  if (event.target === MaweDom.ografExportModal) MaweDynamicExports.closeOgrafExportModal();
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || MaweShortcuts.isNativeDialogOpen() || !MaweDom.ografExportModal?.classList.contains('show')) return;
  event.preventDefault();
  event.stopPropagation();
  MaweDynamicExports.closeOgrafExportModal();
}, true);

const useGapExport = () => MaweGapRemoveUi?.usesGapExport?.() === true;
const gapExportBasename = () => `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}`;

MaweDom.downloadMultiSrtButton?.addEventListener('click', async () => {
  if (MaweDom.downloadMultiSrtButton.classList.contains('disabled')
      || MaweMultiSubtitleCore.getActiveExtensionTrack()?.enabled !== true) return;
  if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
  const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
  if (!track) return;
  const gap = useGapExport();
  const payload = MaweExportSrt.buildExtensionSrt(track, gap ? MaweGapRemoveData.getRemovedGapRanges() : []);
  if (!payload) return;
  await MaweExportTimeline.downloadFile(payload, `${gap ? gapExportBasename() : MaweBoot.FILENAME_BASE}_extension.srt`, 'text/plain', {
    desc: '副字幕 SRT 文件', types: { 'text/plain': ['.srt'] },
  });
});
function subtitleExportBlocked() {
  try { AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA); return false; }
  catch (error) { MaweHint.flashHint(error.message, 'warning'); return true; }
}
document.getElementById('download-bilingual-srt')?.addEventListener('click', async (event) => {
  if (subtitleExportBlocked()) return;
  if (/** @type {Element} */ (event.currentTarget).classList.contains('disabled')
      || MaweMultiSubtitleCore.getActiveExtensionTrack()?.enabled !== true) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  if (MaweInlineEdit.extensionEditingState) MaweInlineEdit.finishExtensionEdit(true);
  const gap = useGapExport();
  const payload = MaweExportSrt.buildBilingualSrt(gap ? MaweGapRemoveData.getRemovedGapRanges() : []);
  if (!payload) return;
  await MaweExportTimeline.downloadFile(payload, `${gap ? gapExportBasename() : MaweBoot.FILENAME_BASE}_bilingual.srt`, 'text/plain', {
    desc: '双语整合字幕 SRT', types: { 'text/plain': ['.srt'] },
  });
});
async function exportSrt() {
  if (subtitleExportBlocked()) return false;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const gap = useGapExport();
  const payload = gap ? MaweExportSrt.buildGapRemovedSrt() : MaweExportSrt.buildSrt();
  if (!payload) return false;
  return MaweExportTimeline.downloadFile(payload, `${gap ? gapExportBasename() : MaweBoot.FILENAME_BASE}.srt`, 'text/plain', {
    desc: 'SRT 字幕文件', types: { 'text/plain': ['.srt'] }
  });
}
document.getElementById('download-full-srt')?.addEventListener('click', exportSrt);
// ASS 导出里的 Fontname 可能被本机字体别名表改写（libass 只按 nameID1 匹配）：
// 在捕获窗口内构建，导出后用 flashHint 提示一次替换结果。
function buildAssWithFontAliasCapture(build) {
  MaweAssFontAliases?.beginReplacementCapture?.();
  try {
    return build();
  } finally {
    MaweAssFontAliases?.endReplacementCapture?.();
  }
}
function announceAssFontAliasReplacements() {
  const replacements = MaweAssFontAliases?.takeReplacementNotice?.() || [];
  if (replacements.length) {
    MaweHint.flashHint(`字体名已按本机字体归一化：${
      replacements.map(({ from, to }) => `${from} → ${to}`).join('、')
    }`, 'info');
  }
}
// A cold coverage request may outlive browser transient activation. Acquire
// the handle on the original click, not after awaiting the font inventory.
async function downloadPreparedAss(build, filename, desc) {
  AsrEditorUtils.TrackPolicy.assertExportable(MaweBoot.DATA, 'all');
  const bindingEpoch = MaweProjectLoad?.projectBindingEpoch;
  const fonts = MaweAssFontAliases;
  const loading = fonts?.ensureCoverage?.();
  const defer = fonts?.pending?.();
  const accept = { desc, types: { 'text/plain': ['.ass'] } };
  let handle = null;
  let pickerAttempted = false;
  if (defer && MaweHost.files.hasSavePicker()) {
    pickerAttempted = true;
    try {
      handle = await MaweHost.files.pickSaveFile({ suggestedName: filename,
        types: [{ description: desc, accept: accept.types }] });
    } catch (error) {
      if (error?.name === 'AbortError') return false;
      // Preserve the existing non-cancellation fallback for an unavailable
      // picker, but never cause that fallback by consuming user activation.
    }
  }
  await loading;
  await fonts?.whenReady?.();
  if (bindingEpoch !== MaweProjectLoad?.projectBindingEpoch) {
    throw new Error('工程已切换，请重新导出 ASS 字幕。');
  }
  const payload = buildAssWithFontAliasCapture(build);
  announceAssFontAliasReplacements();
  if (!payload) return false;
  if (handle) {
    await MaweHost.files.writeBlob(handle, () => new Blob([payload], { type: 'text/plain;charset=utf-8' }));
    return true;
  }
  return MaweExportTimeline.downloadFile(payload, filename, 'text/plain', accept,
    { usePicker: !pickerAttempted });
}
async function exportAss() {
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  try {
    const gap = useGapExport();
    if (gap && !MaweGapRemoveData.getRemovedGapRanges().length) return false;
    return await downloadPreparedAss(gap ? MaweExportSrt.buildGapRemovedAss : MaweExportSrt.buildAss,
      `${gap ? gapExportBasename() : MaweBoot.FILENAME_BASE}.ass`, gap ? '去空隙带样式 ASS 字幕' : '完整 ASS 字幕文件');
  } catch (error) {
    MaweHint.flashHint(`ASS 导出失败：${error.message || error}`, 'warning', { error });
    return false;
  }
}
document.getElementById('download-full-ass')?.addEventListener('click', exportAss);
document.getElementById('download-color-srt')?.addEventListener('click', () => MaweExportSrt.downloadColorSrts(useGapExport()));
async function exportPlainText() {
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA);
  const segments = AsrEditorUtils.TrackPolicy.isTrackEnabled(main, 'export') ? MaweExportSrt.cleanupMainSegments() : [];
  return MaweExportTimeline.downloadFile(AsrEditorUtils.buildPlainTextPayload(segments, {
    ...MaweSpeakerLabels.speakerLabelExportOptions(),
    assSpecialSymbolRule: MaweSettings.EDITOR_SETTINGS.assSpecialSymbolRule,
  }), `${MaweBoot.FILENAME_BASE}.txt`, 'text/plain', {
    desc: '纯文本字幕文件', types: { 'text/plain': ['.txt'] }
  });
}
document.getElementById('download-plain-text')?.addEventListener('click', exportPlainText);
document.getElementById('download-json')?.addEventListener('click', () => MaweProjectSave.exportProjectToFile());
MaweDom.saveProjectButton?.addEventListener('click', () => MaweProjectSave.saveCurrentProject());
MaweDom.saveProjectAsButton?.addEventListener('click', () => MaweProjectSave.saveProjectAsToFile());
// Project-level save shortcuts intentionally override the browser page-save
// command. finishEdit() inside saveProjectToServer commits an active text edit.
document.addEventListener('keydown', (event) => {
  if (!MaweShortcuts.isNativeDialogOpen() && MaweDom.timedTextEditModal?.classList.contains('show')) {
    const physical = MaweShortcuts.chord(event);
    // Like inline text editing, this editor retains physical Mod+S. It also
    // accepts configured chords under the existing text-input modifier rules.
    const command = MaweShortcuts.commands.find(entry => ['save', 'save-as'].includes(entry.id)
      && MaweShortcuts.effectiveBindings(entry).some(binding => binding.chord === physical));
    const textSave = physical === 'Mod+s' || physical === 'Mod+Shift+s';
    const configuredSave = command && (!isTextEditingTarget(event) || event.ctrlKey || event.metaKey);
    if (textSave || configuredSave) {
      event.preventDefault();
      if (event.repeat || event.isComposing || event.keyCode === 229) return;
      void MaweProjectSave.saveTimedTextEditFromShortcut({
        saveAs: textSave ? event.shiftKey : command.id === 'save-as',
      });
      return;
    }
  }
  const modal = MaweShortcuts.isModalOpen();
  const physical = MaweShortcuts.chord(event);
  if (modal && (physical === 'Mod+s' || physical === 'Mod+Shift+s'
      || MaweShortcuts.isOverriddenSaveChord(physical))) {
    // Block browser page saving and stale project-save chords through a modal.
    // The modal may still own the same physical key, so keep propagation.
    event.preventDefault();
    return;
  }
  event = MaweShortcuts.resolveEvent(event);
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== 's') return;
  event.preventDefault();
  if (event.shiftKey) {
    void MaweProjectSave.saveProjectAsToFile();
  } else {
    void MaweProjectSave.saveCurrentProject();
  }
});
document.getElementById('download-resolve-json')?.addEventListener('click', async () => {
  if (useGapExport()) return;
  if (subtitleExportBlocked()) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const payload = MaweExportTimeline.buildResolveJson();
  if (payload) {
    await MaweExportTimeline.downloadFile(payload, `${MaweBoot.FILENAME_BASE}_resolve.json`, 'application/json', {
      desc: 'Resolve JSON', types: { 'application/json': ['.json'] }
    });
  }
});





MaweStickerOtioExport.stickerOtioExportMode?.addEventListener('change', () => {
  MaweSettings.updateEditorSettings({ stickerOtioExportMode: MaweStickerOtioExport.stickerOtioExportMode.value });
});



document.getElementById('download-sticker-otio')?.addEventListener('click', () => {
  if (subtitleExportBlocked()) return;
  if (MaweExportTimeline.stickerExportBlocked('download-sticker-otio')) return;
  if (useGapExport()) {
    MaweStickerOtioExport.exportStickerOtio(
      'gap-removed-stickers', MaweExportTimeline.buildGapRemovedStickerOtio,
      `${gapExportBasename()}-${MAWE_I18N?.exportTag?.('stickers') || 'stickers'}.otio`, '去空隙表情包 OTIO 工程',
    );
    return;
  }
  MaweStickerOtioExport.exportStickerOtio(
    'stickers', MaweExportTimeline.buildStickerOtio, `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('stickers') || 'stickers'}.otio`, 'OTIO 工程文件'
  );
});
document.getElementById('download-gap-removed-srt')?.addEventListener('click', async () => {
  if (subtitleExportBlocked()) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const payload = MaweExportSrt.buildGapRemovedSrt();
  if (payload) {
    await MaweExportTimeline.downloadFile(payload, `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}.srt`, 'text/plain', {
      desc: '去空隙字幕 SRT', types: { 'text/plain': ['.srt'] }
    });
  }
});
document.getElementById('download-gap-removed-color-srt')?.addEventListener('click', () => MaweExportSrt.downloadColorSrts(true));
document.getElementById('download-gap-removed-ass')?.addEventListener('click', async () => {
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  try {
    // Preserve the no-gap early return without opening an empty save dialog.
    if (!MaweGapRemoveData.getRemovedGapRanges().length) { MaweExportSrt.buildGapRemovedAss(); return; }
    await downloadPreparedAss(() => MaweExportSrt.buildGapRemovedAss(),
      `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}.ass`, '去空隙带样式 ASS 字幕');
  } catch (error) {
    MaweHint.flashHint(`ASS 导出失败：${error.message || error}`, 'warning', { error });
  }
});
document.getElementById('download-otio')?.addEventListener('click', async () => {
  if ((MaweSettings.EDITOR_SETTINGS.otioExportIncludeSrt || MaweSettings.EDITOR_SETTINGS.otioExportIncludeMarkers
      || MaweSettings.EDITOR_SETTINGS.otioExportIncludeStickers) && subtitleExportBlocked()) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const gap = useGapExport();
  const basename = gap ? gapExportBasename() : MaweBoot.FILENAME_BASE;
  const payload = gap ? MaweExportTimeline.buildGapRemovedOtio() : MaweExportTimeline.buildSourceOtio();
  if (!payload) return;
  await MaweExportTimeline.downloadFile(payload, basename + '.otio', 'application/vnd.opentimelineio+json', {
    desc: gap ? '去空隙 OTIO 工程' : 'OTIO 工程', types: { 'application/vnd.opentimelineio+json': ['.otio'] }
  });
  if (MaweSettings.EDITOR_SETTINGS.otioExportIncludeSrt) {
    const srt = gap ? MaweExportSrt.buildGapRemovedSrt() : MaweExportSrt.buildSrt();
    if (!srt) return;
    await MaweExportTimeline.downloadFile(srt, `${basename}.srt`, 'text/plain', {
      desc: gap ? '去空隙字幕 SRT' : '完整 SRT 字幕文件', types: { 'text/plain': ['.srt'] }
    }, { separateFrame: true });
  }
});
document.getElementById('download-otioz')?.addEventListener('click', async () => {
  if ((MaweSettings.EDITOR_SETTINGS.otioExportIncludeSrt || MaweSettings.EDITOR_SETTINGS.otioExportIncludeMarkers
      || MaweSettings.EDITOR_SETTINGS.otioExportIncludeStickers) && subtitleExportBlocked()) return;
  const gap = useGapExport();
  const basename = gap ? gapExportBasename() : MaweBoot.FILENAME_BASE;
  const saved = await MaweExportTimeline.exportTimelineOtioz(
    gap ? 'gap-removed' : 'source',
    gap ? MaweExportTimeline.buildGapRemovedOtio : MaweExportTimeline.buildSourceOtio,
    basename + '.otioz',
    gap ? '去空隙时间线 OTIOZ 打包工程' : 'OTIOZ 打包工程',
  );
  if (saved && MaweSettings.EDITOR_SETTINGS.otioExportIncludeSrt) {
    const srt = gap ? MaweExportSrt.buildGapRemovedSrt() : MaweExportSrt.buildSrt();
    if (!srt) return;
    await MaweExportTimeline.downloadFile(srt, `${basename}.srt`, 'text/plain', {
      desc: gap ? '去空隙字幕 SRT' : '完整 SRT 字幕文件', types: { 'text/plain': ['.srt'] }
    }, { separateFrame: true });
  }
});
document.getElementById('download-gap-removed-otio')?.addEventListener('click', async () => {
  if ((MaweSettings.EDITOR_SETTINGS.otioExportIncludeSrt || MaweSettings.EDITOR_SETTINGS.otioExportIncludeMarkers
      || MaweSettings.EDITOR_SETTINGS.otioExportIncludeStickers) && subtitleExportBlocked()) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const payload = MaweExportTimeline.buildGapRemovedOtio();
  if (!payload) return;
  await MaweExportTimeline.downloadFile(payload, `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}.otio`, 'application/vnd.opentimelineio+json', {
    desc: '去空隙 OTIO 工程', types: { 'application/vnd.opentimelineio+json': ['.otio'] }
  });
  if (MaweSettings.EDITOR_SETTINGS.otioExportIncludeSrt) {
    const srtPayload = MaweExportSrt.buildGapRemovedSrt();
    if (srtPayload) {
      await MaweExportTimeline.downloadFile(srtPayload, `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}.srt`, 'text/plain', {
        desc: '去空隙字幕 SRT', types: { 'text/plain': ['.srt'] }
      }, { separateFrame: true });
    }
  }
});
document.getElementById('download-gap-removed-otioz')?.addEventListener('click', async () => {
  if ((MaweSettings.EDITOR_SETTINGS.otioExportIncludeSrt || MaweSettings.EDITOR_SETTINGS.otioExportIncludeMarkers
      || MaweSettings.EDITOR_SETTINGS.otioExportIncludeStickers) && subtitleExportBlocked()) return;
  const saved = await MaweExportTimeline.exportTimelineOtioz(
    'gap-removed',
    MaweExportTimeline.buildGapRemovedOtio,
    `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}.otioz`,
    '去空隙时间线 OTIOZ 打包工程',
  );
  if (saved && MaweSettings.EDITOR_SETTINGS.otioExportIncludeSrt) {
    const srtPayload = MaweExportSrt.buildGapRemovedSrt();
    if (srtPayload) {
      await MaweExportTimeline.downloadFile(srtPayload, `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}.srt`, 'text/plain', {
        desc: '去空隙字幕 SRT', types: { 'text/plain': ['.srt'] }
      }, { separateFrame: true });
    }
  }
});
document.getElementById('download-gap-removed-ffconcat')?.addEventListener('click', async () => {
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const payload = MaweExportSrt.buildGapRemovedFfconcat();
  if (payload) {
    await MaweExportTimeline.downloadFile(payload, `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}.ffconcat`, 'text/plain', {
      desc: 'FFconcat 剪辑计划', types: { 'text/plain': ['.ffconcat'] }
    });
  }
});
document.getElementById('download-gap-removed-video')?.addEventListener('click', async () => {
  if (activeGapRemovedVideoTask) return;
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const config = MaweBoot.SERVER_CONFIG;
  const isAudio = config?.gapRemovedMediaKind === 'audio';
  const sourceName = config?.gapRemovedMediaSourceName ?? config?.gapRemovedVideoSourceName;
  const sourceExtension = typeof sourceName === 'string' ? sourceName.match(/\.[^.]+$/)?.[0]?.toLowerCase() : '';
  const mimeByExtension = {
    '.mp4': 'video/mp4', '.mkv': 'video/x-matroska', '.avi': 'video/x-msvideo',
    '.mov': 'video/quicktime', '.wmv': 'video/x-ms-wmv', '.flv': 'video/x-flv',
    '.webm': 'video/webm', '.ts': 'video/mp2t', '.m4v': 'video/x-m4v',
  };
  const outputExtension = config?.gapRemovedMediaOutputExtension ?? sourceExtension;
  const outputMime = config?.gapRemovedMediaOutputMime ?? mimeByExtension[outputExtension];
  const canExport = () => config?.canGapRemovedMediaExport ?? config?.canGapRemovedVideoExport;
  const safeError = (error, fallback) => {
    const message = error?.message || error;
    if (typeof message !== 'string' || !message || message.length > 240
        || /extract_extradata|No start code|Invalid data found|[A-Z]:[\\/]|maw-media-job-/i.test(message)) return fallback;
    return MAWE_I18N.feedback(message);
  };
  if (!canExport() || !config.gapRemovedVideoExportUrl
      || !Number.isSafeInteger(config.bindingGeneration) || config.bindingGeneration < 1
      || typeof config.sourceMediaId !== 'string' || !config.sourceMediaId
      || typeof sourceName !== 'string' || !sourceName) {
    MaweHint.flashHint(MAWE_I18N.t('ui.open.a.project.with.its.source.media.from.the'), 'warning');
    return;
  }
  if (!MaweHost.files.hasSavePicker() || !outputMime || !outputExtension
      || (!isAudio && mimeByExtension[outputExtension] !== outputMime) || (isAudio && (outputExtension !== '.wav' || outputMime !== 'audio/wav'))) {
    MaweHint.flashHint((isAudio ? MAWE_I18N.t('ui.this.browser.or.media.format.does.not.support.saving') : MAWE_I18N.t('ui.this.browser.or.media.format.does.not.support.saving.2')), 'warning');
    return;
  }
  const context = MaweExportSrt.gapRemovedExportContext();
  if (!context) return;
  const bindingGeneration = config.bindingGeneration;
  const sourceMediaId = config.sourceMediaId;
  const projectBindingEpoch = MaweProjectLoad?.projectBindingEpoch;
  const exportUrl = config.gapRemovedVideoExportUrl;
  const jobsUrl = config.gapRemovedVideoJobsUrl;
  const requestToken = config.requestToken;
  const initialConfiguredAudioTrack = config.gapRemovedMediaAudioTrack;
  const currentAudioTrack = () => {
    const metadata = MaweBoot.DATA?.media_metadata;
    if (metadata && typeof metadata === 'object') {
      if (Number.isInteger(metadata.selected_audio_track) && metadata.selected_audio_track >= 0) return metadata.selected_audio_track;
      const track = metadata.audio_tracks?.find?.(entry => entry?.default === true
        && Number.isInteger(entry.audio_index) && entry.audio_index >= 0);
      return track?.audio_index ?? 0;
    }
    return Number.isInteger(config.gapRemovedMediaAudioTrack) && config.gapRemovedMediaAudioTrack >= 0
      ? config.gapRemovedMediaAudioTrack : undefined;
  };
  const selectedAudioTrack = isAudio ? currentAudioTrack() : undefined;
  const intervals = context.intervals.map(({ start, end }) => ({ startMs: start, endMs: end }));
  const keepToSourceEnd = isAudio && intervals.at(-1)?.endMs === context.durationMs;
  const audioSelection = selectedAudioTrack === undefined ? {} : { selectedAudioTrack, keepToSourceEnd, editorDurationMs: context.durationMs };
  let buildVideoSrt = null;
  if (!isAudio) {
    try { buildVideoSrt = MaweExportSrt.captureVideoSrt?.() || null; }
    catch (error) { MaweHint.flashHint(`无法生成匹配字幕：${error.message || error}`, 'warning', { error }); }
  }
  let videoTimeline = null;
  const isBindingCurrent = () => MaweBoot.SERVER_CONFIG === config && canExport()
    && config.bindingGeneration === bindingGeneration && config.sourceMediaId === sourceMediaId
    && (config.gapRemovedMediaSourceName ?? config.gapRemovedVideoSourceName) === sourceName
    && (config.gapRemovedMediaOutputExtension ?? sourceExtension) === outputExtension
    && (config.gapRemovedMediaOutputMime ?? mimeByExtension[outputExtension]) === outputMime
    && (!isAudio || (config.gapRemovedMediaAudioTrack === initialConfiguredAudioTrack
      && currentAudioTrack() === selectedAudioTrack))
    && (config.gapRemovedMediaKind === 'audio') === isAudio && config.gapRemovedVideoExportUrl === exportUrl
    && config.requestToken === requestToken && MaweProjectLoad?.projectBindingEpoch === projectBindingEpoch;
  MaweHint.flashHint((isAudio ? MAWE_I18N.t('ui.cut.the.kept.audio.intervals.precisely.and.export.as') : MAWE_I18N.t('ui.reconstruct.the.kept.video.intervals.cuts.may.be.affected')), 'info');

  let handle;
  try {
    const suggestedName = `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}${outputExtension}`;
    handle = await MaweHost.files.pickSaveFile({
      suggestedName,
      types: [{ description: (isAudio ? MAWE_I18N.t('ui.reconstructed.audio') : MAWE_I18N.t('ui.reconstructed.video')), accept: { [outputMime]: [outputExtension] } }],
    });
  } catch (error) {
    if (error?.name === 'AbortError') return;
    MaweHint.flashHint(`${(isAudio ? MAWE_I18N.t('ui.could.not.choose.an.audio.save.location') : MAWE_I18N.t('ui.could.not.open.the.video.save.location.picker'))}：${safeError(error, MAWE_I18N.t('ui.check.write.access.to.the.save.location.and.retry'))}`, 'warning', { error });
    return;
  }
  // The picker can yield while this page (or another server tab) changes project.
  // Never combine the old interval snapshot with a new source binding.
  if (!isBindingCurrent()) {
    MaweHint.flashHint((isAudio ? MAWE_I18N.t('ui.the.project.or.source.media.changed.start.the.audio') : MAWE_I18N.t('ui.the.project.or.source.media.changed.start.the.video')), 'warning');
    return;
  }
  if (handle.name.toLowerCase() === sourceName.toLowerCase()) {
    MaweHint.flashHint((isAudio ? MAWE_I18N.t('ui.the.output.name.must.differ.from.the.source.audio') : MAWE_I18N.t('ui.the.output.name.must.differ.from.the.source.video')), 'warning');
    return;
  }
  if (!handle.name.toLowerCase().endsWith(outputExtension)) {
    MaweHint.flashHint((isAudio ? MAWE_I18N.t('ui.use.the.wav.extension.for.audio.export') : MAWE_I18N.t('ui.the.output.extension.must.match.the.source.video')), 'warning');
    return;
  }

  let writable = null;
  let reader = null;
  let response = null;
  let transferComplete = false;
  let noOutputComplete = false;
  let task = null;
  let panel = null;
  let stopButton = null;
  let statusLabel = null;
  let progressBar = null;
  let expansionLabel = null;
  let expansionNotice = null;
  let removalSummary = null;
  let removalDetails = null;
  let removalDetailsTitle = null;
  let removalDetailsLimit = null;
  let removalDetailsList = null;
  let removalDiagnosticKey = null;
  let removalGapRows = [];
  let rejectStop;
  let committing = false;
  let cleanupWarningShown = false;
  const warnCleanup = (error) => {
    if (cleanupWarningShown) return;
    cleanupWarningShown = true;
    MaweHint.flashHint(safeError(error, MAWE_I18N.t('ui.could.not.confirm.the.export.has.stopped.please.retry')), 'warning', { error });
  };
  const stopped = new Promise((_, reject) => { rejectStop = reject; });
  void stopped.catch(() => {});
  const raceStop = (promise) => task ? Promise.race([promise, stopped]) : promise;
  const pause = () => new Promise(resolve => setTimeout(resolve, 250));
  const button = /** @type {HTMLElement & {disabled?: boolean}} */ (document.getElementById('download-gap-removed-video'));
  const setProgress = (text, value = null) => {
    if (!panel) return;
    statusLabel.textContent = text;
    if (value === null) progressBar.removeAttribute('value');
    else progressBar.value = Math.max(0, Math.min(1, value));
  };
  const durationValue = value => typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? MAWE_I18N.t('ui.seconds.seconds').replace('{seconds}', (value / 1000).toFixed(3)) : MAWE_I18N.t('ui.unknown');
  const diagnosticReasons = {
    hevc_cra: MAWE_I18N.t('ui.this.cra.entry.is.not.currently.used.as.a'),
    h264_recovery: MAWE_I18N.t('ui.this.is.an.open.gop.or.recovery.entry.safe'),
    hevc_non_idr: MAWE_I18N.t('ui.this.entry.cannot.be.decoded.independently'),
    h264_non_idr: MAWE_I18N.t('ui.this.entry.cannot.be.decoded.independently'),
    unsupported_codec: MAWE_I18N.t('ui.safe.cut.point.analysis.is.not.yet.supported.for'),
    unsupported_container: MAWE_I18N.t('ui.safe.cut.point.analysis.is.not.yet.supported.for.2'),
    invalid_packet_layout: MAWE_I18N.t('ui.packet.information.is.insufficient.to.confirm.a.safe.cut'),
    invalid_packet_metadata: MAWE_I18N.t('ui.packet.information.is.insufficient.to.confirm.a.safe.cut'),
    read_error: MAWE_I18N.t('ui.could.not.read.media.information'),
    ambiguous_nal_length: MAWE_I18N.t('ui.the.video.data.unit.boundaries.could.not.be.confirmed'),
    unsupported_lacing: MAWE_I18N.t('ui.safe.cut.point.analysis.is.not.yet.supported.for.3'),
    unsupported_packet_transform: MAWE_I18N.t('ui.safe.cut.point.analysis.is.not.yet.supported.for.3'),
    container_element_limit: MAWE_I18N.t('ui.the.cut.point.data.exceeded.the.analysis.limit.a'),
    payload_position_unverified: MAWE_I18N.t('ui.the.video.data.position.could.not.be.confirmed'),
    point_budget_exhausted: MAWE_I18N.t('ui.the.analysis.budget.was.reached.some.cut.points.remain'),
    budget_exhausted: MAWE_I18N.t('ui.the.analysis.budget.was.reached.some.cut.points.remain'),
    nal_limit: MAWE_I18N.t('ui.the.cut.point.data.exceeded.the.analysis.limit.a'),
    display_boundary_overlap: MAWE_I18N.t('ui.display.and.decoding.boundaries.overlap.this.interval.was.retained'),
    keyframe_alignment: MAWE_I18N.t('ui.alignment.to.safe.keyframes.retained.part.of.the.gap'),
    no_common_video_boundary: MAWE_I18N.t('ui.no.usable.safe.cut.point.was.found'),
  };
  const updateRemovalDiagnostics = state => {
    if (!removalSummary) return;
    const timeline = state.videoTimeline;
    const key = JSON.stringify([timeline || null, state.stage === 'preparing']);
    if (key === removalDiagnosticKey) return;
    removalDiagnosticKey = key;
    for (const [field, label] of [
      ['requestedRemovedMs', MAWE_I18N.t('ui.planned.removal')], ['actualRemovedMs', MAWE_I18N.t('ui.safely.removable')], ['retainedGapMs', MAWE_I18N.t('ui.still.retained')],
    ]) {
      const value = removalSummary.querySelector(`[data-removal-value="${field}"]`);
      value.textContent = timeline ? durationValue(timeline[field]) : (state.stage === 'preparing' ? MAWE_I18N.t('ui.calculating') : MAWE_I18N.t('ui.unknown'));
      value.setAttribute('aria-label', `${label} ${value.textContent}`);
    }
    const gaps = Array.isArray(timeline?.gaps) ? timeline.gaps.filter(gap => (
      gap && (typeof gap.retainedGapMs === 'number' && gap.retainedGapMs > 0
        || typeof gap.actualRemovedMs === 'number' && typeof gap.requestedRemovedMs === 'number'
          && gap.actualRemovedMs < gap.requestedRemovedMs
        || !Number.isFinite(gap.actualRemovedMs) && Array.isArray(gap.reasons) && gap.reasons.length)
    )) : [];
    const count = timeline?.unremovedGapCount;
    removalDetails.hidden = !(gaps.length || typeof count === 'number' && count > 0);
    const internal = timeline?.internalUnremovedGapCount;
    removalDetailsTitle.textContent = typeof count === 'number' && Number.isSafeInteger(count) && count >= 0
      ? (Number.isSafeInteger(internal) && internal >= 0
        ? MAWE_I18N.t('ui.partially.or.fully.retained.gaps.count.internal.internal').replace('{internal}', String(internal))
        : MAWE_I18N.t('ui.partially.or.fully.retained.gaps.count')).replace('{count}', String(count)) : MAWE_I18N.t('ui.gap.handling.details');
    removalDetailsLimit.hidden = timeline?.gapDetailsTruncated !== true;
    removalGapRows = gaps;
    renderRemovalDetails();
  };
  const renderRemovalDetails = () => {
    // Keep the first precheck response cheap even for projects with many gaps.
    // Detail rows are created only when requested, and remain in a bounded scroller.
    if (!removalDetails?.open) return;
    removalDetailsList.replaceChildren();
    for (const gap of removalGapRows) {
      const item = document.createElement('li');
      const interval = document.createElement('div');
      interval.className = 'gap-video-job-gap-range';
      const positionLabel = { leading: MAWE_I18N.t('ui.leading.gap'), internal: MAWE_I18N.t('ui.internal.gap'), trailing: MAWE_I18N.t('ui.trailing.gap') }[gap.position];
      interval.textContent = (positionLabel ? `${positionLabel} · ` : '')
        + MAWE_I18N.t('ui.source.interval.start.end').replace('{start}', durationValue(gap.sourceStartMs))
        .replace('{end}', durationValue(gap.sourceEndMs));
      const retained = document.createElement('div');
      retained.textContent = MAWE_I18N.t('ui.still.retained.duration').replace('{duration}', durationValue(gap.retainedGapMs));
      const reasons = document.createElement('div');
      reasons.className = 'gap-video-job-gap-reason';
      const codes = Array.isArray(gap.reasons) ? gap.reasons : [];
      reasons.textContent = [...new Set(codes.map(code => diagnosticReasons[code] || MAWE_I18N.t('ui.no.specific.reason.was.provided')))].join('；')
        || MAWE_I18N.t('ui.no.specific.reason.was.provided');
      item.append(interval, retained, reasons);
      removalDetailsList.append(item);
    }
    if (!removalGapRows.length && !removalDetails.hidden) {
      const item = document.createElement('li');
      item.textContent = MAWE_I18N.t('ui.source.interval.details.are.not.available.yet');
      removalDetailsList.append(item);
    }
  };
  const finishResultPanel = withoutOutput => {
    if (!panel) return;
    panel.dataset.completed = 'true';
    if (withoutOutput) panel.dataset.noOutput = 'true';
    setProgress((withoutOutput ? MAWE_I18N.t('ui.no.gaps.could.be.removed.safely.no.video.was') : isAudio
      ? MAWE_I18N.t('ui.the.gap.removed.audio.was.reconstructed.and.saved') : MAWE_I18N.t('ui.the.gap.removed.video.was.reconstructed.and.saved')), withoutOutput ? null : 1);
    progressBar.hidden = withoutOutput;
    stopButton.removeEventListener('click', requestStop);
    stopButton.remove();
    const actions = document.createElement('div');
    actions.className = 'gap-video-job-actions';
    const srt = withoutOutput ? null : buildVideoSrt?.(videoTimeline);
    if (srt !== null && srt !== undefined) {
      const saveSrt = document.createElement('button');
      saveSrt.id = 'gap-video-job-save-srt';
      saveSrt.textContent = MAWE_I18N.t('ui.save.matching.subtitles.srt');
      saveSrt.addEventListener('click', async () => {
        saveSrt.disabled = true;
        try {
          await MaweExportTimeline.downloadFile(srt, handle.name.replace(/\.[^.]+$/, '') + '.srt', 'text/plain',
            { desc: 'SRT', types: { 'text/plain': ['.srt'] } });
        } catch (error) { MaweHint.flashHint(safeError(error, MAWE_I18N.t('ui.could.not.save.subtitles.please.try.again')), 'warning', { error }); }
        finally { saveSrt.disabled = false; }
      });
      actions.append(saveSrt);
    }
    const close = document.createElement('button');
    close.id = 'gap-video-job-close';
    close.textContent = MAWE_I18N.t('ui.close');
    close.addEventListener('click', () => panel.remove(), { once: true });
    actions.append(close);
    panel.append(actions);
  };
  const stopBackend = () => {
    if (!task) return Promise.resolve();
    if (task.cancelRequest) return task.cancelRequest;
    task.cancelRequest = (async () => {
      const controller = new AbortController();
      let deadlineTimer;
      const timeout = new Promise((_, reject) => {
        deadlineTimer = setTimeout(() => {
          reject(new Error(MAWE_I18N.t('ui.could.not.confirm.the.export.has.stopped.please.retry')));
          controller.abort();
        }, 30000);
      });
      try {
        await Promise.race([(async () => { while (true) {
        const cancelUrl = task.id ? `${jobsUrl}/${encodeURIComponent(task.id)}/cancel` : `${jobsUrl}/cancel-admission`;
        const reply = await MaweHost.server.fetch(cancelUrl, {
          method: 'POST', keepalive: true, signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestToken, admissionToken: task.admissionToken }),
        });
        const state = await reply.json();
        if (!reply.ok) throw new Error(MAWE_I18N.feedback(state) || MAWE_I18N.t('ui.could.not.confirm.the.export.has.stopped.please.retry'));
        if (state.cleanupComplete === true) return;
        if (state.cleanupError) throw new Error(MAWE_I18N.t('ui.the.export.has.ended.but.temporary.files.could.not'));
        if (state.state === 'failed') {
          throw new Error(state.cleanupError
            ? MAWE_I18N.t('ui.the.export.has.ended.but.temporary.files.could.not')
            : MAWE_I18N.t('ui.could.not.confirm.the.export.has.stopped.please.retry'));
        }
        if (['cancelled', 'completed'].includes(state.state) && state.cleanupComplete !== false) return;
        await pause();
        } })(), timeout]);
      } finally {
        clearTimeout(deadlineTimer);
        controller.abort();
      }
    })();
    return task.cancelRequest;
  };
  const confirmBackendCleanup = async () => {
    if (!task?.id) return;
    const controller = new AbortController();
    let deadlineTimer;
    const timeout = new Promise((_, reject) => {
      deadlineTimer = setTimeout(() => {
        reject(new Error(MAWE_I18N.t('ui.the.file.was.saved.but.temporary.file.cleanup.could')));
        controller.abort();
      }, 30000);
    });
    try {
      await Promise.race([(async () => {
        while (true) {
          const reply = await MaweHost.server.fetch(`${jobsUrl}/${encodeURIComponent(task.id)}`, {
            headers: { 'X-MAW-Request-Token': requestToken }, signal: controller.signal,
          });
          const state = await reply.json();
          if (!reply.ok) throw new Error(MAWE_I18N.t('ui.the.file.was.saved.but.temporary.file.cleanup.could'));
          if (state.cleanupError) throw new Error(MAWE_I18N.t('ui.the.export.has.ended.but.temporary.files.could.not'));
          if (state.cleanupComplete === true) return;
          // Old servers do not report disposal; retain their terminal contract.
          if (state.cleanupComplete === undefined && ['completed', 'cancelled'].includes(state.state)) return;
          if (state.state === 'failed') throw new Error(MAWE_I18N.t('ui.the.file.was.saved.but.temporary.file.cleanup.could'));
          await pause();
        }
      })(), timeout]);
    } finally {
      clearTimeout(deadlineTimer);
      controller.abort();
    }
  };
  const requestStop = () => {
    if (!task || task.stopRequested || committing) return;
    task.stopRequested = true;
    task.controller.abort();
    const error = new Error((isAudio ? MAWE_I18N.t('ui.audio.export.stopped') : MAWE_I18N.t('ui.video.export.stopped')));
    error.name = 'AbortError';
    rejectStop(error);
    setProgress(MAWE_I18N.t('ui.stopping.the.export'));
    stopButton.disabled = true;
    void stopBackend().catch(() => {});
  };
  const ensureCurrent = () => {
    if (!isBindingCurrent() || config.gapRemovedVideoJobsUrl !== jobsUrl) {
      requestStop();
      throw new Error((isAudio ? MAWE_I18N.t('ui.the.project.or.source.media.changed.start.the.audio') : MAWE_I18N.t('ui.the.project.or.source.media.changed.start.the.video')));
    }
    if (task?.stopRequested) {
      const error = new Error((isAudio ? MAWE_I18N.t('ui.audio.export.stopped') : MAWE_I18N.t('ui.video.export.stopped')));
      error.name = 'AbortError';
      throw error;
    }
  };
  try {
    // A second picker can resume while another export is already running.
    if (activeGapRemovedVideoTask) return;
    if (typeof jobsUrl === 'string' && jobsUrl) {
      const random = crypto.getRandomValues(new Uint8Array(32));
      const admissionToken = Array.from(random, value => value.toString(16).padStart(2, '0')).join('');
      task = { id: null, admissionToken, controller: new AbortController(), stopRequested: false, cancelRequest: null };
      activeGapRemovedVideoTask = task;
      button.disabled = true;
      document.querySelectorAll('.gap-video-job[data-completed]').forEach(previous => previous.remove());
      panel = document.createElement('div');
      panel.className = 'gap-video-job';
      panel.setAttribute('role', 'status');
      panel.setAttribute('aria-live', 'polite');
      statusLabel = document.createElement('div');
      statusLabel.id = 'gap-video-job-status';
      progressBar = document.createElement('progress');
      progressBar.max = 1;
      progressBar.setAttribute('aria-label', (isAudio ? MAWE_I18N.t('ui.reconstructed.audio') : MAWE_I18N.t('ui.reconstructed.video')));
      stopButton = document.createElement('button');
      stopButton.id = 'gap-video-job-stop';
      stopButton.textContent = (isAudio ? MAWE_I18N.t('ui.stop.audio.export') : MAWE_I18N.t('ui.stop.video.export'));
      stopButton.addEventListener('click', requestStop);
      panel.append(statusLabel, progressBar, stopButton);
      if (!isAudio) {
        removalSummary = document.createElement('dl');
        removalSummary.id = 'gap-video-job-removal-summary';
        removalSummary.className = 'gap-video-job-removal-summary';
        for (const [field, label] of [
          ['requestedRemovedMs', MAWE_I18N.t('ui.planned.removal')], ['actualRemovedMs', MAWE_I18N.t('ui.safely.removable')], ['retainedGapMs', MAWE_I18N.t('ui.still.retained')],
        ]) {
          const metric = document.createElement('div');
          const title = document.createElement('dt');
          title.textContent = label;
          const value = document.createElement('dd');
          value.dataset.removalValue = field;
          value.textContent = MAWE_I18N.t('ui.calculating');
          metric.append(title, value);
          removalSummary.append(metric);
        }
        removalDetails = document.createElement('details');
        removalDetails.id = 'gap-video-job-removal-details';
        removalDetails.hidden = true;
        removalDetailsTitle = document.createElement('summary');
        removalDetailsTitle.textContent = MAWE_I18N.t('ui.gap.handling.details');
        removalDetailsLimit = document.createElement('div');
        removalDetailsLimit.className = 'gap-video-job-explanation';
        removalDetailsLimit.textContent = MAWE_I18N.t('ui.only.some.details.are.shown.the.counts.include.all');
        removalDetailsLimit.hidden = true;
        removalDetailsList = document.createElement('ul');
        removalDetails.append(removalDetailsTitle, removalDetailsLimit, removalDetailsList);
        removalDetails.addEventListener('toggle', () => { if (removalDetails.open) renderRemovalDetails(); });
        progressBar.before(removalSummary, removalDetails);
        expansionLabel = document.createElement('div');
        expansionLabel.id = 'gap-video-job-expansion';
        expansionLabel.textContent = MAWE_I18N.t('ui.cumulative.expansion.calculating');
        expansionNotice = document.createElement('div');
        expansionNotice.className = 'gap-video-job-explanation';
        expansionNotice.hidden = true;
        const explanation = document.createElement('div');
        explanation.className = 'gap-video-job-explanation';
        explanation.textContent = MAWE_I18N.t('ui.extra.retained.duration.after.merging.keyframe.expanded.intervals.the');
        progressBar.before(expansionLabel, explanation, expansionNotice);
      }
      document.body.append(panel);
      window.addEventListener('pagehide', requestStop);
      setProgress(MAWE_I18N.t('ui.preparing.the.export'));
      // The client token makes cancellation safe even before the server ID is
      // delivered, including pagehide or a response which never finishes.
      const admission = await raceStop(MaweHost.server.fetch(jobsUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestToken, bindingGeneration, sourceMediaId, intervals, ...audioSelection,
          admissionToken, admissionDeadline: Date.now() + 60000 }),
        signal: task.controller.signal,
      }));
      let state = await raceStop(admission.json());
      if (!admission.ok) throw new Error(MAWE_I18N.feedback(state) || `服务器返回 ${admission.status}`);
      if (typeof state.jobId !== 'string' || !state.jobId) throw new Error(MAWE_I18N.t('ui.the.export.status.is.invalid.please.retry'));
      task.id = state.jobId;
      while (true) {
        ensureCurrent();
        if (state.jobId !== task.id || state.bindingGeneration !== bindingGeneration || state.sourceMediaId !== sourceMediaId) {
          throw new Error(MAWE_I18N.t('ui.the.export.status.is.invalid.please.retry'));
        }
        updateRemovalDiagnostics(state);
        if (expansionLabel) {
          const expansion = state.videoTimeline?.keyframeExpansionMs;
          expansionLabel.textContent = Number.isFinite(expansion) && expansion >= 0
            ? MAWE_I18N.t('ui.cumulative.expansion.seconds.seconds').replace('{seconds}', (expansion / 1000).toFixed(3))
            : (state.stage === 'preparing' ? MAWE_I18N.t('ui.cumulative.expansion.calculating') : MAWE_I18N.t('ui.cumulative.expansion.unavailable'));
          expansionNotice.hidden = state.noOutput === true || state.videoTimeline?.noGapsRemoved !== true;
          expansionNotice.textContent = state.noOutput === true ? '' : MAWE_I18N.t('ui.no.gaps.remain.removable.after.expansion.to.safe.keyframes');
        }
        if (!isAudio && state.noOutput === true && state.state === 'completed') {
          videoTimeline = state.videoTimeline;
          noOutputComplete = true;
          committing = true;
          finishResultPanel(true);
          if (state.cleanupComplete !== true) {
            try { await confirmBackendCleanup(); }
            catch (error) { warnCleanup(error); }
          }
          return;
        }
        if (state.state === 'ready') { videoTimeline = state.videoTimeline; break; }
        if (['failed', 'cancelled', 'completed'].includes(state.state)) throw new Error(MAWE_I18N.feedback(state) || MAWE_I18N.t('ui.the.export.status.is.invalid.please.retry'));
        const stages = {
          preparing: (isAudio ? MAWE_I18N.t('ui.reading.the.source.audio') : MAWE_I18N.t('ui.reading.source.video.information')), rebuilding: (isAudio ? MAWE_I18N.t('ui.reconstructing.the.gap.removed.audio') : MAWE_I18N.t('ui.reconstructing.the.gap.removed.video')),
          exporting: MAWE_I18N.t('ui.cutting.and.joining.audio'),
          verifying: MAWE_I18N.t('ui.verifying.the.reconstructed.video'), validating: MAWE_I18N.t('ui.verifying.the.reconstructed.video'),
        };
        const percent = ['rebuilding', 'exporting'].includes(state.stage) && typeof state.progress === 'number' ? state.progress : null;
        setProgress((stages[state.stage] || MAWE_I18N.t('ui.preparing.the.export')) + (percent === null ? '' : ` ${Math.round(percent * 100)}%`), percent);
        await raceStop(pause());
        const poll = await raceStop(MaweHost.server.fetch(`${jobsUrl}/${encodeURIComponent(task.id)}`, {
          headers: { 'X-MAW-Request-Token': requestToken }, signal: task.controller.signal,
        }));
        state = await raceStop(poll.json());
        if (!poll.ok) throw new Error(MAWE_I18N.feedback(state) || `服务器返回 ${poll.status}`);
      }
      ensureCurrent();
      setProgress((isAudio ? MAWE_I18N.t('ui.downloading.and.saving.the.audio') : MAWE_I18N.t('ui.downloading.and.writing.the.video')), 0);
      response = await raceStop(MaweHost.server.fetch(`${jobsUrl}/${encodeURIComponent(task.id)}/download`, {
        headers: { 'X-MAW-Request-Token': requestToken }, signal: task.controller.signal,
      }));
    } else {
    MaweHint.flashHint((isAudio ? MAWE_I18N.t('ui.reconstructing.the.gap.removed.audio') : MAWE_I18N.t('ui.reconstructing.the.gap.removed.video')));
    response = await MaweHost.server.fetch(exportUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestToken,
        bindingGeneration,
        sourceMediaId,
        intervals,
        ...audioSelection,
      }),
    });
    }
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(MAWE_I18N.feedback(error) || `服务器返回 ${response.status}`);
    }
    const contentType = (response.headers.get('Content-Type') || '').split(';', 1)[0].trim().toLowerCase();
    if (contentType !== outputMime) {
      throw new Error((isAudio ? MAWE_I18N.t('ui.the.exported.file.format.is.unexpected.please.retry') : MAWE_I18N.t('ui.the.server.returned.a.video.format.that.differs.from')));
    }
    if (!response.body?.getReader) throw new Error((isAudio ? MAWE_I18N.t('ui.this.browser.does.not.support.streaming.audio.saves') : MAWE_I18N.t('ui.this.browser.does.not.support.streaming.video.saves')));
    const expectedLength = Number(response.headers.get('Content-Length'));
    if (!Number.isSafeInteger(expectedLength) || expectedLength <= 0) {
      throw new Error((isAudio ? MAWE_I18N.t('ui.the.server.returned.an.invalid.audio.file.size') : MAWE_I18N.t('ui.the.server.returned.an.invalid.video.size')));
    }
    ensureCurrent();
    const writablePromise = handle.createWritable();
    // A pending browser permission/storage operation can finish after stop.
    // Dispose a late writable too; it must never become a saved old result.
    if (task) void writablePromise.then(value => {
      if (task.stopRequested) void value.abort().catch(() => {});
    }).catch(() => {});
    writable = await raceStop(writablePromise);
    ensureCurrent();
    reader = response.body.getReader();
    let receivedLength = 0;
    while (true) {
      const { done, value } = await raceStop(reader.read());
      ensureCurrent();
      if (done) break;
      if (!(value instanceof Uint8Array) || value.byteLength === 0) continue;
      receivedLength += value.byteLength;
      if (receivedLength > expectedLength) throw new Error((isAudio ? MAWE_I18N.t('ui.the.server.returned.more.audio.data.than.expected') : MAWE_I18N.t('ui.the.server.returned.more.video.data.than.expected')));
      await raceStop(writable.write(value));
      ensureCurrent();
      setProgress(`${(isAudio ? MAWE_I18N.t('ui.downloading.and.saving.the.audio') : MAWE_I18N.t('ui.downloading.and.writing.the.video'))} ${Math.round(receivedLength / expectedLength * 100)}%`, receivedLength / expectedLength);
    }
    if (receivedLength !== expectedLength) throw new Error((isAudio ? MAWE_I18N.t('ui.the.audio.transfer.was.incomplete.the.partial.file.was') : MAWE_I18N.t('ui.the.video.transfer.was.incomplete.the.partial.file.was')));
    ensureCurrent();
    committing = true;
    if (stopButton) stopButton.disabled = true;
    setProgress(MAWE_I18N.t('ui.finishing.the.save'), 1);
    await writable.close();
    writable = null;
    transferComplete = true;
    finishResultPanel(false);
    MaweHint.flashHint((isAudio ? MAWE_I18N.t('ui.the.gap.removed.audio.was.reconstructed.and.saved') : MAWE_I18N.t('ui.the.gap.removed.video.was.reconstructed.and.saved')), 'success');
    try { await confirmBackendCleanup(); }
    catch (error) { warnCleanup(error); }
  } catch (error) {
    if (task?.stopRequested && error?.name === 'AbortError') {
      try {
        await stopBackend();
        MaweHint.flashHint((isAudio ? MAWE_I18N.t('ui.audio.export.stopped') : MAWE_I18N.t('ui.video.export.stopped')));
      } catch (cleanupError) {
        warnCleanup(cleanupError);
      }
    } else MaweHint.flashHint(`${(isAudio ? MAWE_I18N.t('ui.reconstructed.audio.export.failed') : MAWE_I18N.t('ui.reconstructed.video.export.failed'))}：${safeError(error, MAWE_I18N.t('ui.media.processing.failed.check.that.the.source.plays.correctly'))}`, 'warning', { error });
  } finally {
    if (!transferComplete && response?.body) {
      // Releasing a reader only relinquishes its JS lock. Cancel the network
      // body as well so the server can finish streaming and release its export
      // lock after a validation/storage failure, including before reader setup.
      // Do not wait for transport cleanup or replace the original failure.
      try {
        const cancellation = reader ? reader.cancel() : response.body.cancel();
        void cancellation.catch(() => {});
      } catch (_) {}
    }
    if (reader) reader.releaseLock();
    if (writable) await writable.abort().catch(() => {});
    if (task && !transferComplete && !noOutputComplete) {
      try { await stopBackend(); }
      catch (error) { warnCleanup(error); }
    }
    if (task) {
      window.removeEventListener('pagehide', requestStop);
      if (!transferComplete && !noOutputComplete) panel.remove();
      if (activeGapRemovedVideoTask === task) activeGapRemovedVideoTask = null;
      button.disabled = false;
    }
  }
});
// Refresh both initial server media and browser-local project/media changes.
MaweGapRemovedMediaExport = Object.freeze({
  applyMediaSizeToResolutionModal,
  dynamicExportCanvasSize,
  updateButton() {
    const button = document.getElementById('download-gap-removed-video');
    if (!button) return;
    const config = MaweBoot.SERVER_CONFIG;
    const mediaName = MaweBoot.DATA?.media || '';
    const player = document.getElementById('player');
    const hasPlayerSource = player?.getAttribute('src') || player?.querySelector('source')?.getAttribute('src');
    const knownVideo = /\.(mp4|mkv|avi|mov|wmv|flv|webm|ts|m4v)$/i.test(mediaName);
    const knownAudio = /\.(wav|mp3|m4a|aac|flac|ogg|opus|wma|aiff?|ape)$/i.test(mediaName);
    const audio = config?.gapRemovedMediaKind === 'audio'
      || (!config?.gapRemovedMediaKind && (knownAudio || (!knownVideo && hasPlayerSource && player?.tagName === 'AUDIO')));
    button.textContent = (audio ? MAWE_I18N.t('ui.reconstructed.audio') : MAWE_I18N.t('ui.reconstructed.video'));
    button.title = (audio ? MAWE_I18N.t('ui.cut.the.kept.audio.intervals.precisely.and.export.as') : MAWE_I18N.t('ui.reconstruct.the.kept.video.intervals.cuts.may.be.affected'));
    // 烧录需要视频画面；音频工程隐藏去空隙菜单里的烧录入口。
    const burnItem = document.getElementById('download-gap-removed-burn-video');
    if (burnItem) burnItem.hidden = audio || !config?.canBurnVideoExport || !config?.burnVideoJobsUrl
      || MaweSettings?.EDITOR_SETTINGS?.assMode !== true;
  },
});


MaweGapRemovedMediaExport.updateButton();
document.addEventListener('mawe:languagechange', () => MaweGapRemovedMediaExport.updateButton());

document.getElementById('download-gap-removed-regions-json')?.addEventListener('click', async () => {
  if (MaweInlineEdit.editingState) MaweInlineEdit.finishEdit(true);
  const payload = MaweExportSrt.buildGapRemovedRegionsJson();
  if (payload) {
    await MaweExportTimeline.downloadFile(payload, `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}.keep-regions.json`, 'application/json', {
      desc: '去空隙保留区域 JSON', types: { 'application/json': ['.json'] }
    });
  }
});
document.getElementById('download-gap-removed-sticker-otio')?.addEventListener('click', async () => {
  if (subtitleExportBlocked()) return;
  if (MaweExportTimeline.stickerExportBlocked('download-gap-removed-sticker-otio')) return;
  await MaweStickerOtioExport.exportStickerOtio(
    'gap-removed-stickers', MaweExportTimeline.buildGapRemovedStickerOtio,
    `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}-${MAWE_I18N?.exportTag?.('stickers') || 'stickers'}.otio`, '去空隙表情包 OTIO 工程'
  );
});
document.getElementById('download-gap-removed-sticker-otioz')?.addEventListener('click', async () => {
  if (subtitleExportBlocked()) return;
  if (MaweExportTimeline.stickerExportBlocked('download-gap-removed-sticker-otioz')) return;
  const removed = MaweGapRemoveData.getRemovedGapRanges();
  if (!removed.length) {
    const msg = MAWE_I18N.t('ui.no.silent.gaps.removed.yet.open.silent.gaps.and');
    MaweHint.flashHint(msg);
    return;
  }
  await MaweExportTimeline.exportStickerOtoz(
    'gap-removed-stickers', MaweExportTimeline.buildGapRemovedStickerOtio,
    `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('gap-removed') || 'gap-removed'}-${MAWE_I18N?.exportTag?.('stickers') || 'stickers'}.otioz`, '去空隙表情包 OTIOZ 打包工程'
  );
});
document.getElementById('download-sticker-otioz')?.addEventListener('click', async () => {
  if (subtitleExportBlocked()) return;
  if (MaweExportTimeline.stickerExportBlocked('download-sticker-otioz')) return;
  if (useGapExport()) {
    await MaweExportTimeline.exportStickerOtoz(
      'gap-removed-stickers', MaweExportTimeline.buildGapRemovedStickerOtio,
      `${gapExportBasename()}-${MAWE_I18N?.exportTag?.('stickers') || 'stickers'}.otioz`, '去空隙表情包 OTIOZ 打包工程',
    );
    return;
  }
  await MaweExportTimeline.exportStickerOtoz(
    'stickers', MaweExportTimeline.buildStickerOtio,
    `${MaweBoot.FILENAME_BASE}_${MAWE_I18N?.exportTag?.('stickers') || 'stickers'}.otioz`, '表情包 OTIOZ 打包工程'
  );
});

// 时间线 OTIO / OTIOZ 导出选项：两个 OTIO 子菜单（原始 / 去空隙）共享同一份设置，
// 任一处勾选立即持久化并同步另一处；导出时由 buildSourceOtio / buildGapRemovedOtio 读取。





MaweExportTimeline.otioExportOptionInputs.forEach((input) => {
  input.addEventListener('change', () => {
    const key = MaweExportTimeline.OTIO_EXPORT_OPTION_KEYS[input.dataset.otioExportOption];
    if (!key) return;
    MaweSettings.updateEditorSettings({ [key]: input.checked });
    MaweExportTimeline.syncOtioExportOptionInputs();
    // 鼠标点击切换后立即交还焦点：焦点留在子菜单内的复选框上会让悬停关闭
    // 逻辑（wrapper.contains(document.activeElement)）一直误判指针仍在菜单内，
    // 导致二级菜单不再自动收起。键盘切换（:focus-visible）保持焦点不受影响。
    if (!input.matches(':focus-visible')) input.blur();
  });
});
MaweExportTimeline.syncOtioExportOptionInputs();

// 初始按服务器模式刷新表情包 OTIOZ 导出按钮的可用性
MaweExportTimeline.updateStickerExportButtons();
MaweExportTimeline.updateTimelineOtiozExportButtons();
MaweDynamicExports.updateLottieExportButton();
MaweDynamicExports.updateOgrafExportButton();
return { exportSrt, exportAss, exportPlainText };
}
