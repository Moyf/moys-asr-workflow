import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { changeCut, editPart, readSource } from './editor-ai-local-plan.js';
import { clock, paintAiChanges, stopReviewAudio } from './editor-ai-manuscript.js';

const tr = (zh, en) => MAWE_I18N.language === 'en' ? en : MAWE_I18N.translateText(zh);
const kinds = { '断句': 'Segmentation', '校对': 'Corrections', '关键词加粗': 'Emphasis', '口播清理': 'Speech cleanup', '标记': 'Markers' };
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
  const gap = row.local.draft.gap;
  stopReviewAudio(view);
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
  if (work.marker) line.textContent = row.after;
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
  if (gap?.enabled) line.append(node('small', 'arl-tag', tr('移除声音', 'Skip') + ' · ' + ((gap.end - gap.start) / 1000).toFixed(2) + ' s'));
}

function detail(row, line, view, change) {
  const { initial, originals } = row.local;
  let { draft } = row.local;
  let { parts } = draft;
  const { gap } = draft;
  const panel = node('div', 'arl-detail');
  const head = node('div', 'arl-tools'), note = node('span', 'arl-note');
  const normal = parts.some(p => p.unmapped) ? tr('字词未能对齐，保留原时间，请复听。', 'Word timing retained. Check audio.')
    : row.local.reason || tr('点文字编辑，点时长复听。双击波形增删断点，Alt 拖动微调。', 'Edit text or click a duration to listen. Double-click to split/join. Alt-drag to fine-tune.');
  note.textContent = normal;
  head.append(note);
  if (!gap) head.append(button('arl-link', tr('＋ 空隙', '+ Gap'), () => {
    const center = parts.length > 1 ? parts[0].end : Math.round((row.start + row.end) / 2);
    change({ ...draft, gap: { start: Math.max(row.start, center - 150), end: Math.min(row.end, center + 150), enabled: true } });
  }));
  const reset = button('arl-link', tr('恢复 AI 建议', 'Reset to AI'), () => change(initial));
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
      listen.title = tr('单独复听', 'Listen to this cue');
      const text = button('arl-text', '', () => {
        const field = node('textarea', 'arl-input');
        field.rows = 1;
        field.value = part.text;
        field.maxLength = 4000;
        field.setAttribute('aria-label', tr('编辑分句', 'Edit cue') + ' ' + (index + 1));
        text.replaceWith(field);
        field.focus();
        let next = part;
        function update() {
          next = editPart(part, field.value);
          field.setAttribute('aria-invalid', String(!next));
          note.textContent = !next ? tr('请保留文字并补齐 ** 标记。', 'Keep text and pair the ** delimiters.')
            : tr('用 **文字** 加粗 · 回车保存 · Esc 取消', 'Use **bold** · Enter to save · Esc to cancel');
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
      text.title = tr('点击编辑源文本', 'Edit source text');
      formatted(text, part.text);
      chip.append(listen, text);
      chips.append(chip);
    });
    chips.scrollLeft = scroll;
  }
  paintChips(parts);
  const deck = node('div', 'arl-deck'), wave = node('div', 'arl-wave');
  const canvas = node('canvas');
  if (!draw(canvas, row)) wave.append(node('span', 'arl-noaudio', tr('暂无波形', 'No waveform')));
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
    const label = edge ? tr(edge === 'start' ? '空隙起点' : '空隙终点', edge === 'start' ? 'Gap start' : 'Gap end') : tr('断点', 'Cut') + ' ' + (index + 1);
    const el = button(edge ? 'arl-edge ' + edge : 'arl-handle', '', event => {
      if (!edge && !event.detail) remove();
    });
    el.style.left = pct(time);
    el.setAttribute('aria-label', label + ' ' + timestamp(time));
    el.title = label + ' · ' + timestamp(time);
    function remove() {
      const updated = changeCut(parts, index, null);
      if (updated) change({ ...draft, parts: updated });
      else note.textContent = tr('无法安全合并字词时间码。', 'Cannot safely combine word timings.');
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
      if (next) change(next);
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
      if (!next) { note.textContent = tr('此处没有可用的词边界。', 'No suitable word boundary.'); return; }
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
    handle(gap.start, -1, 'start'); handle(gap.end, -1, 'end');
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
    if (event.target.closest('button')) return;
    const ms = position(event);
    const index = parts.findIndex(p => ms > p.start && ms < p.end);
    const updated = changeCut(parts, index, ms, event.altKey, true);
    if (updated) change({ ...draft, parts: updated });
    else note.textContent = tr('这里无法安全拆分，请检查字词时间。', 'Cannot split here. Check timed words.');
  };
  const listen = button('arl-listen', tr('复听 F', 'Play F'), () => {
    if (view.listening === row.id && MaweMediaPlayback.isAuditioning) stopReviewAudio(view);
    else play(view, row);
  });
  deck.append(listen, wave);
  panel.append(head, chips, deck);
  if (gap) {
    const tools = node('div', 'arl-tools'), label = node('label'), check = node('input');
    check.type = 'checkbox'; check.checked = gap.enabled;
    check.onchange = () => change({ ...draft, gap: { ...gap, enabled: check.checked } });
    label.append(check, tr('移除声音（添加空隙）', 'Remove audio (add gap)'));
    tools.append(label, interval, button('arl-link', tr('只听空隙', 'Play gap'), () => play(view, row, gap.start, gap.end, true)));
    if (!initial.gap) tools.append(button('arl-link', tr('删除空隙', 'Delete gap'), () => change({ ...draft, gap: null })));
    else tools.append(button('arl-link', tr('恢复范围', 'Reset range'), () => change({ ...draft, gap: { ...initial.gap, enabled: gap.enabled } })));
    panel.append(tools);
  }
  return panel;
}

export function renderLocalReview(container, rows, view, { change, sync, busy, filter, redraw }) {
  const bar = node('div', 'arl-bar'), list = node('div', 'arl-list'), footer = node('div', 'arl-footer');
  const categories = new Set(rows.map(row => row.local?.category || '校对'));
  for (const kind of ['', ...categories]) {
    const count = rows.filter(r => !kind || r.local?.category === kind).length;
    const btn = button('arl-link', (kind ? tr(kind, kinds[kind]) : tr('全部', 'All')) + ' ' + count, () => filter(kind));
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
  if (!visible.length) list.append(node('p', 'aim-note', tr('当前没有可显示的建议。', 'No suggestions to show.')));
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
    meta.append(node('b', '', '#' + (row.index + 1)), node('span', '', tr(work.category, kinds[work.category])), node('time', '', timestamp(row.start)));
    const line = node('span', 'arl-line');
    preview(line, row, work.draft);
    const state = node('span', 'arl-status');
    function status() {
      group.classList.toggle('arl-yes', !row.conflict && row.checked);
      state.textContent = row.conflict ? tr('不可应用', 'Unavailable') : row.checked ? tr('✓ 已选用', '✓ Selected')
        : work.decision === 'no' ? tr('保留原句', 'Original') : tr('待核验', 'Pending');
    }

    status();
    head.append(meta, line, state);
    group.append(head);
    if (active) {
      if (row.reason) group.append(node('div', 'arl-warning', row.reason));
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
    ['w', tr('上一组', 'Previous'), () => step(-1), index === 0],
    ['s', tr('下一组', 'Next'), () => step(1), index === visible.length - 1],
    ['', tr('撤销', 'Undo'), undo, !visible.some(r => r.id === history.at(-1)?.id)],
    ['r', tr('保留原句', 'Keep original'), () => decide(false), !current || current.conflict],
    ['g', tr('选用并继续', 'Select & next'), () => decide(true), !current || current.conflict],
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
    if (event.type !== 'keydown' || event.isComposing || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.target.matches('[data-review-edit],.arl-handle,.arl-edge') && ['Escape','Enter','ArrowLeft','ArrowRight'].includes(event.key)) {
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
