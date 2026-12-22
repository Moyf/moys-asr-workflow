// labels: waveform helpers with explicit dependencies.
export function createWaveformModule(dependencies) {
  'use strict';
  const { getLanguage, translateLabel = text => text, gapRemoveCore } = dependencies;


  function localizedWaveformMessage(zh, en) {
    return getLanguage() === 'en' ? en : translateLabel(zh);
  }


  const GAP_REMOVE_DISPLAY_LABELS = Object.freeze({
    zh: Object.freeze({
      audio_gate: '静音空隙（自动生成）',
      audio_gate_manual: '静音空隙（自动生成+手动调整）',
      manual: '跳过空隙（手动创建）',
      script_alignment: '台本对齐自动移除',
      script_alignment_manual: '台本对齐自动移除（手动调整）',
      ai_cleanup: 'AI 整理自动移除',
      ai_cleanup_manual: 'AI 整理自动移除（手动调整）',
      text_cut: '文字剪切',
      text_cut_manual: '文字剪切（手动调整）',
      ai_cleanup_review: 'AI 复核静音',
      ai_cleanup_review_manual: 'AI 复核静音（手动调整）',
      multi_source: '自动移除（多来源）',
      multi_source_manual: '自动移除（多来源+手动调整）',
      unknown: '空隙',
    }),
    en: Object.freeze({
      audio_gate: 'Silence gap (auto-generated)',
      audio_gate_manual: 'Silence gap (auto-generated + manually adjusted)',
      manual: 'Skip gap (manually created)',
      script_alignment: 'Script alignment auto-removal',
      script_alignment_manual: 'Script alignment auto-removal (manually adjusted)',
      ai_cleanup: 'AI cleanup auto-removal',
      ai_cleanup_manual: 'AI cleanup auto-removal (manually adjusted)',
      text_cut: 'Word cut',
      text_cut_manual: 'Word cut (manually adjusted)',
      ai_cleanup_review: 'AI review mute',
      ai_cleanup_review_manual: 'AI review mute (manually adjusted)',
      multi_source: 'Auto-removal (multiple sources)',
      multi_source_manual: 'Auto-removal (multiple sources + manually adjusted)',
      unknown: 'Gap',
    }),
  });


  function gapRemoveDisplayLabel(gap) {
    const type = gapRemoveCore?.getGapRemoveDisplayType?.(gap) || 'unknown';
    const language = getLanguage() === 'en' ? 'en' : 'zh';
    const source = GAP_REMOVE_DISPLAY_LABELS[language][type] || GAP_REMOVE_DISPLAY_LABELS[language].unknown;
    return language === 'en' ? source : translateLabel(source);
  }


  function gapOperationAllowsBoundary(mode) {
    return gapRemoveCore.gapOperationAllowsBoundary(mode);
  }


  function gapOperationAllowsMiddle(mode) {
    return gapRemoveCore.gapOperationAllowsMiddle(mode);
  }

  return Object.freeze({ gapOperationAllowsBoundary, gapOperationAllowsMiddle, gapRemoveDisplayLabel, localizedWaveformMessage });
}
