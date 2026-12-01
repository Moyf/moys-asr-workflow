import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { getConfiguredEnterAction } from '../cues/editor-cue-events.js';
import { MaweInlineEdit } from '../cues/editor-inline-edit.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { MaweSplitCore } from '../cues/editor-split-core.js';
import { requestCloseTimedTextEdit } from '../cues/editor-timed-text-edit.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweFloatingPanel } from '../ui/editor-floating-panel.js';
import { MaweHint } from '../ui/editor-hint.js';
export function bindMaweKeyboardGuards() {


// === 全局键盘 ===
  // 'enter' or 'ctrl-enter'



document.addEventListener('keydown', (e) => {
  if (MaweShortcuts.isModalOpen()) return;
  if (e.target === MaweDom.cuePanelText) return;
  if (!MaweInlineEdit.editingState) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); MaweInlineEdit.finishEdit(false); return; }
  const action = getConfiguredEnterAction(e);
  if (!action || action === 'newline') return;
  e.preventDefault();
  // 拆分会在当前 keydown 事件内打开弹窗；阻止同一 document 上后注册的
  // 弹窗快捷键监听器继续处理这次 Enter，否则它会立刻把新弹窗再次提交。
  e.stopImmediatePropagation();
  if (action === 'split') MaweSplitCore.splitAtCursor();
  else MaweInlineEdit.finishEdit(true);
}, true);

document.addEventListener('keydown', (event) => {
  if (MaweShortcuts.isModalOpen()) return;
  if (!MaweInlineEdit.extensionEditingState) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    MaweInlineEdit.finishExtensionEdit(false);
    return;
  }
  const action = getConfiguredEnterAction(event);
  if (!action || action === 'newline') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (action === 'save') {
    MaweInlineEdit.finishExtensionEdit(true);
    return;
  }
  const state = MaweInlineEdit.extensionEditingState;
  const offset = MaweInlineEdit.caretOffsetInText(state.textEl);
  const track = MaweMultiSubtitleCore.getExtensionTrack(state.trackId);
  if (!Number.isFinite(offset) || !track?.segments?.[state.index]) {
    MaweHint.flashHint('无法定位副字幕的文字光标', 'warning');
    return;
  }
  MaweInlineEdit.finishExtensionEdit(true);
  MaweSplitCore.openExtensionSplitModal(state.index, null, track, { extensionOffset: offset });
}, true);

// Esc：非字幕文本编辑状态下清除当前字幕选择；输入框和内联编辑继续保留原生/编辑行为。
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.key !== 'Escape' || MaweShortcuts.isNativeDialogOpen()) return;
  if (MaweDom.timedTextEditModal.classList.contains('show')) {
    e.preventDefault();
    e.stopPropagation();
    requestCloseTimedTextEdit();
    return;
  }
  if (MaweShortcuts.isModalOpen()) return;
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
}
