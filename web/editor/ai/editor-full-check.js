import { MaweBoot } from '../boot/editor-boot.js';
import { MaweState } from '../state/editor-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';
import { MaweAiSettings } from './editor-ai-settings.js';
import { MaweAiTasks } from './editor-ai-tasks.js';
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';
import { submitAiBatch } from './editor-ai-batch.js';
import { createCueReader } from './editor-ai-operations.js';
import { MaweAiPreview } from './editor-ai-preview.js';
import { hasAiReview } from './editor-ai-review.js';
import { jumpToAiCue } from './editor-ai-activity.js';
import { clock, paintAiChanges } from './editor-ai-manuscript.js';
import { wireSpoken } from './editor-spoken.js';
import { proofreadBatches, scanMainCues } from './editor-check-rules.js';

const el = key => document.getElementById('mc-' + key);
const track = () => AsrEditorUtils.getMainTrack(MaweBoot.DATA);
const proof = 'AI 改字';
const issues = {
  '疑似口癖': {
    label: () => MAWE_I18N.t('ui.ai.scan.filler'),
    hint: () => MAWE_I18N.t('ui.ai.scan.fillerHint'),
  },
  '多余空格': {
    label: () => MAWE_I18N.t('ui.ai.scan.space'),
    hint: () => MAWE_I18N.t('ui.ai.scan.spaceHint'),
  },
  'AI 改字': {
    label: () => MAWE_I18N.t('ui.ai.scan.proof'),
    hint: () => MAWE_I18N.t('ui.ai.scan.proofHint'),
  },
  '显示过短': {
    label: () => MAWE_I18N.t('ui.ai.scan.short'),
    hint: () => MAWE_I18N.t('ui.ai.scan.shortHint'),
  },
  '显示过长': {
    label: () => MAWE_I18N.t('ui.ai.scan.long'),
    hint: () => MAWE_I18N.t('ui.ai.scan.longHint'),
  },
  '时间重叠': {
    label: () => MAWE_I18N.t('ui.ai.scan.overlap'),
    hint: () => MAWE_I18N.t('ui.ai.scan.overlapHint'),
  },
  '间隔过小': {
    label: () => MAWE_I18N.t('ui.ai.scan.gap'),
    hint: () => MAWE_I18N.t('ui.ai.scan.gapHint'),
  },
  '空字幕': {
    label: () => MAWE_I18N.t('ui.ai.scan.empty'),
    hint: () => MAWE_I18N.t('ui.ai.scan.emptyHint'),
  },
  '相邻重复': {
    label: () => MAWE_I18N.t('ui.ai.scan.repeat'),
    hint: () => MAWE_I18N.t('ui.ai.scan.repeatHint'),
  },
  '阅读过快（字/秒）': {
    label: () => MAWE_I18N.t('ui.ai.scan.fast'),
    hint: () => MAWE_I18N.t('ui.ai.scan.fastHint'),
  },
  '阅读过快（词/秒）': {
    label: () => MAWE_I18N.t('ui.ai.scan.words'),
    hint: () => MAWE_I18N.t('ui.ai.scan.wordsHint'),
  },
  '单行过长（字）': {
    label: () => MAWE_I18N.t('ui.ai.scan.line'),
    hint: () => MAWE_I18N.t('ui.ai.scan.lineHint'),
  },
  '单行过长（词）': {
    label: () => MAWE_I18N.t('ui.ai.scan.wordLine'),
    hint: () => MAWE_I18N.t('ui.ai.scan.wordLineHint'),
  },
};
const issueLabel = key => issues[key]?.label() ?? key;
function node(tag, value = '') {
  const element = document.createElement(tag);
  element.textContent = value;
  if (tag === 'button') element.type = 'button';
  return element;
}

export function wireFullCheck(close, modelKey) {
  let rows = [], filter = '', limit = 30, running = null, endpoint = '';
  const answers = new Map();
  const eligible = row => Boolean(row.text.trim());
  const matches = (row, segment) => segment && !segment.disabled && segment.id === row.id
    && segment.text === row.text && segment.start === row.start && segment.end === row.end;

  function scan() {
    rows = scanMainCues(track().segments, AsrEditorUtils);
    if (endpoint !== modelKey()) answers.clear();
    const current = new Map(rows.map(row => [row.id, row]));
    for (const [id, result] of answers) {
      const row = current.get(id);
      if (!matches(result.original, row)) { answers.delete(id); continue; }
      if (result.after !== row.text) {
        row.after = result.after;
        row.issues.unshift([proof]);
      }
    }
  }

  function renderList() {
    const list = el('results');
    const issues = rows.filter(row => row.issues.length && (!filter || row.issues.some(([key]) => key === filter)));
    list.replaceChildren();
    for (const row of issues.slice(0, limit)) {
      const button = node('button');
      const meta = node('span');
      meta.append(node('b', '#' + (row.index + 1)), node('time', clock(row.start) + '.' + String(row.start % 1000).padStart(3, '0')));
      const tags = filter ? row.issues.filter(([key]) => key === filter) : row.issues;
      for (const [key, value] of tags) meta.append(node('span', issueLabel(key) + (value == null ? '' : ' ' + value)));
      const line = node('span');
      line.className = 'activity-change';
      const suggestion = filter === '疑似口癖' ? row.edited ?? row.text
        : filter === '多余空格' ? row.clean : row.after ?? row.clean;
      if (suggestion !== row.text) paintAiChanges(line, { before: row.text, after: suggestion });
      else line.textContent = row.text.trim() || MAWE_I18N.t('ui.ai.scan.empty');
      button.append(meta, line);
      button.onclick = () => {
        const main = track();
        const index = main.segments.findIndex(segment => segment.id === row.id);
        if (MaweState.projectLoadPending || !matches(row, main.segments[index])) {
          refresh();
          el('error').textContent = MAWE_I18N.t('ui.ai.scan.refresh');
          return;
        }
        jumpToAiCue({ track: main, index, segment: main.segments[index] });
        list.querySelector('[aria-current]')?.removeAttribute('aria-current');
        button.setAttribute('aria-current', 'true');
      };
      list.append(button);
    }
    el('more').hidden = limit >= issues.length;
  }

  function render() {
    const counts = new Map();
    for (const row of rows) for (const [key] of row.issues) counts.set(key, (counts.get(key) || 0) + 1);
    const n = rows.filter(row => row.issues.length).length;
    const total = rows.filter(eligible).length;
    const count = [...counts.values()].reduce((sum, value) => sum + value, 0);
    el('summary').textContent = !rows.length ? MAWE_I18N.t('ui.ai.scan.none') : n
      ? MAWE_I18N.t('ui.ai.scan.summary', n, count) : MAWE_I18N.t('ui.ai.scan.ok');
    el('count').textContent = MAWE_I18N.t('ui.ai.scan.count', rows.length);
    const filters = el('filters');
    filters.replaceChildren();
    if (!counts.has(filter)) filter = '';
    for (const key of n ? ['', ...counts.keys()] : []) {
      const chip = node('button', key ? issueLabel(key) : MAWE_I18N.t('ui.all'));
      if (key) chip.append(node('b', String(counts.get(key))));
      chip.setAttribute('aria-pressed', String(filter === key));
      chip.onclick = () => {
        filter = key;
        limit = 30;
        render();
        el('results').scrollTop = 0;
        const pressed = filters.querySelector('[aria-pressed="true"]');
        if (pressed instanceof HTMLButtonElement) pressed.focus({ preventScroll: true });
      };
      filters.append(chip);
    }
    el('advice').textContent = n ? (issues[filter]?.hint() ?? MAWE_I18N.t('ui.ai.scan.advice')) : '';
    renderList();
    el('clean').hidden = !counts.has('多余空格');
    el('review').hidden = !counts.has(proof);
    el('filler').hidden = filter !== '疑似口癖' || !rows.some(row => row.edited);
    el('gap').hidden = filter !== '疑似口癖' || !rows.some(row => row.cut);
    el('mark').hidden = !n;
    for (const key of ['clean', 'review', 'rescan', 'filler', 'gap', 'mark']) el(key).toggleAttribute('disabled', Boolean(running));
    el('progress').textContent = answers.size || running
      ? MAWE_I18N.t('ui.ai.scan.progress', answers.size, total) : MAWE_I18N.t('ui.ai.scan.names');
    el('run').textContent = (running ? MAWE_I18N.t('ui.ai.scan.stop') : answers.size === total && total
      ? MAWE_I18N.t('ui.ai.scan.again') : answers.size ? MAWE_I18N.t('ui.ai.scan.resume') : MAWE_I18N.t('ui.ai.scan.run'));
    el('spoken').toggleAttribute('disabled', Boolean(running));
    el('run').toggleAttribute('disabled', !total);
  }

  function refresh() {
    el('error').textContent = '';
    scan();
    render();
  }
  function busy(errorId = 'mc-error') {
    const output = document.getElementById(errorId);
    if (MaweAiTasks.active) {
      output.textContent = MAWE_I18N.t('ui.an.ai.task.is.already.running.wait.for.it');
      return true;
    }
    if (!MaweAiPreview.hasPending() && !hasAiReview()) return false;
    output.textContent = MAWE_I18N.t('ui.ai.lab.draft.pending.hint');
    return true;
  }
  async function preview(key) {
    if (running || busy()) return;
    if (key === 'after' && endpoint !== modelKey()) { refresh(); return; }
    const chosen = rows.filter(row => row[key] != null && row[key] !== row.text);
    const segments = track().segments;
    if (!chosen.length || chosen.some(row => !matches(row, segments[row.index]))) {
      refresh();
      el('error').textContent = MAWE_I18N.t('ui.ai.scan.refresh');
      return;
    }
    const checkedTexts = Object.fromEntries(chosen.map(row => [row.id, row[key]]));
    try {
      if (await MaweAiTextTasks.runTextTask('ai-proofread', chosen.map(row => row.index), { checkedTexts })) close();
    } catch (error) { el('error').textContent = error.message; }
  }

  function propose(gap) {
    if (running || busy() || MaweState.projectLoadPending) return;
    const main = track();
    const reader = createCueReader();
    const captures = new Map(), originals = new Map(), operations = [];
    const markers = MaweBoot.DATA.markers || [];
    for (const row of rows) {
      if (gap ? !row.cut : !row.issues.some(([key]) => !filter || key === filter)) continue;
      if (!matches(row, main.segments[row.index])) {
        refresh();
        el('error').textContent = MAWE_I18N.t('ui.ai.scan.refresh');
        return;
      }
      const name = issueLabel(filter || row.issues[0][0]);
      if (!gap && markers.some(marker => marker.start === row.start && marker.name === name)) continue;
      const target = { track_id: main.id, segment_id: row.id };
      captures.set(row.id, reader(target));
      originals.set(row.id, row);
      operations.push({ id: 'check-' + row.index, target, ...(gap
        ? { action: 'add_gap', text: row.cut } : { action: 'add_marker', name }) });
    }
    if (!operations.length) { el('error').textContent = MAWE_I18N.t('ui.ai.scan.noMark'); return; }
    const context = MaweAiTextTasks.captureTaskContext();
    const batchId = crypto.randomUUID();
    const receipt = submitAiBatch({
      batchId, source: 'internal', operations, review: true, label: (gap ? MAWE_I18N.t('ui.ai.scan.cut') : MAWE_I18N.t('ui.ai.scan.mark')),
      scope: { taskId: batchId, snapshotId: crypto.randomUUID(), trigger: 'direct', targets: operations.map(op => op.target) },
      current: () => MaweAiTextTasks.taskContextCurrent(context),
      capture: ref => captures.get(ref.segment_id),
      allowed: op => {
        const row = originals.get(op.target.segment_id);
        return row && matches(row, track().segments[row.index]);
      },
      done: () => {},
    });
    if (receipt.status === 'pending') close();
    else el('error').textContent = MAWE_I18N.t('ui.ai.scan.busy');
  }

  function stop() {
    const job = running;
    running = null;
    if (job && job.active && job.active === MaweAiTasks.active) void MaweAiTasks.cancelCurrent();
  }
  async function proofread() {
    if (running) { stop(); refresh(); return; }
    if (busy() || !MaweAiSettings.aiEnabled()) return;
    const selected = MaweAiSettings.selectedProvider();
    if (!selected?.model) { el('error').textContent = MAWE_I18N.t('ui.ai.lab.check.settings'); return; }
    refresh();
    const active = rows.filter(eligible);
    if (!active.length) return;
    if (answers.size === active.length) answers.clear();
    const batches = proofreadBatches(active.filter(row => !answers.has(row.id)));
    const context = MaweAiTextTasks.captureTaskContext();
    endpoint = modelKey();
    const job = running = { active: null };
    const available = () => MaweAiTextTasks.taskContextCurrent(context) && MaweAiSettings.aiEnabled()
      && endpoint === modelKey() && !MaweState.projectLoadPending;
    render();
    try {
      while (batches.length) {
        if (running !== job) return;
        const windowRows = batches.splice(0, MaweAiTasks.batchLimit());
        const check = batch => {
          if (!available()) throw new Error(MAWE_I18N.t('ui.ai.scan.changed'));
          const segments = track().segments;
          if (!batch.every(row => matches(row, segments[row.index]))) throw new Error(MAWE_I18N.t('ui.ai.scan.refresh'));
        };
        const parts = windowRows.map(batch => {
          check(batch);
          const cues = batch.map((row, i) => ({ id: 'q' + i, text: row.text }));
          return { cues, lang: MaweAiTextTasks.detectTaskLang(cues) };
        });
        const task = MaweAiTasks.runWindow('ai-proofread', {}, parts, MAWE_I18N.t('ui.ai.scan.title'),
          answers.size, active.length, (i, result) => {
            if (running !== job) return;
            check(windowRows[i]);
            windowRows[i].forEach((row, index) => {
              const after = result.texts?.[parts[i].cues[index].id];
              if (typeof after === 'string' && after.trim() && after.length <= 4000) {
                answers.set(row.id, { original: row, after });
              }
            });
            el('progress').textContent = MAWE_I18N.t('ui.ai.scan.progress', answers.size, active.length);
          });
        job.active = MaweAiTasks.active;
        await task;
        if (running !== job) return;
      }
      if (answers.size < active.length) el('error').textContent = MAWE_I18N.t('ui.ai.scan.partial');
    } catch (error) {
      if (running === job) el('error').textContent = error.message;
    } finally {
      if (running === job) {
        running = null;
        scan();
        if (answers.size === active.length && answers.size) filter = proof;
        render();
        if (document.getElementById('moy-dialog').hidden || document.getElementById('moy-check').hidden) MaweHint.flashHint(MAWE_I18N.t('ui.ai.scan.done'));
      }
    }
  }
  const spoken = wireSpoken(close, modelKey, busy);
  el('rescan').onclick = refresh;
  el('more').onclick = () => { limit += 30; renderList(); };
  el('clean').onclick = () => preview('clean');
  el('review').onclick = () => preview('after');
  el('filler').onclick = () => preview('edited');
  el('gap').onclick = () => propose(true);
  el('mark').onclick = () => propose(false);
  el('run').onclick = proofread;
  return {
    open() { if (!running) { scan(); render(); } spoken.open(); },
    selectionChanged: spoken.selectionChanged,
    reset() {
      spoken.reset();
      stop();
      answers.clear();
      endpoint = '';
      rows = [];
      filter = '';
      limit = 30;
      el('error').textContent = '';
      render();
    },
  };
}
