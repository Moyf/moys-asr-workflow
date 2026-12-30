import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweCueElements } from '../cues/editor-cue-elements.js';
import { MaweCueListAnchor } from '../cues/editor-cue-list-anchor.js';
import { MaweColorFilter } from '../cues/editor-color-filter.js';
import { MaweSearch } from '../cues/editor-search.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { seekFromWaveform } from '../cues/editor-text-cleanup.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweState } from '../state/editor-state.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweFloatingPanel } from '../ui/editor-floating-panel.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweProjectSave } from './editor-project-save.js';
import { MaweStickerOtioExport } from './editor-sticker-otio-export.js';
import { MaweExportContext } from './editor-wiring-export-context.js';
import { selectOverlayCueRow } from '../cues/editor-overlay-cue-selection.js';
export let MaweServerSave;
import { AsrEditorUtils } from '../../shared/editor-utils.js';
// 服务器保存：保存目标、校验预览、自动保存调度。
export function initMaweServerSave() {
  let projectCheckpointed = Boolean(MaweBoot.SERVER_CONFIG?.canSave)
    || !document.getElementById('json-name')?.classList.contains('empty');


  let projectCheckpointInFlight = false;


  // 浏览器「新建工程 / 另存为」选择的文件由页面持有 FileSystemFileHandle 持续写回；
  // Server 绑定的工程仍由服务器按真实路径原子保存，且优先级高于句柄。
  let projectFileHandle = null;
  let requiresMigrationSaveAs = MaweBoot.SERVER_CONFIG?.requiresMigrationSaveAs === true;



  function serverProjectSavingEnabled() {
    return !MaweState.projectLoadPending
      && !!(MaweBoot.SERVER_CONFIG && MaweBoot.SERVER_CONFIG.saveUrl && MaweBoot.SERVER_CONFIG.canSave);
  }



  function canPickDraftFile({ nativeOnly = false } = {}) {
    if (MaweBoot.SERVER_CONFIG?.sampleSession) return false;
    if (new URLSearchParams(window.location?.search).get('maw-webview') === '1') {
      return typeof window.pywebview?.api?.editor_pick_draft_save === 'function';
    }
    return !nativeOnly && MaweHost.files.hasSavePicker();
  }

  function projectSaveTargetEnabled() {
    return !MaweState.projectLoadPending && (serverProjectSavingEnabled() || projectFileHandle !== null);
  }



  function parseProjectValidationTarget(detail) {
    const value = String(detail || '');
    const match = /^\$\.tracks\[(\d+)\]\.segments\[(\d+)\](?:\.items\[(\d+)\])?(?:\.[A-Za-z_]\w*)?\s*:/.exec(value);
    if (!match) return null;
    const trackIndex = Number(match[1]);
    const track = MaweBoot.DATA.tracks[trackIndex];
    const kind = track?.role === 'secondary' ? 'extension' : track?.role;
    if (!kind) return null;
    const segmentIndex = Number(match[2]);
    const itemIndex = match[3] === undefined ? null : Number(match[3]);
    const segments = track.segments;
    const segment = segments[segmentIndex];
    if (!segment) return null;
    const item = itemIndex === null
      ? null
      : (Array.isArray(segment.items) ? segment.items[itemIndex] : null);
    return {
      kind,
      trackIndex,
      track,
      segments,
      segmentIndex,
      itemIndex,
      segment,
      item: item && typeof item === 'object' ? item : null,
    };
  }



  function validationPreviewText(target) {
    const value = target.item?.text ?? target.segment.text;
    if (typeof value === 'string') return value || '（空）';
    try {
      return JSON.stringify(target.item || target.segment);
    } catch (_) {
      return '（无法预览）';
    }
  }



  function projectSegmentOverlap(target) {
    const segments = target?.segments;
    const currentIndex = Number(target?.segmentIndex);
    if (!Array.isArray(segments) || !Number.isInteger(currentIndex) || currentIndex <= 0) return null;
    const previous = segments[currentIndex - 1];
    const current = segments[currentIndex];
    const previousEnd = Number(previous?.end);
    const currentStart = Number(current?.start);
    const overlapMs = Math.round(previousEnd - currentStart);
    if (!previous || !current || !Number.isFinite(overlapMs) || overlapMs <= 0) return null;
    return {
      previousIndex: currentIndex - 1,
      currentIndex,
      previous,
      current,
      overlapMs,
    };
  }



  function repairProjectSegmentOverlap(target, mode, card) {
    const segments = target?.segments;
    const currentIndex = Number(target?.segmentIndex);
    if (!Array.isArray(segments)) return false;
    let previewSegments;
    try {
      previewSegments = JSON.parse(JSON.stringify(segments));
    } catch (_) {
      MaweHint.flashHint(MAWE_I18N.t('ui.could.not.prepare.timing.repair.dismiss.this.message.and'), 'warning');
      return false;
    }
    const preview = AsrEditorUtils.repairSegmentOverlap(previewSegments, currentIndex, mode);
    if (!preview?.changed) {
      MaweHint.flashHint(MAWE_I18N.t('ui.subtitle.boundaries.have.changed.save.again.to.see.the'), 'warning');
      return false;
    }

    return MaweCommands.run('修复字幕时间重叠', (command) => {
      const result = AsrEditorUtils.repairSegmentOverlap(segments, currentIndex, mode);
      if (!result?.changed) {
        MaweHint.flashHint(MAWE_I18N.t('ui.subtitle.boundaries.have.changed.the.repair.was.not.applied'), 'warning');
        return false;
      }
      const changedSegments = (result.changedIndices || [])
        .map((index) => segments[index])
        .filter(Boolean);
      if (target.kind === 'main') MaweMultiSubtitleCore.markMainSegmentsDirty(changedSegments);
      else changedSegments.forEach((segment) => { segment._dirty = true; });
      MaweMultiSubtitleCore.syncBindingOffsets();
      if (target.kind === 'extension' || MaweMultiSubtitleCore.getMultiSubtitleState().tracks?.length) {
        MaweMultiSubtitleCore.markMultiSubtitleStateDirty();
      }
      command.commit({ cueList: true, waveform: 'overlay', preview: 'update' });

      MaweHistory.updateUndoRedoButtons();
      MaweHint.dismissHintCard(card);
      const suffix = result.itemsCleared
        ? '，已清除受影响字幕的字词时间码'
        : '';
      MaweHint.flashHint(`已修复字幕时间重叠${suffix}，正在重新保存`, result.itemsCleared ? 'warning' : 'success');
      window.setTimeout(() => { void MaweProjectSave.saveCurrentProject({ silent: false }); }, 0);
      return true;
    }, { captureView: true });
  }



  function focusProjectValidationTarget(target) {
    const { segmentIndex, segment } = target || {};
    const segments = target?.segments || AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments;
    if (!segment || !segments[segmentIndex]) return;

    // 校验错误不能因为用户当前的筛选状态而再次变得不可见。
    if (MaweDom.hideDisabled && segment.disabled) {
      MaweDom.hideDisabled = false;
      MaweDom.hideDisabledToggle.checked = false;
      MaweCoreState.container.classList.remove('hide-disabled');
      MaweSearch.applySearch(MaweDom.searchEl.value, { refreshText: false });
    }
    const cueSelector = target.kind === 'extension'
      ? `.cue[data-ext-idx="${segmentIndex}"]`
      : target.kind === 'overlay' ? `.cue[data-overlay-idx="${segmentIndex}"]`
        : `.cue[data-idx="${segmentIndex}"]`;
    const cueBeforeFilter = MaweCoreState.container.querySelector(cueSelector);
    if (cueBeforeFilter?.classList.contains('hidden')) {
      MaweDom.searchEl.value = '';
      const filterOver = document.getElementById('filter-over');
      if (filterOver?.classList.contains('active')) filterOver.classList.remove('active');
      MaweSearch.applySearch('');
      // 双列模式不启用颜色筛选。清除文本和超长筛选后，只有说话人筛选仍可能挡住目标行。
      if (cueBeforeFilter.classList.contains('multi-dual-cue') && cueBeforeFilter.classList.contains('hidden')
        && MaweColorFilter.speakerFilterSelection) {
        MaweColorFilter.setSpeakerFilterSelection(null);
      }
    }

    if (target.kind === 'extension') {
      MaweSelection.selectOnlyExtension(segmentIndex, target.track || MaweMultiSubtitleCore.getActiveExtensionTrack());
      MaweSelection.lastClickedExtensionIdx = segmentIndex;
    } else if (target.kind === 'overlay') {
      selectOverlayCueRow(segmentIndex);
    } else {
      MaweSelection.selectOnly(segmentIndex);
      MaweSelection.lastClickedIdx = segmentIndex;
    }
    const cue = MaweCoreState.container.querySelector(cueSelector);
    if (cue) {
      cue.classList.remove('validation-target');
      // 重新触发一次短暂的高亮，即使用户连续点击多个错误提示也能看出目标。
      void cue.offsetWidth;
      cue.classList.add('validation-target');
      MaweCueListAnchor.scrollCueToCenter(cue);
      window.setTimeout(() => cue.classList.remove('validation-target'), 2200);
    }
    MaweCoreState.waveformEditor?.revealTime(segment.start, true);
    if (MaweMediaPlayback.hasLoadedMedia()) seekFromWaveform(segment.start / 1000);
  }



  function showProjectSaveError(detail, error) {
    const target = parseProjectValidationTarget(detail);
    if (!target) {
      MaweHint.flashHint(`保存失败：${detail}`, 'warning', { error });
      return;
    }

    // msg 不参与渲染（contentBuilder 优先），但会镜像到控制台，便于回查。
    MaweHint.flashHint(`保存失败：${detail}`, 'warning', {
      error,
      durationMs: 12000,
      contentBuilder: (card) => {
        card.classList.add('hint-project-error');

        const header = document.createElement('div');
        header.className = 'hint-project-header';
        const title = document.createElement('strong');
        title.textContent = MAWE_I18N.t('ui.save.failed');
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'hint-close';
        close.setAttribute('aria-label', MAWE_I18N.t('ui.dismiss.notification'));
        close.textContent = '×';
        close.addEventListener('click', () => MaweHint.dismissHintCard(card));
        header.append(title, close);

        const detailEl = document.createElement('code');
        detailEl.className = 'hint-project-detail';
        detailEl.textContent = String(detail || '未知校验错误');

        const location = document.createElement('div');
        location.className = 'hint-project-location';
        location.textContent = target.itemIndex === null
          ? `第 ${target.segmentIndex + 1} 条字幕`
          : `第 ${target.segmentIndex + 1} 条字幕 · item ${target.itemIndex + 1}`;

        const previewLabel = document.createElement('div');
        previewLabel.className = 'hint-project-preview-label';
        previewLabel.textContent = target.itemIndex === null ? MAWE_I18N.t('ui.subtitle.content') : MAWE_I18N.t('ui.item.content');
        const preview = document.createElement('div');
        preview.className = 'hint-project-preview-value';
        preview.textContent = validationPreviewText(target);

        const overlapElements = [];
        const overlap = projectSegmentOverlap(target);
        if (overlap) {
          const conflict = document.createElement('div');
          conflict.className = 'hint-project-conflict';
          conflict.textContent = `第 ${overlap.previousIndex + 1} 条字幕结束于 ${MaweCueElements.fmtShort(overlap.previous.end)}，第 ${overlap.currentIndex + 1} 条字幕开始于 ${MaweCueElements.fmtShort(overlap.current.start)}，重叠 ${overlap.overlapMs}ms。`;

          const repairDescription = document.createElement('div');
          repairDescription.className = 'hint-project-repair-description';
          repairDescription.textContent = overlap.overlapMs <= MaweMultiSubtitleCore.PROJECT_SEGMENT_OVERLAP_AUTO_FIX_MAX_MS
            ? `这是小于等于 ${MaweMultiSubtitleCore.PROJECT_SEGMENT_OVERLAP_AUTO_FIX_MAX_MS}ms 的边界误差，可以安全把后句起点吸附到前句终点。`
            : `重叠超过 ${MaweMultiSubtitleCore.PROJECT_SEGMENT_OVERLAP_AUTO_FIX_MAX_MS}ms，请确认要保留哪一侧的时间边界；修复后会自动再次保存。`;

          const repairActions = document.createElement('div');
          repairActions.className = 'hint-project-actions';
          const addRepairButton = (className, text, mode) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = `hint-project-action ${className}`;
            button.textContent = text;
            button.addEventListener('click', () => {
              button.disabled = true;
              if (!repairProjectSegmentOverlap(target, mode, card)) button.disabled = false;
            });
            repairActions.appendChild(button);
          };
          if (overlap.overlapMs <= MaweMultiSubtitleCore.PROJECT_SEGMENT_OVERLAP_AUTO_FIX_MAX_MS) {
            addRepairButton(
              'hint-project-repair-auto',
              `自动修复：推迟第 ${overlap.currentIndex + 1} 条字幕（${overlap.overlapMs}ms）`,
              'shift-current',
            );
          } else {
            addRepairButton('hint-project-repair-trim', '缩短前一句', 'trim-previous');
            addRepairButton('hint-project-repair-shift', '推迟后一句', 'shift-current');
          }
          overlapElements.push(conflict, repairDescription, repairActions);
        }

        const action = document.createElement('button');
        action.type = 'button';
        action.className = 'hint-project-action';
        action.textContent = `定位到第 ${target.segmentIndex + 1} 条字幕`;
        action.addEventListener('click', () => {
          focusProjectValidationTarget(target);
          MaweHint.dismissHintCard(card);
        });

        card.append(header, detailEl, location, previewLabel, preview, ...overlapElements, action);
      },
    });
  }



  function configureServerSaveControls() {
    const hasServer = !!(MaweBoot.SERVER_CONFIG && MaweBoot.SERVER_CONFIG.saveUrl);
    const draftOnly = Boolean(MaweBoot.SERVER_CONFIG?.recoveryDraftUrl && (projectCheckpointed || canPickDraftFile({ nativeOnly: true }))
      && !projectFileHandle && !serverProjectSavingEnabled() && !MaweState.projectLoadPending);
    const enabled = draftOnly || projectSaveTargetEnabled();
    if (MaweDom.saveProjectDropdown) MaweDom.saveProjectDropdown.hidden = !(hasServer || projectFileHandle !== null);
    [MaweDom.saveProjectButton, document.getElementById('save-project-menu-btn')].forEach((button) => {
      if (!button) return;
      button.disabled = !enabled;
      if (!enabled) button.title = MAWE_I18N.t('ui.the.current.server.has.no.bound.project.export.a');
    });
    if (MaweDom.saveProjectButton && enabled) {
      MaweDom.saveProjectButton.title = draftOnly
        ? (canPickDraftFile() ? MAWE_I18N.t('ui.save.draft.as.new.project') : MAWE_I18N.t('ui.record.a.recovery.draft.without.overwriting.the.project.file'))
        : requiresMigrationSaveAs
        ? MAWE_I18N.t('feedback.save.the.legacy.project.as.v2.to.preserve.the')
        : MAWE_I18N.t('ui.save.to.the.current.project.file.mod.s');
    }
    MaweProjectSave?.refreshRecoveryStatus?.();
    // 另存为走系统文件对话框，不依赖服务器绑定，始终可用。
    if (MaweDom.saveProjectAsButton) {
      MaweDom.saveProjectAsButton.title = MAWE_I18N.t('ui.save.as.a.project.file.mod.shift.s');
    }
    MaweStickerOtioExport.syncStickerOtioExportMode();
    MaweExportContext.syncProjectBackupControls();
  }



  let autoSaveTimer = null;


  let autoSaveFlushTimer = null;


  let projectSaveInFlight = false;
  let windowClosePending = false;


  const EDIT_SAVE_DEBOUNCE_MS = 400;



  function scheduleAutoSave() {
    if (autoSaveTimer !== null) {
      window.clearInterval(autoSaveTimer);
      autoSaveTimer = null;
    }
    if ((MaweBoot.SERVER_CONFIG?.sampleSession && !projectFileHandle) || !projectSaveTargetEnabled() || !MaweSettings.EDITOR_SETTINGS.autoSaveProject) return;
    autoSaveTimer = window.setInterval(() => {
      if (!windowClosePending && hasUnsavedProjectChanges() && !projectSaveInFlight && !projectCheckpointInFlight) {
        void MaweProjectSave.saveCurrentProject({ silent: true });
      }
    }, MaweSettings.EDITOR_SETTINGS.autoSaveIntervalSeconds * 1000);
  }



    function configureServerAutoSave() {
      if (!MaweDom.serverAutoSaveSettings || !MaweDom.autoSaveProjectToggle || !MaweDom.autoSaveIntervalField || !MaweDom.autoSaveIntervalInput) return;
      // 服务器绑定工程或浏览器保存对话框（句柄模式）任一可用时都可自动保存。
      const available = Boolean(MaweBoot.SERVER_CONFIG?.saveUrl || MaweHost.files.hasSavePicker());
      MaweDom.serverAutoSaveSettings.hidden = !available;
      // 自动保存不可用时隐藏「保存」标签页，避免设置窗口出现空白分区。
      const saveTab = document.getElementById('editor-settings-tab-save');
      if (saveTab) saveTab.hidden = !available;
      if (!available) return;
    const sync = () => {
      MaweDom.autoSaveProjectToggle.checked = MaweSettings.EDITOR_SETTINGS.autoSaveProject;
      MaweDom.autoSaveIntervalInput.value = String(MaweSettings.EDITOR_SETTINGS.autoSaveIntervalSeconds);
      MaweDom.autoSaveIntervalField.hidden = !MaweSettings.EDITOR_SETTINGS.autoSaveProject;
      MaweDom.autoSaveProjectToggle.disabled = false;
      MaweDom.autoSaveIntervalInput.disabled = !MaweSettings.EDITOR_SETTINGS.autoSaveProject;
    };
    sync();
    MaweDom.autoSaveProjectToggle.addEventListener('change', () => {
      MaweSettings.updateEditorSettings({ autoSaveProject: MaweDom.autoSaveProjectToggle.checked });
      sync();
      scheduleAutoSave();
    });
    MaweDom.autoSaveIntervalInput.addEventListener('change', () => {
      MaweSettings.updateEditorSettings({ autoSaveIntervalSeconds: MaweSettings.clampAutoSaveInterval(MaweDom.autoSaveIntervalInput.value) });
      sync();
      scheduleAutoSave();
    });
    scheduleAutoSave();
  }



  function hasUnsavedProjectChanges() {
    return MaweState.hasProjectChanges(MaweProjectSave.inlineEditHasUncommittedText());
}



  // 文字编辑先写入页面内存，避免每个按键都请求服务器；失焦后短暂防抖保存，
  // 这样点击其它字幕或刷新页面时不会因为 30 秒定时保存尚未到点而丢失刚完成的修改。
  function scheduleAutoSaveFlush() {
    if (autoSaveFlushTimer !== null) {
      window.clearTimeout(autoSaveFlushTimer);
      autoSaveFlushTimer = null;
    }
    if ((MaweBoot.SERVER_CONFIG?.sampleSession && !projectFileHandle) || !projectSaveTargetEnabled() || !MaweSettings.EDITOR_SETTINGS.autoSaveProject) return;
    autoSaveFlushTimer = window.setTimeout(() => {
      autoSaveFlushTimer = null;
      // Avoid recomputing the entire v2 project fingerprint on every retry
      // while the same unfinished waveform gesture is still held.
      if (MaweCoreState.waveformEditor?.drag) {
        scheduleAutoSaveFlush();
        return;
      }
      if (!windowClosePending && hasUnsavedProjectChanges() && !projectSaveInFlight) {
        void MaweProjectSave.saveCurrentProject({ silent: true });
      }
    }, EDIT_SAVE_DEBOUNCE_MS);
  }



  // A page serializes its server binding changes. Even a stale success advances
  // this transport cursor, but it may never publish UI state or a save target.
  let serverBinding = {
    bindingGeneration: MaweBoot.SERVER_CONFIG?.bindingGeneration,
    sourceMediaId: MaweBoot.SERVER_CONFIG?.sourceMediaId,
  };
  let serverSwitchQueue = Promise.resolve();
  let serverBindingUnknown = false;
  let serverSwitchIntent = null;
  function acceptSavedMediaDetach(receipt) {
    const config = MaweBoot.SERVER_CONFIG;
    const previous = receipt.previousBinding;
    if (!config || config.bindingGeneration !== previous.bindingGeneration
        || config.sourceMediaId !== previous.sourceMediaId || config.contentRevision !== previous.contentRevision) return false;
    serverBinding = { bindingGeneration: receipt.bindingGeneration, sourceMediaId: receipt.sourceMediaId };
    serverBindingUnknown = false;
    Object.assign(config, serverBinding, { thumbnailBinding: '', thumbnailBaseReady: false, thumbnailAutoPending: false,
      canBurnVideoExport: false, canGreenScreenExport: false, burnVideoSourceName: null, burnVideoJobsUrl: null });
    return true;
  }

  function adoptServerProjectBinding(result) {
    if (!Number.isInteger(result.bindingGeneration) || typeof result.sourceMediaId !== 'string') {
      throw new Error('工程绑定响应无效，请重新打开页面');
    }
    serverBinding = { bindingGeneration: result.bindingGeneration, sourceMediaId: result.sourceMediaId };
    serverBindingUnknown = false;
  }
  function notifyProjectSwitch() {
    if (!MaweBoot.SERVER_CONFIG?.projectSwitchPageId) return null;
    const generation = MaweState.projectLoadGeneration;
    const payload = {
      switchPageId: MaweBoot.SERVER_CONFIG.projectSwitchPageId,
      // The server can advance its fence after a failed protocol open.
      switchGeneration: serverSwitchIntent ? serverSwitchIntent.payload.switchGeneration + 1 : generation,
    };
    // Do not queue invalidation behind the slow operation it must invalidate.
    const ready = (async () => {
      try {
        const response = await MaweHost.server.fetch('/api/project/switch-intent', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, requestToken: MaweBoot.SERVER_CONFIG.requestToken }),
        });
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error('工程切换未确认');
        return true;
      } catch {
        if (generation === MaweState.projectLoadGeneration) {
          MaweProjectLoad.detachServerProjectSaving();
          MaweHint.flashHint(MAWE_I18N.t('ui.could.not.confirm.the.project.switch.export.the.current'), 'warning');
        }
        return false;
      }
    })();
    serverSwitchIntent = { payload, ready };
    return serverSwitchIntent;
  }
  if (typeof MaweState !== 'undefined') MaweState.observeProjectLoad?.(notifyProjectSwitch);

  async function localProtocolScope() {
    // Browser Save As can create a local project before the first project load.
    const intent = serverSwitchIntent || notifyProjectSwitch();
    const generation = MaweState.projectLoadGeneration;
    if (!intent || !await intent.ready || serverBindingUnknown
        || intent !== serverSwitchIntent || generation !== MaweState.projectLoadGeneration) return null;
    return { ...serverBinding, ...intent.payload };
  }

  // WebView2 transfers real file objects to the window. Only the single-use
  // ticket crosses back to the editor. The switch queue serializes the replies.
  function requestDropTicket(files) {
    const host = window.chrome?.webview;
    if (!host?.postMessageWithAdditionalObjects) return Promise.resolve(null);
    return new Promise(resolve => {
      const finish = ticket => {
        clearTimeout(timer);
        host.removeEventListener('message', received);
        resolve(ticket);
      };
      const received = ({ data }) => {
        if (data?.type === 'mawe-project-drop' && data.name === files[0].name
            && typeof data.ticket === 'string') finish(data.ticket);
      };
      const timer = setTimeout(() => finish(null), 2000);
      host.addEventListener('message', received);
      try {
        host.postMessageWithAdditionalObjects('FilesDropped', files);
      } catch {
        finish(null);
      }
    });
  }

  function queueServerProjectSwitch(url, payload, isCurrent, droppedFiles = null, saveDraft = null) {
    const intent = serverSwitchIntent || notifyProjectSwitch();
    const task = serverSwitchQueue.then(async () => {
      if (!isCurrent()) return null;
      if (!intent || !await intent.ready || !isCurrent()) return null;
      // Only a later user-initiated switch may recover an uncertain transport
      // cursor. Never retry a rejected mutation or enable saving from this read.
      if (serverBindingUnknown) {
        const status = await MaweHost.server.fetch('/api/project/binding', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken }),
        });
        const binding = await status.json();
        if (!status.ok || !binding.ok) throw new Error(MAWE_I18N.feedback(binding) || '无法读取工程绑定，请重新打开页面');
        serverBinding = { bindingGeneration: binding.bindingGeneration, sourceMediaId: binding.sourceMediaId };
        serverBindingUnknown = false;
        if (!isCurrent()) return null;
      }
      if (droppedFiles) {
        const dropTicket = await requestDropTicket(droppedFiles);
        if (!isCurrent()) return null;
        if (!dropTicket) throw new Error('未能获取文件路径，请重新选择工程。');
        payload = { ...payload, dropTicket };
      }
      serverBindingUnknown = true;
      const request = { ...payload, ...serverBinding, ...intent.payload };
      if (saveDraft) {
        const receipt = await saveDraft(request, isCurrent);
        if (receipt.ok) adoptServerProjectBinding(receipt);
        return receipt;
      }
      const response = await MaweHost.server.fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      });
      const result = await response.json().catch(() => ({}));
      if (response.ok && result.ok) {
        adoptServerProjectBinding(result);
      } else if (url === MaweBoot.SERVER_CONFIG.attachUrl && response.status === 400
          && result.notApplied === true && result.bindingGeneration === serverBinding.bindingGeneration
          && result.sourceMediaId === serverBinding.sourceMediaId && isCurrent()) {
        serverBindingUnknown = false;
      }
      return { response, result };
    });
    serverSwitchQueue = task.then(() => {}, () => {});
    return task;
  }

  async function openRecentProject(project) {
    if (!MaweBoot.SERVER_CONFIG?.recentProjectsUrl) return;
    if (hasUnsavedProjectChanges()
        && !editorDialogs.confirm(MAWE_I18N.t('feedback.this.project.has.unsaved.changes.open.the.recent.project'))) {
      return;
    }
    const generation = MaweState.beginProjectLoad();
    const current = () => generation === MaweState.projectLoadGeneration;
    try {
      const outcome = await MaweState.waitForProjectLoad(
        queueServerProjectSwitch(MaweBoot.SERVER_CONFIG.recentProjectsUrl, { path: project.path }, current), generation);
      if (!outcome || !current()) return;
      const { response, result } = outcome;
      if (!response.ok || !result.ok) {
        throw Object.assign(new Error(MAWE_I18N.feedback(result) || `服务器返回 ${response.status}`), { missing: result.missing === true });
      }
      MaweProjectLoad.detachServerProjectSaving();
      window.location.reload();
    } catch (error) {
      if (!current()) return;
      if (error?.missing) {
        project.exists = false;
        markRecentProjectMissing(project);
      }
      MaweHint.flashHint(`打开工程失败：${error.message || error}`, 'warning', { error });
    } finally {
      MaweState.finishProjectLoad(generation);
    }
  }

  async function openProtocolProject(requestId) {
    const generation = MaweState.beginProjectLoad();
    const current = () => generation === MaweState.projectLoadGeneration;
    const intent = serverSwitchIntent?.payload;
    const requestToken = MaweBoot.SERVER_CONFIG.requestToken;
    try {
      let outcome;
      try {
        outcome = await MaweState.waitForProjectLoad(queueServerProjectSwitch(
          '/api/project/protocol-link', { action: 'open', requestId, requestToken }, current,
        ), generation);
        if (outcome && (!outcome.response.ok || !outcome.result.ok)) {
          throw new Error(MAWE_I18N.feedback(outcome.result) || '无法打开 MAW 链接');
        }
      } catch (error) {
        if (!current()) return null;
        let result;
        try {
          const response = await MaweHost.server.fetch('/api/project/protocol-link', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'result', requestId, requestToken, ...intent }),
          });
          if (response.ok) result = await response.json();
        } catch {
          // Retain the visible project even if reconciliation fails.
        }
        if (!current()) return null;
        if (result?.ok && result.applied && Number.isInteger(result.bindingGeneration)
            && typeof result.sourceMediaId === 'string') {
          serverBinding = { bindingGeneration: result.bindingGeneration, sourceMediaId: result.sourceMediaId };
          serverBindingUnknown = false;
          return result;
        }
        if (result?.ok && result.applied === false && result.bindingGeneration === serverBinding.bindingGeneration
            && result.sourceMediaId === serverBinding.sourceMediaId && Number.isSafeInteger(result.switchGeneration)) {
          intent.switchGeneration = result.switchGeneration;
          serverBindingUnknown = false;
          throw error;
        }
        MaweProjectLoad.detachServerProjectSaving();
        throw new Error('无法确认工程是否已切换。当前页面已保留，请先另存当前工程，再刷新页面。');
      }
      if (!outcome || !current()) return null;
      return outcome.result;
    } finally {
      MaweState.finishProjectLoad(generation);
    }
  }



  // 桌面拖入或选取文件只传一次性凭据和文件名，服务器直接打开原件。浏览器需要提交
  // 工程内容核对同名文件，失败时沿用手动选择媒体的便携流程。
  /** @param {{isCurrent?: () => boolean, droppedFiles?: File[]}} [options] */
  async function attachProjectToServer(fileName, projectData, options = {}) {
    const { isCurrent, droppedFiles } = options;
    const epoch = MaweProjectLoad.projectBindingEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = isCurrent || (() => epoch === MaweProjectLoad.projectBindingEpoch && generation === MaweState.projectLoadGeneration);
    try {
      const payload = { fileName, requestToken: MaweBoot.SERVER_CONFIG.requestToken,
        ...(droppedFiles ? {} : { project: projectData }) };
      const outcome = await MaweState.waitForProjectLoad(
        queueServerProjectSwitch(MaweBoot.SERVER_CONFIG.attachUrl, payload, current, droppedFiles), generation);
      if (!current()) return false;
      if (!outcome) throw new Error('工程切换未确认');
      const { response, result } = outcome;
      if (!response.ok || !result.ok) throw new Error(MAWE_I18N.feedback(result) || `HTTP ${response.status}`);
      if (droppedFiles) MaweProjectLoad.detachServerProjectSaving();
      window.location.reload();
      return true;
    } catch (error) {
      if (droppedFiles && current()) throw error;
      return false;
    }
  }



  function renderMissingRecentProjectItem(item, project) {
    item.className = 'dropdown-item is-missing';
    item.style.cursor = 'not-allowed';
    item.replaceChildren();
    const label = document.createElement('span');
    label.className = 'recent-project-name';
    label.textContent = project.name;
    item.appendChild(label);
    const badge = document.createElement('span');
    badge.className = 'recent-project-badge is-missing';
    badge.textContent = MAWE_I18N.t('ui.missing');
    item.appendChild(badge);
    item.title = `工程路径失效：${project.path}`;
  }



  function markRecentProjectMissing(project) {
    if (!MaweDom.recentProjectsList || !project || typeof project.path !== 'string') return;
    const item = Array.from(MaweDom.recentProjectsList.children)
      .find((candidate) => candidate.dataset.projectPath === project.path);
    if (item) renderMissingRecentProjectItem(item, project);
  }



  function configureRecentProjects() {
    if (!MaweBoot.SERVER_CONFIG?.recentProjectsUrl || !MaweDom.recentProjectsEl || !MaweDom.recentProjectsToggle
        || !MaweDom.recentProjectsMenu || !MaweDom.recentProjectsList) {
      return;
    }
    const projects = Array.isArray(MaweBoot.SERVER_CONFIG.recentProjects) ? MaweBoot.SERVER_CONFIG.recentProjects : [];
    MaweDom.recentProjectsEl.hidden = false;
    MaweDom.recentProjectsList.replaceChildren();
    if (MaweDom.recentProjectsSeparator) MaweDom.recentProjectsSeparator.hidden = !projects.length;
    projects.forEach((project, index) => {
      if (!project || typeof project.path !== 'string' || typeof project.name !== 'string') return;
      const item = document.createElement('div');
      item.dataset.projectPath = project.path;
      if (project.exists === false) {
        renderMissingRecentProjectItem(item, project);
      } else {
        item.className = 'dropdown-item';
        // 工程名与其它项一致占正文；「上次打开」只作为右侧徽标标记，不写进名字
        const label = document.createElement('span');
        label.className = 'recent-project-name';
        label.textContent = project.name;
        item.appendChild(label);
        if (index === 0) {
          const badge = document.createElement('span');
          badge.className = 'recent-project-badge';
          badge.textContent = MAWE_I18N.t('ui.last.opened');
          item.appendChild(badge);
        }
        item.title = project.path;
      }
      item.addEventListener('click', () => {
        MaweDom.recentProjectsEl.classList.remove('open');
        if (item.classList.contains('is-missing')) {
          MaweHint.flashHint(MAWE_I18N.t('ui.the.project.path.is.no.longer.valid.the.file'), 'warning');
          return;
        }
        openRecentProject(project);
      });
      MaweDom.recentProjectsList.appendChild(item);
    });
    if (MaweDom.recentProjectsEl.dataset.listenersBound !== 'true') {
      MaweDom.recentProjectsToggle.addEventListener('click', (event) => {
        event.stopPropagation();
        MaweDom.recentProjectsEl.classList.toggle('open');
        if (MaweDom.recentProjectsEl.classList.contains('open')) MaweFloatingPanel.bringFloatingSurfaceToFront(MaweDom.recentProjectsEl);
        else MaweFloatingPanel.syncFloatingSurfaceLayers();
      });
      document.addEventListener('click', (event) => {
        if (!MaweDom.recentProjectsEl.contains(event.target)) MaweDom.recentProjectsEl.classList.remove('open');
      });
      MaweDom.recentProjectsEl.dataset.listenersBound = 'true';
    }
  }



  function configureServerProjectSettings() {
    if (!MaweBoot.SERVER_CONFIG?.settingsUrl || !MaweDom.serverProjectSettingsEl || !MaweDom.autoOpenLastProjectToggle) return;
    MaweDom.serverProjectSettingsEl.hidden = false;
    MaweDom.autoOpenLastProjectToggle.checked = MaweBoot.SERVER_CONFIG.autoOpenLastProject !== false;
    if (MaweDom.autoOpenLastProjectToggle.dataset.listenersBound !== 'true') {
      MaweDom.autoOpenLastProjectToggle.addEventListener('change', async () => {
        const enabled = MaweDom.autoOpenLastProjectToggle.checked;
        MaweDom.autoOpenLastProjectToggle.disabled = true;
        try {
          const response = await MaweHost.server.fetch(MaweBoot.SERVER_CONFIG.settingsUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ autoOpenLastProject: enabled }),
          });
          const result = await response.json().catch(() => ({}));
          if (!response.ok || !result.ok) {
            throw new Error(MAWE_I18N.feedback(result) || `服务器返回 ${response.status}`);
          }
          MaweBoot.SERVER_CONFIG.autoOpenLastProject = result.autoOpenLastProject;
        } catch (error) {
          MaweDom.autoOpenLastProjectToggle.checked = MaweBoot.SERVER_CONFIG.autoOpenLastProject !== false;
          MaweHint.flashHint(`保存设置失败：${error.message || error}`, 'warning', { error });
        } finally {
          MaweDom.autoOpenLastProjectToggle.disabled = false;
        }
      });
      MaweDom.autoOpenLastProjectToggle.dataset.listenersBound = 'true';
    }
  }

  MaweServerSave = Object.freeze({
    get projectImportDirty() { return MaweState.changes.projectImportDirty; },
    set projectImportDirty(v) { MaweState.changes.projectImportDirty = v; },
    get projectCheckpointed() { return projectCheckpointed; },
    set projectCheckpointed(v) { projectCheckpointed = v; },
    get projectCheckpointInFlight() { return projectCheckpointInFlight; },
    set projectCheckpointInFlight(v) { projectCheckpointInFlight = v; },
    get projectFileHandle() { return projectFileHandle; },
    get requiresMigrationSaveAs() { return requiresMigrationSaveAs; },
    set requiresMigrationSaveAs(value) { requiresMigrationSaveAs = value === true; },
    set projectFileHandle(v) { projectFileHandle = v; },
    serverProjectSavingEnabled,
    projectSaveTargetEnabled,
    canPickDraftFile,
    queueDraftSave: (request, current, save) => queueServerProjectSwitch(null, request, current, null, save),
    parseProjectValidationTarget,
    validationPreviewText,
    projectSegmentOverlap,
    repairProjectSegmentOverlap,
    focusProjectValidationTarget,
    showProjectSaveError,
    configureServerSaveControls,
    adoptServerProjectBinding,
    get autoSaveTimer() { return autoSaveTimer; },
    set autoSaveTimer(v) { autoSaveTimer = v; },
    get autoSaveFlushTimer() { return autoSaveFlushTimer; },
    set autoSaveFlushTimer(v) { autoSaveFlushTimer = v; },
    get projectSaveInFlight() { return projectSaveInFlight; },
    set projectSaveInFlight(v) { projectSaveInFlight = v; },
    get windowClosePending() { return windowClosePending; },
    set windowClosePending(v) { windowClosePending = v; },
    EDIT_SAVE_DEBOUNCE_MS,
    scheduleAutoSave,
    configureServerAutoSave,
    hasUnsavedProjectChanges,
    get currentServerBinding() { return { ...serverBinding }; },
    scheduleAutoSaveFlush,
    openRecentProject,
    acceptSavedMediaDetach,
    openProtocolProject,
    localProtocolScope,
    attachProjectToServer,
    renderMissingRecentProjectItem,
    markRecentProjectMissing,
    configureRecentProjects,
    configureServerProjectSettings
  });
}

export function configureServerSaveControls(...args) { return MaweServerSave.configureServerSaveControls(...args); }
export function scheduleAutoSave(...args) { return MaweServerSave.scheduleAutoSave(...args); }
export function projectSaveInFlight(...args) { return MaweServerSave.projectSaveInFlight(...args); }
export function hasUnsavedProjectChanges(...args) { return MaweServerSave.hasUnsavedProjectChanges(...args); }
export function scheduleAutoSaveFlush(...args) { return MaweServerSave.scheduleAutoSaveFlush(...args); }
