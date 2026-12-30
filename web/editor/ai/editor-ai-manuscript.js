// A view over the review owner's filtered drafts. Never look up other cues here.
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';


function part(tag, cls, value = '') {
  const element = document.createElement(tag);
  element.className = cls;
  element.textContent = value;
  return element;
}

function control(cls, label, click) {
  const button = part('button', cls, label);
  button.type = 'button';
  button.addEventListener('click', click);
  return button;
}

function listen(row, view) {
  if (!row || !Number.isFinite(row.start) || !Number.isFinite(row.end) || row.end <= row.start) return;
  view.audioRow = row.id;
  if (view.listening === row.id && MaweMediaPlayback.isAuditioning) {
    stopReviewAudio(view);
    return;
  }
  if (MaweMediaPlayback.auditionRange(row.start, row.end)) view.listening = row.id;
}

export function stopReviewAudio(view) {
  if (view?.listening == null) return;
  view.listening = null;
  MaweMediaPlayback.stopAudition();
}

export function reviewShortcut(event, view, rows) {
  if (event.type !== 'keydown' || event.isComposing || event.repeat || event.ctrlKey || event.metaKey
      || event.altKey || event.shiftKey || event.key?.toLowerCase() !== 'f') return;
  if (event.target?.closest?.('textarea, select, input:not([type="checkbox"]), [contenteditable="true"]')) return;
  const activeId = view.manuscript ? view.active : (view.audioRow ?? view.active);
  const row = rows.find(item => item.id === activeId) || rows[0];
  if (!row) return;
  event.preventDefault();
  listen(row, view);
}

export function addReviewAudio(card, head, row, view) {
  if (!Number.isFinite(row.start) || !Number.isFinite(row.end) || row.end <= row.start) return;
  const audition = control('aim-listen', MAWE_I18N.t('ui.ai.lab.listen'), event => {
    event.preventDefault();
    event.stopPropagation();
    listen(row, view);
  });
  audition.setAttribute('aria-keyshortcuts', 'F');
  card.addEventListener('focusin', () => { view.audioRow = row.id; });
  card.addEventListener('pointerdown', () => { view.audioRow = row.id; });
  head.append(audition);
}

export function reviewViews(view, supported, redraw) {
  const group = part('div', 'aim-views');
  group.setAttribute('data-ai-preview-content', '');
  if (!supported) {
    group.append(part('span', 'aim-note', MAWE_I18N.t('ui.ai.review.mixed')));
    return group;
  }
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', MAWE_I18N.t('ui.ai.review.view'));
  for (const manuscript of [false, true]) {
    const choice = control(manuscript ? 'aim-manuscript' : 'aim-list', (manuscript ? MAWE_I18N.t('ui.ai.review.manuscript') : MAWE_I18N.t('ui.ai.review.list')), () => {
      if (view.manuscript === manuscript) return;
      // Review order and the list's F shortcut have independent cursors.
      if (!manuscript) view.audioRow = view.active;
      view.manuscript = manuscript;
      for (const child of group.children) child.setAttribute('aria-pressed', String(child === choice));
      redraw();
      const editor = manuscript && group.closest('dialog')?.querySelector('.aim-editor:enabled');
      if (editor) editor.focus();
      else choice.focus();
    });
    choice.setAttribute('aria-pressed', String(view.manuscript === manuscript));
    group.append(choice);
  }
  return group;
}

// The default preset validates the draft in editor-ai-text-tasks. For display,
// also require a lossless mapping of every marker to whole graphemes. Match by
// position, never by keyword (the same word can occur more than once).
let graphemes;
function boldPreview(row) {
  if (row.formatPreset !== 'ai-bold' || row.op || !row.editable || row.translation
      || row.conflict !== false || row.draftInvalid || row.reason || row.source !== row.before
      || row.after.length > 4000 || row.after.length <= row.before.length
      || typeof Intl.Segmenter !== 'function') return null;
  const original = row.before.split('**');
  const draft = row.after.split('**');
  if (original.length % 2 !== 1 || draft.length % 2 !== 1) return null;
  const plain = original.join('');
  if (plain !== draft.join('') || plain.includes('*') || row.after.includes('\\**')) return null;
  graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const boundaries = new Set([plain.length]);
  for (const { index } of graphemes.segment(plain)) boundaries.add(index);
  const existing = new Map();
  let offset = 0;
  for (const [i, text] of original.entries()) {
    if (i % 2) {
      if (!text.trim()) return null;
      existing.set(offset, offset + text.length);
    }
    offset += text.length;
  }
  const fragments = [];
  offset = 0;
  for (const [i, text] of draft.entries()) {
    const end = offset + text.length;
    if (i % 2) {
      if (!text.trim() || !boundaries.has(offset) || !boundaries.has(end)) return null;
      const retained = existing.get(offset) === end;
      if (retained) existing.delete(offset);
      fragments.push(part('strong', retained ? '' : 'aim-bold-new', text));
    } else if (text) fragments.push(part('span', '', text));
    offset = end;
  }
  return existing.size ? null : fragments;
}

export function paintAiChanges(line, row) {
  const { before, after } = row;
  line.replaceChildren();
  if (before === after) {
    line.textContent = before;
    return;
  }
  const emphasis = boldPreview(row);
  if (emphasis) {
    line.append(...emphasis);
    return;
  }
  const diff = !row.translation && before.length + after.length <= 4000
    ? AsrEditorUtils.buildAiTextDiff(before, after) : null;
  if (!diff) {
    if (before) line.append(part('del', 'timed-text-edit-diff-part remove', before));
    if (after) line.append(part('ins', 'timed-text-edit-diff-part add', after));
    return;
  }
  for (const { kind, text } of diff.inline) {
    const tag = kind === 'remove' ? 'del' : kind === 'add' ? 'ins' : 'span';
    const piece = part(tag, kind === 'equal' ? '' : 'timed-text-edit-diff-part ' + kind, text);
    if (kind !== 'equal' && /^ +$/.test(text)) piece.classList.add('aim-space');
    line.append(piece);
  }
}

export function clock(ms) {
  const seconds = Math.floor(ms / 1000);
  const digits = n => String(n).padStart(2, '0');
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(digits).join(':');
}

export function renderManuscript(container, rows, view, {
  edit, select, available, reason, hint = null, seek = null, busy = false,
}) {
  if (!rows.length) {
    view.active = null;
    container.replaceChildren(part('p', 'aim-note', MAWE_I18N.t('ui.ai.review.empty')));
    return;
  }
  const paper = part('div', 'aim-paper');
  paper.setAttribute('data-ai-preview-content', '');
  const ordered = [...rows].sort((a, b) => Number.isInteger(a.index) && Number.isInteger(b.index)
    ? a.index - b.index : (a.start ?? Infinity) - (b.start ?? Infinity));
  const panel = part('div', 'aim-panel');
  const editor = part('textarea', 'aim-editor');
  editor.rows = 2;
  editor.disabled = busy;
  const guidance = part('span', 'aim-note');
  const actions = part('div', 'aim-actions');
  const previous = control('aim-prev', MAWE_I18N.t('ui.ai.review.previous'), () => activate(index - 1));
  const next = control('aim-next', MAWE_I18N.t('ui.next.line'), () => activate(index + 1));
  const accept = control('aim-accept', MAWE_I18N.t('ui.ai.review.accept'), () => decide(true));
  const skip = control('aim-skip', MAWE_I18N.t('ui.skip'), () => decide(false));
  const locate = control('aim-seek', MAWE_I18N.t('ui.ai.review.seek'), () => seek(ordered[index]));
  const audition = control('aim-listen', MAWE_I18N.t('ui.ai.lab.listen'), () => listen(ordered[index], view));
  audition.setAttribute('aria-keyshortcuts', 'F');
  actions.append(previous, next, audition);
  if (seek) actions.append(locate);
  actions.append(skip, accept);
  panel.append(guidance, editor, actions);
  let index = -1;
  const editorLabel = MAWE_I18N.t('ui.ai.review.edit');
  const checkedLabel = MAWE_I18N.t('ui.ai.review.checked'), uncheckedLabel = MAWE_I18N.t('ui.ai.review.unchecked');
  const roles = new Map([['main', MAWE_I18N.t('ui.main.track')], ['secondary', MAWE_I18N.t('ui.secondary.track')], ['overlay', MAWE_I18N.t('ui.ai.review.overlay')]]);
  // The rail shows seconds. Distinguish collisions at that same precision,
  // using only identities from the authorized review rows.
  const key = row => row.trackRole + ':' + (Number.isFinite(row.start) ? clock(row.start) : '');
  const counts = new Map();
  for (const row of ordered) {
    if (row.trackRole) counts.set(key(row), (counts.get(key(row)) || 0) + 1);
  }
  const lines = ordered.map((row, i) => {
    const previousRow = ordered[i - 1];
    const pause = row.start - (previousRow?.end ?? previousRow?.start);
    const section = part('div', pause >= 2500 ? 'aim-row aim-pause' : 'aim-row');
    const number = Number.isInteger(row.index) ? row.index + 1 : i + 1;
    const meta = part('span', 'aim-meta');
    meta.append(part('strong', '', '#' + number));
    if (Number.isFinite(row.start)) meta.append(part('span', '', clock(row.start)));
    if (roles.has(row.trackRole)) meta.append(part('span', 'aim-role', roles.get(row.trackRole)));
    const state = part('span', 'aim-state');
    meta.append(state);
    const text = part('span', 'aim-text');
    const line = control('aim-line', '', () => activate(i));
    const body = part('span', 'aim-body');
    if (row.trackRole && counts.get(key(row)) > 1 && row.op?.target) {
      const identity = part('span', 'aim-identity');
      identity.append(part('bdi', '', row.op.target.track_id), part('span', '', ' / '),
        part('bdi', '', row.op.target.segment_id));
      body.append(identity);
    }
    if (row.source && (row.translation || row.source !== row.before)) {
      body.append(part('span', 'aim-source', row.source));
    }
    const message = part('span', 'aim-reason');
    message.id = 'aim-reason-' + i;
    body.append(text, message);
    line.append(meta, body);
    section.append(line);
    paper.append(section);
    function update() {
      state.textContent = row.checked ? checkedLabel : uncheckedLabel;
      section.dataset.checked = String(row.checked);
      message.textContent = reason(row);
      paintAiChanges(text, row);
    }
    update();
    return { section, line, update, number };
  });
  function sync() {
    const row = ordered[index];
    accept.disabled = skip.disabled = busy || !available(row);
    lines[index].update();
  }
  function activate(i, focus = true) {
    if (!lines[i]) return;
    lines[index]?.line.removeAttribute('aria-current');
    index = i;
    const { section, line, number } = lines[i];
    const row = ordered[i];
    view.active = row.id;
    line.setAttribute('aria-current', 'true');
    section.append(panel);
    guidance.textContent = hint?.(row) || '';
    editor.setAttribute('aria-label', editorLabel + ' · #' + number);
    editor.setAttribute('aria-describedby', 'aim-reason-' + i);
    editor.value = row.after;
    editor.readOnly = !!row.readOnly;
    if (row.op) editor.maxLength = 4000;
    previous.disabled = i === 0;
    next.disabled = i === lines.length - 1;
    audition.disabled = busy || !Number.isFinite(row.start) || !Number.isFinite(row.end);
    locate.disabled = busy || !Number.isFinite(row.start);
    accept.disabled = skip.disabled = busy || !available(row);
    if (focus) {
      (busy ? line : editor).focus({ preventScroll: true });
      section.scrollIntoView({ block: 'nearest' });
      editor.scrollIntoView({ block: 'nearest' });
    }
  }
  function decide(checked) {
    const row = ordered[index];
    if (busy || !available(row)) return;
    select(row, checked);
    sync();
    if (lines[index + 1]) activate(index + 1);
    else lines[index].line.focus();
  }
  editor.addEventListener('input', () => {
    if (busy || editor.readOnly) return;
    edit(ordered[index], editor.value);
    sync();
  });
  container.replaceChildren(paper);
  activate(Math.max(0, ordered.findIndex(row => row.id === view.active)), false);
}
