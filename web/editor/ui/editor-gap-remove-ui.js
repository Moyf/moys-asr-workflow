import { writeEditorPreference } from '../boot/editor-preferences.js';
import { MawePreviewAudio } from '../media/editor-preview-audio.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { AsrGapRemoveCore } from '../../shared/gap-remove-core.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweStickerPicker } from '../cues/editor-sticker-picker.js';
import { MaweAudioProcessing } from '../media/editor-audio-processing.js';
import { MawePlaybackLoop } from '../media/editor-playback-loop.js';
import { MaweGapPlayback } from '../media/editor-gap-playback.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweCuePanelState } from '../state/editor-cue-panel-state.js';
import { MaweHistory } from '../state/editor-history.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweDom } from './editor-dom.js';
import { MaweFloatingPanel } from './editor-floating-panel.js';
import { MaweGapRemoveData } from './editor-gap-remove-data.js';
import { initEditorTextCut } from './editor-text-cut-ui.js';
import { MaweHint } from './editor-hint.js';
import { refreshAiCleanupReviewMuteButtons } from '../markers/editor-markers-panel.js';
export let MaweGapRemoveUi;
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
// 空隙移除 UI：列表渲染、总时长统计、扫描移除与面板状态。
// 由 split-cluster codemod 自 editor.js 拆出。
export function initMaweGapRemoveUi() {
  'use strict';

  // 装配器无参调用；宿主对象固定为当前页面 window。
  // 顶层 DOM 查询/监听随函数体在装配器调用位次执行，时机不变（G07 gate）。
  const global = window;
  let refreshTextCuts = () => {};



  function setGapRemoveData(
    next,
    { dirty = true, provenance = null, manualOverrides = null, clearProvenance = false } = {},
  ) {
    const payload = next && typeof next === 'object' ? { ...next } : {};
    if (clearProvenance) {
      payload.provenance = AsrGapRemoveCore.normalizeGapRemoveProvenance(null, []);
    } else if (provenance) {
      payload.provenance = provenance;
    } else if (manualOverrides) {
      payload.provenance = AsrGapRemoveCore.appendGapRemoveManualOverrides(
        payload.provenance,
        manualOverrides,
        payload.gaps,
      );
    }
    MaweBoot.DATA.gap_remove = MaweGapRemoveData.normalizedGapRemoveData(payload);
    MaweCuePanelState.gapPreviewRange = null;
    if (dirty) MaweHistory.gapRemoveDirty = true;
    updateGapRemoveUi();
    MaweGapPlayback?.refresh();
    if (MaweCoreState.player && !MaweCoreState.player.paused) {
      void MaweAudioProcessing?.applyPreview({ gesture: true });
    }
  }



  function commitManualGapRemoveChange(state, overrides) {
    const core = AsrGapRemoveCore;
    const currentGaps = core.normalizeGapRemoveGaps(state?.gaps);
    const provenance = core.appendGapRemoveManualOverrides(
      state?.provenance,
      overrides,
      currentGaps,
    );
    const projectedGaps = core.gapRangesFromProvenance(provenance);
    state.gaps = projectedGaps;
    state.provenance = provenance;
    state.manual_corrections = true;
    setGapRemoveData(state, { provenance });
    return projectedGaps;
  }



  function toggleAiCleanupReviewMute(marker) {
    const markerId = typeof marker?.id === 'string' ? marker.id.trim() : '';
    const start = Math.max(0, Math.round(Number(marker?.start)));
    const end = Math.max(0, Math.round(Number(marker?.end)));
    if (!markerId) {
      return { changed: false, muted: false };
    }

    const core = AsrGapRemoveCore;
    const state = MaweGapRemoveData.getGapRemoveData(true);
    if (AsrEditorUtils.isAiCleanupRemovalMarker(marker)) {
      if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        return { changed: false, muted: false };
      }
      // 自动移除区段按当前实际覆盖切换；手动保留优先于所有自动来源。
      const removed = !core.getRemovedGapRanges(state?.gaps)
        .some((gap) => gap.start < end && gap.end > start);
      MaweHistory.pushGapRemoveUndo(removed ? '移除 AI 区段声音' : '恢复 AI 区段声音');
      commitManualGapRemoveChange(state, [{ start, end, removed }]);
      return { changed: true, muted: removed, automatic: true };
    }
    const provenance = core.normalizeGapRemoveProvenance(state?.provenance, state?.gaps);
    const currentRanges = provenance.sources.ai_cleanup_review;
    // 拆分区间的 id 可变化；优先按稳定的标记归属匹配，旧记录才回退到 id。
    const isMuted = currentRanges.some((range) => (
      (range.review_marker_id || range.id) === markerId
    ));
    const hasReviewState = marker.review?.status === 'pending' || marker.review?.status === 'confirmed';
    if (!isMuted && (!/^\[AI\]\s*/i.test(String(marker.note || '').trim())
        || !hasReviewState || !Number.isFinite(start) || !Number.isFinite(end) || end <= start)) {
      return { changed: false, muted: false };
    }
    const nextRanges = isMuted
      ? currentRanges.filter((range) => (
        (range.review_marker_id || range.id) !== markerId
      ))
      : [...currentRanges, {
        id: markerId,
        review_marker_id: markerId,
        start,
        end,
      }];
    const nextProvenance = core.replaceGapRemoveProvenanceSource(
      provenance,
      'ai_cleanup_review',
      nextRanges,
      state?.gaps,
    );

    MaweHistory.pushGapRemoveUndo(isMuted ? '取消 AI 复核静音' : '静音 AI 复核区段');
    state.gaps = core.gapRangesFromProvenance(nextProvenance);
    state.provenance = nextProvenance;
    setGapRemoveData(state, { provenance: nextProvenance });
    return { changed: true, muted: !isMuted };
  }



  function gapRemoveTotalMs(gaps) {
    return getRemovedGapRangesFrom(gaps).reduce((total, gap) => total + gap.end - gap.start, 0);
  }



  function gapRemoveMediaDurationMs() {
    const candidates = [
      MawePreviewAudio?.originalDurationMs || MaweCoreState.waveformEditor?.sourceDurationMs,
      MaweBoot.DATA.waveform?.duration_ms,
      Number(MaweCoreState.player?.duration) * 1000,
    ];
    const duration = candidates.find((value) => Number.isFinite(Number(value)) && Number(value) > 0);
    return duration ? Math.round(Number(duration)) : 0;
  }



  function formatGapRemoveTotal(totalMs) {
    return AsrEditorUtils.formatGapRemoveDuration(totalMs, gapRemoveMediaDurationMs());
  }



  function getRemovedGapRangesFrom(gaps) {
    return AsrEditorUtils.getRemovedGapRanges(gaps);
  }



  function getGapRemoveOperationMode() {
    return MaweGapRemoveData.getGapRemoveData(false)?.operation_mode || MaweGapRemoveData.DEFAULT_GAP_REMOVE_OPERATION_MODE;
  }



  function renderGapRemoveList() {
    if (!MaweDom.gapRemoveList) return;
    const state = MaweGapRemoveData.getGapRemoveData(false);
    const gaps = MaweGapRemoveData.getGapRemoveGaps();
    MaweDom.gapRemoveList.replaceChildren();
    if (state?.detector === 'legacy_subtitle_gap') {
      MaweDom.gapRemoveList.textContent = MAWE_I18N.t('ui.this.project.contains.older.results.detected.from.subtitle.intervals');
      return;
    }
    if (!gaps.length) {
      const message = document.createElement('div');
      message.className = 'gap-remove-total';
      message.textContent = MAWE_I18N.t('ui.no.silence.gaps.matched.the.current.thresholds.try.increasing');
      MaweDom.gapRemoveList.appendChild(message);
      return;
    }
    const removedCount = gaps.filter((gap) => gap.removed).length;
    const total = gapRemoveTotalMs(gaps);
    const summary = document.createElement('div');
    summary.className = 'gap-remove-total';
    summary.textContent = `已移除 ${removedCount}/${gaps.length} 段，共 ${formatGapRemoveTotal(total)}`;

    const key = (label) => {
      const kbd = document.createElement('kbd');
      kbd.textContent = label;
      return kbd;
    };
    const toggle = document.createElement('span');
    toggle.className = 'gap-remove-tip-gesture';
    toggle.append(key('{alt}+点击'), ' 切换状态。');
    const gestures = document.createElement('p');
    gestures.append('操作提示：波形区内 ', key('{alt}+左键拖动'), ' 增加/恢复空隙， ', toggle);
    const move = document.createElement('p');
    move.append('也可以直接拖动空隙来移动， ', key('{mod}+拖动'), ' 复制空隙。');
    const tips = document.createElement('div');
    tips.className = 'gap-remove-tips';
    tips.append(gestures, move);
    MaweDom.gapRemoveList.append(summary, tips);
  }



  function updateGapRemoveDisableHint() {
    if (!MaweDom.gapRemoveDisableHint) return;
    const matches = AsrEditorUtils.findGapRemoveDisableMatches(
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments,
      MaweGapRemoveData.getGapRemoveGaps(),
      {
        coveragePercent: MaweGapRemoveData.clampGapRemoveDisableCoverage(MaweDom.gapRemoveDisableCoverage?.value),
        remainingMs: MaweGapRemoveData.clampGapRemoveDisableRemaining(MaweDom.gapRemoveDisableRemaining?.value),
      },
    );
    const count = matches.filter(({ index }) => !AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index]?.disabled).length;
    MaweDom.gapRemoveDisableHint.textContent = `禁用位于空隙范围内的字幕（当前有 ${count} 条未禁用）`;
  }



  function updateGapRemoveUi() {
    refreshTextCuts();
    if (MaweDom.gapRemoveScanButton) MaweDom.gapRemoveScanButton.disabled = !MaweMediaPlayback.hasLoadedMedia();
    const state = MaweGapRemoveData.getGapRemoveData(false);
    const gaps = MaweGapRemoveData.getGapRemoveGaps();
    if (MaweDom.gapRemoveThreshold && state) MaweDom.gapRemoveThreshold.value = String(state.minimum_ms);
    if (MaweDom.gapRemoveVolumeThreshold && state) MaweDom.gapRemoveVolumeThreshold.value = String(state.threshold_db);
    if (MaweDom.gapRemoveHysteresis && state) MaweDom.gapRemoveHysteresis.value = String(state.hysteresis_db);
    updateGapRemoveHysteresisHint();
    if (MaweDom.gapRemoveLeadIn && state) MaweDom.gapRemoveLeadIn.value = String(state.lead_in_ms);
    if (MaweDom.gapRemoveLeadOut && state) MaweDom.gapRemoveLeadOut.value = String(state.lead_out_ms);
    if (MaweDom.gapRemoveDisableCoverage && state) {
      MaweDom.gapRemoveDisableCoverage.value = String(
        state.disable_coverage_percent ?? MaweGapRemoveData.DEFAULT_GAP_REMOVE_DISABLE_COVERAGE_PERCENT,
      );
    }
    if (MaweDom.gapRemoveDisableRemaining && state) {
      MaweDom.gapRemoveDisableRemaining.value = String(
        state.disable_remaining_ms ?? MaweGapRemoveData.DEFAULT_GAP_REMOVE_DISABLE_REMAINING_MS,
      );
    }
    if (MaweDom.gapRemoveOperationMode) {
      MaweDom.gapRemoveOperationMode.value = state?.operation_mode || MaweGapRemoveData.DEFAULT_GAP_REMOVE_OPERATION_MODE;
    }
    if (MaweDom.gapRemoveSkipPlayback) MaweDom.gapRemoveSkipPlayback.checked = state?.skip_playback !== false;
    if (MaweDom.gapRemoveClearRestoredButton) {
      MaweDom.gapRemoveClearRestoredButton.hidden = !gaps.some((gap) => gap.removed === false);
    }
    if (MaweDom.gapRemoveClearAllButton) MaweDom.gapRemoveClearAllButton.disabled = !gaps.length;
    if (MaweDom.gapRemoveDisableButton) MaweDom.gapRemoveDisableButton.disabled = !gaps.some((gap) => gap.removed);
    updateGapRemoveDisableHint();
    syncGapExportOption(gaps.some((gap) => gap.removed));
    renderGapRemoveList();
    MaweCoreState.waveformEditor?.refreshGapOverlay();
    refreshAiCleanupReviewMuteButtons();
  }



  function scanAndRemoveGaps() {
    if (!MaweMediaPlayback.hasLoadedMedia()) return;
    const minimumMs = MaweSettings.clampGapRemoveMinimum(MaweDom.gapRemoveThreshold?.value);
    const thresholdDb = MaweSettings.clampGapRemoveThreshold(MaweDom.gapRemoveVolumeThreshold?.value);
    const hysteresisDb = MaweSettings.clampGapRemoveHysteresis(MaweDom.gapRemoveHysteresis?.value);
    const leadInMs = MaweSettings.clampGapRemoveLeadMs(MaweDom.gapRemoveLeadIn?.value, MaweGapRemoveData.DEFAULT_GAP_REMOVE_LEAD_IN_MS);
    const leadOutMs = MaweSettings.clampGapRemoveLeadMs(MaweDom.gapRemoveLeadOut?.value, MaweGapRemoveData.DEFAULT_GAP_REMOVE_LEAD_OUT_MS);
    const waveform = MaweCoreState.waveformEditor?.getGapRemoveDetectionData?.(
      MawePreviewAudio?.active ? MaweBoot.DATA : null,
    );
    if (!waveform) {
      MaweHint.flashHint(MAWE_I18N.t('ui.waveform.data.is.unavailable.silence.detection.requires.audio.peaks'), 'invalid');
      return;
    }
    const previousState = MaweGapRemoveData.getGapRemoveData(false);
    const gaps = AsrEditorUtils.detectAudioGapRemoveGaps(waveform, {
      minimumMs,
      thresholdDb,
      hysteresisDb,
      leadInMs,
      leadOutMs,
    });
    const provenance = AsrGapRemoveCore.replaceGapRemoveProvenanceSource(
      previousState?.provenance,
      'audio_gate',
      gaps,
      previousState?.gaps,
    );
    MaweHistory.pushGapRemoveUndo('扫描静音空隙');
    setGapRemoveData({
      detector: 'audio_gate',
      minimum_ms: minimumMs,
      threshold_db: thresholdDb,
      hysteresis_db: hysteresisDb,
      lead_in_ms: leadInMs,
      lead_out_ms: leadOutMs,
      skip_playback: previousState?.skip_playback,
      operation_mode: previousState?.operation_mode,
      disable_coverage_percent: previousState?.disable_coverage_percent,
      disable_remaining_ms: previousState?.disable_remaining_ms,
      gaps: AsrGapRemoveCore.gapRangesFromProvenance(provenance),
    }, { provenance });
    // Even an empty rescan can replace previous gaps. Keep Undo reachable.
    MaweHint.clearMediaSuccessHint();
    MaweHint.flashHint(
      gaps.length
        ? `已移除 ${gaps.length} 段音量空隙，共 ${formatGapRemoveTotal(gapRemoveTotalMs(gaps))}`
        : '没有达到门限的音量空隙',
      gaps.length ? 'success' : 'invalid',
      { position: 'bottom-right', passive: true },
    );
  }



  function readGapRemoveLeadPadding() {
    const read = (input, fallback) => {
      const raw = input?.value;
      const numeric = typeof raw === 'string' && !raw.trim() ? NaN : Number(raw);
      return Math.min(2000, Math.max(0, Number.isFinite(numeric) ? Math.round(numeric) : fallback));
    };
    return {
      leadInMs: read(MaweDom.gapRemoveLeadIn, MaweGapRemoveData.DEFAULT_GAP_REMOVE_LEAD_IN_MS),
      leadOutMs: read(MaweDom.gapRemoveLeadOut, MaweGapRemoveData.DEFAULT_GAP_REMOVE_LEAD_OUT_MS),
    };
  }



  function shrinkExistingGaps() {
    const state = MaweGapRemoveData.getGapRemoveData(false);
    const core = AsrGapRemoveCore;
    const audioGaps = core.normalizeGapRemoveGaps(
      state?.provenance?.sources?.audio_gate,
    );
    if (!state || !audioGaps.length) {
      MaweHint.flashHint(MAWE_I18N.t('ui.there.are.no.silence.gaps.to.shrink'), 'invalid');
      return;
    }
    const { leadInMs, leadOutMs } = readGapRemoveLeadPadding();
    const nextAudioGaps = AsrEditorUtils.shrinkGapRemoveGaps(audioGaps, leadInMs, leadOutMs);
    if (JSON.stringify(nextAudioGaps) === JSON.stringify(audioGaps)) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.current.gap.cannot.be.shortened.further.with.the'), 'invalid');
      return;
    }
    MaweHistory.pushGapRemoveUndo('按预留量收缩空隙');
    // 批量收缩属于 audio_gate 的重建，不是用户逐段做出的 manual 覆盖。
    // 因此只替换静音来源，保留已有的人工恢复/移动等 overrides。
    const provenance = core.replaceGapRemoveProvenanceSource(
      state.provenance,
      'audio_gate',
      nextAudioGaps,
      state.gaps,
    );
    const nextGaps = core.gapRangesFromProvenance(provenance);
    state.lead_in_ms = leadInMs;
    state.lead_out_ms = leadOutMs;
    state.gaps = nextGaps;
    state.provenance = provenance;
    state.manual_corrections = provenance.manual_overrides.length > 0;
    setGapRemoveData(state, { provenance });
    MaweHint.flashHint(
      `已按前端 ${leadInMs}ms、后端 ${leadOutMs}ms 收缩 ${audioGaps.length} 段空隙`,
      'success',
    );
  }



  function readGapRemoveDisableSettings() {
    const coveragePercent = MaweGapRemoveData.clampGapRemoveDisableCoverage(MaweDom.gapRemoveDisableCoverage?.value);
    const remainingMs = MaweGapRemoveData.clampGapRemoveDisableRemaining(MaweDom.gapRemoveDisableRemaining?.value);
    if (MaweDom.gapRemoveDisableCoverage) MaweDom.gapRemoveDisableCoverage.value = String(coveragePercent);
    if (MaweDom.gapRemoveDisableRemaining) MaweDom.gapRemoveDisableRemaining.value = String(remainingMs);
    return { coveragePercent, remainingMs };
  }



  function commitGapRemoveDisableSettings() {
    const settings = readGapRemoveDisableSettings();
    const state = MaweGapRemoveData.getGapRemoveData(false);
    if (!state) {
      updateGapRemoveDisableHint();
      return settings;
    }
    if (state.disable_coverage_percent === settings.coveragePercent
        && state.disable_remaining_ms === settings.remainingMs) {
      updateGapRemoveDisableHint();
      return settings;
    }
    state.disable_coverage_percent = settings.coveragePercent;
    state.disable_remaining_ms = settings.remainingMs;
    setGapRemoveData(state);
    return settings;
  }



  function disableSubtitlesInRemovedGaps() {
    const settings = commitGapRemoveDisableSettings();
    const matches = AsrEditorUtils.findGapRemoveDisableMatches(
      AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments,
      MaweGapRemoveData.getGapRemoveGaps(),
      settings,
    );
    const targetIndexes = matches
      .map((match) => match.index)
      .filter((index) => !AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments[index]?.disabled);
    if (!targetIndexes.length) {
      const message = matches.length ? MAWE_I18N.t('ui.all.matching.subtitles.are.already.disabled') : MAWE_I18N.t('ui.no.subtitles.match.the.rules');
      MaweHint.flashHint(
        message,
        matches.length ? 'success' : 'invalid',
      );
      return;
    }
    MaweStickerPicker.toggleDisabled(targetIndexes, 'main', { successDetail: '静音空隙内的字幕' });
  }



  function toggleGapRemoved(index) {
    const state = MaweGapRemoveData.getGapRemoveData(false);
    const gaps = MaweGapRemoveData.getGapRemoveGaps();
    const gap = gaps[index];
    if (!gap) return;
    MaweHistory.pushGapRemoveUndo(gap.removed === false ? '再次移除静音空隙' : '恢复静音空隙');
    const removed = gap.removed === false;
    commitManualGapRemoveChange(
      state,
      [{ start: gap.start, end: gap.end, removed }],
    );
    MaweHint.flashHint(removed ? '已人工移除静音空隙' : '已人工恢复静音空隙', 'success');
  }



  function clearGap(index) {
    const gap = MaweGapRemoveData.getGapRemoveGaps()[index];
    if (gap) clearGapRanges([gap], '清理空隙区段', '已清理空隙区段', { clearMovedBase: true });
  }

  function clearRestoredGaps() {
    const restored = MaweGapRemoveData.getGapRemoveGaps().filter((gap) => gap.removed === false);
    clearGapRanges(restored, '清理恢复空隙', '已清理恢复空隙');
  }

  function clearGapRanges(gaps, undoLabel, message, { clearMovedBase = false } = {}) {
    if (!gaps.length) return;
    const state = MaweGapRemoveData.getGapRemoveData(false);
    const core = AsrGapRemoveCore;
    const provenance = core.removeGapRemoveProvenanceRanges(
      state.provenance,
      gaps,
      state.gaps,
      { segments: AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments, clearMovedBase },
    );
    const nextGaps = core.gapRangesFromProvenance(provenance);
    MaweHistory.pushGapRemoveUndo(undoLabel);
    state.gaps = nextGaps;
    state.provenance = provenance;
    state.manual_corrections = provenance.manual_overrides.length > 0;
    setGapRemoveData(state, { provenance });
    MaweHint.flashHint(message, 'success');
  }



  function applyManualGapRange(startMs, endMs, removed, { clipToRemoved = false } = {}) {
    const state = MaweGapRemoveData.getGapRemoveData(true);
    const sourceGaps = AsrGapRemoveCore.normalizeGapRemoveGaps(state.gaps);
    const start = Math.min(Number(startMs), Number(endMs));
    const end = Math.max(Number(startMs), Number(endMs));
    const overrides = clipToRemoved
      ? AsrGapRemoveCore.clipRemovedGapRanges(MaweGapRemoveData.getRemovedGapRanges(), start, end)
        .map((range) => ({ ...range, removed: false }))
      : [{ start, end, removed }];
    if (overrides.length === 0 || (!clipToRemoved && JSON.stringify(
      AsrEditorUtils.applyGapRemoveRange(sourceGaps, start, end, removed),
    ) === JSON.stringify(sourceGaps))) {
      MaweHint.flashHint(removed ? '所选范围已经处于移除状态' : '所选范围内没有已移除的静音空隙', 'invalid');
      return;
    }
    MaweHistory.pushGapRemoveUndo(removed ? '人工移除范围' : '人工恢复范围');
    state.detector = 'audio_gate';
    commitManualGapRemoveChange(state, overrides);
    MaweHint.flashHint(removed ? MAWE_I18N.t('ui.removed.audio.in.the.selected.range') : MAWE_I18N.t('ui.restored.audio.in.the.selected.range'), 'success');
  }



  function addGapAtWaveformTime(timeMs) {
    const duration = gapRemoveMediaDurationMs();
    if (!duration) {
      MaweHint.flashHint(MAWE_I18N.t('ui.media.duration.is.unavailable.import.media.before.adding.a'), 'invalid');
      return false;
    }
    const point = Number(timeMs);
    if (!Number.isFinite(point)) return false;
    const state = MaweGapRemoveData.getGapRemoveData(true);
    const sourceGaps = AsrGapRemoveCore.normalizeGapRemoveGaps(state.gaps);
    const requestedLength = MaweSettings.clampGapRemoveMinimum(state.minimum_ms);
    const length = Math.min(duration, requestedLength);
    const snappedPoint = Math.max(0, Math.min(duration, Math.round(point / 10) * 10));
    const start = Math.min(snappedPoint, Math.max(0, duration - length));
    const end = Math.min(duration, start + length);
    if (end - start < 10) {
      MaweHint.flashHint(MAWE_I18N.t('ui.the.media.is.too.short.to.add.a.gap'), 'warning');
      return false;
    }
    const nextGaps = AsrEditorUtils.applyGapRemoveRange(sourceGaps, start, end, true);
    if (JSON.stringify(nextGaps) === JSON.stringify(sourceGaps)) {
      MaweHint.flashHint(MAWE_I18N.t('ui.this.position.is.already.inside.a.removed.gap'), 'invalid');
      return false;
    }
    MaweHistory.pushGapRemoveUndo('右键添加空隙');
    state.detector = 'audio_gate';
    commitManualGapRemoveChange(
      state,
      [{ start, end, removed: true }],
    );
    MaweCoreState.waveformEditor?.revealTime(start, true);
    MaweHint.flashHint(`已添加 ${formatGapRemoveTotal(end - start)} 静音空隙`, 'success');
    return true;
  }

  function fillEntireMediaGap() {
    const duration = gapRemoveMediaDurationMs();
    if (!duration) {
      MaweHint.flashHint(MAWE_I18N.t('ui.media.duration.is.unavailable.import.media.before.filling.the.entire'), 'invalid');
      return;
    }
    applyManualGapRange(0, duration, true);
  }


  function translateManualGap(index, deltaMs, mode = 'move', linkedSnapshot = null) {
    const state = MaweGapRemoveData.getGapRemoveData(false);
    if (!state) return false;
    const core = AsrGapRemoveCore;
    const gaps = MaweGapRemoveData.getGapRemoveGaps();
    const original = gaps[index];
    if (!original) return false;
    const duration = gapRemoveMediaDurationMs();
    if (mode === 'move') {
      if (linkedSnapshot && linkedSnapshot !== gaps) return false;
      const result = linkedSnapshot
        ? core.moveLinkedRestoredGapProvenance(state.provenance, gaps, index, deltaMs, state.gaps, AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments)
        : core.moveGapRemoveProvenance(state.provenance, gaps, index, deltaMs, duration, state.gaps);
      if (!result?.changed) return false;
      MaweHistory.pushGapRemoveUndo('整体偏移空隙');
      state.gaps = result.gaps;
      state.provenance = result.provenance;
      state.manual_corrections = result.provenance.manual_overrides.length > 0;
      setGapRemoveData(state, { provenance: result.provenance });
      MaweHint.flashHint(MAWE_I18N.t('ui.all.gaps.shifted'), 'success');
      return true;
    }
    if (mode !== 'copy') return false;
    const nextGaps = mode === 'copy'
      ? AsrEditorUtils.copyGapRemoveRange(gaps, index, deltaMs, duration)
      : AsrEditorUtils.moveGapRemoveRange(gaps, index, deltaMs, duration);
    if (JSON.stringify(nextGaps) === JSON.stringify(gaps)) return false;
    const length = original.end - original.start;
    const maxStart = Number.isFinite(duration) && duration > 0
      ? Math.max(0, duration - length) : Infinity;
    const targetStart = Math.min(maxStart, Math.max(0, original.start + Math.round(Number(deltaMs) || 0)));
    const targetEnd = targetStart + length;
    MaweHistory.pushGapRemoveUndo(mode === 'copy' ? '复制并偏移空隙' : '整体偏移空隙');
    const overrides = [];
    overrides.push({ start: targetStart, end: targetEnd, removed: original.removed !== false });
    commitManualGapRemoveChange(state, overrides);
    MaweHint.flashHint(mode === 'copy' ? '已复制并偏移空隙' : '已整体偏移空隙', 'success');
    return true;
  }



  function resizeManualGapBoundary(index, edge, valueMs) {
    const state = MaweGapRemoveData.getGapRemoveData(false);
    if (!state) return;
    const core = AsrGapRemoveCore;
    const gaps = MaweGapRemoveData.getGapRemoveGaps();
    const result = core.resizeGapRemoveProvenanceBoundary(
      state.provenance,
      gaps,
      index,
      edge,
      valueMs,
      state.gaps,
    );
    if (!result?.changed) return;
    MaweHistory.pushGapRemoveUndo('人工调整空隙边界');
    state.gaps = result.gaps;
    state.provenance = result.provenance;
    state.manual_corrections = result.provenance.manual_overrides.length > 0;
    setGapRemoveData(state, { provenance: result.provenance });
    MaweHint.flashHint(MAWE_I18N.t('ui.gap.boundary.manually.adjusted'), 'success');
  }



  function clearAllGaps() {
    const state = MaweGapRemoveData.getGapRemoveData(false);
    if (!state?.gaps?.length) return;
    if (!editorDialogs.confirm(
      `确定要清理全部 ${state.gaps.length} 个空隙区段吗？\n\n这会删除当前所有已移除和已恢复的区段记录。`
    )) return;
    MaweHistory.pushGapRemoveUndo('清理全部空隙区段');
    state.gaps = [];
    setGapRemoveData(state, { clearProvenance: true });
    MaweHint.flashHint(MAWE_I18N.t('ui.all.gap.regions.cleared'), 'success');
  }



  function gapRemovePanelIsOpen() {
    return MaweDom.gapRemovePanel?.classList.contains('show') === true;
  }



  function gapRemoveAdvancedIsOpen() {
    return MaweDom.gapRemoveAdvancedBody ? !MaweDom.gapRemoveAdvancedBody.hidden : false;
  }



  function setGapRemoveAdvancedOpen(open, { persist = true } = {}) {
    if (!MaweDom.gapRemoveAdvancedBody || !MaweDom.gapRemoveAdvancedToggle) return;
    MaweDom.gapRemoveAdvancedBody.hidden = !open;
    MaweDom.gapRemoveAdvancedToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (persist) {
      try {
        writeEditorPreference(MaweGapRemoveData.GAP_REMOVE_ADVANCED_OPEN_KEY, open ? '1' : '0');
      } catch (_) {
        // file:// 隐私模式下 localStorage 可能被拒；折叠状态仅本次会话生效。
      }
    }
  }



  function restoreGapRemoveAdvancedOpen() {
    let saved = null;
    try {
      saved = localStorage.getItem(MaweGapRemoveData.GAP_REMOVE_ADVANCED_OPEN_KEY);
    } catch (_) {
      saved = null;
    }
    setGapRemoveAdvancedOpen(saved === '1', { persist: false });
  }



  function gapRemoveDisableIsOpen() {
    return MaweDom.gapRemoveDisableBody ? !MaweDom.gapRemoveDisableBody.hidden : false;
  }



  function setGapRemoveDisableOpen(open, { persist = true } = {}) {
    if (!MaweDom.gapRemoveDisableBody || !MaweDom.gapRemoveDisableToggle) return;
    MaweDom.gapRemoveDisableBody.hidden = !open;
    MaweDom.gapRemoveDisableToggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (persist) {
      try {
        writeEditorPreference(MaweGapRemoveData.GAP_REMOVE_DISABLE_OPEN_KEY, open ? '1' : '0');
      } catch (_) {
        // file:// 隐私模式下 localStorage 可能被拒；折叠状态仅本次会话生效。
      }
    }
  }



  function restoreGapRemoveDisableOpen() {
    let saved = null;
    try {
      saved = localStorage.getItem(MaweGapRemoveData.GAP_REMOVE_DISABLE_OPEN_KEY);
    } catch (_) {
      saved = null;
    }
    setGapRemoveDisableOpen(saved === '1', { persist: false });
  }



  function updateGapRemoveHysteresisHint() {
    if (!MaweDom.gapRemoveHysteresisHint || !MaweDom.gapRemoveHysteresis) return;
    const value = MaweDom.gapRemoveHysteresis.value;
    MaweDom.gapRemoveHysteresisHint.textContent = `当音频判定为有声时，需要降低到比阈值更低 ${value} dB 的时候才视作恢复静音。建议 1–3 dB，过高会延迟回到静音`;
  }



  function setGapRemovePanelPosition(left, top, { persist = false } = {}) {
    if (!MaweDom.gapRemovePanel) return;
    const rect = MaweDom.gapRemovePanel.getBoundingClientRect();
    const margin = 6;
    const maxLeft = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxTop = Math.max(margin, window.innerHeight - rect.height - margin);
    const nextLeft = Math.min(maxLeft, Math.max(margin, Math.round(left)));
    const nextTop = Math.min(maxTop, Math.max(margin, Math.round(top)));
    MaweDom.gapRemovePanel.style.left = `${nextLeft}px`;
    MaweDom.gapRemovePanel.style.top = `${nextTop}px`;
    MaweDom.gapRemovePanel.style.right = 'auto';
    if (persist) {
      try {
        writeEditorPreference(MaweDom.GAP_REMOVE_PANEL_POSITION_KEY, JSON.stringify({ left: nextLeft, top: nextTop }));
      } catch (_) {
        // file:// 隐私模式可能拒绝 localStorage；拖动本身仍保持可用。
      }
    }
  }



  function restoreGapRemovePanelPosition() {
    if (!MaweDom.gapRemovePanel) return;
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(MaweDom.GAP_REMOVE_PANEL_POSITION_KEY) || 'null');
    } catch (_) {
      saved = null;
    }
    if (Number.isFinite(saved?.left) && Number.isFinite(saved?.top)) {
      setGapRemovePanelPosition(saved.left, saved.top);
      return;
    }
    const rect = MaweDom.gapRemovePanel.getBoundingClientRect();
    setGapRemovePanelPosition(rect.left, rect.top);
  }



  function closeGapRemovePanel() {
    if (!MaweDom.gapRemovePanel) return;
    MaweDom.gapRemovePanel.classList.remove('show', 'dragging');
    MaweDom.gapRemovePanel.setAttribute('aria-hidden', 'true');
    MaweCuePanelState.gapRemovePanelDrag = null;
    MaweDom.gapRemoveManageButton?.classList.remove('active');
    MaweDom.gapRemoveManageButton?.setAttribute('aria-expanded', 'false');
    MaweFloatingPanel.syncFloatingSurfaceLayers();
  }



  function openGapRemovePanel() {
    if (!MaweDom.gapRemovePanel) return;
    const state = MaweGapRemoveData.getGapRemoveData(false);
    MaweDom.gapRemoveThreshold.value = String(state?.minimum_ms || MaweGapRemoveData.DEFAULT_GAP_REMOVE_MIN_MS);
    MaweDom.gapRemoveVolumeThreshold.value = String(state?.threshold_db ?? MaweGapRemoveData.DEFAULT_GAP_REMOVE_THRESHOLD_DB);
    MaweDom.gapRemoveHysteresis.value = String(state?.hysteresis_db ?? MaweGapRemoveData.DEFAULT_GAP_REMOVE_HYSTERESIS_DB);
    updateGapRemoveHysteresisHint();
    MaweDom.gapRemoveLeadIn.value = String(state?.lead_in_ms ?? MaweGapRemoveData.DEFAULT_GAP_REMOVE_LEAD_IN_MS);
    MaweDom.gapRemoveLeadOut.value = String(state?.lead_out_ms ?? MaweGapRemoveData.DEFAULT_GAP_REMOVE_LEAD_OUT_MS);
    MaweDom.gapRemoveDisableCoverage.value = String(
      state?.disable_coverage_percent ?? MaweGapRemoveData.DEFAULT_GAP_REMOVE_DISABLE_COVERAGE_PERCENT,
    );
    MaweDom.gapRemoveDisableRemaining.value = String(
      state?.disable_remaining_ms ?? MaweGapRemoveData.DEFAULT_GAP_REMOVE_DISABLE_REMAINING_MS,
    );
    MaweDom.gapRemoveOperationMode.value = state?.operation_mode || MaweGapRemoveData.DEFAULT_GAP_REMOVE_OPERATION_MODE;
    restoreGapRemoveAdvancedOpen();
    restoreGapRemoveDisableOpen();
    updateGapRemoveDisableHint();
    renderGapRemoveList();
    MaweDom.gapRemovePanel.classList.add('show');
    MaweDom.gapRemovePanel.setAttribute('aria-hidden', 'false');
    MaweFloatingPanel.bringFloatingSurfaceToFront(MaweDom.gapRemovePanel);
    MaweDom.gapRemoveManageButton?.classList.add('active');
    MaweDom.gapRemoveManageButton?.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(restoreGapRemovePanelPosition);
  }



  function toggleGapRemovePanel() {
    if (gapRemovePanelIsOpen()) closeGapRemovePanel();
    else openGapRemovePanel();
  }



  function finishGapRemovePanelDrag(event) {
    if (!MaweCuePanelState.gapRemovePanelDrag || event.pointerId !== MaweCuePanelState.gapRemovePanelDrag.pointerId) return;
    try {
      MaweDom.gapRemoveDragHandle?.releasePointerCapture?.(event.pointerId);
    } catch (_) {
      // 指针在浏览器窗口外释放时，capture 可能已由浏览器自动清理。
    }
    MaweCuePanelState.gapRemovePanelDrag = null;
    MaweDom.gapRemovePanel?.classList.remove('dragging');
    const rect = MaweDom.gapRemovePanel?.getBoundingClientRect();
    if (rect) setGapRemovePanelPosition(rect.left, rect.top, { persist: true });
  }



  function usesGapExport() {
    const checkbox = /** @type {HTMLInputElement|null} */ (document.getElementById('gap-export-checkbox'));
    return checkbox?.checked === true && !checkbox.disabled;
  }

  function updateGapExportTooltip() {
    const checkbox = document.getElementById('gap-export-checkbox');
    const label = checkbox?.closest('label');
    if (!checkbox || !label || label.hidden) return;
    const gaps = MaweGapRemoveData.getGapRemoveGaps();
    const removed = gaps.filter((gap) => gap.removed);
    const total = gapRemoveTotalMs(removed);
    const duration = gapRemoveMediaDurationMs();
    // formatGapRemoveTotal 已会附带媒体占比；此处单独提供导出提示的占比，避免重复。
    const restored = gaps.length - removed.length;
    const seconds = Math.floor(total / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    const totalText = [
      hours ? MAWE_I18N.t('editor.duration.hour', hours) : '',
      minutes ? MAWE_I18N.t('editor.duration.minute', minutes) : '',
      seconds % 60 || !seconds ? MAWE_I18N.t('editor.duration.second', seconds % 60) : '',
    ].join('');
    const percent = duration > 0 ? MAWE_I18N.t('feedback.about.0.of.media', (total / duration * 100).toFixed(1) + '%') : '';
    const suffix = restored ? MAWE_I18N.t('feedback.0.restored.gap.1.will.be.kept', restored, MAWE_I18N.pluralSuffix(restored)) : '';
    label.title = MAWE_I18N.t('feedback.exporting.removes.0.gap.1.totaling.2', removed.length, MAWE_I18N.pluralSuffix(removed.length), totalText)
      + percent + MAWE_I18N.t('feedback.0.this.changes.only.the.export.timeline.never.the', suffix);
    checkbox.setAttribute('aria-description', label.title);
  }

  function syncGapExportOption(available) {
    const checkbox = /** @type {HTMLInputElement|null} */ (document.getElementById('gap-export-checkbox'));
    const label = checkbox?.closest('label');
    if (!checkbox || !label) return;
    if (available !== undefined) {
      checkbox.disabled = !available;
      label.hidden = !available;
      if (!available) checkbox.checked = false;
    }
    const enabled = usesGapExport();
    // 统一开关已覆盖字幕、时间线、贴图和烧录；仅保留没有普通等价入口的媒体
    // 重组、FFconcat 与保留区域数据，并且只在开关开启时显示。
    if (MaweDom.gapRemovedExportDropdown) {
      const specialIds = [
        'download-gap-removed-srt', 'download-gap-removed-color-srt',
        'gap-removed-subtitle-export-separator', 'download-gap-removed-ass',
        'download-gap-removed-burn-video', 'gap-removed-otio-menu',
        'download-gap-removed-sticker-otio', 'download-gap-removed-sticker-otioz',
      ];
      for (const id of specialIds) document.getElementById(id)?.setAttribute('hidden', '');
      document.getElementById('gap-removed-otio-menu')?.closest('.dropdown-submenu')?.setAttribute('hidden', '');
      MaweDom.gapRemovedExportDropdown.hidden = !enabled;
      MaweDom.gapRemovedExportDropdown.classList.remove('open');
      const button = document.getElementById('gap-removed-export-btn');
      if (button) {
        button.textContent = MAWE_I18N.t('ui.gap.removed.media.data');
        button.title = MAWE_I18N.t('ui.export.reconstructed.media.and.kept.region.data.specific.to');
      }
    }
    updateGapExportTooltip();
    const resolve = document.getElementById('download-resolve-json');
    resolve?.classList.toggle('disabled', enabled);
    resolve?.setAttribute('aria-disabled', String(enabled));
    if (resolve) {
      resolve.textContent = enabled ? MAWE_I18N.t('ui.resolve.json.original.timeline.only') : 'Resolve JSON';
      resolve.title = (enabled ? MAWE_I18N.t('ui.resolve.json.supports.only.the.original.timeline') : MAWE_I18N.t('ui.export.color.and.sticker.resolve.json.for.compatible.import'))
        || (enabled ? 'Resolve JSON 仅支持原始时间线' : '导出颜色与表情包的 Resolve JSON，供兼容执行脚本批量导入');
    }
    // 常规 OTIO / OTIOZ 由同一个工具栏开关选择完整或压缩时间线，不能在压缩时仍提示“完整”。
    for (const id of ['download-otio', 'download-otioz']) {
      const item = document.getElementById(id);
      if (!item) continue;
      item.title = id === 'download-otioz'
        ? MAWE_I18N.t('ui.export.follows.the.toolbar.export.gap.removed.version.switch.2')
        : MAWE_I18N.t('ui.export.follows.the.toolbar.export.gap.removed.version.switch');
    }
  }

  document.getElementById('gap-export-checkbox')?.addEventListener('change', () => syncGapExportOption());
  document.addEventListener('mawe:languagechange', () => syncGapExportOption());
  document.addEventListener('durationchange', (event) => {
    if (event.target === MaweCoreState.player) updateGapExportTooltip();
  }, true);

  function fillGapRangeAtWaveformTime(timeMs) {
    const gaps = MaweGapRemoveData.getGapRemoveGaps();
    if (!gaps.some((gap) => gap.removed !== false)) {
      MaweHint.flashHint(MAWE_I18N.t('ui.no.active.gaps.available.nothing.to.fill'), 'invalid');
      return false;
    }
    const range = AsrEditorUtils.resolveGapFillRange(gaps, timeMs, MaweGapRemoveUi.gapRemoveMediaDurationMs());
    if (!range) {
      MaweHint.flashHint(MAWE_I18N.t('ui.media.duration.is.unavailable.import.media.before.filling.the'), 'invalid');
      return false;
    }
    const state = MaweGapRemoveData.getGapRemoveData(true);
    const sourceGaps = AsrGapRemoveCore.normalizeGapRemoveGaps(state.gaps);
    const nextGaps = AsrEditorUtils.applyGapRemoveRange(sourceGaps, range.start, range.end, true);
    if (JSON.stringify(nextGaps) === JSON.stringify(sourceGaps)) {
      MaweHint.flashHint(MAWE_I18N.t('ui.this.position.is.already.inside.a.removed.gap'), 'invalid');
      return false;
    }
    MaweHistory.pushGapRemoveUndo('填充区间空隙');
    state.detector = 'audio_gate';
    MaweGapRemoveUi.commitManualGapRemoveChange(
      state,
      [{ start: range.start, end: range.end, removed: true }],
    );
    MaweHint.flashHint(`已填充并合并为 ${MaweGapRemoveUi.formatGapRemoveTotal(range.end - range.start)} 静音空隙`, 'success');
    return true;
  }

  refreshTextCuts = initEditorTextCut({
    getState: () => MaweGapRemoveData.getGapRemoveData(true),
    commit(provenance, label) {
      const state = MaweGapRemoveData.getGapRemoveData(true);
      MaweHistory.pushGapRemoveUndo(label);
      setGapRemoveData({ ...state, gaps: AsrGapRemoveCore.gapRangesFromProvenance(provenance) }, { provenance });
      MawePlaybackLoop.update();
    },
  });

  MaweGapRemoveUi = Object.freeze({
    usesGapExport,
    resetGapExport() {
      const checkbox = /** @type {HTMLInputElement|null} */ (document.getElementById('gap-export-checkbox'));
      if (checkbox) checkbox.checked = false;
      syncGapExportOption();
    },
    fillGapRangeAtWaveformTime,
    setGapRemoveData,
    commitManualGapRemoveChange,
    toggleAiCleanupReviewMute,
    gapRemoveTotalMs,
    gapRemoveMediaDurationMs,
    formatGapRemoveTotal,
    getRemovedGapRangesFrom,
    getGapRemoveOperationMode,
    renderGapRemoveList,
    updateGapRemoveDisableHint,
    updateGapRemoveUi,
    scanAndRemoveGaps,
    readGapRemoveLeadPadding,
    shrinkExistingGaps,
    readGapRemoveDisableSettings,
    commitGapRemoveDisableSettings,
    disableSubtitlesInRemovedGaps,
    toggleGapRemoved,
    clearGap,
    clearRestoredGaps,
    applyManualGapRange,
    fillEntireMediaGap,
    addGapAtWaveformTime,
    translateManualGap,
    resizeManualGapBoundary,
    clearAllGaps,
    gapRemovePanelIsOpen,
    gapRemoveAdvancedIsOpen,
    setGapRemoveAdvancedOpen,
    restoreGapRemoveAdvancedOpen,
    gapRemoveDisableIsOpen,
    setGapRemoveDisableOpen,
    restoreGapRemoveDisableOpen,
    updateGapRemoveHysteresisHint,
    setGapRemovePanelPosition,
    restoreGapRemovePanelPosition,
    closeGapRemovePanel,
    openGapRemovePanel,
    toggleGapRemovePanel,
    finishGapRemovePanelDrag
  });

}
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
