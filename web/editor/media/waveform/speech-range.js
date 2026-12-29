import { writeEditorPreference } from '../../boot/editor-preferences.js';
// A range belongs to the current source and never changes the project on its own.
const modeKey = 'mawe.waveform.dragMode.v1';
let dragMode = 'move';
let selection = null;
let cancelDrag = null;
let currentWave = null;

export function speechRange() {
  return selection && { ...selection };
}

export function paintSpeechRange(wave) {
  if (!selection && currentWave !== wave) return;
  for (const row of wave.renderedRows || []) {
    let shade = row.querySelector('.waveform-speech-selection');
    const left = Number(row.dataset.startMs);
    const right = Number(row.dataset.endMs);
    if (!selection || selection.endMs <= left || selection.startMs >= right || !(right > left)) {
      shade?.remove();
      continue;
    }
    if (!shade) {
      shade = document.createElement('div');
      shade.className = 'waveform-speech-selection';
      shade.setAttribute('aria-hidden', 'true');
      row.append(shade);
    }
    const span = right - left;
    shade.style.left = Math.max(0, (selection.startMs - left) * 100 / span) + '%';
    shade.style.right = Math.max(0, (right - selection.endMs) * 100 / span) + '%';
  }
}

function update(value) {
  selection = value;
  if (currentWave) paintSpeechRange(currentWave);
  const actions = document.getElementById('speech-range-actions');
  if (actions) actions.hidden = !value;
  const duration = document.getElementById('speech-range-duration');
  if (duration) duration.textContent = value ? ((value.endMs - value.startMs) / 1000).toFixed(2) + ' s' : '';
}

export function clearSpeechRange() {
  cancelDrag?.();
  update(null);
  currentWave = null;
}

export function wireSpeechRange() {
  const controls = /** @type {NodeListOf<HTMLSelectElement>} */ (document.querySelectorAll('[data-waveform-drag-mode]'));
  const sync = (mode) => {
    dragMode = ['range', 'none'].includes(mode) ? mode : 'move';
    controls.forEach(control => { control.value = dragMode; });
    if (dragMode !== 'range') clearSpeechRange();
  };
  try { sync(localStorage.getItem(modeKey)); } catch { sync('move'); }
  controls.forEach(control => control.addEventListener('change', () => {
    sync(control.value);
    try { writeEditorPreference(modeKey, dragMode); } catch { /* Session only. */ }
  }));
  document.getElementById('speech-range-clear')?.addEventListener('click', clearSpeechRange);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || (!selection && !cancelDrag) || document.querySelector('dialog[open]')
        || (/** @type {Element} */ (event.target))?.closest?.('input,textarea,select,[contenteditable="true"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (cancelDrag) cancelDrag();
    else clearSpeechRange();
  }, true);
}

// Click remains a seek in every mode. In "none" and "range", wait until pointerup
// to distinguish a click from a drag before committing any edit or seeking.
export function handleSpeechDrag(wave, event, row, geometry, clearSelection = true) {
  if (dragMode === 'move' || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isPrimary === false) return false;
  cancelDrag?.();
  const rangeMode = dragMode === 'range';
  const original = selection;
  const pointer = event.pointerId;
  const start = Math.max(0, Math.min(wave.durationMs, Math.round(wave.pointerTimeMs(event, row, geometry))));
  let moved = false;
  const cleanup = () => {
    cancelDrag = null;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('blur', cancel);
    try { row.releasePointerCapture?.(pointer); } catch { /* Detached row. */ }
  };
  const cancel = (e = null) => {
    if (e && e.pointerId != null && e.pointerId !== pointer) return;
    cleanup();
    update(original);
  };
  const move = e => {
    if (e.pointerId !== pointer) return;
    if (!moved && Math.hypot(e.clientX - event.clientX, e.clientY - event.clientY) < 4) return;
    moved = true;
    if (!rangeMode) return;
    const target = wave.rowAtPointerY(e.clientY) || row;
    const ms = wave.pointerTimeMs(e, target, target === row ? geometry : wave.captureRowGeometry(target));
    const end = Math.max(0, Math.min(wave.durationMs, Math.round(ms)));
    if (!Number.isFinite(start + end)) return;
    currentWave = wave;
    update(start === end ? null : { startMs: Math.min(start, end), endMs: Math.max(start, end) });
  };
  const up = e => {
    if (e.pointerId !== pointer) return;
    move(e);
    cleanup();
    if (moved) return;
    clearSpeechRange();
    if (clearSelection) wave.options.clearSelection?.();
    wave.seekFromPointer(event, row, false, geometry);
  };
  cancelDrag = cancel;
  try { row.setPointerCapture?.(pointer); } catch { /* Window listeners still track the pointer. */ }
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
  window.addEventListener('blur', cancel);
  return true;
}
