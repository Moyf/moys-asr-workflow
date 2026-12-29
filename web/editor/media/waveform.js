// Waveform compatibility facade: compose algorithms and class methods once.
// ESM init module: the assembler calls this at the file's original manifest
// position. All leaf algorithms and composition modules (G05+G06) come
// from explicit imports; the registry is no longer consulted.
import { AsrGapRemoveCore } from '../../shared/gap-remove-core.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { createWaveformModule as createWaveformConstants } from './waveform/constants.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { createWaveformModule as createWaveformLabels } from './waveform/labels.js';
import { createWaveformModule as createWaveformScale } from './waveform/scale.js';
import { createWaveformModule as createWaveformLayout } from './waveform/layout.js';
import { createWaveformModule as createWaveformSettings } from './waveform/settings.js';
import { createWaveformModule as createWaveformPayload } from './waveform/payload.js';
import { createWaveformModule as createWaveformColors } from './waveform/colors.js';
import { createWaveformModule as createWaveformTiming } from './waveform/timing.js';
import { createWaveformModule as createWaveformVisibility } from './waveform/visibility.js';
import { createWaveformModule as createWaveformControls } from './waveform/controls.js';
import { createWaveformModule as createWaveformPointer } from './waveform/pointer.js';
import { createWaveformModule as createWaveformWorkspace } from './waveform/workspace.js';
import { createWaveformModule as createWaveformScaleControls } from './waveform/scale-controls.js';
import { createWaveformModule as createWaveformCueDrag } from './waveform/cue-drag.js';
import { createWaveformModule as createWaveformCueCommands } from './waveform/cue-commands.js';
import { createWaveformModule as createWaveformGapDrag } from './waveform/gap-drag.js';
import { createWaveformModule as createWaveformMarkers } from './waveform/markers.js';
import { createWaveformModule as createWaveformCueQuickEdit } from './waveform/cue-quick-edit.js';
import { createWaveformModule as createWaveformCueDragUpdate } from './waveform/cue-drag-update.js';
import { createWaveformModule as createWaveformPlayback } from './waveform/playback.js';
import { createThumbnailModule as createEditorThumbnails } from './editor-thumbnails.js';
import { createWaveformModule as createWaveformThumbnails } from './waveform/thumbnails.js';
import { createWaveformModule as createWaveformMedia } from './waveform/media.js';
import { createWaveformModule as createWaveformRender } from './waveform/render.js';
import { createWaveformModule as createWaveformCueBlocks } from './waveform/cue-blocks.js';
import { createWordBlocks as createWaveformWordBlocks } from './waveform/word-blocks.js';
import { createWaveformModule as createWaveformCanvas } from './waveform/canvas.js';
import { createWaveformModule as createWaveformInput } from './waveform/input.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

export let AsrWaveform;

export function initWaveform() {
  'use strict';

  const thumbnailCore = createEditorThumbnails({
    browser: window, getConfig: () => MaweBoot?.SERVER_CONFIG, storage: MaweHost.storage,
  });
  const helpers = {
    thumbnailCore,
    getThumbnailBinding: () => MaweBoot?.SERVER_CONFIG?.thumbnailBinding,
    getWordTimingEntries: (segment, timing) => AsrEditorUtils?.getWordTimingEntries(segment, timing),
    storage: MaweHost.storage,
    gapRemoveCore: AsrGapRemoveCore,
    getSubtitleGroupValue: (segment, kind) => AsrEditorUtils.getSubtitleGroupValue(MaweBoot.DATA, segment, kind),
    getSegmentDisplayColor: segment => {
      const project = MaweBoot.DATA;
      const segments = project.tracks?.find(track => track.segments?.includes(segment))?.segments;
      return AsrEditorUtils.effectiveSegmentColor(project, segment, segments);
    },
    getLanguage: () => MAWE_I18N?.language,
    translateLabel: text => MAWE_I18N?.translateText?.(text) ?? text,
  };
  Object.assign(helpers, createWaveformConstants(helpers));
  Object.assign(helpers, createWaveformLabels(helpers));
  Object.assign(helpers, createWaveformScale(helpers));
  Object.assign(helpers, createWaveformLayout(helpers));
  Object.assign(helpers, createWaveformSettings(helpers));
  Object.assign(helpers, createWaveformPayload(helpers));
  Object.assign(helpers, createWaveformColors(helpers));
  Object.assign(helpers, createWaveformTiming(helpers));
  Object.assign(helpers, createWaveformVisibility(helpers));
  const {
    BUILTIN_WORKSPACES,
    BUILTIN_WORKSPACE_IDS,
    LOUDNESS_SCHEMA,
    applyBoundaryStep,
    applyIndependentEdge,
    applyMoveStep,
    applySharedBoundary,
    buildWaveformEnvelope,
    clampWaveformScale,
    collectLayoutModules,
    computeGroupBadges,
    cueBlockContinuationEdges,
    decodePayload,
    decodeReapeaksFile,
    decodeSpectralPayload,
    findActiveCueIndex,
    firstCueIndexOverlapping,
    freqColor,
    insertLayoutModuleAtEdge,
    insertLayoutModuleAtRootEdge,
    isMultiRowInComfortZone,
    layoutDropIntent,
    layoutDropPreviewRect,
    layoutRootDropIntent,
    normalizeLayoutData,
    normalizeLayoutTree,
    normalizeNewCueRange,
    peaksRateOf,
    publishPeakRate,
    readSettings,
    remapItems,
    resolveTiming,
    restoreWaveformTopEdgeMs,
    roundMs,
    sampleInterpolatedPeak,
    setColorPalette,
    shouldAdjustAdjacentCuesIndependently,
    shouldAdjustSharedBoundaryHandleIndependently,
    snapPointerTimeToTimingGrid,
    sourceForFile,
    splitSegmentAtTime,
    swapLayoutModuleOrder,
    swapLayoutTreeModules,
    syncSpectralColorToggle,
    waveformAmplitude,
    waveformGridStepMs,
    waveformScaleAfterStep,
    waveformScaleFromLoudness,
    waveformTopEdgeMs,
    wheelScrollDelta,
    wordTimingFullLane,
  } = helpers;

  class WaveformEditor {
constructor(options) {
      this.options = options;
      this.settings = readSettings();
      this.payload = null;
      this.peaks = null;
      this.spectral = null;
      this.reapeaksPayload = null;
      this.loudnessStats = null;
      this.reapeaksPeaks = null;
      this.player = null;
      this.mediaAvailable = false;
      this.spectralColorBusy = false;
      this.spectralColorRenderToken = 0;
      this.basicWindowStartMs = 0;
      this.manualFollowUntil = 0;
      this.multiRange = [-1, -1];
    this.activeIndex = -1;
    this.activeExtensionIndex = -1;
    // active 轮廓的视觉命中状态：空隙中 activeIndex 不变，但轮廓需要熄灭，
    // 因此单独跟踪“上次是否严格命中”以触发 class 刷新。
    this.activeVisualHit = false;
    this.activeExtensionVisualHit = false;
      this.drag = null;
      this.createCueDrag = null;
      this.gapRangeDrag = null;
      this.gapBoundaryDrag = null;
      this.gapMoveDrag = null;
      this.gapMovePreviewFrame = 0;
      this.suppressGapClickUntil = 0;
      this.autoScrolling = false;
      this.autoScrollTarget = null;
      this.navigationRestoring = false;
      this.multiFollowRowIndex = -1;
      this.multiFollowCheckPending = true;
      this.resizeFrame = 0;
      // ResizeObserver 回声抑制基线：上一次完整 render 完成时的 pane 盒尺寸
      // （render 各完成出口经 _snapshotRenderedPaneSize 刷新，见 render.js）。
      this._renderedPaneSize = null;
      // 滚轮平移基础波形的整行精绘定时器（账本 #22 批次 2）。
      this.basicPanSettleTimer = 0;
      // 列包络缓存与组序号徽章缓存（滚轮平移热路径去重复聚合/扫描）。
      this._waveColumnCache = null;
      this._groupBadgesCache = null;
      this._groupBadgesEpoch = 0;
      // 字幕快捷键会在很短时间内连续请求定位；复用滚动事件已有的
      // rAF 合并，避免每个按键都强制重建可视行和 Canvas。
      this.multiVisibleFrame = 0;
      // 「鼠标位置自动预览」：高回报率 pointermove 用 rAF 合并，每帧最多按
      // 最新事件 seek 一次；pointerleave 时取消尚未执行的待办。
      this.hoverSeekPreviewFrame = 0;
      this.hoverSeekPreviewLastEvent = null;
      this.hoverSeekPreviewRow = null;
      // 帧吸附开关切换时，重新用当前鼠标坐标计算可见指针线位置。
      this.pointerLineEvent = null;
      this.pointerLineRow = null;
      this.pointerLineMarker = null;
      this.pointerLineOverrideActive = false;
      this.playheadDragActive = false;
      // Shift+滚轮调振幅的 debounce：滚动期间只累计净步数，停止后一次性重绘
      this.pendingScaleDirection = 0;
      this.scaleDebounceTimer = 0;
      // 行高预设也可能由高回报率滚轮连续触发；等待滚动停止后一次性重排，
      // 避免每个 wheel 事件都重绘整组可视行。
      this.pendingRowHeightDirection = 0;
      this.rowHeightDebounceTimer = 0;
      this.renderedRows = [];
      this.renderedDurationMs = 0;
      // 波形交互工具：'select'（默认，保留 Ctrl/Shift/分组多选与拖动）或
      // 'razor'（左键点击字幕块即在指针位置安全拆分）。Alt 行为不随工具变化。
      this.tool = 'select';

      this.workspace = document.getElementById('editor-workspace');
      this.panel = document.getElementById('current-cue-panel');
      this.playerWrap = this.workspace.querySelector('.player-wrap');
      this.cues = document.getElementById('cues-container');
      this.pane = document.getElementById('waveform-pane');
      this.scroll = document.getElementById('waveform-scroll');
      this.content = document.getElementById('waveform-content');
      this.empty = document.getElementById('waveform-empty');
      this.status = document.getElementById('waveform-status');
      this.spectralColorStatus = document.getElementById('waveform-spectral-status');
      this.divider = document.getElementById('workspace-divider');
      this.secondaryDivider = document.getElementById('workspace-divider-secondary');
      this.windowLabel = document.getElementById('waveform-window-label');
      this.waveformScaleLabel = document.getElementById('waveform-scale-label');
      this.waveformScaleDownButton = document.getElementById('waveform-scale-down');
      this.waveformScaleUpButton = document.getElementById('waveform-scale-up');
      this.waveformScaleFitButton = document.getElementById('waveform-scale-fit');
      this.secondsPerRowSelect = document.getElementById('waveform-seconds-per-row');
      this.rowHeightSelect = document.getElementById('waveform-row-height');
      this.showGroupBadgesToggle = document.getElementById('waveform-show-group-badges');
      this.showCueTooltipToggle = document.getElementById('waveform-cue-tooltip');
      this.showExtensionColorsToggle = document.getElementById('waveform-extension-colors');
      this.dragPlayheadToggle = document.getElementById('waveform-drag-playhead');
      this.spectralColorToggle = document.getElementById('waveform-spectral-color');
      this.sideSelect = document.getElementById('waveform-side');
      this.disabledDisplaySelect = document.getElementById('waveform-disabled-display');
      this.layoutEditToggle = document.getElementById('layout-edit-toggle');
      this.layoutResetButton = document.getElementById('layout-reset');
      this.layoutPreview = document.getElementById('layout-drop-preview');
      this.layoutResizers = {
        column: document.getElementById('layout-resizer-v'),
        rowTop: document.getElementById('layout-resizer-h1'),
        rowMiddle: document.getElementById('layout-resizer-h2'),
      };
      const editor = /** @type {import('./waveform/waveform-types.js').WaveformInstance} */ (/** @type {unknown} */ (this));
      this._onPlayerTime = () => editor.updatePlayback();
      this._onPlayerDuration = () => {
        if (editor.renderedDurationMs !== editor.durationMs) editor.render();
        else editor.updatePlayback();
      };
      // 尺寸通知若与刚完成的 render 快照一致，说明变化完全由我们自己的渲染
      // 引起（几何切换重设内容高度/滚动条出现/工具栏换行），跳过冗余的
      // 第二次全量 render；外部真实尺寸变化必然偏离快照，照常触发重渲染。
      this._onResize = () => {
        const snapshot = this._renderedPaneSize;
        if (snapshot && snapshot.width === this.pane.offsetWidth
          && snapshot.height === this.pane.offsetHeight) return;
        editor.scheduleRender();
      };
      editor.initThumbnails();
      editor.bindControls();
      editor.bindDockHandles();
      editor.applyLayout();

      if (window.ResizeObserver) {
        this.resizeObserver = new ResizeObserver(this._onResize);
        this.resizeObserver.observe(this.pane);
      } else {
        window.addEventListener('resize', this._onResize);
      }
    }
  }

  // Preserve class method/getter descriptors, including non-enumerability.
  function installMethods(prototype, descriptors) {
    for (const key of Reflect.ownKeys(descriptors)) {
      if (Object.prototype.hasOwnProperty.call(prototype, key)) {
        throw new Error('Duplicate waveform method: ' + String(key));
      }
      Object.defineProperty(prototype, key, descriptors[key]);
    }
  }
  installMethods(WaveformEditor.prototype, createWaveformThumbnails(helpers));
  installMethods(WaveformEditor.prototype, createWaveformControls(helpers));
  installMethods(WaveformEditor.prototype, createWaveformPointer(helpers));
  installMethods(WaveformEditor.prototype, createWaveformWorkspace(helpers));
  installMethods(WaveformEditor.prototype, createWaveformScaleControls(helpers));
  installMethods(WaveformEditor.prototype, createWaveformMedia(helpers));
  installMethods(WaveformEditor.prototype, createWaveformRender(helpers));
  installMethods(WaveformEditor.prototype, createWaveformCueBlocks(helpers));
  const cueQuickEditDescriptors = createWaveformCueQuickEdit(helpers);
  installMethods(WaveformEditor.prototype, cueQuickEditDescriptors);
  installMethods(WaveformEditor.prototype, createWaveformWordBlocks(helpers));
  installMethods(WaveformEditor.prototype, createWaveformCanvas(helpers));
  installMethods(WaveformEditor.prototype, createWaveformInput(helpers));
  installMethods(WaveformEditor.prototype, createWaveformCueDrag(helpers));
  installMethods(WaveformEditor.prototype, createWaveformCueCommands(helpers));
  installMethods(WaveformEditor.prototype, createWaveformGapDrag(helpers));
  const markerDescriptors = createWaveformMarkers(helpers);
  installMethods(WaveformEditor.prototype, markerDescriptors);
  installMethods(WaveformEditor.prototype, createWaveformCueDragUpdate(helpers));
  installMethods(WaveformEditor.prototype, createWaveformPlayback(helpers));
  const prototype = /** @type {import('./waveform/waveform-types.js').WaveformInstance} */ (/** @type {unknown} */ (WaveformEditor.prototype));

AsrWaveform = {
    create(options) {
      return new WaveformEditor(options);
    },
    setColorPalette,
    builtinWorkspaceIds: BUILTIN_WORKSPACE_IDS,
    builtinWorkspaces: BUILTIN_WORKSPACES,
    testing: {
      decodePayload,
      decodeReapeaksFile,
      decodeSpectralPayload,
      peaksRateOf,
      publishPeakRate,
      // 只做选取逻辑的单测入口：用 stub 的 this 调用，无需构造 DOM。
      activeWaveShape: prototype.activeWaveShape,
      syncSpectralColorToggle,
      freqColor,
      resolveTiming,
      waveformGridStepMs,
      snapPointerTimeToTimingGrid,
      remapItems,
      roundMs,
      sourceForFile,
      shouldAdjustAdjacentCuesIndependently,
      shouldAdjustSharedBoundaryHandleIndependently,
      findActiveCueIndex,
      firstCueIndexOverlapping,
      applySharedBoundary,
      applyIndependentEdge,
      applyMoveStep,
      applyBoundaryStep,
      splitSegmentAtTime,
      normalizeNewCueRange,
      clampWaveformScale,
      wheelScrollDelta,
      waveformScaleAfterStep,
      waveformAmplitude,
      waveformScaleFromLoudness,
      loudnessSchema: LOUDNESS_SCHEMA,
      // 只做状态机逻辑的单测入口：用 stub 的 this 调用，无需构造 DOM。
      setLoudnessStats: prototype.setLoudnessStats,
      fitWaveformScaleToLoudness: prototype.fitWaveformScaleToLoudness,
      renderWaveformScaleLabel: prototype.renderWaveformScaleLabel,
      setRowHeight: prototype.setRowHeight,
      setSecondsPerRow: prototype.setSecondsPerRow,
      buildWaveformEnvelope,
      sampleInterpolatedPeak,
      normalizeLayoutData,
      swapLayoutModuleOrder,
      normalizeLayoutTree,
      collectLayoutModules,
      swapLayoutTreeModules,
      insertLayoutModuleAtEdge,
      insertLayoutModuleAtRootEdge,
      layoutDropIntent,
      layoutRootDropIntent,
      layoutDropPreviewRect,
      isMultiRowInComfortZone,
      waveformTopEdgeMs,
      restoreWaveformTopEdgeMs,
      computeGroupBadges,
      cueBlockContinuationEdges,
      // waveform-markers 的纯函数单测入口：跨行挑选与行内时间换算。
      pickMarkerRow: markerDescriptors.pickMarkerRow.value,
      markerRowTimeMs: markerDescriptors.markerRowTimeMs.value,
      // waveform-cue-quick-edit 的纯函数单测入口：气泡定位几何与
      // 折叠文本偏移到原文偏移的映射。
      cueQuickEditLayout: cueQuickEditDescriptors.cueQuickEditLayout.value,
      cueQuickEditOriginalOffset: cueQuickEditDescriptors.cueQuickEditOriginalOffset.value,
      // 字词气泡布局纯函数（不读 this）：候选全量 / 上限 / 叠行 / 优先级。
      computeWordChipLayout: prototype.computeWordChipLayout,
      // 字词条带分层判定真源（visibility 模块）：单行 × 双语组合的一致性入口。
      wordTimingFullLane,
      drawWordChips: prototype.drawWordChips,
    },
  };


}
