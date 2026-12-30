import { cueStyleWriter } from '../../shared/utils/cue-styles.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
// 多重字幕导入：导入选择弹窗、预览渲染与主副轨交换。
import { MaweProjectValidation } from '../../shared/utils/project-validation.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweCueElements } from '../cues/editor-cue-elements.js';
import { commitCuePanelEdit } from '../cues/editor-cue-panel.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { MaweMediaLoad } from '../media/editor-media-load.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweState } from '../state/editor-state.js';
import { MaweProjectFontCheck } from '../styles/editor-project-font-check.js';
import { MaweAssManagerWiring } from '../styles/editor-wiring-ass-manager.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweDragDrop } from './editor-drag-drop.js';
import { MaweExportTimeline } from './editor-export-timeline.js';
import { MaweJsonRepair } from './editor-json-repair.js';
import { MaweLoadingProgress } from './editor-loading-progress.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweProjectMediaInputs } from './editor-project-media-inputs.js';
import { MaweProjectSave } from './editor-project-save.js';
import { MaweServerSave } from './editor-server-save.js';
import { prepareImportedSpeakerIdentities } from '../../shared/utils/speaker-project-import.js';
export let MaweMultiImport;
import { AsrEditorUtils } from '../../shared/editor-utils.js';

export function initMaweMultiImport() {
  // Preserve the classic editor.js alias inside this module's own closure.
  const MULTI_SUBTITLE_UTILS = AsrEditorUtils;
  let pendingMultiImport = null;



  function closeMultiSubtitleImportModal() {
    MaweDom.multiSubtitleImportModal?.classList.remove('show');
    pendingMultiImport = null;
    if (MaweDom.multiSubtitleImportChoiceActions) MaweDom.multiSubtitleImportChoiceActions.hidden = false;
    if (MaweDom.multiSubtitleImportResultActions) MaweDom.multiSubtitleImportResultActions.hidden = false;
    if (MaweDom.multiSubtitleImportResultConfirm) MaweDom.multiSubtitleImportResultConfirm.disabled = true;
    syncMultiImportChoice();
  }



  // 两个选项按钮是单选：选中态与右下角确认文案都只跟随 pending.choice。
  // 「打开工程」与「使用工程字幕作为副字幕」在有副轨时最容易混淆：前者打开工程，
  // 后者只导入字幕并替换已有副轨，所以不能再用 choice 的业务含义（replace-extension）
  // 反推按下的按钮。
  function syncMultiImportChoice() {
    const pending = pendingMultiImport;
    const choice = pending?.choice || null;
    const replacePressed = choice === 'open-project' || choice === 'replace-main'
      // SRT 路径的「替换副轨」由 prepareMultiSubtitleImport 默认选中；
      // 工程导入时副轨替换归属「使用工程字幕作为副字幕」。
      || (choice === 'replace-extension' && !pending?.projectImport);
    if (MaweDom.multiSubtitleImportReplace) {
      MaweDom.multiSubtitleImportReplace.setAttribute('aria-pressed', String(replacePressed));
    }
    if (MaweDom.multiSubtitleImportExtension) {
      MaweDom.multiSubtitleImportExtension.setAttribute('aria-pressed', String(choice === 'extension'));
    }
    if (MaweDom.multiSubtitleImportResultConfirm) {
      MaweDom.multiSubtitleImportResultConfirm.textContent = choice === 'open-project' ? MAWE_I18N.t('ui.open') : MAWE_I18N.t('ui.import.3');
    }
  }



  // 选中一个导入行为：写回 choice、同步选中态/确认文案，并渲染对应预览。
  async function selectMultiSubtitleImportChoice(choice) {
    const pending = pendingMultiImport;
    if (!pending) return false;
    if (choice === 'extension' && pending.projectFile && !pending.segments) {
      const generation = MaweState.projectLoadGeneration;
      const current = () => pendingMultiImport === pending && generation === MaweState.projectLoadGeneration;
      pending.choice = null;
      syncMultiImportChoice();
      MaweDom.multiSubtitleImportResultConfirm.disabled = true;
      try {
        const segments = await MaweLoadingProgress.parseSubtitleImportFile(pending.projectFile);
        if (!current() || pending.choice !== null) return false;
        pending.segments = segments;
      } catch (error) {
        if (current() && pending.choice === null) {
          MaweDom.multiSubtitleImportPreview.textContent = `导入工程字幕失败：${error.message || error}`;
        }
        return false;
      }
    }
    pending.choice = choice;
    pending.match = null;
    if (choice === 'open-project') {
      renderProjectImportPreview(pending);
    } else if (choice === 'replace-main') {
      renderMainImportPreview(pending);
    } else {
      pending.match = AsrEditorUtils.matchSubtitleSegments(
        AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments,
        pending.segments,
        MaweMultiSubtitleCore.MULTI_SUBTITLE_TOLERANCE_MS,
      );
      renderMultiImportPreview(pending.match, pending.segments);
    }
    syncMultiImportChoice();
    if (MaweDom.multiSubtitleImportResultConfirm) MaweDom.multiSubtitleImportResultConfirm.disabled = false;
    return true;
  }



  function renderMultiImportPreview(match = null, segments = []) {
    if (!MaweDom.multiSubtitleImportPreview) return;
    if (!match) {
      MaweDom.multiSubtitleImportPreview.hidden = true;
      MaweDom.multiSubtitleImportPreview.innerHTML = `<div class="summary">共 ${segments.length} 条待导入字幕</div>`;
      return;
    }
    MaweDom.multiSubtitleImportPreview.hidden = false;
    MaweDom.multiSubtitleImportPreview.innerHTML = [
      `<div class="summary">副字幕 ${segments.length} 条 · 自动绑定 ${match.matches.length} 条</div>`,
      `<div>未绑定 ${match.unmatchedExtension.length} 条 · 主轨未绑定 ${match.unmatchedMain.length} 条 · 冲突 ${match.conflicts} 组</div>`,
      `<div class="warning">时间容差：${match.tolerance_ms}ms。未绑定字幕会保留，可稍后手动绑定。</div>`,
    ].join('');
  }



  function renderMainImportPreview(pending) {
    if (!MaweDom.multiSubtitleImportPreview) return;
    MaweDom.multiSubtitleImportPreview.hidden = false;
    MaweDom.multiSubtitleImportPreview.innerHTML = [
      `<div class="summary">将替换当前主字幕</div>`,
      `<div>${MaweCueElements.escapeHtml(pending.file.name)} · ${pending.segments.length} 条字幕</div>`,
      '<div>导入后仍可使用撤销恢复当前字幕。</div>',
    ].join('');
  }



  function renderProjectImportPreview(pending) {
    if (!MaweDom.multiSubtitleImportPreview) return;
    const itemCount = pending.segments?.reduce((count, segment) => (
      count + (Array.isArray(segment.items) ? segment.items.length : 0)
    ), 0);
    MaweDom.multiSubtitleImportPreview.hidden = false;
    MaweDom.multiSubtitleImportPreview.innerHTML = [
      pending.segments ? `<div class="summary">工程字幕 ${pending.segments.length} 条${itemCount ? ` · 字词时间码 ${itemCount} 项` : ''}</div>` : '',
      `<div>${MaweCueElements.escapeHtml(pending.file.name)}</div>`,
      '<div>打开工程会替换当前工程；使用工程字幕作为副字幕只导入字幕和可选字词时间码。</div>',
    ].join('');
  }



  async function showMultiSubtitleImportChoice(file, segments, options = {}) {
  const existingTrack = MaweMultiSubtitleCore.getActiveExtensionTrack();
  const projectFile = options.projectFile || null;
  const projectImport = Boolean(projectFile);
  pendingMultiImport = {
    file,
    segments,
    existingTrackId: existingTrack?.id || null,
    match: null,
    choice: null,
    projectFile,
    projectMediaFile: options.projectMediaFile || null,
    projectImport,
  };
  if (MaweDom.multiSubtitleImportDescription) MaweDom.multiSubtitleImportDescription.textContent = MAWE_I18N.t('ui.choose.what.to.do');
  if (MaweDom.multiSubtitleImportReplace) {
    MaweDom.multiSubtitleImportReplace.textContent = projectImport
      ? MAWE_I18N.t('ui.open.project') : (existingTrack ? MAWE_I18N.t('ui.replace.secondary.track') : MAWE_I18N.t('ui.replace.current.subtitles'));
  }
  if (MaweDom.multiSubtitleImportExtension) {
    MaweDom.multiSubtitleImportExtension.hidden = projectImport ? false : Boolean(existingTrack);
    MaweDom.multiSubtitleImportExtension.textContent = projectImport
      ? MAWE_I18N.t('ui.use.project.subtitles.as.secondary.subtitles') : MAWE_I18N.t('ui.use.as.secondary.subtitles');
  }
  if (MaweDom.multiSubtitleImportChoiceActions) MaweDom.multiSubtitleImportChoiceActions.hidden = false;
  if (MaweDom.multiSubtitleImportResultActions) MaweDom.multiSubtitleImportResultActions.hidden = false;
  // 默认选择打开工程，仍由右下角按钮确认后才切换。
  if (projectImport) selectMultiSubtitleImportChoice('open-project');
  else prepareMultiSubtitleImport();
  MaweDom.multiSubtitleImportModal?.classList.add('show');
  // 首开先读标题，把键盘焦点描边留给 Tab 导航。
  MaweDom.multiSubtitleImportModal?.querySelector('h3')?.focus({ preventScroll: true });
}



  function prepareMultiSubtitleImport() {
    const pending = pendingMultiImport;
    if (!pending) return;
    // SRT 路径的默认选择：已有副轨时替换副轨，否则作为副字幕。
    // 工程导入的「作为副字幕」始终归属右侧按钮，是否替换已有副轨由提交时按
    // existingTrackId 决定，避免选中态错亮「打开工程」。
    const choice = !pending.projectImport && pending.existingTrackId ? 'replace-extension' : 'extension';
    selectMultiSubtitleImportChoice(choice);
  }



  function commitMultiSubtitleImport() {
  const pending = pendingMultiImport;
  if (!pending) return false;
  let importedIdentities;
  try {
    importedIdentities = prepareImportedSpeakerIdentities(MaweBoot.DATA, pending.segments.speakers, pending.segments);
  } catch (error) {
    MaweHint.flashHint(`导入字幕失败：${error.message || error}`, 'warning');
    return false;
  }
  const match = pending.match || AsrEditorUtils.matchSubtitleSegments(
    AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, pending.segments, MaweMultiSubtitleCore.MULTI_SUBTITLE_TOLERANCE_MS,
  );
  const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
  const replacing = Boolean(pending.existingTrackId);
  const oldTrack = replacing ? MaweMultiSubtitleCore.getExtensionTrack(pending.existingTrackId) : null;
  const trackId = oldTrack?.id || AsrEditorUtils.uniqueStableSegmentId(
    multi.tracks || [], 'extension-1', 'extension',
  );
  const extensionSegments = importedIdentities.segments.map((segment, index) => ({
    ...AsrEditorUtils.cloneJsonValue(segment),
    id: AsrEditorUtils.uniqueStableSegmentId(
      [...AsrEditorUtils.iterSegments(MaweBoot.DATA), ...pending.segments.slice(0, index)], `${trackId}-segment-${String(index + 1).padStart(3, '0')}`, `${trackId}-segment`,
    ),
    _dirty: true,
  }));
  const track = {
    ...AsrEditorUtils.cloneJsonValue(oldTrack || {}),
    ...AsrEditorUtils.cloneJsonValue(pending.segments.sourceTrack || {}),
    id: trackId,
    role: 'secondary',
    enabled: true,
    name: pending.file.name.replace(/\.[^.]+$/i, '') || '副字幕',
    language: pending.segments.sourceTrack?.language || '',
    source_name: pending.file.name,
    split_mode: pending.segments.sourceTrack?.split_mode || AsrEditorUtils.detectSubtitleSplitMode(
      extensionSegments.map((segment) => segment.text).join('\n'),
    ),
    segments: extensionSegments,
  };
  return MaweCommands.run(replacing ? '替换副字幕' : '导入双语字幕', (command) => {
    if (pending.segments.cueStyles?.length) {
      const store = cueStyleWriter(MaweBoot.DATA);
      const used = new Set(extensionSegments.map(cue => cue.cue_style_id));
      const ids = new Map(pending.segments.cueStyles.filter(entry => used.has(entry.id))
        .map(({ id, ...definition }) => [id, store(definition)]));
      for (const cue of extensionSegments) if (cue.cue_style_id) cue.cue_style_id = ids.get(cue.cue_style_id);
    }
    MaweBoot.DATA.speakers = importedIdentities.speakers;
    if (replacing) {
      const oldIds = new Set(oldTrack?.segments?.map((segment) => segment.id) || []);
      multi.bindings = (multi.bindings || []).filter((binding) => (
        binding.target?.track_id !== trackId && !oldIds.has(binding.target?.segment_id)
      ));
      const oldIndex = multi.tracks.findIndex((candidate) => candidate.id === trackId);
      if (oldIndex >= 0) multi.tracks.splice(oldIndex, 1, track);
      else multi.tracks.push(track);
    } else {
      multi.tracks = [track, ...(multi.tracks || []).filter((candidate) => candidate.id !== trackId)];
    }
    if (pending.segments.sourceTrack?.style) {
      delete track.style;
      if (pending.segments.sourceStyle) {
        if (oldTrack?.style) track.style = AsrEditorUtils.cloneJsonValue(oldTrack.style);
        AsrEditorUtils.applyTrackStyle(MaweBoot.DATA, track, pending.segments.sourceStyle);
        const newId = track.style.style_id;
        const snapshot = MaweBoot.DATA.styles.find(style => style.id === newId);
        Object.assign(snapshot, { ...pending.segments.sourceStyle, ...snapshot });
        track.style = { ...pending.segments.sourceTrack.style, style_id: newId };
      }
    }
    MaweAssManagerWiring?.initializeProjectStyles?.();
    extensionSegments.forEach(segment => { delete segment.color_group_id; delete segment.sticker_group_id; });
    for (const kind of ['color', 'sticker']) {
      for (const group of pending.segments.subtitle_groups?.[kind] || []) {
        const indexes = pending.segments.flatMap((segment, index) => segment[`${kind}_group_id`] === group.id ? [index] : []);
        if (!indexes.length) continue;
        AsrEditorUtils.assignSubtitleGroup(MaweBoot.DATA, extensionSegments, indexes, kind, group.value);
        for (const index of indexes) {
          const metadata = pending.segments[index][`${kind}_group_metadata`];
          if (metadata !== undefined) extensionSegments[index][`${kind}_group_metadata`] = AsrEditorUtils.cloneJsonValue(metadata);
        }
      }
    }
    match.matches.forEach((candidate) => {
      const main = AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[candidate.mainIndex];
      const extension = extensionSegments[candidate.extensionIndex];
      if (main && extension) multi.bindings.push(
        AsrEditorUtils.buildSubtitleBinding(main, extension, trackId, null, AsrEditorUtils.getMainTrack(MaweBoot.DATA).id, multi.bindings),
      );
    });
    track.enabled = true;
    multi.bilingual ||= { display_mode: 'both' };
    multi.bilingual.active_track_id = track.id;
    MaweMultiSubtitleCore.markMainSegmentsDirty(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.filter((_, index) => match.matches.some((candidate) => candidate.mainIndex === index)));
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    closeMultiSubtitleImportModal();
    MaweSelection.clearSelection();
    // 导入可能首次创建副字幕 lane，必须重建波形行结构。
    command.commit({ cueList: true, waveform: 'full', preview: 'update' });

    MaweHint.flashHint(`已导入副字幕：绑定 ${match.matches.length} 条，未绑定 ${match.unmatchedExtension.length} 条`, 'success');
    return true;
  });
}



  function swapMainAndExtensionSubtitles() {
  const multi = MaweMultiSubtitleCore.getMultiSubtitleState();
  const track = MaweMultiSubtitleCore.getActiveExtensionTrack();
  if (!track?.enabled) {
    MaweHint.flashHint(MAWE_I18N.t('ui.enable.bilingual.subtitles.first'), 'invalid');
    return false;
  }
  if (!track?.segments?.length || !AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.main.and.secondary.subtitles.cannot.be.empty'), 'invalid');
    return false;
  }
  // 面板按轨道和索引定位。先向原字幕提交，再交换，避免旧面板写到新轨。
  commitCuePanelEdit();
  return MaweCommands.run('交换主副字幕', (command) => {
    const result = AsrEditorUtils.swapMainAndExtensionSubtitle(MaweBoot.DATA, track.id);
    if (!result.swapped) {
      MaweHint.flashHint(result.reason === 'unmapped-bindings'
        ? `另有 ${result.unmappedBindingCount} 条副轨绑定无法随主轨交换，请先解除相关绑定`
        : '交换主副字幕失败', 'warning');
      return false;
    }
    MaweMultiSubtitleCore.markMainSegmentsDirty(AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments);
    MaweMultiSubtitleCore.markMultiSubtitleDirty();
    MaweSelection.clearSelection({ commitCuePanel: false });
    command.commit({ cueList: true, waveform: 'full', preview: 'update' });

    MaweHint.flashHint(`已交换主副字幕：主轨 ${result.mainCount} 条，副轨 ${result.extensionCount} 条`, 'success', { passive: true });
    return true;
  });
}



  // 菜单「加载字幕」与拖入共用入口：SRT 走分层解析，LRC 走歌词时间轴解析。
  async function openSubtitleFile(file) {
  const finishLoading = MaweLoadingProgress.beginEditorLoading(`正在读取字幕 ${file.name}…`, 5);
  try {
    const text = await MaweLoadingProgress.readFileTextWithProgress(file);
    const segments = MaweDragDrop.isLrcFile(file)
      ? AsrEditorUtils.parseLrcSegments(text)
      : MaweProjectLoad.parseSrtSegments(text);
    MaweLoadingProgress.updateEditorLoading(75, `正在载入字幕 ${file.name}…`);
    if (!await MaweProjectLoad.ensureProjectCheckpointForImport(file)) return false;
    const imported = MaweProjectLoad.replaceMainTrack(segments, file.name, { overlaySegments: segments.overlaySegments || [] });
    if (imported && MaweServerSave.projectSaveTargetEnabled()) await MaweProjectSave.saveCurrentProject({ silent: true });
    return imported;
  } catch (error) {
    MaweHint.flashHint(`导入字幕失败：${error.message || error}`, 'warning', { error });
    return false;
  } finally {
    finishLoading();
  }
}



  async function openProjectFile(file, options = {}) {
    const generation = MaweState.beginProjectLoad();
    let applied = false;
    const current = () => generation === MaweState.projectLoadGeneration;
    const suppressMediaPrompt = options.suppressMediaPrompt === true || Boolean(options.mediaFile);
    const finishLoading = MaweLoadingProgress.beginEditorLoading(`正在读取工程 ${file.name}…`, 5);
    try {
      const nativeOpen = (options.dropped || (options.picked && window.chrome?.webview?.postMessageWithAdditionalObjects))
        && MaweDragDrop.isDesktopEditor();
      if (nativeOpen) {
        const droppedFiles = [file, options.mediaFile].filter(Boolean);
        try {
          return await MaweServerSave.attachProjectToServer(file.name, null, { isCurrent: current, droppedFiles });
        } catch (error) {
          if (!current()) return false;
          const reason = MAWE_I18N.translateText(error.message || String(error));
          if (!editorDialogs.confirm(MAWE_I18N.t('ui.open.dropped.project.confirm', reason))) return false;
        }
      }
      const text = await MaweState.waitForProjectLoad(MaweLoadingProgress.readFileTextWithProgress(file), generation);
      if (!current()) return false;
      MaweLoadingProgress.updateEditorLoading(60, `正在解析工程 ${file.name}…`);
      const rawProject = JSON.parse(text);
      const imported = MaweProjectValidation.prepareProject(rawProject);
      if (!imported.ok) throw new Error(imported.errors.map(error => `${error.path}: ${error.message}`).join('; '));
      const data = imported.project;
      MaweJsonRepair.noteImportReport(imported.changes);
      // Server attachment needs the prepared snapshot even after the editor mutates its working copy.
      MaweProjectLoad.applyPreparedProject(AsrEditorUtils.cloneJsonValue(data), file.name, {
        loadGeneration: generation, repaired: imported.changes.length > 0,
        requiresMigrationSaveAs: AsrEditorUtils.requiresProjectMigrationSaveAs(rawProject),
      });
      applied = true;
      // 工程可能携带新 sticker_root；刷新表情包导出按钮的互斥灰显状态
      MaweExportTimeline.updateStickerExportButtons();
      const expectedName = AsrEditorUtils.fileBasename(MaweBoot.DATA.media);
      // 用户明确选择的副本不得再按媒体路径猜测并绑定同名原件。
      if (!nativeOpen && expectedName && MaweBoot.SERVER_CONFIG?.attachUrl) {
        MaweLoadingProgress.updateEditorLoading(85, '正在连接本地编辑器服务器…');
        if (await MaweServerSave.attachProjectToServer(file.name, data, { isCurrent: current })) return true;
        if (!current()) return false;
      }
      // 工程未被服务器接管（无媒体可定位 / 接管失败）：服务器仍绑定旧工程，
      // 当前内容不能再写回它；后续保存退化为「导出工程」，直到重新经服务器打开。
      if (MaweBoot.SERVER_CONFIG?.saveUrl) MaweProjectLoad.detachServerProjectSaving();
      if (expectedName && !suppressMediaPrompt) {
        MaweProjectMediaInputs.pendingProjectMediaSelection = { projectReady: true };
        MaweProjectMediaInputs.showProjectMediaModal();
      }
      if (nativeOpen) {
        MaweHint.flashHint(MAWE_I18N.t('ui.open.dropped.project.as.copy'), 'warning');
      } else MaweHint.flashHint(expectedName
        ? `已加载工程：${file.name}（${suppressMediaPrompt ? '正在加载关联媒体' : `等待选择关联媒体：${expectedName}`}）`
        : `已加载工程：${file.name}（${AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments.length} 条字幕）`);
    } catch (error) {
      if (!current()) return false;
      MaweProjectMediaInputs.pendingProjectMediaSelection = null;
      MaweHint.flashHint(error instanceof SyntaxError
        ? '打开了错误的文件，请使用 MAW 生成的工程文件。'
        : `加载失败：${error.message}`, 'warning');
      console.error(error);
      return false;
    } finally {
      MaweState.finishProjectLoad(generation);
      if (current() && applied) MaweProjectFontCheck?.schedule();
      if (current()) MaweServerSave.configureServerSaveControls();
      finishLoading();
    }
    // 服务器接管时已经加载配对的媒体，只有本地导入才另读 File。
    if (options.mediaFile && current()) await MaweMediaLoad.loadMediaFile(options.mediaFile);
    return current();
  }

  MaweMultiImport = Object.freeze({
    get pendingMultiImport() { return pendingMultiImport; },
    set pendingMultiImport(v) { pendingMultiImport = v; },
    closeMultiSubtitleImportModal,
    renderMultiImportPreview,
    renderMainImportPreview,
    renderProjectImportPreview,
    showMultiSubtitleImportChoice,
    prepareMultiSubtitleImport,
    selectMultiSubtitleImportChoice,
    commitMultiSubtitleImport,
    swapMainAndExtensionSubtitles,
    openSubtitleFile,
    openProjectFile
  });
}

export function showMultiSubtitleImportChoice(...args) { return MaweMultiImport.showMultiSubtitleImportChoice(...args); }
export function closeMultiSubtitleImportModal(...args) { return MaweMultiImport.closeMultiSubtitleImportModal(...args); }
export function prepareMultiSubtitleImport(...args) { return MaweMultiImport.prepareMultiSubtitleImport(...args); }
export function selectMultiSubtitleImportChoice(...args) { return MaweMultiImport.selectMultiSubtitleImportChoice(...args); }
export function renderProjectImportPreview(...args) { return MaweMultiImport.renderProjectImportPreview(...args); }
export function renderMainImportPreview(...args) { return MaweMultiImport.renderMainImportPreview(...args); }
export function swapMainAndExtensionSubtitles(...args) { return MaweMultiImport.swapMainAndExtensionSubtitles(...args); }
export function openProjectFile(...args) { return MaweMultiImport.openProjectFile(...args); }
