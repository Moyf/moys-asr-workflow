import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweMediaLoad } from '../media/editor-media-load.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweState } from '../state/editor-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweLoadingProgress } from './editor-loading-progress.js';
import { MaweMultiImport } from './editor-multi-import.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweProjectSave } from './editor-project-save.js';
import { MaweServerSave } from './editor-server-save.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export let MaweDragDrop;
export function initDragDropModule() {
  // 拖放：文件拖入分流与拖拽遮罩。
  // 由 split-cluster codemod 自 editor.js 拆出。
  // === Drag & Drop：拖入视频/音频/JSON/SRT/LRC 自动加载 ===
  const dragOverlay = document.getElementById('drag-overlay');


  function isJsonFile(f) {
    const name = f.name.toLowerCase();
    return f.type === 'application/json' || name.endsWith('.json') || name.endsWith('.mosp');
  }

  function isDesktopEditor() {
    return new URLSearchParams(window.location.search).get('maw-webview') === '1';
  }


  function isSrtFile(f) {
    return f.name.toLowerCase().endsWith('.srt');
  }


  function isLrcFile(f) {
    return f.name.toLowerCase().endsWith('.lrc');
  }


  async function handleDroppedFiles(files) {
  if (!files.length) return;
  let epoch = MaweProjectLoad.projectBindingEpoch;
  let generation = MaweState.projectLoadGeneration;
  let mediaGeneration = MaweMediaLoad.mediaLoadGeneration;
  const current = () => epoch === MaweProjectLoad.projectBindingEpoch && generation === MaweState.projectLoadGeneration
    && mediaGeneration === MaweMediaLoad.mediaLoadGeneration;
  const finishLoading = MaweLoadingProgress.beginEditorLoading('正在处理拖入文件…', 2);
  try {
  const mediaFile = files.find(MaweCoreState.isMediaFile);
  const reapeaksFile = files.find(MaweCoreState.isReapeaksFile);
  const jsonFile = files.find(isJsonFile);
  const subtitleFile = files.find((file) => isSrtFile(file) || isLrcFile(file));
  let stagedSubtitleSegments = null;
  if (!mediaFile && !reapeaksFile && !jsonFile && !subtitleFile) {
    MaweHint.flashHint(MAWE_I18N.t('ui.unsupported.file.type.supported.video.audio.json.srt.lrc'), 'warning');
    return;
  }
  if (jsonFile) {
    if (isDesktopEditor() && (files.filter(isJsonFile).length > 1 || files.filter(MaweCoreState.isMediaFile).length > 1)) {
      MaweHint.flashHint(MAWE_I18N.t('ui.open.dropped.project.multiple'), 'warning');
      return;
    }
    if (AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length > 0) {
      if (MaweServerSave.hasUnsavedProjectChanges()
          && !editorDialogs.confirm(MAWE_I18N.t('ui.this.project.has.unsaved.changes.continue.with.this.file'))) return;
      try {
        // 桌面打开工程无需在页面读文件。仅在用户选择导入副字幕时解析。
        const segments = isDesktopEditor() ? null : await MaweLoadingProgress.parseSubtitleImportFile(jsonFile);
        if (!current()) return;
        await MaweMultiImport.showMultiSubtitleImportChoice(jsonFile, segments, {
          projectFile: jsonFile,
          projectMediaFile: mediaFile,
        });
      } catch (error) {
        MaweHint.flashHint(`导入工程字幕失败：${error.message || error}`, 'warning', { error });
      }
      return;
    }
    // 工程与媒体一起拖入时，媒体随工程自动加载，不再弹窗要求重选。
    finishLoading();
    await MaweMultiImport.openProjectFile(jsonFile, { dropped: true, mediaFile });
    return;
  }
  if (reapeaksFile && !mediaFile && !subtitleFile) {
    await MaweMediaLoad.loadReapeaksFile(reapeaksFile);
    return;
  }
  if (subtitleFile && AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length === 0) {
    try {
      stagedSubtitleSegments = await parseDroppedSubtitleFile(subtitleFile);
      if (!current()) return;
    } catch (error) {
      MaweHint.flashHint(`导入字幕失败：${error.message || error}`, 'warning', { error });
      return;
    }
  }
  if (mediaFile || subtitleFile) {
    if (!current()) return;
    const checkpoint = MaweProjectLoad.ensureProjectCheckpointForImport(mediaFile || subtitleFile, { usePicker: false });
    // The checkpoint may synchronously install a blank project.
    epoch = MaweProjectLoad.projectBindingEpoch;
    generation = MaweState.projectLoadGeneration;
    if (!await checkpoint || generation !== MaweState.projectLoadGeneration || mediaGeneration !== MaweMediaLoad.mediaLoadGeneration) return;
    epoch = MaweProjectLoad.projectBindingEpoch;
  }
  if (mediaFile) {
    finishLoading();
    const loading = MaweMediaLoad.loadMediaFile(mediaFile);
    mediaGeneration = MaweMediaLoad.mediaLoadGeneration;
    const imported = await loading;
    if (!imported || !current()) return;
    if (imported) MaweServerSave.projectImportDirty = true;
  }
  if (reapeaksFile) {
    if (!await MaweMediaLoad.loadReapeaksFile(reapeaksFile) || !current()) return;
  }
  if (subtitleFile) {
    try {
      const segments = stagedSubtitleSegments ?? await parseDroppedSubtitleFile(subtitleFile);
      if (!current()) return;
      if (AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length > 0) {
        await MaweMultiImport.showMultiSubtitleImportChoice(subtitleFile, segments);
      } else {
        MaweProjectLoad.replaceMainTrack(segments, subtitleFile.name, { overlaySegments: segments.overlaySegments || [] });
      }
    } catch (error) {
      if (current()) MaweHint.flashHint(`导入字幕失败：${error.message || error}`, 'warning', { error });
    }
  }
  if ((mediaFile || subtitleFile) && MaweServerSave.projectSaveTargetEnabled()) await MaweProjectSave.saveCurrentProject({ silent: true });
  MaweLoadingProgress.updateEditorLoading(100, '文件加载完成');
  } finally {
    finishLoading();
  }
}


  // SRT 与 LRC 都按文本读取（内部自动处理 BOM/GBK），仅解析器不同。
  async function parseDroppedSubtitleFile(file) {
    const text = await MaweLoadingProgress.readFileTextWithProgress(file);
    return isLrcFile(file) ? AsrEditorUtils.parseLrcSegments(text) : MaweProjectLoad.parseSrtSegments(text);
  }


  let dragCounter = 0;

  MaweDragDrop = Object.freeze({
    dragOverlay,
    isJsonFile,
    isDesktopEditor,
    isSrtFile,
    isLrcFile,
    handleDroppedFiles,
    get dragCounter() { return dragCounter; },
    set dragCounter(v) { dragCounter = v; }
  });
}
