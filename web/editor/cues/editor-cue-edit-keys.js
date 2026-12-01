// A selection is still a text editing operation, even when it touches an edge.
export function cueEditCaretEdges(editor) {
  if (editor instanceof HTMLTextAreaElement) {
    if (editor.selectionStart !== editor.selectionEnd) return null;
    return { start: editor.selectionStart === 0, end: editor.selectionEnd === editor.value.length };
  }

  const selection = window.getSelection();
  if (!selection?.rangeCount || !selection.isCollapsed || !editor.contains(selection.anchorNode)) return null;
  const caret = selection.getRangeAt(0);
  const before = caret.cloneRange();
  before.selectNodeContents(editor);
  before.setEnd(caret.startContainer, caret.startOffset);
  const after = caret.cloneRange();
  after.selectNodeContents(editor);
  after.setStart(caret.startContainer, caret.startOffset);
  const prefix = before.cloneContents();
  const suffix = after.cloneContents();

  // Preserve real line breaks in plaintext-only editors. Browsers may add a
  // final break as a separate node to keep the last caret position reachable.
  const last = editor.lastChild;
  const trailingBreak = last?.nodeName === 'BR' || last?.nodeValue === '\n';
  const breaksAfter = suffix.querySelectorAll('br').length;
  return {
    start: !prefix.textContent && !prefix.querySelector('br'),
    end: (!suffix.textContent && !breaksAfter)
      || (trailingBreak && (suffix.textContent === '\n' && !breaksAfter
        || !suffix.textContent && breaksAfter === 1)),
  };
}

export function cueEditEnterAction(action, edges) {
  return action === 'split' && (edges?.start || edges?.end) ? 'save' : action;
}

export function cueEditMergeDirection(event, edges) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return 0;
  if (event.key === 'Backspace' && edges?.start) return -1;
  if (event.key === 'Delete' && edges?.end) return 1;
  return 0;
}
