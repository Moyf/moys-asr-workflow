import { MaweBoot } from '../boot/editor-boot.js';
import { MaweState } from '../state/editor-state.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweAiSettings } from './editor-ai-settings.js';
import { MaweAiTasks } from './editor-ai-tasks.js';
import { aiLibrary } from './editor-ai-library.js';
import { hotwords, projectWords, setProjectWords } from './editor-hotwords.js';
import { termCandidate, termIssue } from './editor-ai-checks.js';

const tr = text => MAWE_I18N.translateText(text);
const el = id => document.getElementById(id);
const provider = () => MaweAiSettings.selectedProvider(undefined, 'memory');
const unsafe = /[\\/@:=|\p{C}]|https?：|sk-[\w-]{12,}|\d{7,}/iu;

// Only the changed fragment may be selected for review. A timed word gives
// better name boundaries than a character diff, especially in Chinese.
export function learningPair(before, after, word) {
  if (!before || !after || before === after || unsafe.test(before) || unsafe.test(after)) return null;
  const letters = text => text.replace(/[^\p{L}\p{N}]+/gu, '');
  const spacing = letters(before) === letters(after);
  if (spacing) {
    if (before.replace(/\s/gu, '') !== after.replace(/\s/gu, '')) return null;
    // Keep the actual mixed-language boundary, without the rest of the sentence.
    let at = 0;
    while (before[at] === after[at]) at++;
    while (at && before[at - 1] === ' ') at--;
    const left = before.slice(0, at).match(/(?:[A-Za-z]+|\p{Script=Han}{1,2})$/u)?.[0];
    const right = before.slice(at).trimStart().match(/^(?:[A-Za-z]+|\p{Script=Han}{1,2})/u)?.[0];
    if (!left || !right || left.length + right.length > 24
        || /[A-Za-z]/u.test(left) === /[A-Za-z]/u.test(right)) return null;
    const boundary = text => left + text.slice(at).match(/^ */u)[0] + right;
    const source = boundary(before), target = boundary(after);
    if (source === target || source.length > 28 || target.length > 28) return null;
    return { before: source, after: target, habit: true };
  }
  const pair = word && !termIssue(word.before, word.after)
    ? { source: word.before, target: word.after } : termCandidate(before, after);
  if (pair && Math.max(pair.source.length, pair.target.length) <= 28) {
    return { before: pair.source, after: pair.target, habit: false };
  }
  // Repeated insertion/removal of an expression is evidence for a preference,
  // never for a literal substitution. Do not retain surrounding sentences.
  let start = 0, end = 0;
  while (before[start] === after[start] && start < Math.min(before.length, after.length)) start++;
  while (end < Math.min(before.length, after.length) - start && before.at(-end - 1) === after.at(-end - 1)) end++;
  const source = before.slice(start, before.length - end).trim();
  const target = after.slice(start, after.length - end).trim();
  if (Boolean(source) === Boolean(target) || !/^[\p{L}]{2,12}$/u.test(source || target)) return null;
  return { before: source || '∅', after: target || '∅', habit: true };
}

export function wireLearning(enabled, documentsChanged) {
  const dialog = /** @type {HTMLDialogElement} */ (el('learning-dialog'));
  const badge = el('moy-pending-count'), button = el('moy-suggestions');
  const list = el('learning-list'), status = el('learning-status');
  const all = /** @type {HTMLInputElement} */ (el('learning-all'));
  const ai = /** @type {HTMLButtonElement} */ (el('learning-ai'));
  const save = /** @type {HTMLButtonElement} */ (el('learning-save'));
  const ignore = /** @type {HTMLButtonElement} */ (el('learning-ignore'));
  const close = /** @type {HTMLButtonElement} */ (el('learning-close'));
  const edits = new Map(), ignored = new Set();
  let rows = [], session = 0, busy = '', timer;
  const active = () => enabled() && MaweAiSettings.aiEnabled() && !MaweState.projectLoadPending;
  function candidates() {
    const groups = new Map();
    if (!edits.size || !active()) return [];
    for (const cue of AsrEditorUtils.getMainTrack(MaweBoot.DATA).segments) {
      const edit = edits.get(cue.id);
      if (!edit || edit.text !== cue.text || ignored.has(edit.key)) continue;
      const item = groups.get(edit.key) || { ...edit.pair, key: edit.key, count: 0 };
      item.count++;
      groups.set(edit.key, item);
    }
    return [...groups.values()].filter(item => !item.habit || item.count >= 2).sort((a, b) => b.count - a.count);
  }
  function updateBadge() {
    const count = candidates().length;
    badge.hidden = button.hidden = count === 0;
    badge.textContent = String(count);
    button.textContent = MAWE_I18N.t('ui.ai.personal.pending') + ' · ' + count;
  }
  function reset() {
    session++;
    edits.clear();
    ignored.clear();
    if (dialog.open) dialog.close();
    updateBadge();
  }
  document.addEventListener('mawe:manual-correction', event => {
    if (!active()) return;
    const { segment, previousText, word } = /** @type {CustomEvent} */ (event).detail;
    if (!segment.id) return;
    const previous = edits.get(segment.id);
    edits.delete(segment.id);
    const pair = learningPair(previousText.trim(), segment.text.trim(), word);
    if (pair && !(previous?.pair.before === pair.after && previous.pair.after === pair.before)) {
      const key = JSON.stringify([pair.before, pair.after]);
      if (!ignored.has(key)) edits.set(segment.id, { key, pair, text: segment.text });
    }
    updateBadge();
  });
  MaweState.onProjectDirtyChange(() => {
    if (!edits.size) return;
    clearTimeout(timer);
    timer = setTimeout(updateBadge, 160);
  });
  const selected = () => rows.filter(row => row.check.checked);
  function sync() {
    const count = selected().length;
    all.checked = count === rows.length && count > 0;
    all.indeterminate = count > 0 && count < rows.length;
    all.disabled = list.inert = !!busy;
    close.disabled = busy === 'save';
    ignore.disabled = save.disabled = !!busy || !count;
    ai.disabled = !!busy || !count || count > 24 || !provider()?.model;
    el('learning-model').textContent = (provider() && MaweAiSettings.modelLabel(provider()) || MAWE_I18N.t('ui.ai.lab.check.settings'))
      + ' · ' + count + ' / 24';
  }
  function rowFor(item) {
    const box = document.createElement('div');
    box.className = 'learning-row';
    const label = document.createElement('label'), check = document.createElement('input');
    check.type = 'checkbox';
    check.onchange = sync;
    const pair = item.before + ' → ' + item.after;
    label.append(check, pair + '  × ' + item.count);
    const kind = document.createElement('select'), value = document.createElement('input');
    kind.setAttribute('aria-label', MAWE_I18N.t('ui.ai.personal.kind') + ' · ' + pair);
    value.setAttribute('aria-label', MAWE_I18N.t('ui.ai.personal.content') + ' · ' + pair);
    value.type = 'text';
    value.maxLength = 140;
    if (!item.habit) {
      const topics = projectWords().topics;
      if (topics.length) kind.add(new Option(MAWE_I18N.t('ui.ai.topic.project'), 'project'));
      for (const topic of topics) kind.add(new Option(MAWE_I18N.t('ui.ai.topic.topic') + ' · ' + topic, 'topic:' + topic));
      kind.add(new Option(MAWE_I18N.t('ui.ai.personal.words'), 'hotword'));
      if (!topics.length) kind.add(new Option(MAWE_I18N.t('ui.ai.topic.project'), 'project'));
      kind.add(new Option(MAWE_I18N.t('ui.ai.personal.store'), 'rule'));
    }
    kind.add(new Option(MAWE_I18N.t('ui.ai.personal.preference'), 'memory'));
    kind.add(new Option(MAWE_I18N.t('ui.ai.personal.ignore'), 'ignore'));
    function setKind(key, note = '') {
      kind.value = key;
      if (!kind.value) kind.value = 'ignore';
      value.disabled = kind.value === 'ignore' || kind.value === 'rule';
      value.value = (['hotword', 'project'].includes(kind.value) || kind.value.startsWith('topic:')) ? item.after + ' | ' + item.before
        : kind.value === 'ignore' ? MAWE_I18N.t('ui.ai.personal.skip') : note || pair;
    }
    kind.onchange = () => { setKind(kind.value); check.checked = true; sync(); };
    value.oninput = () => { check.checked = true; sync(); };
    setKind(kind.value);
    box.append(label, kind, value);
    list.append(box);
    return { item, check, kind, value, setKind };
  }
  function show() {
    const items = candidates();
    updateBadge();
    if (!items.length) { if (dialog.open) dialog.close(); return; }
    list.replaceChildren();
    rows = items.map(rowFor);
    status.textContent = '';
    sync();
    if (!dialog.open) dialog.showModal();
  }
  function current(group) {
    const counts = new Map(candidates().map(item => [item.key, item.count]));
    return group.every(({ item }) => counts.get(item.key) === item.count);
  }
  async function run(action) {
    const group = selected(), token = session;
    if (!current(group)) { show(); return; }
    if (!group.length || busy) return;
    status.textContent = '';
    busy = action;
    sync();
    const valid = () => token === session && dialog.open && active();
    try {
      if (action === 'ai') {
        const edits = group.map(({ item: { before, after, count } }) => ({ before, after, count }));
        const result = await MaweAiTasks.begin('ai-memory', { edits, topics: projectWords().topics }, MAWE_I18N.t('ui.ai.personal.organize'), { includeContext: false });
        if (!valid()) return;
        if (!current(group)) { show(); return; }
        result.suggestions.forEach(({ kind, note, topic }, i) => group[i].setKind(kind === 'topic' ? 'topic:' + topic : kind, note));
        status.textContent = MAWE_I18N.t('ui.ai.personal.done');
        return;
      }
      if (action === 'save') {
        for (const kind of ['project', 'hotwords', 'memory']) {
          const picked = group.filter(row => kind === 'hotwords'
            ? row.kind.value === 'hotword' || row.kind.value.startsWith('topic:') : row.kind.value === kind);
          if (!picked.length) continue;
          const doc = kind === 'project' ? { text: projectWords().words } : await aiLibrary('get_' + kind);
          if (!valid() || !current(picked)) return;
          const lines = picked.map(row => row.value.value.trim());
          if (lines.some(line => !line)) throw new Error(MAWE_I18N.t('ui.ai.personal.required'));
          let merged;
          if (kind === 'hotwords') {
            merged = hotwords.appendToLibrary(doc.text, lines.map((value, i) => {
              const target = picked[i].kind.value;
              return { group: target.startsWith('topic:') ? target.slice(6) : '', value };
            }));
          } else {
            const existing = new Set(doc.text.split('\n'));
            const additions = new Set(lines.map(line => kind === 'memory' ? '- ' + line : line));
            merged = [doc.text, ...[...additions].filter(line => !existing.has(line))].filter(Boolean).join('\n');
          }
          if (merged !== doc.text) {
            if (kind === 'project') {
              if (merged.length > 2000) throw new Error(MAWE_I18N.t('ui.ai.topic.limit'));
              setProjectWords({ ...projectWords(), words: merged });
              documentsChanged([]);
            } else {
              await aiLibrary('save_' + kind, { text: merged, revision: doc.revision });
              documentsChanged([kind]);
            }
          }
          if (!valid()) return;
          for (const row of picked) ignored.add(row.item.key);
        }
        for (const row of group.filter(row => row.kind.value === 'rule')) {
          if (!valid() || !current([row])) return;
          await aiLibrary('save_review_term', { source: row.item.before, target: row.item.after });
          if (!valid()) return;
          ignored.add(row.item.key);
        }
      }
      for (const row of group) ignored.add(row.item.key);
      show();
    } catch (error) {
      if (valid()) {
        if (group.some(row => ignored.has(row.item.key))) show();
        status.textContent = tr(error.message);
      }
    } finally { busy = ''; sync(); updateBadge(); }
  }
  all.onchange = () => { for (const row of rows) row.check.checked = all.checked; sync(); };
  ai.onclick = () => run('ai');
  save.onclick = () => run('save');
  ignore.onclick = () => run('ignore');
  button.onclick = () => { if (!busy) show(); };
  close.onclick = () => dialog.close();
  dialog.oncancel = event => { if (busy === 'save') event.preventDefault(); };
  dialog.onclose = () => {
    if (dialog.open) return;
    if (busy === 'ai' && MaweAiTasks.active?.kind === 'ai-memory') void MaweAiTasks.cancelCurrent();
    session++;
    rows = [];
    list.replaceChildren();
  };
  dialog.addEventListener('keydown', event => event.stopPropagation());
  document.addEventListener('mawe:ai-settings-updated', () => { if (dialog.open) sync(); });
  return { reset };
}
