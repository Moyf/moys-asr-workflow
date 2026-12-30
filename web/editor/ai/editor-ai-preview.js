// AI suggestions remain drafts until the user explicitly applies selected rows.
import { MaweCueElements } from '../cues/editor-cue-elements.js';
import { MaweSplitCore } from '../cues/editor-split-core.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { addReviewAudio, reviewShortcut, stopReviewAudio, reviewViews, renderManuscript } from './editor-ai-manuscript.js';
import { reviewTools } from './editor-ai-review-tools.js';
import { prepareLocalReview } from './editor-ai-local.js';
import { renderLocalReview } from './editor-ai-local-view.js';
import { editPart } from './editor-ai-local-plan.js';
import { hasAiReview } from './editor-ai-review.js';

export let MaweAiPreview;

export function initMaweAiPreview() {

  let pending = null;
  let recovery;
  const element = (id) => document.getElementById(`ai-preview-${id}`);
  const dialogElement = () => /** @type {HTMLDialogElement | null} */ (element('dialog'));
  const button = (id) => /** @type {HTMLButtonElement | null} */ (element(id));
  const selectAllInput = () => /** @type {HTMLInputElement | null} */ (element('select-all'));
  const snapshot = (rows) => rows.map((row) => ({ ...row }));

  function normalizeRows(rows) {
    if (!Array.isArray(rows)) throw new TypeError('AI preview rows must be an array');
    const ids = new Set();
    return rows.map((row) => {
      if (!row || !['string', 'number'].includes(typeof row.id) || ids.has(row.id)) {
        throw new TypeError('AI preview rows need unique IDs');
      }
      ids.add(row.id);
      return {
        ...row,
        source: String(row.source ?? ''),
        before: String(row.before ?? ''),
        after: String(row.after ?? ''),
        checked: !row.conflict && (row.restoreChecked || row.checked !== false),
        restoreChecked: Boolean(row.draftInvalid && row.restoreChecked),
      };
    });
  }

  function hasPending() { return Boolean(pending?.rows.length); }
  function token() { return pending?.identity ?? null; }

  // Keep the review action independent of task progress and the optional mascot.
  function syncEntry() {
    const entry = element('entry');
    if (!entry) return;
    entry.hidden = !hasPending();
    if (!pending) return;
    const count = pending.rows.length;
    element('ready').textContent = count === 1 ? MAWE_I18N.t('editor.ai.preview.one') : MAWE_I18N.t('ui.ai.results.ready', count);
  }

  function setStatus(message) { element('status').textContent = message || ''; }

  function rowHasChange(row) {
    // Stale/invalid results stay visible even when their text matches. A result
    // whose only issue is "no changes" belongs in the full view.
    return row.structuralChange || row.before !== row.after || Boolean(row.conflict && row.reason !== '没有变化');
  }

  function rowTitle(row, fallbackIndex) {
    const number = Number.isInteger(row.index) ? row.index + 1 : fallbackIndex + 1;
    const title = MAWE_I18N.t('ui.cue.0', number);
    if (!Number.isFinite(row.start) || !Number.isFinite(row.end)) return title;
    const format = (ms) => MaweCueElements?.fmtSrtTime?.(ms) || `${Math.round(ms)} ms`;
    return `${title} · ${format(row.start)} → ${format(row.end)}`;
  }

  function visibleRisk(row) {
    const view = pending.view;
    return reviewTools.visible(row, view) && (!view.local || (row.local
      && (!view.category || row.local.category === view.category)
      && (!pending.multiple || !pending.changedOnly || rowHasChange(row) || row.local.draft !== row.local.initial)));
  }

  function syncSelection() {
    if (!pending) return;
    recovery?.sync(pending);
    if (pending.local) {
      const custom = pending.rows.some(row => row.local && row.local.draft !== row.local.initial);
      const toggle = button('local');
      if (toggle) {
        toggle.disabled = pending.busy;
        toggle.hidden = (custom && pending.view.local) || !pending.rows.every(row => row.local && !row.local.invalidSource);
      }
      const save = button('save');
      if (save && custom && pending.local.needsCommit(pending.rows)) save.hidden = true;
    }
    const applicable = pending.rows.filter((row) => !row.conflict && visibleRisk(row));
    const count = applicable.filter((row) => row.checked).length;
    const conflicts = pending.rows.filter(row => row.conflict).length;
    const selectAll = selectAllInput();
    selectAll.checked = applicable.length > 0 && count === applicable.length;
    selectAll.indeterminate = count > 0 && count < applicable.length;
    selectAll.disabled = pending.busy || !applicable.length;
    button('apply').disabled = pending.busy || !count;
    button('discard').disabled = pending.busy;
    element('apply').textContent = pending.busy
      ? MAWE_I18N.t('ui.applying')
      : MAWE_I18N.t('ui.apply.0.selected', count);
    element('summary').textContent = MAWE_I18N.t('editor.ai.preview.selection', count, pending.rows.length) + (conflicts ? ' · ' + MAWE_I18N.t('editor.ai.preview.conflicts', conflicts) : '');
    const filter = element('filter');
    filter.hidden = !pending.multiple;
    filter.textContent = pending.changedOnly ? MAWE_I18N.t('ui.view.all') : MAWE_I18N.t('ui.changes.only');
    filter.setAttribute('aria-pressed', String(pending.changedOnly));
  }

  function contentNode(tag, value, className = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.setAttribute('data-ai-preview-content', '');
    node.textContent = value;
    return node;
  }

  function appendField(container, label, value, parts) {
    const heading = document.createElement('span');
    heading.className = 'ai-preview-field-label';
    heading.textContent = label;
    container.appendChild(heading);
    const line = contentNode('div', parts ? '' : value, 'ai-preview-content');
    if (parts) {
      line.classList.add('timed-text-edit-diff-line', 'before');
      for (const part of parts) {
        line.appendChild(contentNode('span', part.text, `timed-text-edit-diff-part ${part.kind}`));
      }
    }
    container.appendChild(line);
  }

  function formatHint(row) {
    if (row.formatPreset === 'ai-bold') return MAWE_I18N.t('ui.ai.review.bold');
    if (row.formatPreset === 'ai-emoji') return MAWE_I18N.t('ui.ai.review.emoji');
    return '';
  }

  function editDraft(row, value, fromLocal = false) {
    if (row.local && !fromLocal) {
      const part = editPart(row.local.initial.parts[0], value);
      if (part) row.local.draft = { parts: [part], gap: null };
      row.local.invalidSource = !part;
    }
    row.after = value;
    pending?.refreshRisks?.(row);
    try {
      if (typeof pending?.refresh === 'function') {
        const updatedRows = normalizeRows(pending.refresh(snapshot([row])));
        const updated = updatedRows.find((item) => item.id === row.id);
        if (!updated) throw new Error('The suggestion is no longer available');
        // Remember intent during incomplete edits, never across target conflicts.
        if (row.editable && row.checked && updated.draftInvalid) updated.restoreChecked = true;
        Object.assign(row, updated, { after: value });
      }
      setStatus('');
    } catch (error) {
      row.conflict = true;
      row.checked = row.restoreChecked = false;
      row.reason = MAWE_I18N.t('ui.could.not.check.suggestions.0', error.message || error);
    }
  }

  function renderRows() {
    const container = element('rows');
    container.replaceChildren();
    if (!pending) return;
    const current = pending;
    container.classList.toggle('arl', !!current.view.local);
    container.onclick = null;
    container.removeAttribute('tabindex');
    container.inert = false;
    current.view.localKey = null;
    if (current.view.local) stopReviewAudio(current.view);
    container.removeAttribute('data-ai-preview-content');
    const visible = row => visibleRisk(row) && (!current.multiple || !current.changedOnly || rowHasChange(row));
    const toolbar = element('filter').parentElement;
    if (toolbar) {
      toolbar.querySelector('.ai-review-tools')?.remove();
      current.refreshRisks = reviewTools.attach(toolbar, current.view, current.rows, renderRows, edits => {
        if (pending !== current || current.busy) return;
        edits.forEach(({ row, value }) => {
          if (!current.rows.includes(row)) return;
          editDraft(row, value);
          row.checked = !row.conflict;
        });
        renderRows();
      });
    }
    if (current.view.local) {
      const terms = toolbar?.querySelector('.ai-term-open');
      terms?.setAttribute('hidden', '');
      const candidates = current.rows.filter(row => row.local && reviewTools.visible(row, current.view)
        && (!current.multiple || !current.changedOnly || rowHasChange(row) || row.local.draft !== row.local.initial));
      if (current.view.category && !candidates.some(row => row.local.category === current.view.category)) current.view.category = '';
      if (current.view.current === undefined) current.view.current = candidates.find(row => !row.conflict)?.id ?? candidates[0]?.id;
      renderLocalReview(container, candidates, current.view, {
        busy: current.busy, sync: syncSelection, redraw: renderRows,
        filter(category) {
          current.view.category = category;
          current.view.current = candidates.find(r => !category || r.local.category === category)?.id;
          renderRows();
        },
        change(row, draft) {
          row.local.draft = draft;
          if (current.local.textOnly) {
            // The recovery format stores one text per cue. Never overwrite it
            // with a flattened session-only split or reselect a lost gap.
            if (draft.parts.length > 1 || draft.gap?.enabled) row.textBeforeStructure ??= row.after;
            else delete row.textBeforeStructure;
            editDraft(row, draft.parts.map((p, i) => (i ? p.separator || '' : '') + p.text).join(''), true);
          } else if (typeof current.refresh === 'function') Object.assign(row, current.refresh(snapshot([row]))[0]);
          current.confirmGaps = '';
        },
      });
      syncSelection();
      return;
    }
    if (current.view.manuscript && current.rows.some(visible)) {
      renderManuscript(container, current.rows.filter(visible), current.view, {
        busy: current.busy, hint: formatHint,
        available: row => !row.conflict,
        reason: row => [reviewTools.risk(row), row.reason ? MAWE_I18N.feedback(row.reason) : (row.conflict ? MAWE_I18N.t('ui.unavailable') : '')].filter(Boolean).join(' · '),
        edit(row, value) { editDraft(row, value); syncSelection(); },
        select(row, checked) { row.checked = checked; syncSelection(); },
      });
      syncSelection();
      return;
    }
    pending.rows.forEach((row, index) => {
      if (!visible(row)) return;
      const card = document.createElement(pending.multiple ? 'details' : 'section');
      card.className = `ai-preview-row${row.conflict ? ' is-conflict' : ''}`;
      if (card instanceof HTMLDetailsElement) {
        card.open = pending.expanded.has(row.id);
        card.addEventListener('toggle', () => {
          if (pending !== current || !card.isConnected) return;
          if (card.open) current.expanded.add(row.id);
          else current.expanded.delete(row.id);
        });
      }
      const header = document.createElement(pending.multiple ? 'summary' : 'div');
      header.className = 'ai-preview-row-header';
      const label = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = row.checked;
      check.disabled = Boolean(row.conflict || pending.busy);
      check.addEventListener('change', () => { row.checked = check.checked; syncSelection(); });
      label.append(check, document.createTextNode(` ${rowTitle(row, index)}`));
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'ai-preview-copy';
      copy.textContent = MAWE_I18N.t('ui.copy.suggestion');
      const snippet = contentNode('span', '', 'ai-preview-row-snippet');
      const rowState = document.createElement('span');
      rowState.className = 'ai-preview-row-state';
      header.append(label);
      if (pending.multiple) header.append(snippet, rowState);
      const risk = contentNode('span', '', 'ai-risk-badge');
      header.append(risk);
      addReviewAudio(card, header, row, current.view);
      header.append(copy);
      card.appendChild(header);
      const body = document.createElement('div');
      body.className = 'ai-preview-row-body';
      card.appendChild(body);

      if (row.translation || (row.source && row.source !== row.before)) {
        appendField(body, MAWE_I18N.t('ui.source.reference'), row.source);
      }
      // Character changes aid correction review. Translation is shown as two
      // complete texts, because cross-language character diffs obscure meaning.
      const diff = !row.translation && row.before.length + row.after.length <= 4000
        ? AsrEditorUtils?.buildAiTextDiff?.(row.before, row.after) : null;
      const beforeLine = document.createElement('div');
      appendField(beforeLine, row.translation ? MAWE_I18N.t('ui.existing.translation') : MAWE_I18N.t('ui.original'), row.before, diff?.before);
      body.appendChild(beforeLine);

      const candidateLabel = document.createElement('label');
      candidateLabel.className = 'ai-preview-field-label';
      const editable = row.translation || row.editable === true;
      candidateLabel.textContent = editable ? MAWE_I18N.t('ui.suggestion.editable') : MAWE_I18N.t('ui.suggestion');
      const hint = formatHint(row);
      if (hint) candidateLabel.textContent += ' · ' + hint;
      const editor = document.createElement('textarea');
      editor.id = `ai-preview-candidate-${index}`;
      editor.className = 'ai-preview-candidate';
      editor.value = row.after;
      editor.readOnly = !editable;
      editor.rows = Math.min(6, Math.max(2, row.after.split('\n').length));
      editor.disabled = Boolean(pending.busy);
      editor.setAttribute('data-ai-preview-content', '');
      candidateLabel.htmlFor = editor.id;
      editor.setAttribute('aria-label', editable
        ? MAWE_I18N.t('ui.cue.0.suggestion.editable', index + 1)
        : MAWE_I18N.t('ui.cue.0.suggestion', index + 1));
      const feedback = document.createElement('div');
      const syncRowFeedback = () => {
        risk.textContent = reviewTools.risk(row);
        risk.hidden = !risk.textContent;
        card.classList.toggle('is-conflict', Boolean(row.conflict));
        check.checked = row.checked;
        check.disabled = Boolean(row.conflict || pending?.busy);
        snippet.textContent = row.before && row.before !== row.after ? `${row.before} → ${row.after}` : row.after;
        rowState.textContent = row.conflict ? (row.reason ? MAWE_I18N.feedback(row.reason) : MAWE_I18N.t('ui.unavailable')) : '';
        feedback.replaceChildren();
        if (row.reason) feedback.appendChild(contentNode('p', MAWE_I18N.feedback(row.reason), 'ai-preview-reason'));
        if (row.conflict) {
          const warning = MAWE_I18N.t('ui.this.suggestion.cannot.be.applied.you.can.still.copy');
          feedback.appendChild(contentNode('p', typeof row.conflict === 'string' ? `${warning} ${MAWE_I18N.feedback(row.conflict)}` : warning, 'ai-preview-conflict'));
        }
      };
      if (editable) editor.addEventListener('input', () => {
        editDraft(row, editor.value);
        syncRowFeedback();
        syncSelection();
        if (row.translation) return;
        const updated = row.before.length + row.after.length <= 4000
          ? AsrEditorUtils?.buildAiTextDiff?.(row.before, row.after) : null;
        beforeLine.replaceChildren();
        appendField(beforeLine, MAWE_I18N.t('ui.original'), row.before, updated?.before);
      });
      body.append(candidateLabel, editor);
      if (row.structure) appendField(body, MAWE_I18N.t('editor.ai.preview.structure'), row.structure);
      body.append(feedback);
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(row.after);
          setStatus(MAWE_I18N.t('ui.suggestion.copied'));
        } catch {
          if (card instanceof HTMLDetailsElement) {
            current.expanded.add(row.id);
            card.open = true;
          }
          editor.focus();
          editor.select();
          setStatus(MAWE_I18N.t('ui.select.and.copy.the.suggestion.text'));
        }
      });
      syncRowFeedback();
      container.appendChild(card);
    });
    if (!container.childElementCount) {
      const empty = document.createElement('p');
      empty.className = 'ai-preview-empty';
      empty.textContent = MAWE_I18N.t('ui.no.text.changes.choose.view.all.to.review.every');
      container.appendChild(empty);
    }
    syncSelection();
  }

  function refreshRows() {
    if (!pending) return false;
    if (typeof pending.refresh === 'function') {
      // Pass user edits and selections to the data layer so it can merge fresh
      // conflict status without replacing the draft with the provider output.
      pending.rows = normalizeRows(pending.refresh(snapshot(pending.rows)));
    }
    syncEntry();
    return true;
  }

  function close() {
    recovery?.persist();
    if (pending) pending.confirmGaps = '';
    pending?.view.terms?.close();
    stopReviewAudio(pending?.view);
    const dialog = dialogElement();
    if (dialog?.open) dialog.close();
  }

  function clear() {
    recovery?.clear(pending);
    close();
    pending = null;
    element('rows')?.replaceChildren();
    if (element('status')) setStatus('');
    syncEntry();
  }

  // A follow-up split dialog can keep a suggestion pending until its actual
  // commit. Call consume only after that commit has succeeded.
  function consume(ids, expectedToken) {
    if (!pending || !Array.isArray(ids)
      || (expectedToken !== undefined && expectedToken !== pending.identity)) return;
    const consumed = new Set(ids);
    pending.rows = pending.rows.filter((row) => !consumed.has(row.id));
    if (!pending.rows.length) { clear(); return; }
    if (dialogElement()?.open) renderRows();
    syncEntry();
  }

  function renderHeading() {
    if (!pending) return;
    const toolbar = element('filter').parentElement;
    if (toolbar) {
      toolbar.querySelector('.aim-views')?.remove();
      toolbar.querySelector('#ai-preview-local')?.remove();
      if (pending.local && pending.rows.every(row => row.local && !row.local.invalidSource)) {
        const toggle = document.createElement('button');
        toggle.id = 'ai-preview-local';
        toggle.type = 'button';
        toggle.textContent = pending.view.local ? MAWE_I18N.t('ui.ai.waveform.list') : MAWE_I18N.t('ui.ai.waveform.open');
        toggle.setAttribute('aria-pressed', String(pending.view.local));
        toggle.onclick = () => {
          stopReviewAudio(pending.view);
          pending.view.local = !pending.view.local;
          pending.view.history = [];
          pending.view.current = undefined;
          pending.view.category = '';
          pending.view.manuscript = false;
          renderHeading(); renderRows();
        };
        if (!pending.localOnly) toolbar.append(toggle);
      }
      const supported = pending.rows.every(row => row.translation || row.editable === true);
      if (!pending.view.local) toolbar.append(reviewViews(pending.view, supported, () => {
        renderRows();
        element('rows').scrollTop = 0;
      }));
    }
    element('title').textContent = MAWE_I18N.t('ui.0.review.suggestions', pending.label);
    element('close').textContent = MAWE_I18N.t('ui.review.later');
    element('hint').textContent = MAWE_I18N.t('ui.review.and.edit.suggestions.then.apply.the.selected.cues');
    if (pending.view.local) element('hint').textContent = MAWE_I18N.t('ui.ai.waveform.help');
    element('select-label').textContent = MAWE_I18N.t('ui.select.all.applicable.suggestions');
    element('discard').textContent = MAWE_I18N.t('ui.discard.all');
  }

  function open() {
    if (!hasPending()) return false;
    if (MaweSplitCore.pendingLinkedSplit || document.getElementById('multi-subtitle-split-modal')?.classList.contains('show')) {
      MaweHint?.flashHint?.(MAWE_I18N.t('ui.close.the.current.split.window.before.reviewing.ai.suggestions'), 'warning');
      return false;
    }
    try {
      refreshRows();
      if (!hasPending()) { clear(); return false; }
      setStatus('');
      renderHeading();
      renderRows();
      if (!dialogElement().open) dialogElement().showModal();
      if (pending.view.manuscript) element('rows').querySelector('.aim-panel')?.scrollIntoView({ block: 'nearest' });
      return true;
    } catch (error) {
      renderHeading();
      renderRows();
      setStatus(MAWE_I18N.t('ui.could.not.check.suggestions.0', error.message || error));
      button('apply').disabled = true;
      if (!dialogElement().open) dialogElement().showModal();
      return false;
    }
  }

  async function applySelected() {
    const current = pending;
    if (!current || current.busy) return;
    try {
      refreshRows();
      if (current.view.local && hasAiReview()) {
        setStatus(MAWE_I18N.t('ui.ai.waveform.other'));
        return;
      }
      const selected = current.rows.filter((row) => row.checked && !row.conflict && visibleRisk(row));
      renderRows();
      if (!selected.length) return;
      current.busy = true;
      setStatus('');
      renderRows();
      const custom = current.view.local && current.local?.needsCommit(selected);
      const gapKey = custom && selected.filter(r => r.local?.draft.gap?.enabled)
        .map(r => '#' + (r.index + 1) + ' ' + r.local.draft.gap.start + '–' + r.local.draft.gap.end + ' ms').join(', ');
      if (gapKey && current.confirmGaps !== gapKey) {
        current.confirmGaps = gapKey;
        setStatus(MAWE_I18N.t('ui.ai.waveform.confirm') + ' ' + gapKey);
        return;
      }
      current.confirmGaps = '';
      const processed = custom ? await current.local.apply(snapshot(selected), () => pending === current)
        : await current.apply(snapshot(selected));
      if (pending !== current) return;
      if (processed === false) {
        setStatus(MAWE_I18N.t('ui.ai.waveform.finish'));
        return;
      }
      const selectedIds = new Set(selected.map((row) => row.id));
      const processedIds = new Set(Array.isArray(processed) ? processed.filter((id) => selectedIds.has(id)) : []);
      current.rows = current.rows.filter((row) => !processedIds.has(row.id));
      // Do not leave an empty "Changes only" review blocking the next task.
      // Keep conflicts and incomplete hand edits available for recovery.
      if (!current.rows.length || (processedIds.size && current.rows.every(row =>
        row.reason === '没有变化' && !row.structuralChange && row.before === row.after))) { clear(); return; }
      current.view.history = [];
      current.view.current = undefined;
      current.view.riskOnly = false;
      refreshRows();
      setStatus(processedIds.size
        ? MAWE_I18N.t('ui.applied.0.cues.remaining.suggestions.are.kept', processedIds.size)
        : MAWE_I18N.t('ui.no.suggestions.were.applied.suggestions.are.kept'));
    } catch (error) {
      if (pending === current) {
        const reason = MAWE_I18N.feedback(error);
        setStatus(MAWE_I18N.t('ui.could.not.apply.suggestions.0', reason));
      }
    } finally {
      if (pending === current) {
        current.busy = false;
        renderRows();
        recovery?.sync(current, true);
        syncEntry();
      }
    }
  }

  // Reject replacement rather than silently losing an earlier result.
  // refresh(rows) is synchronous; apply(selectedRows) resolves to processed IDs.
  /** @param {{label?: string, rows?: Array<object>, refresh?: Function, apply?: Function, draft?: object, onDiscard?: Function, local?: { kind: string }}} [options] */
  function present({ label, rows, refresh, apply, draft, onDiscard, local } = {}) {
    if (hasPending() || hasAiReview() || typeof apply !== 'function' || !element('dialog')) return false;
    const normalized = normalizeRows(rows);
    if (!normalized.length) return false;
    for (const row of normalized) {
      if (row.screenRisk && !row.restored && reviewTools.risk(row)) row.checked = false;
    }
    pending = { identity: Symbol('ai-preview'), label: String(label || MAWE_I18N.t('ui.ai.suggestions')), rows: normalized, refresh, apply, draft, onDiscard, busy: false,
      view: { manuscript: false, active: null },
      multiple: normalized.length > 1, changedOnly: true, expanded: new Set() };
    if (local) {
      pending.localOnly = local.kind === 'spoken';
      prepareLocalReview(pending, local);
    }
    recovery?.sync(pending);
    syncEntry();
    return true;
  }

  dialogElement()?.addEventListener?.('close', () => { stopReviewAudio(pending?.view); recovery?.persist(); });
  element('open')?.addEventListener('click', open);
  element('close')?.addEventListener('click', close);
  element('apply')?.addEventListener('click', applySelected);
  element('filter')?.addEventListener('click', () => {
    if (!pending) return;
    pending.changedOnly = !pending.changedOnly;
    renderRows();
  });
  element('discard')?.addEventListener('click', () => {
    if (!pending || pending.busy) return;
    const onDiscard = pending.onDiscard;
    clear();
    onDiscard?.();
  });
  const selectAll = selectAllInput();
  selectAll?.addEventListener('change', () => {
    if (!pending || pending.busy) return;
    pending.rows.forEach((row) => { if (visibleRisk(row)) {
      row.checked = !row.conflict && selectAll.checked;
      if (row.local) row.local.decision = '';
    } });
    renderRows();
  });
  // Registered before editor shortcut wiring: preserve native textarea editing
  // and dialog Tab/Escape behavior without triggering subtitle/playback actions.
  for (const type of ['keydown', 'keyup']) {
    document.addEventListener(type, (event) => {
      if (!dialogElement()?.open || !dialogElement().contains(/** @type {Node} */ (event.target))) return;
      if (pending && !pending.busy && pending.view.local) pending.view.localKey?.(event);
      else if (pending && !pending.busy) reviewShortcut(event, pending.view, pending.rows.filter(row => visibleRisk(row) && (!pending.changedOnly || rowHasChange(row))));
      event.stopImmediatePropagation();
    }, true);
  }
  document.addEventListener('mawe:languagechange', () => {
    syncEntry();
    if (pending && dialogElement()?.open) { renderHeading(); renderRows(); }
  });

  MaweAiPreview = Object.freeze({ hasPending, token, present, clear, consume, open, close, syncEntry,
    setRecovery(controller) { recovery = controller; } });
}
