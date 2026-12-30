import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { changeCut, editPart, readSource } from './editor-ai-local-plan.js';
import { clock, paintAiChanges, stopReviewAudio } from './editor-ai-manuscript.js';

function categoryLabel(kind) {
  switch (kind) {
    case '校对': return MAWE_I18N.t('ui.ai.lab.check');
    case '断句': return MAWE_I18N.t('ui.ai.waveform.split');
    case '关键词加粗': return MAWE_I18N.t('ui.ai.lab.bold');
    case '标记': return MAWE_I18N.t('ui.marker');
    case '口播清理': return MAWE_I18N.t('ui.ai.waveform.cleanup');
    default: return kind;
  }
}
const timestamp = ms => clock(ms) + '.' + String(ms % 1000).padStart(3, '0');
function node(tag, cls = '', content = '') {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = content;
  return el;
}
function button(cls, label, run) {
  const el = node('button', cls, label);
  el.type = 'button';
  el.onclick = run;
  return el;
}
function formatted(el, value) {
  el.replaceChildren();
  const { runs, valid } = readSource(value);
  if (!valid) { el.textContent = value; return; }
  runs.forEach((text, i) => el.append(i % 2 ? node('strong', 'aim-bold-new', text) : document.createTextNode(text)));
}

function play(view, row, from = row.start, to = row.end, only = false) {
  const { retake, draft: { gap } } = row.local;
  stopReviewAudio(view);
  if (retake && gap.enabled && !only) {
    // The marked words can span the whole cue. Audition the retained take.
    if (MaweMediaPlayback.auditionRange(retake.start, retake.end)) view.listening = row.id;
    return;
  }
  if (!MaweMediaPlayback.auditionRange(from, to, !only && gap?.enabled ? gap : null)) return;
  view.listening = row.id;
  const wave = document.querySelector('.arl-active .arl-wave');
  if (!wave) return;
  const progress = node('i', 'arl-progress');
  wave.append(progress);
  const update = () => {
    if (!wave.isConnected || !MaweMediaPlayback.isAuditioning || view.progress !== progress) { progress.remove(); return; }
    const time = MaweCoreState.player.currentTime * 1000;
    progress.style.left = Math.min(100, Math.max(0, 100 * (time - row.start) / (row.end - row.start))) + '%';
    requestAnimationFrame(update);
  };
  view.progress = progress;
  update();
}

function draw(canvas, row) {
  const shape = MaweCoreState.waveformEditor?.activeWaveShape?.();
  if (!shape?.peaks?.length) return false;
  canvas.width = 1600; canvas.height = 112;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#888992';
  const unit = shape.peaksPerSecond / 1000;
  const bins = [];
  let peak = 1;
  for (let x = 0; x < canvas.width; x += 3) {
    const time = row.start + (row.end - row.start) * x / canvas.width;
    const a = Math.floor(time * unit);
    const b = Math.min(shape.peakCount, Math.ceil((time + 3 * (row.end - row.start) / canvas.width) * unit));
    let low = 0, high = 0;
    for (let i = a; i < b; i++) {
      low = Math.min(low, shape.peaks[i * 2]);
      high = Math.max(high, shape.peaks[i * 2 + 1]);
    }
    bins.push({ x, low, high });
    peak = Math.max(peak, high, -low);
  }
  const scale = 48 / peak;
  for (const { x, low, high } of bins) ctx.fillRect(x, 55 - high * scale, 2, Math.max(2, (high - low) * scale));
  return true;
}

function preview(line, row, draft) {
  const { parts, gap } = draft, work = row.local;
  line.replaceChildren();
  if (work.retake) {
    line.append(gap.enabled ? node('del', 'timed-text-edit-diff-part remove', row.before) : row.before);
    if (!gap.enabled) line.append(node('small', 'arl-tag', MAWE_I18N.t('ui.ai.waveform.flag')));
  } else if (work.marker) line.textContent = row.after;
  else if (work.removal && parts.length === 1 && parts[0].text === row.after) {
    const { prefix, quote } = work.removal;
    line.append(prefix, node('del', 'timed-text-edit-diff-part remove', quote), row.before.slice(prefix.length + quote.length));
  } else if (parts.length === 1 && !parts[0].text.includes('**') && work.category !== '断句') {
    paintAiChanges(line, { ...row, after: parts[0].text });
  } else parts.forEach((part, n) => {
    if (n) line.append(node('span', 'arl-cut', '│'));
    const value = node('span');
    formatted(value, part.text);
    line.append(value);
  });
  if (gap?.enabled) line.append(node('small', 'arl-tag', MAWE_I18N.t('ui.ai.waveform.skip') + ' · ' + ((gap.end - gap.start) / 1000).toFixed(2) + ' s'));
}

function detail(row, line, view, change) {
  const { initial, originals } = row.local;
  let { draft } = row.local;
  let { parts } = draft;
  const { gap } = draft;
  const panel = node('div', 'arl-detail');
  const head = node('div', 'arl-tools'), note = node('span', 'arl-note');
  const normal = row.local.retake ? MAWE_I18N.t('ui.ai.waveform.retake')
    : parts.some(p => p.unmapped) ? MAWE_I18N.t('ui.ai.waveform.timing')
    : row.local.reason || MAWE_I18N.t('ui.ai.waveform.tips');
  note.textContent = normal;
  head.append(note);
  if (!gap) head.append(button('arl-link', MAWE_I18N.t('ui.ai.waveform.add'), () => {
    const center = parts.length > 1 ? parts[0].end : Math.round((row.start + row.end) / 2);
    change({ ...draft, gap: { start: Math.max(row.start, center - 150), end: Math.min(row.end, center + 150), enabled: true } });
  }));
  const reset = button('arl-link', MAWE_I18N.t('ui.ai.waveform.reset'), () => change(initial));
  reset.hidden = draft === initial;
  head.append(reset);
  const chips = node('div', 'arl-chips');
  function paintChips(list) {
    const scroll = chips.scrollLeft;
    chips.replaceChildren();
    list.forEach((part, index) => {
      const chip = node('div', 'arl-chip');
      const duration = ((part.end - part.start) / 1000).toFixed(2) + ' s';
      const listen = button('arl-duration', duration, () => play(view, row, part.start, part.end));
      listen.title = MAWE_I18N.t('ui.ai.waveform.listen');
      const text = button('arl-text', '', () => {
        const field = node('textarea', 'arl-input');
        field.rows = 1;
        field.value = part.text;
        field.maxLength = 4000;
        field.setAttribute('aria-label', MAWE_I18N.t('ui.ai.waveform.edit') + ' ' + (index + 1));
        text.replaceWith(field);
        field.focus();
        let next = part;
        function update() {
          next = editPart(part, field.value);
          field.setAttribute('aria-invalid', String(!next));
          note.textContent = !next ? MAWE_I18N.t('ui.ai.waveform.invalid')
            : MAWE_I18N.t('ui.ai.waveform.bold');
          if (next) preview(line, row, { ...draft, parts: parts.map((p, n) => n === index ? next : p) });
        }
        field.oninput = update;
        field.onblur = () => {
          if (!field.isConnected) return;
          note.textContent = normal;
          field.replaceWith(text);
          if (next && next.text !== part.text) {
            part = next;
            formatted(text, part.text);
            parts = parts.map((p, n) => n === index ? next : p);
            draft = { ...draft, parts };
            change(draft, true);
            reset.hidden = false;
          } else preview(line, row, draft);
        };
        field.dataset.reviewEdit = '';
        field.onkeydown = event => {
          if (event.isComposing || event.keyCode === 229 || event.shiftKey) return;
          if (event.key !== 'Escape' && event.key !== 'Enter') return;
          event.preventDefault();
          if (event.key === 'Escape') next = part;
          if (next) {
            field.blur();
            text.focus({ preventScroll: true });
          }
        };
      });
      text.title = MAWE_I18N.t('ui.ai.waveform.source');
      formatted(text, part.text);
      chip.append(listen, text);
      chips.append(chip);
    });
    chips.scrollLeft = scroll;
  }
  if (row.local.retake) chips.hidden = true;
  else paintChips(parts);
  const deck = node('div', 'arl-deck'), wave = node('div', 'arl-wave');
  const canvas = node('canvas');
  if (!draw(canvas, row)) wave.append(node('span', 'arl-noaudio', MAWE_I18N.t('ui.ai.waveform.empty')));
  wave.append(canvas);
  const length = row.end - row.start;
  const pct = ms => ((ms - row.start) / length * 100) + '%';
  const position = event => {
    const rect = wave.getBoundingClientRect();
    return Math.max(row.start, Math.min(row.end, Math.round(row.start + (event.clientX - rect.left) / rect.width * length)));
  };
  const band = node('span', 'arl-band');
  if (gap) {
    band.classList.toggle('inactive', !gap.enabled);
    wave.append(band);
  }
  const interval = node('span', 'arl-time');
  function paintGap(g) {
    band.style.left = pct(g.start);
    band.style.width = ((g.end - g.start) / length * 100) + '%';
    interval.textContent = timestamp(g.start) + ' – ' + timestamp(g.end);
  }
  function handle(time, index, edge = '') {
    const label = edge ? (edge === 'start' ? MAWE_I18N.t('ui.ai.waveform.start') : MAWE_I18N.t('ui.ai.waveform.end')) : MAWE_I18N.t('ui.ai.waveform.cut') + ' ' + (index + 1);
    const el = button(edge ? 'arl-edge ' + edge : 'arl-handle', '', event => {
      if (!edge && !event.detail) remove();
    });
    el.style.left = pct(time);
    el.setAttribute('aria-label', label + ' ' + timestamp(time));
    el.title = label + ' · ' + timestamp(time);
    function remove() {
      const updated = changeCut(parts, index, null);
      if (updated) change({ ...draft, parts: updated });
      else note.textContent = MAWE_I18N.t('ui.ai.waveform.join');
    }
    if (!edge) el.ondblclick = remove;
    let drag = null;
    function move(ms, free) {
      if (edge) {
        const limit = Math.min(10, gap.end - gap.start);
        const value = edge === 'start' ? Math.max(row.start, Math.min(gap.end - limit, ms)) : Math.min(row.end, Math.max(gap.start + limit, ms));
        return { ...draft, gap: { ...gap, [edge]: value } };
      }
      const updated = changeCut(parts, index, ms, free);
      return updated && { ...draft, parts: updated };
    }
    el.onkeydown = event => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      const next = move(time + (event.key === 'ArrowRight' ? 1 : -1) * (event.altKey ? 1 : 10), true);
      if (next) {
        const container = el.closest('.arl');
        change(next);
        const target = edge ? container.querySelector('.arl-edge.' + edge) : container.querySelectorAll('.arl-handle')[index];
        target?.focus({ preventScroll: true });
      }
    };
    el.onpointerdown = event => {
      if (event.button !== 0) return;
      stopReviewAudio(view);
      el.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, next: null };
    };
    el.onpointermove = event => {
      if (!drag || Math.abs(event.clientX - drag.x) < 2 && !drag.next) return;
      const next = move(position(event), event.altKey);
      if (!next) { note.textContent = MAWE_I18N.t('ui.ai.waveform.boundary'); return; }
      drag.next = next;
      const ms = edge ? next.gap[edge] : next.parts[index].end;
      el.style.left = pct(ms);
      note.textContent = label + ' · ' + timestamp(ms);
      if (edge) paintGap(next.gap);
      else paintChips(next.parts);
      preview(line, row, next);
    };
    el.onpointerup = () => {
      const next = drag?.next;
      drag = null;
      if (next) change(next);
    };
    el.onlostpointercapture = () => {
      if (!drag) return;
      drag = null;
      change(draft);
    };
    wave.append(el);
  }
  for (const cue of originals.slice(0, -1)) {
    const mark = node('i', 'arl-old');
    mark.style.left = pct(cue.end);
    wave.append(mark);
  }
  parts.slice(0, -1).forEach((part, i) => handle(part.end, i));
  if (gap) {
    paintGap(gap);
    if (!row.local.retake) {
      handle(gap.start, -1, 'start'); handle(gap.end, -1, 'end');
    }
  }
  let playTimer;
  wave.onclick = event => {
    if (event.target.closest('button')) return;
    clearTimeout(playTimer);
    const ms = position(event);
    if (event.detail === 1) playTimer = setTimeout(() => {
      if (wave.isConnected && wave.closest('dialog')?.open) play(view, row, ms);
    }, 300);
  };
  wave.ondblclick = event => {
    if (row.local.retake || event.target.closest('button')) return;
    const ms = position(event);
    const index = parts.findIndex(p => ms > p.start && ms < p.end);
    const updated = changeCut(parts, index, ms, event.altKey, true);
    if (updated) change({ ...draft, parts: updated });
    else note.textContent = MAWE_I18N.t('ui.ai.waveform.unsafe');
  };
  const listen = button('arl-listen', row.local.retake && gap.enabled ? MAWE_I18N.t('ui.ai.waveform.nextTake') : MAWE_I18N.t('ui.ai.lab.listen'), () => {
    if (view.listening === row.id && MaweMediaPlayback.isAuditioning) stopReviewAudio(view);
    else play(view, row);
  });
  deck.append(listen, wave);
  panel.append(head, chips, deck);
  if (gap) {
    const tools = node('div', 'arl-tools'), label = node('label'), check = node('input');
    check.type = 'checkbox'; check.checked = gap.enabled;
    check.onchange = () => change({ ...draft, gap: { ...gap, enabled: check.checked } });
    label.append(check, MAWE_I18N.t('ui.ai.waveform.remove'));
    tools.append(label, interval, button('arl-link', MAWE_I18N.t('ui.ai.waveform.gapPlay'), () => play(view, row, gap.start, gap.end, true)));
    if (!initial.gap) tools.append(button('arl-link', MAWE_I18N.t('ui.ai.waveform.delete'), () => change({ ...draft, gap: null })));
    else if (!row.local.retake) tools.append(button('arl-link', MAWE_I18N.t('ui.ai.waveform.range'), () => change({ ...draft, gap: { ...initial.gap, enabled: gap.enabled } })));
    panel.append(tools);
  }
  return panel;
}

export function renderLocalReview(container, rows, view, { change, sync, busy, filter, redraw }) {
  const bar = node('div', 'arl-bar'), list = node('div', 'arl-list'), footer = node('div', 'arl-footer');
  const categories = new Set(rows.map(row => row.local?.category || '校对'));
  for (const kind of ['', ...categories]) {
    const count = rows.filter(r => !kind || r.local?.category === kind).length;
    const btn = button('arl-link', (kind ? categoryLabel(kind) : MAWE_I18N.t('ui.all')) + ' ' + count, () => filter(kind));
    btn.setAttribute('aria-pressed', String((view.category || '') === kind));
    bar.append(btn);
  }
  const visible = rows.filter(r => !view.category || r.local?.category === view.category);

  const history = view.history ??= [];
  function remember(row) {
    history.push({ id: row.id, checked: row.checked, draft: row.local.draft, decision: row.local.decision });
    if (history.length > 80) history.shift();
  }
  function activate(row) {
    stopReviewAudio(view);
    view.current = row?.id ?? null;
    redraw();
    if (row) container.querySelector('.arl-active')?.scrollIntoView({ block: 'nearest' });
  }
  if (!visible.length) list.append(node('p', 'aim-note', MAWE_I18N.t('ui.ai.review.empty')));
  const current = visible.find(r => r.id === view.current);
  const index = visible.indexOf(current);
  const step = n => activate(visible[index < 0 ? (n > 0 ? 0 : visible.length - 1) : index + n] || current);
  function decide(yes) {
    if (!current || current.conflict) return;
    remember(current);
    current.checked = yes;
    current.local.decision = yes ? 'yes' : 'no';
    const next = visible.slice(index + 1).find(r => !r.conflict);
    activate(next || current);
  }
  function undo() {
    const item = history.pop(), row = visible.find(r => r.id === item?.id);
    if (!row) return;
    change(row, item.draft);
    row.checked = item.checked && !row.conflict;
    row.local.decision = item.decision;
    activate(row);
  }
  for (const row of visible) {
    const work = row.local, active = row === current;
    const group = node('section', 'arl-row' + (active ? ' arl-active' : ''));
    const head = button('arl-head', '', () => { if (!active) activate(row); });
    head.setAttribute('aria-expanded', String(active));
    const meta = node('span', 'arl-meta');
    meta.append(node('b', '', '#' + (row.index + 1)), node('span', '', categoryLabel(work.category)), node('time', '', timestamp(row.start)));
    const line = node('span', 'arl-line');
    preview(line, row, work.draft);
    const state = node('span', 'arl-status');
    function status() {
      group.classList.toggle('arl-yes', !row.conflict && row.checked);
      state.textContent = row.conflict ? MAWE_I18N.t('ui.unavailable') : row.checked ? MAWE_I18N.t('ui.ai.waveform.selected')
        : work.decision === 'no' ? MAWE_I18N.t('ui.ai.waveform.keep') : MAWE_I18N.t('ui.ai.waveform.pending');
    }

    status();
    head.append(meta, line, state);
    group.append(head);
    if (active) {
      if (row.reason) group.append(node('div', 'arl-warning', MAWE_I18N.feedback(row.reason)));
      if (!work.marker && (!row.conflict || row.draftInvalid || row.reason === '没有变化')) {
        group.append(detail(row, line, view, (next, inline = false) => {
          if (busy) return;
          stopReviewAudio(view);
          if (next !== work.draft) {
            remember(row);
            change(row, next);
            row.checked = false;
            work.decision = '';
          }
          if (inline) {
            status(); sync();
            footer.querySelector('.arl-undo').disabled = false;
          } else redraw();
        }));
      }
    }
    list.append(group);
  }
  const controls = [
    ['w', MAWE_I18N.t('ui.ai.waveform.previous'), () => step(-1), index === 0],
    ['s', MAWE_I18N.t('ui.ai.waveform.next'), () => step(1), index === visible.length - 1],
    ['', MAWE_I18N.t('ui.undo.2'), undo, !visible.some(r => r.id === history.at(-1)?.id)],
    ['r', MAWE_I18N.t('ui.ai.waveform.keep'), () => decide(false), !current || current.conflict],
    ['g', MAWE_I18N.t('ui.ai.waveform.accept'), () => decide(true), !current || current.conflict],
  ];
  const shortcuts = {};
  for (const [key, label, run, disabled] of controls) {
    const btn = button(key === 'g' ? 'primary' : key ? '' : 'arl-undo', label, run);
    btn.disabled = !!disabled;
    if (key) {
      btn.prepend(node('kbd', '', key.toUpperCase()));
      btn.setAttribute('aria-keyshortcuts', key.toUpperCase());
      shortcuts[key] = () => btn.click();
    }
    footer.append(btn);
  }
  view.localKey = event => {
    if (event.type !== 'keydown' || event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target.matches('.arl-handle,.arl-edge') && ['ArrowLeft','ArrowRight'].includes(event.key)) {
      event.target.onkeydown?.(event);
      return;
    }
    if (event.repeat || event.altKey) return;
    if (event.target.matches('[data-review-edit]') && ['Escape','Enter'].includes(event.key)) {
      event.target.onkeydown?.(event);
      return;
    }
    if (event.target.closest('input,textarea,select,[contenteditable]')) return;
    const run = event.key === 'Escape' && current ? () => activate(null) : event.key.toLowerCase() === 'f'
      ? () => container.querySelector('.arl-listen')?.click() : shortcuts[event.key.toLowerCase()];
    if (run) { event.preventDefault(); run(); }
  };
  container.onclick = e => {
    if (current && e.target.isConnected && !e.target.closest('.arl-row, button, label')) activate(null);
  };
  container.setAttribute('data-ai-preview-content', '');
  container.inert = busy;
  container.replaceChildren(bar, list, footer);
  const dialog = container.closest('dialog');
  if (dialog?.open && !busy && !dialog.contains(document.activeElement)) {
    container.tabIndex = -1;
    container.focus({ preventScroll: true });
  }
}
