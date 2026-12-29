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
  const text = (zh, en) => MAWE_I18N?.language === 'en' ? en : (MAWE_I18N?.translateText?.(zh) ?? zh);
  const translate = (value) => MAWE_I18N?.translateText?.(String(value)) || String(value);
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
    element('ready').textContent = text(`${count} 条 AI 处理待查看`, `${count} AI result${count === 1 ? '' : 's'} to review`);
  }

  function setStatus(message) { element('status').textContent = message || ''; }

  function rowHasChange(row) {
    // Stale/invalid results stay visible even when their text matches. A result
    // whose only issue is "no changes" belongs in the full view.
    return row.structuralChange || row.before !== row.after || Boolean(row.conflict && row.reason !== '没有变化');
  }

  function rowTitle(row, fallbackIndex) {
    const number = Number.isInteger(row.index) ? row.index + 1 : fallbackIndex + 1;
    const title = text(`第 ${number} 条`, `Cue ${number}`);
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
      ? text('正在应用…', 'Applying…')
      : text(`应用勾选 ${count} 条`, `Apply ${count} selected`);
    element('summary').textContent = text(
      `${count} / ${pending.rows.length} 条已勾选${conflicts ? ` · ${conflicts} 条不可应用` : ''}`,
      `${count} / ${pending.rows.length} selected${conflicts ? ` · ${conflicts} unavailable` : ''}`,
    );
    const filter = element('filter');
    filter.hidden = !pending.multiple;
    filter.textContent = pending.changedOnly ? text('查看全部', 'View all') : text('只看有变化', 'Changes only');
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
    if (row.formatPreset === 'ai-bold') return text(
      '只能新增成对的 **，保留原文和已有加粗位置。',
      'Add paired ** only. Keep the original text and existing emphasis in place.');
    if (row.formatPreset === 'ai-emoji') return text(
      '仅在原文前添加一个 Emoji 和一个空格。',
      'Prefix the unchanged text with one emoji and one space.');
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
      row.reason = text(`无法检查建议：${error.message || error}`, `Could not check suggestions: ${error.message || error}`);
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
        reason: row => [reviewTools.risk(row), translate(row.reason || (row.conflict ? text('不可应用', 'Unavailable') : ''))].filter(Boolean).join(' · '),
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
      copy.textContent = text('复制建议', 'Copy suggestion');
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
        appendField(body, text('原文参考', 'Source reference'), row.source);
      }
      // Character changes aid correction review. Translation is shown as two
      // complete texts, because cross-language character diffs obscure meaning.
      const diff = !row.translation && row.before.length + row.after.length <= 4000
        ? AsrEditorUtils?.buildAiTextDiff?.(row.before, row.after) : null;
      const beforeLine = document.createElement('div');
      appendField(beforeLine, row.translation ? text('已有译文', 'Existing translation') : text('原文', 'Original'), row.before, diff?.before);
      body.appendChild(beforeLine);

      const candidateLabel = document.createElement('label');
      candidateLabel.className = 'ai-preview-field-label';
      const editable = row.translation || row.editable === true;
      candidateLabel.textContent = editable ? text('建议（可编辑）', 'Suggestion (editable)') : text('建议', 'Suggestion');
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
        ? text(`第 ${index + 1} 条建议（可编辑）`, `Cue ${index + 1} suggestion (editable)`)
        : text(`第 ${index + 1} 条建议`, `Cue ${index + 1} suggestion`));
      const feedback = document.createElement('div');
      const syncRowFeedback = () => {
        risk.textContent = reviewTools.risk(row);
        risk.hidden = !risk.textContent;
        card.classList.toggle('is-conflict', Boolean(row.conflict));
        check.checked = row.checked;
        check.disabled = Boolean(row.conflict || pending?.busy);
        snippet.textContent = row.before && row.before !== row.after ? `${row.before} → ${row.after}` : row.after;
        rowState.textContent = row.conflict ? translate(row.reason || text('不可应用', 'Unavailable')) : '';
        feedback.replaceChildren();
        if (row.reason) feedback.appendChild(contentNode('p', translate(row.reason), 'ai-preview-reason'));
        if (row.conflict) {
          const warning = text('此建议无法应用，仍可复制。', 'This suggestion cannot be applied. You can still copy it.');
          feedback.appendChild(contentNode('p', typeof row.conflict === 'string' ? `${warning} ${translate(row.conflict)}` : warning, 'ai-preview-conflict'));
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
        appendField(beforeLine, text('原文', 'Original'), row.before, updated?.before);
      });
      body.append(candidateLabel, editor);
      if (row.structure) appendField(body, text('结构变更预览', 'Structure after applying'), row.structure);
      body.append(feedback);
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(row.after);
          setStatus(text('已复制建议', 'Suggestion copied'));
        } catch {
          if (card instanceof HTMLDetailsElement) {
            current.expanded.add(row.id);
            card.open = true;
          }
          editor.focus();
          editor.select();
          setStatus(text('请选择并复制建议文本', 'Select and copy the suggestion text'));
        }
      });
      syncRowFeedback();
      container.appendChild(card);
    });
    if (!container.childElementCount) {
      const empty = document.createElement('p');
      empty.className = 'ai-preview-empty';
      empty.textContent = text('没有文字变化。点击“查看全部”检查所有建议。', 'No text changes. Choose View all to review every suggestion.');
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
        toggle.textContent = pending.view.local ? text('返回清单', 'Back to list') : text('波形核验', 'Waveform review');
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
    element('title').textContent = text(`${translate(pending.label)} · 检查建议`, `${translate(pending.label)} · Review suggestions`);
    element('close').textContent = text('稍后查看', 'Review later');
    element('hint').textContent = text('检查并编辑建议，再应用勾选的字幕。关闭窗口会保留建议。', 'Review and edit suggestions, then apply the selected cues. Closing this window keeps the suggestions.');
    if (pending.view.local) element('hint').textContent = text(
      'W / S 切换，G 选用，R 保留原句。手改后请重新选用。断点和空隙调整仅在本次会话中保留。',
      'W / S navigate, G select, R keep original. Select again after edits. Cuts and gaps stay in this session.');
    element('select-label').textContent = text('全选可应用的建议', 'Select all applicable suggestions');
    element('discard').textContent = text('丢弃全部', 'Discard all');
  }

  function open() {
    if (!hasPending()) return false;
    if (MaweSplitCore.pendingLinkedSplit || document.getElementById('multi-subtitle-split-modal')?.classList.contains('show')) {
      MaweHint?.flashHint?.(text('请先关闭当前拆分窗口，再查看 AI 建议', 'Close the current split window before reviewing AI suggestions'), 'warning');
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
      setStatus(text(`无法检查建议：${error.message || error}`, `Could not check suggestions: ${error.message || error}`));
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
        setStatus(text('请先处理其他待核验的建议。', 'Finish the other pending review first.'));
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
        setStatus(text('将添加可撤销的空隙，再点应用确认。', 'Click Apply again to confirm reversible gaps. ') + gapKey);
        return;
      }
      current.confirmGaps = '';
      const processed = custom ? await current.local.apply(snapshot(selected), () => pending === current)
        : await current.apply(snapshot(selected));
      if (pending !== current) return;
      if (processed === false) {
        setStatus(text('请先完成面板编辑，重新核对后再试。', 'Finish editing in the panel, then review and try again.'));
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
        ? text(`已应用 ${processedIds.size} 条，剩余建议已保留。`, `Applied ${processedIds.size} cues. Remaining suggestions are kept.`)
        : text('没有应用建议。建议已保留。', 'No suggestions were applied. Suggestions are kept.'));
    } catch (error) {
      if (pending === current) setStatus(text(`无法应用建议：${error.message || error}`, `Could not apply suggestions: ${error.message || error}`));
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
    pending = { identity: Symbol('ai-preview'), label: String(label || text('AI 建议', 'AI suggestions')), rows: normalized, refresh, apply, draft, onDiscard, busy: false,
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
