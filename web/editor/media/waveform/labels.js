// labels: waveform helpers with explicit dependencies.
export function createWaveformModule(dependencies) {
  'use strict';
  const { localizedWaveformMessage, gapRemoveCore } = dependencies;

  const GAP_REMOVE_DISPLAY_LABELS = Object.freeze({
    audio_gate: 'ui.silence.gap.auto.generated',
    audio_gate_manual: 'ui.silence.gap.auto.generated.manually.adjusted',
    manual: 'ui.skip.gap.manually.created',
    script_alignment: 'ui.script.alignment.auto.removal',
    script_alignment_manual: 'ui.script.alignment.auto.removal.manually.adjusted',
    ai_cleanup: 'ui.ai.cleanup.auto.removal',
    ai_cleanup_manual: 'ui.ai.cleanup.auto.removal.manually.adjusted',
    text_cut: 'editor.wave.cut',
    text_cut_manual: 'editor.wave.cutManual',
    ai_cleanup_review: 'ui.ai.review.mute',
    ai_cleanup_review_manual: 'ui.ai.review.mute.manually.adjusted',
    multi_source: 'ui.auto.removal.multiple.sources',
    multi_source_manual: 'ui.auto.removal.multiple.sources.manually.adjusted',
    unknown: 'ui.gap',
  });

  function gapRemoveDisplayLabel(gap) {
    const type = gapRemoveCore?.getGapRemoveDisplayType?.(gap);
    return localizedWaveformMessage(GAP_REMOVE_DISPLAY_LABELS[type] || GAP_REMOVE_DISPLAY_LABELS.unknown);
  }

  function gapOperationAllowsBoundary(mode) {
    return gapRemoveCore.gapOperationAllowsBoundary(mode);
  }


  function gapOperationAllowsMiddle(mode) {
    return gapRemoveCore.gapOperationAllowsMiddle(mode);
  }

  return Object.freeze({ gapOperationAllowsBoundary, gapOperationAllowsMiddle, gapRemoveDisplayLabel });
}
