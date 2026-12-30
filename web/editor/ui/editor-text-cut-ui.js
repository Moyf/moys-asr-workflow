import { MaweBoot } from '../boot/editor-boot.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweFloatingPanel } from './editor-floating-panel.js';
import { clearTextCuts, planTextCuts, scanTextCutCandidates, TEXT_CUT_PRESET, textCutTerms } from './editor-text-cut-plan.js';

export function initEditorTextCut({ getState, commit }) {
  const panel = document.querySelector('#text-cut-panel');
  if (!panel) return () => {};
  const preset = /** @type {HTMLInputElement} */ (panel.querySelector('#text-cut-preset'));
  const custom = /** @type {HTMLInputElement} */ (panel.querySelector('#text-cut-custom'));
  const results = panel.querySelector('#text-cut-results');
  const empty = /** @type {HTMLElement} */ (panel.querySelector('#text-cut-empty'));
  const checkedSummary = panel.querySelector('#text-cut-selected');
  const feedback = panel.querySelector('#text-cut-status');
  const getButton = (id) => /** @type {HTMLButtonElement} */ (panel.querySelector(id));
  const apply = getButton('#text-cut-apply');
  const clear = getButton('#text-cut-clear');
  const trigger = /** @type {HTMLButtonElement} */ (document.querySelector('#text-cut-manage'));
  const closeButton = getButton('#text-cut-close');
  const presetTerms = panel.querySelector('#text-cut-preset-terms');
  const floating = MaweFloatingPanel.createFloatingPanel({
    panel, dragHandle: panel.querySelector('#text-cut-drag-handle'), manageButton: trigger,
    anchorButton: null, positionKey: 'moy.asr.editor.text-cut-panel.v1',
    onOpen() {
      presetTerms.textContent = TEXT_CUT_PRESET.join(' · ');
      refresh();
      requestAnimationFrame(() => {
        if (!floating.isOpen()) return;
        floating.reclamp();
        custom.focus({ preventScroll: true });
      });
    },
    onClose() { presetTerms.textContent = ''; },
  });
  // The result list can grow after the window was positioned (notably
  // after resizing a compact window and then scanning). Keep its footer
  // and scroll viewport on screen without changing the user's stored hint.
  new ResizeObserver(() => floating.reclamp()).observe(panel);
  const main = () => AsrEditorUtils.getMainTrack(MaweBoot.DATA)?.segments || [];
  const terms = () => textCutTerms(preset.checked, custom.value);
  const format = (ms) => `${(ms / 1000).toFixed(3)} s`;
  let selected = new Map();
  let scannedProject = null;
  let scannedMain = null;
  let scannedProvenance = null;

  function refreshClear() {
    clear.disabled = !(getState()?.provenance?.sources?.text_cut?.length > 0);
  }

  function updateSelection() {
    apply.disabled = !selected.size;
    checkedSummary.textContent = selected.size
      ? MAWE_I18N.t('editor.cut.selected', selected.size) : '';
  }

  function showEmpty(hasResults, hasScanned = false) {
    empty.hidden = hasResults;
    empty.textContent = hasScanned
      ? MAWE_I18N.t('ui.no.matching.words.were.found')
      : MAWE_I18N.t('ui.find.matches.then.seek.or.listen.before.choosing.what.to');
  }

  function invalidate() {
    selected = new Map();
    scannedProject = null;
    scannedMain = null;
    scannedProvenance = null;
    updateSelection();
    results.replaceChildren();
    showEmpty(false);
    feedback.textContent = '';
    refreshClear();
  }

  function button(label, title, handler) {
    const result = document.createElement('button');
    result.type = 'button';
    result.className = 'gap-remove-inline-button';
    result.textContent = label;
    result.setAttribute('aria-label', title);
    result.addEventListener('click', handler);
    return result;
  }

  function scan() {
    invalidate();
    scannedProject = MaweBoot.DATA;
    scannedMain = main();
    scannedProvenance = getState()?.provenance?.sources?.text_cut;
    const tokens = terms();
    if (!tokens.length) {
      feedback.textContent = MAWE_I18N.t('editor.cut.choose');
      return;
    }
    const { hits, truncated } = scanTextCutCandidates(scannedMain, tokens);
    const groups = new Map();
    const exceptions = [];
    const provenance = getState()?.provenance?.sources?.text_cut || [];
    for (const hit of hits) {
      const row = document.createElement('li');
      row.className = 'text-cut-result-row';
      const candidate = document.createElement('label');
      const check = document.createElement('input');
      check.type = 'checkbox';
      const { range, segment, from, to } = hit;
      const applied = range && provenance.some((existing) => existing.start === range.start && existing.end === range.end
        && existing.cleanup_scope?.segment_id === range.cleanup_scope.segment_id);
      check.disabled = !range || Boolean(applied);
      const time = document.createElement('span');
      time.className = 'text-cut-time';
      time.textContent = format(range?.start ?? segment.start);
      const title = document.createElement('span');
      title.className = 'text-cut-context';
      title.dataset.wordProjectContent = '';
      const status = !range ? MAWE_I18N.t('editor.cut.unreliable')
        : applied ? MAWE_I18N.t('editor.cut.exists') : '';
      const highlight = document.createElement('mark');
      highlight.textContent = segment.text.slice(from, to);
      const contextLimit = 20;
      title.append(from > contextLimit ? '…' : '', segment.text.slice(Math.max(0, from - contextLimit), from),
        highlight, segment.text.slice(to, to + contextLimit), segment.text.length - to > contextLimit ? '…' : '');
      if (status) {
        const note = document.createElement('small');
        note.textContent = status;
        title.append(note);
      }
      candidate.append(check, time, title);
      check.addEventListener('change', () => {
        if (check.checked && range) selected.set(hit.key, JSON.stringify(range));
        else selected.delete(hit.key);
        updateSelection();
      });
      const jump = button(MAWE_I18N.t('editor.cut.go'), MAWE_I18N.t('editor.cut.seek'), () => {
        if (scannedProject !== MaweBoot.DATA || scannedMain !== main()) { invalidate(); return; }
        MaweMediaPlayback.seekMediaTo((range?.start ?? segment.start) / 1000);
      });
      const listen = button(MAWE_I18N.t('editor.cut.listen'), MAWE_I18N.t('editor.cut.audition'), () => {
        if (scannedProject !== MaweBoot.DATA || scannedMain !== main()) { invalidate(); return; }
        MaweMediaPlayback.auditionRange(
          Math.max(segment.start, (range?.start ?? segment.start) - 250),
          Math.min(segment.end, (range?.end ?? segment.end) + 350),
        );
      });
      const actions = document.createElement('div');
      actions.className = 'text-cut-row-actions';
      actions.append(jump, listen);
      row.append(candidate, actions);
      if (!range) exceptions.push(row);
      else {
        const group = groups.get(hit.term) || [];
        group.push(row);
        groups.set(hit.term, group);
      }
    }
    function groupSection(label, members, index, unavailable = false) {
      const section = document.createElement('section');
      section.className = 'text-cut-group';
      if (unavailable) section.dataset.exceptions = '';
      const heading = document.createElement('h4');
      heading.id = `text-cut-match-group-${index}`;
      const title = document.createElement('span');
      if (!unavailable) title.dataset.wordProjectContent = '';
      title.textContent = label;
      const count = document.createElement('span');
      count.className = 'text-cut-match-count';
      count.textContent = String(members.length);
      heading.append(title, count);
      section.setAttribute('aria-labelledby', heading.id);
      const list = document.createElement('ul');
      list.append(...members);
      section.append(heading, list);
      return section;
    }
    let groupIndex = 0;
    for (const [term, members] of groups) results.append(groupSection(term, members, groupIndex++));
    if (exceptions.length) results.append(groupSection(MAWE_I18N.t('editor.cut.exceptions'), exceptions, groupIndex, true));
    showEmpty(Boolean(hits.length), true);
    feedback.textContent = truncated
      ? MAWE_I18N.t('editor.cut.limit', hits.length)
      : MAWE_I18N.t('editor.cut.results', hits.length);
  }

  closeButton.addEventListener('click', floating.close);
  preset.addEventListener('change', invalidate);
  custom.addEventListener('input', invalidate);
  custom.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); scan(); }
  });
  getButton('#text-cut-scan').addEventListener('click', scan);
  apply.addEventListener('click', () => {
    if (scannedProject !== MaweBoot.DATA || scannedMain !== main()) { invalidate(); return; }
    const current = scanTextCutCandidates(main(), terms()).hits;
    const exact = current.filter(({ key, range }) => range && selected.get(key) === JSON.stringify(range));
    const plan = planTextCuts(getState(), exact.map(({ range }) => range));
    const skipped = selected.size - plan.count;
    if (plan.count) commit(plan.provenance, '创建文字剪切空隙');
    scan();
    feedback.textContent = skipped ? MAWE_I18N.t('editor.cut.skipped', plan.count, skipped) : MAWE_I18N.t('editor.cut.created', plan.count);
  });
  clear.addEventListener('click', () => {
    const state = getState();
    if (!state?.provenance?.sources?.text_cut?.length) return;
    commit(clearTextCuts(state), '清除文字剪切空隙');
    scan();
    feedback.textContent = MAWE_I18N.t('editor.cut.cleared');
  });
  function refresh() {
    refreshClear();
    if (!scannedProject) return;
    if (scannedProject !== MaweBoot.DATA || scannedMain !== main()) { invalidate(); return; }
    if (scannedProvenance !== getState()?.provenance?.sources?.text_cut) scan();
  }
  return refresh;
}
