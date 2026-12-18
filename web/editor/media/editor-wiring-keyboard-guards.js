

// === 全局键盘 ===
  // 'enter' or 'ctrl-enter'



document.addEventListener('keydown', (event) => {
  const main = MaweInlineEdit.editingState;
  const extension = MaweInlineEdit.extensionEditingState;
  const state = main?.textEl === event.target ? main : extension?.textEl === event.target ? extension : null;
  if (!state || event.isComposing || event.keyCode === 229) return;
  if (MaweCueEvents.handleCueFormatShortcut(event, state.textEl)) return;
  const finishEdit = state === main ? MaweInlineEdit.finishEdit : MaweInlineEdit.finishExtensionEdit;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    finishEdit(false);
    return;
  }
  if (!['Enter', 'Backspace', 'Delete'].includes(event.key)) return;
  const edges = MaweCueEvents.cueEditCaretEdges(state.textEl);
  const direction = MaweCueEvents.cueEditMergeDirection(event, edges);
  const track = state === extension ? MaweMultiSubtitleCore.getExtensionTrack(extension.trackId) : null;
  if (direction) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) {
      const target = state === main
        ? { kind: 'main', index: main.idx }
        : { kind: 'extension', index: extension.index, track };
      MaweMergeAdjacent.mergeAdjacentSubtitle(direction, target, () => finishEdit(true));
    }
    return;
  }

  const action = MaweCueEvents.cueEditEnterAction(MaweCueEvents.getConfiguredEnterAction(event), edges);
  if (!action || action === 'newline') return;
  event.preventDefault();
  // 否则同一个 Enter 会被后注册的拆分弹窗监听器当成提交。
  event.stopImmediatePropagation();
  if (action === 'save') {
    finishEdit(true);
    return;
  }
  if (state === main) {
    MaweSplitCore.splitAtCursor();
    return;
  }
  const offset = MaweInlineEdit.caretOffsetInText(state.textEl);
  if (!Number.isFinite(offset) || !track?.segments?.[extension.index]) {
    MaweHint.flashHint('无法定位副字幕的文字光标', 'warning');
    return;
  }
  finishEdit(true);
  MaweSplitCore.openExtensionSplitModal(extension.index, null, track, { extensionOffset: offset });
}, true);

// Esc：非字幕文本编辑状态下清除当前字幕选择；输入框和内联编辑继续保留原生/编辑行为。
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.key !== 'Escape') return;
  if (MaweDom.timedTextEditModal.classList.contains('show')) {
    e.preventDefault();
    e.stopPropagation();
    MaweTimedTextEdit.requestCloseTimedTextEdit();
    return;
  }
  // 浮窗自己的 Esc 处理器稍后执行；不要先清空其背后的字幕选区。
  if (MaweFloatingPanel.floatingSurfaceStack.some(MaweFloatingPanel.floatingSurfaceIsOpen)) return;
  if (MaweSelection.pendingExtensionBinding) {
    e.preventDefault();
    e.stopPropagation();
    MaweSelection.cancelPendingExtensionBinding();
    return;
  }
  if (MaweInlineEdit.editingState || (MaweSelection.selectedIdxs.size === 0 && MaweSelection.selectedExtensionIdxs.size === 0)) return;
  const a = document.activeElement;
  if (a && (
    a.tagName === 'INPUT'
    || a.tagName === 'TEXTAREA'
    || a.tagName === 'SELECT'
    || a.isContentEditable
  )) return;
  if (MaweDom.textProcessModal.classList.contains('show')) return;
  if (MaweDom.stickerModal.classList.contains('show')) return;
  if (MaweDom.stickerPreviewModal.classList.contains('show')) return;
  if (MaweDom.projectMediaModal.classList.contains('show')) return;
  if (MaweDom.ctxmenu.classList.contains('show')) return;
  const waveform = MaweCoreState.waveformEditor;
  if (waveform?.hasCueDrag?.() || waveform?.markerDrag || waveform?.markerCreateDrag) {
    // 选区保持不变；交给后面的波形快捷键处理器取消字幕/标记拖动并消费 Esc。
    return;
  }
  MaweSelection.clearSelection();
  // 无浮窗时保留旧行为：同一次 Esc 清选区并由后面的处理器退出剃刀。
  if (MaweCoreState.waveformEditor?.getTool?.() === 'razor') return;
  e.preventDefault();
  e.stopPropagation();
});











function isPlaybackActive() {
  return MaweJklPlayback.jklReversePlaying || MaweMediaPlayback.isPreviewPlaying || window.MaweGapPlayback?.pendingPlayback;
}

function pausePlaybackAfterMouseClick() {
  if (!MaweSettings.EDITOR_SETTINGS.pauseOnMouseClick || !isPlaybackActive()) return;
  if (MaweMediaPlayback.isSubtitlePreviewPlaying) {
    MaweMediaPlayback.pauseSubtitlePreview();
    return;
  }
  if (MaweJklPlayback.jklReversePlaying) MaweJklPlayback.stopJklReversePlayback({ render: false });
  window.MaweGapPlayback?.cancelPendingPlayback();
  MaweCoreState.player.pause();
  MaweMediaPlayback.syncMediaControls();
}















window.MaweKeyboardGuards = window.MaweKeyboardGuards || Object.freeze({
  isPlaybackActive,
  pausePlaybackAfterMouseClick,
  scheduleAssSubtitlePreviewRefresh: (...args) => window.MaweAssPreviewRefresh.scheduleAssSubtitlePreviewRefresh(...args),
  observeAssSubtitlePreviewPlayer: (...args) => window.MaweAssPreviewRefresh.observeAssSubtitlePreviewPlayer(...args),
});
