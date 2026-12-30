import { MaweBoot } from '../boot/editor-boot.js';
import { MaweState } from '../state/editor-state.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { aiLibrary } from './editor-ai-library.js';
import { glossaryPairs, reviewRisks, termCandidate, termEdits, termIssue } from './editor-ai-checks.js';

const glossary = () => MaweBoot.DATA?.ai_context?.glossary || '';
const describe = row => reviewRisks(row, glossary());
function control(name, call) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = name;
  button.addEventListener('click', call);
  return button;
}

export function offerTerms(rows, accept, owner = null) {
  const dialog = document.createElement('dialog');
  if (owner) owner.terms = dialog;
  dialog.id = 'ai-unify-dialog';
  dialog.className = 'modal';
  dialog.setAttribute('aria-label', MAWE_I18N.t('ui.ai.lab.unify'));
  const heading = document.createElement('h3');
  heading.textContent = MAWE_I18N.t('ui.ai.lab.unify');
  const status = document.createElement('p');
  status.className = 'modal-desc';
  status.setAttribute('role', 'status');
  const fields = document.createElement('div');
  fields.className = 'ai-terms-fields';
  const input = name => {
    const label = document.createElement('label');
    const node = document.createElement('input');
    node.type = 'text';
    node.maxLength = 72;
    label.append(name, node);
    fields.append(label);
    return node;
  };
  const from = input(MAWE_I18N.t('ui.ai.lab.term.source')), to = input(MAWE_I18N.t('ui.ai.lab.term.target'));
  const choices = document.createElement('select');
  choices.setAttribute('aria-label', MAWE_I18N.t('ui.ai.lab.term.pairs'));
  const pairs = [];
  function add(items) {
    for (const pair of items) {
      if (!pair || pairs.some(item => item.source === pair.source && item.target === pair.target)) continue;
      choices.add(new Option(pair.source + ' → ' + pair.target, String(pairs.length)));
      pairs.push(pair);
    }
    choices.hidden = pairs.length === 0;
  }
  const preview = document.createElement('div');
  preview.className = 'ai-terms-matches';
  preview.setAttribute('data-ai-preview-content', '');
  const pair = () => ({ source: from.value.trim(), target: to.value.trim() });
  const show = () => {
    const rule = pair();
    const error = termIssue(rule.source, rule.target);
    const edits = error ? [] : termEdits(rows, rule);
    confirm.disabled = !edits.length;
    save.disabled = Boolean(error);
    status.textContent = error ? (error === 'number_change' ? MAWE_I18N.t('ui.ai.lab.term.number') : MAWE_I18N.t('ui.ai.lab.term.short'))
      : MAWE_I18N.t('ui.ai.lab.term.preview') + ' · ' + edits.length + ' / ' + rows.length;
    preview.replaceChildren();
    for (const change of edits) {
      const line = document.createElement('p');
      line.textContent = change.row.after + ' → ' + change.value;
      preview.append(line);
    }
  };
  const applyPair = () => {
    const item = pairs[choices.selectedIndex];
    if (item) { from.value = item.source; to.value = item.target; }
    show();
  };
  const disconnect = MaweState.observeProjectLoad(() => dialog.close());
  dialog.addEventListener('close', () => {
    if (owner?.terms === dialog) owner.terms = null;
    disconnect();
    dialog.remove();
  }, { once: true });
  dialog.addEventListener('keydown', event => event.stopPropagation());
  const save = control(MAWE_I18N.t('ui.ai.lab.term.save'), async () => {
    try {
      const result = await aiLibrary('save_review_term', pair());
      add(result.terms);
      status.textContent = MAWE_I18N.t('ui.ai.lab.term.saved');
    } catch (error) { status.textContent = error.message; }
  });
  const load = control(MAWE_I18N.t('ui.ai.lab.term.load'), async () => {
    try {
      const { terms } = await aiLibrary('list_review_terms');
      add(terms);
      if (!from.value) applyPair();
      status.textContent = MAWE_I18N.t('ui.ai.lab.term.available') + ' · ' + terms.length;
    } catch (error) { status.textContent = error.message; }
  });
  const confirm = control(MAWE_I18N.t('ui.ai.lab.term.update'), () => {
    const edits = termEdits(rows, pair());
    if (!edits.length) return;
    dialog.close();
    accept(edits);
  });
  confirm.className = 'primary';
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(control(MAWE_I18N.t('ui.cancel'), () => dialog.close()), confirm);
  const note = document.createElement('p');
  note.className = 'modal-hint';
  note.textContent = MAWE_I18N.t('ui.ai.lab.term.note');
  const library = document.createElement('div');
  library.className = 'ai-term-library';
  library.append(load, save);
  dialog.append(heading, note, choices, fields, library, status, preview, actions);
  document.body.append(dialog);
  const candidates = rows.filter(row => row.before && row.after && (!row.op || row.trackRole))
    .map(row => termCandidate(row.before, row.after));
  add([...glossaryPairs(glossary()), ...candidates]);
  choices.addEventListener('change', applyPair);
  from.addEventListener('input', show);
  to.addEventListener('input', show);
  applyPair();
  dialog.showModal();
  if (!from.value) from.focus();
}

// Both review dialogs use the same local checks and only touch their own drafts.
export const reviewTools = {
  risk: row => describe(row).map(risk => {
    if (risk === '数字或单位') return MAWE_I18N.t('ui.ai.lab.risk.quantity');
    if (risk === '否定词') return MAWE_I18N.t('ui.ai.lab.risk.negation');
    if (risk === '专名') return MAWE_I18N.t('ui.ai.lab.risk.name');
    return risk;
  }).join(' · '),
  // Pin the visible group during edits. Correcting a number must not silently
  // remove a checked row from the next application.
  visible: (row, view) => !view.riskOnly || view.riskIds.has(row.id),
  attach(container, view, rows, redraw, accept) {
    const group = document.createElement('span');
    group.className = 'ai-review-tools';
    const filter = control(MAWE_I18N.t('ui.ai.lab.risk.only'), () => {
      view.riskOnly = !view.riskOnly;
      view.riskIds = view.riskOnly ? new Set(rows.filter(row => describe(row).length).map(row => row.id)) : null;
      redraw();
    });
    filter.className = 'ai-risk-toggle';
    filter.setAttribute('aria-pressed', String(Boolean(view.riskOnly)));
    const term = control(MAWE_I18N.t('ui.ai.lab.unify'), () => offerTerms(rows.filter(row => reviewTools.visible(row, view)), accept, view));
    term.className = 'ai-term-open';
    term.hidden = !rows.some(row => row.op ? row.op.action === 'replace_text' && row.trackRole
      : row.editable && !row.formatPreset && !row.translation);
    group.append(filter, term);
    container.append(group);
    const risky = new Set();
    const update = row => {
      if (row) {
        if (describe(row).length) risky.add(row.id);
        else risky.delete(row.id);
      } else {
        risky.clear();
        for (const item of rows) if (describe(item).length) risky.add(item.id);
      }
      const count = view.riskOnly ? rows.filter(row => view.riskIds.has(row.id)).length : risky.size;
      filter.hidden = !count && !view.riskOnly;
      filter.textContent = (view.riskOnly ? MAWE_I18N.t('ui.show.all') : MAWE_I18N.t('ui.ai.lab.risk.only')) + ' · ' + count;
      group.hidden = Boolean(filter.hidden && term.hidden);
    };
    update(null);
    return update;
  },
};
