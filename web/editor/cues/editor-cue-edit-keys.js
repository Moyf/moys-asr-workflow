import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweShortcuts } from './editor-shortcuts.js';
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

const cueFormatMarkers = new Map([['format-emphasis', '**'], ['format-italic', '//'], ['format-muted', '%%']]);

function cueFormatPreservesContent(text, next) {
  const { srtSentenceText, parseSentenceFadeMarkers, parseSentencePopMarkers, parseSentenceShakeMarkers }
    = AsrEditorUtils;
  const sentenceEffects = (value, rule) => {
    const fade = parseSentenceFadeMarkers(value, rule);
    const pop = parseSentencePopMarkers(fade.text, rule);
    const { shake } = parseSentenceShakeMarkers(pop.text);
    return [fade.fadeIn, fade.fadeOut, pop.pop, shake].join(',');
  };
  // A shortcut only edits inline formatting. Preserve visible SRT text and
  // ASS sentence effects in both enabled symbol modes. A marker such as !!
  // can still be stripped from SRT even after it stops being a sentence effect.
  return ['both', 'double'].every(rule => srtSentenceText(text, rule) === srtSentenceText(next, rule)
    && sentenceEffects(text, rule) === sentenceEffects(next, rule));
}

function rejectCueFormatEdit() {
  MaweHint?.flashHint(MAWE_I18N.t('ui.changing.formatting.here.would.alter.the.subtitle.text.or.effects'), 'invalid');
  return null;
}

function cueFormatEdit(text, start, end, marker) {
  const matchingPairs = value => AsrEditorUtils.massMarkedRanges(value, 'double')
    .filter(range => range.marker === marker);
  const ranges = matchingPairs(text);
  const selected = ranges.find(range => (
    (start === range.start || start === range.start + range.width)
    && (end === range.end || end === range.end + range.width)
  ));
  const range = selected ?? ranges.find(pair => pair.start + pair.width <= start && end <= pair.end);
  if (range) {
    const bodyStart = range.start + range.width;
    if (selected) {
      // A full-span selection may include either of its delimiters.
      start = bodyStart;
      end = range.end;
    }
    const raw = text.slice(start, end);
    // Only unformat the selected portion, keeping the rest of the span styled.
    const left = start === bodyStart ? '' : marker + text.slice(bodyStart, start) + marker;
    const right = end === range.end ? '' : marker + text.slice(end, range.end) + marker;
    const insert = left + raw + right;
    const next = text.slice(0, range.start) + insert + text.slice(range.end + range.width);
    // Removing a delimiter can expose another marker, even when no part of
    // this span stays styled. Check retained spans and exported content.
    const pairs = left || right ? matchingPairs(next) : [];
    const retained = (at, span) => !span || pairs.some(pair =>
      pair.start === at && pair.end === at + span.length - range.width);
    if (!retained(range.start, left) || !retained(range.start + left.length + raw.length, right)
      || !cueFormatPreservesContent(text, next)) return rejectCueFormatEdit();
    return {
      from: range.start, to: range.end + range.width, insert,
      start: range.start + left.length, end: range.start + left.length + raw.length,
    };
  }
  if (!text.slice(start, end).trim()) return null;
  // Add across mixed formatting without nesting the same delimiter. Preserve
  // any already-styled text on either side of the selection.
  const overlaps = ranges.filter(range => range.start < end && range.end + range.width > start);
  const first = overlaps[0];
  const last = overlaps.at(-1);
  const from = first ? Math.min(start, first.start) : start;
  const to = last ? Math.max(end, last.end + last.width) : end;
  const markers = overlaps.flatMap(({ start, end, width }) => [[start, width], [end, width]]);
  let body = '', cursor = from;
  for (const [offset, width] of markers) {
    body += text.slice(cursor, offset);
    cursor = offset + width;
  }
  body += text.slice(cursor, to);
  const visibleOffset = offset => offset + marker.length - markers.reduce(
    (removed, [at, width]) => removed + Math.min(width, Math.max(0, offset - at)), 0,
  );
  const insert = marker + body + marker;
  // Avoid producing invalid pairs when a selection touches a literal marker run.
  const next = text.slice(0, from) + insert + text.slice(to);
  if (!matchingPairs(next).some(
    range => range.start === from && range.end === from + insert.length - marker.length,
  )) return null;
  if (!cueFormatPreservesContent(text, next)) return rejectCueFormatEdit();
  return { from, to, insert, start: visibleOffset(start), end: visibleOffset(end) };
}

// contenteditable renders Enter as DOM line breaks; Range.toString() drops
// those breaks. Measure with Selection.toString(), like the browser's copy path.
function editablePrefixLength(editor, selection, node, offset) {
  selection.setBaseAndExtent(editor, 0, node, offset);
  return selection.toString().length;
}

function selectEditableText(editor, selection, start, end, backward) {
  const textNodes = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const map = [];
  for (let node = textNodes.nextNode(); node; node = textNodes.nextNode()) {
    const length = node.textContent.length;
    if (!length) continue;
    const nodeEnd = editablePrefixLength(editor, selection, node, length);
    map.push({ node, start: nodeEnd - length, end: nodeEnd });
  }
  const first = map.find(node => node.start <= start && start < node.end);
  const last = map.find(node => node.start < end && end <= node.end);
  const a = first ? [first.node, start - first.start] : [editor, 0];
  const b = last ? [last.node, end - last.start] : [editor, editor.childNodes.length];
  selection.setBaseAndExtent(...(backward ? [...b, ...a] : [...a, ...b]));
}

export function handleCueFormatShortcut(event, editor) {
  if (event.defaultPrevented || event.ctrlKey === event.metaKey
    || event.isComposing || event.keyCode === 229) return false;
  const chord = MaweShortcuts.chord(event);
  const command = MaweShortcuts.commands.find(entry => cueFormatMarkers.has(entry.id)
    && MaweShortcuts.bindings(entry).includes(chord));
  const marker = cueFormatMarkers.get(command?.id);
  if (!marker) return false;

  let text, start, end, setSelection;
  if (editor instanceof HTMLTextAreaElement) {
    if (editor.selectionStart === editor.selectionEnd) return false;
    text = editor.value;
    start = editor.selectionStart;
    end = editor.selectionEnd;
    const direction = editor.selectionDirection;
    setSelection = (from, to) => editor.setSelectionRange(from, to, direction);
  } else {
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed
      || !editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) return false;
    const range = selection.getRangeAt(0).cloneRange();
    const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
    const length = selection.toString().length;
    start = editablePrefixLength(editor, selection, range.startContainer, range.startOffset);
    end = start + length;
    selection.selectAllChildren(editor);
    text = selection.toString();
    if (backward) selection.setBaseAndExtent(range.endContainer, range.endOffset, range.startContainer, range.startOffset);
    else selection.setBaseAndExtent(range.startContainer, range.startOffset, range.endContainer, range.endOffset);
    setSelection = (from, to) => selectEditableText(editor, selection, from, to, backward);
  }
  event.preventDefault();
  event.stopImmediatePropagation();
  if (event.repeat) return true;
  const edit = cueFormatEdit(text, start, end, marker);
  if (!edit) return true;
  setSelection(edit.from, edit.to);
  // Chromium's native edit keeps the draft's undo history and emits the same
  // input event as typing (including the current-cue panel's live updates).
  if (document.execCommand('insertText', false, edit.insert)) setSelection(edit.start, edit.end);
  else setSelection(start, end);
  return true;
}
