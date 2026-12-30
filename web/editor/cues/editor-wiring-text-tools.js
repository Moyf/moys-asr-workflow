import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweMultiSubtitleCore } from '../state/editor-multi-subtitle-core.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweViewUpdates } from '../state/editor-view-updates.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweTextProcess } from './editor-text-process.js';
import { MaweShortcuts } from './editor-shortcuts.js';
import { openTimedTextEdit, normalizeTimedTextEditDraftLines, renderTimedTextEditView, scheduleTimedTextEditReport, refreshTimedTextEditSearch, syncTimedTextEditDraftFromDom, timedTextEditCanUseSingleView, renderTimedTextEditRows, flushTimedTextEditReport, timedTextEditHasUnappliedChanges, loadTimedTextEditTrack, requestCloseTimedTextEdit, applyTimedTextEdit } from './editor-timed-text-edit.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
export function initMaweTextToolsWiring() {
// 「左右添加字符」自定义弹窗：左右两个输入框原样插入到选中字幕两端。
document.getElementById('wrap-chars-cancel')?.addEventListener('click', MaweTextProcess.closeWrapCharsModal);
MaweTextProcess.wrapCharsModal?.addEventListener('click', (event) => {
  if (event.target === MaweTextProcess.wrapCharsModal) MaweTextProcess.closeWrapCharsModal();
});
document.getElementById('wrap-chars-confirm')?.addEventListener('click', () => {
  const scope = MaweTextProcess.wrapCharsScope;
  if (!scope || !MaweTextProcess.wrapCharsModal?.classList.contains('show')) return;
  const left = MaweTextProcess.wrapCharsLeftInput?.value || '';
  const right = MaweTextProcess.wrapCharsRightInput?.value || '';
  if (!left && !right) {
    MaweHint.flashHint(MAWE_I18N.t('ui.enter.characters.for.at.least.one.side'), 'invalid');
    return;
  }
  MaweTextProcess.applyWrapChars(scope, left, right, '左右添加字符');
  MaweTextProcess.closeWrapCharsModal();
});
// 输入框回车插入，输入法确认时不提交；Esc 关闭且不清空字幕选择。
document.addEventListener('keydown', (event) => {
  if (MaweShortcuts.isNativeDialogOpen()) return;
  if (!MaweTextProcess.wrapCharsModal?.classList.contains('show')) return;
  if (event.isComposing || event.keyCode === 229) return;
  const input = event.target === MaweTextProcess.wrapCharsLeftInput || event.target === MaweTextProcess.wrapCharsRightInput;
  if (event.key !== 'Escape' && !(event.key === 'Enter' && input)) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.key === 'Escape') MaweTextProcess.closeWrapCharsModal();
  else if (!event.repeat) document.getElementById('wrap-chars-confirm')?.click();
}, true);

// === 纯文本编辑（支持调整字幕行结构的 MVP） ===
































































MaweDom.timedTextEditButton?.addEventListener('click', openTimedTextEdit);
MaweDom.timedTextEditRows?.addEventListener('input', (event) => {
  const textarea = event.target.closest?.('textarea[data-index]');
  if (!textarea || !MaweDom.timedTextEditDraft) return;
  const index = Number(textarea.dataset.index);
  if (!Number.isInteger(index) || index < 0 || index >= MaweDom.timedTextEditDraft.texts.length) return;
  const replacementLines = textarea.value.replace(/\r\n?/g, '\n').split('\n');
  MaweDom.timedTextEditDraft.texts.splice(index, 1, ...replacementLines);
  MaweDom.timedTextEditDraft.texts = normalizeTimedTextEditDraftLines(MaweDom.timedTextEditDraft.texts);
  MaweDom.timedTextEditDraft.singleText = MaweDom.timedTextEditDraft.texts.join('\n');
  MaweDom.timedTextEditDraft.singleLineError = '';
  renderTimedTextEditView();
  const texts = MaweDom.timedTextEditDraft.texts;
  if (replacementLines.length > 1 && index + 1 < texts.length) {
    // Rebuild before the next input can insert the same suffix again. A cleared
    // trailing row can make the old and new row counts equal after a split.
    const focused = document.activeElement === textarea;
    const caret = textarea.value.slice(0, textarea.selectionStart).split('\n');
    const target = index + caret.length - 1;
    const row = Math.min(target, texts.length - 1);
    const offset = row === target ? caret[caret.length - 1].length : texts[row].length;
    flushTimedTextEditReport({ splitRow: row });
    const next = MaweDom.timedTextEditRows.children[row]?.querySelector('textarea');
    if (focused && next) {
      next.setSelectionRange(offset, offset);
      next.focus();
    }
    return;
  }
  scheduleTimedTextEditReport();
});
MaweDom.timedTextEditSingleTextarea?.addEventListener('input', () => {
  if (!MaweDom.timedTextEditDraft) return;
  MaweDom.timedTextEditDraft.singleText = MaweDom.timedTextEditSingleTextarea.value.replace(/\r\n?/g, '\n');
  MaweDom.timedTextEditDraft.texts = normalizeTimedTextEditDraftLines(
    MaweDom.timedTextEditDraft.singleText.split('\n'),
  );
  MaweDom.timedTextEditDraft.singleText = MaweDom.timedTextEditDraft.texts.join('\n');
  MaweDom.timedTextEditDraft.singleLineError = '';
  refreshTimedTextEditSearch({ preserveIndex: true });
  scheduleTimedTextEditReport();
});
let timedTextEditViewFocusSequence = 0;
MaweDom.timedTextEditView?.addEventListener('click', (event) => {
  const button = event.target.closest?.('button[data-view]');
  if (!button || button.disabled || !MaweDom.timedTextEditDraft) return;
  // 视图切换可能紧跟在浏览器原生输入事件之前；以 textarea 当前值为准，
  // 避免“整体编辑”切到“逐行编辑”时回填旧草稿，导致修改前/修改后相同。
  syncTimedTextEditDraftFromDom();
  const nextView = button.dataset.view === 'single' ? 'single' : 'rows';
  if (nextView === 'single' && !timedTextEditCanUseSingleView()) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.current.subtitles.contain.line.breaks.so.the.whole'), 'invalid');
    return;
  }
  MaweDom.timedTextEditDraft.view = nextView;
  if ((MaweBoot.DATA.timed_text_edit_view === 'single' ? 'single' : 'rows') !== nextView) {
    MaweBoot.DATA.timed_text_edit_view = nextView;
    MaweViewUpdates.invalidate({ save: true });
  }
  if (nextView === 'single') MaweDom.timedTextEditDraft.singleText = MaweDom.timedTextEditDraft.texts.join('\n');
  else renderTimedTextEditRows();
  renderTimedTextEditView();
  flushTimedTextEditReport();
  const draft = MaweDom.timedTextEditDraft;
  const focusSequence = ++timedTextEditViewFocusSequence;
  const pointerActivation = event.detail > 0;
  setTimeout(() => {
    if (!MaweDom.timedTextEditModal.classList.contains('show')
      || MaweDom.timedTextEditDraft !== draft || draft.view !== nextView
      || focusSequence !== timedTextEditViewFocusSequence) return;
    const active = document.activeElement;
    if (MaweDom.timedTextEditModal.contains(active)
      && (active !== button || !pointerActivation)) return;
    (nextView === 'single'
      ? MaweDom.timedTextEditSingleTextarea : MaweDom.timedTextEditRows.querySelector('textarea'))?.focus();
  }, 0);
});
MaweDom.timedTextEditShowAll?.addEventListener('click', () => {
  if (!MaweDom.timedTextEditDraft) return;
  MaweDom.timedTextEditDraft.filter = null;
  flushTimedTextEditReport();
});
MaweDom.timedTextEditShowDisabledToggle?.addEventListener('change', () => {
  if (!MaweDom.timedTextEditDraft) return;
  const nextShowDisabled = MaweDom.timedTextEditShowDisabledToggle.checked;
  if (nextShowDisabled === MaweDom.timedTextEditDraft.showDisabled) return;
  if (timedTextEditHasUnappliedChanges()
      && !editorDialogs.confirm(MAWE_I18N.t('ui.changing.the.visible.range.will.discard.unapplied.text.edits'))) {
    MaweDom.timedTextEditShowDisabledToggle.checked = MaweDom.timedTextEditDraft.showDisabled;
    return;
  }
  loadTimedTextEditTrack(MaweDom.timedTextEditDraft.kind, { showDisabled: nextShowDisabled });
});
MaweDom.timedTextEditTrack?.addEventListener('change', () => {
  if (!MaweDom.timedTextEditDraft) return;
  if (timedTextEditHasUnappliedChanges()) {
    const confirmed = editorDialogs.confirm(MAWE_I18N.t('ui.switching.tracks.will.discard.unapplied.text.changes.continue'));
    if (!confirmed) {
      MaweDom.timedTextEditTrack.value = MaweDom.timedTextEditDraft.kind;
      return;
    }
  }
  loadTimedTextEditTrack(MaweDom.timedTextEditTrack.value, {
    showDisabled: MaweDom.timedTextEditDraft.showDisabled === true,
  });
});
MaweDom.timedTextEditClose?.addEventListener('click', requestCloseTimedTextEdit);
MaweDom.timedTextEditTrimToggle?.addEventListener('change', () => {
  const draft = MaweDom.timedTextEditDraft;
  if (!draft) {
    MaweDom.timedTextEditTrimToggle.checked = false;
    return;
  }
  draft.trimWhitespace = MaweDom.timedTextEditTrimToggle.checked;
  flushTimedTextEditReport();
});
MaweDom.timedTextEditCancel?.addEventListener('click', requestCloseTimedTextEdit);
MaweDom.timedTextEditModal?.addEventListener('click', (event) => {
  if (event.target === MaweDom.timedTextEditModal) requestCloseTimedTextEdit();
});
MaweDom.timedTextEditApply?.addEventListener('click', () => applyTimedTextEdit());
}
