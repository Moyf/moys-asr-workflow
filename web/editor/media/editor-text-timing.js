import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweShortcuts } from '../cues/editor-shortcuts.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweSettings } from '../state/editor-settings.js';
import { MaweFloatingPanel } from '../ui/editor-floating-panel.js';
import { MaweHint } from '../ui/editor-hint.js';

export let MaweTextTiming;

export function initMaweTextTiming() {
  const byId = id => document.getElementById(id);
  const panel = byId('text-timing-panel');
  const footer = panel.querySelector('.text-timing-footer span');
  const undo = MaweShortcuts.commands.find(entry => entry.id === 'undo');
  const input = /** @type {HTMLTextAreaElement} */ (byId('text-timing-input'));
  const toggle = /** @type {HTMLButtonElement} */ (byId('text-timing-toggle'));
  const toggleLabel = byId('text-timing-toggle-label');
  const toggleHint = byId('text-timing-toggle-hint');
  const split = /** @type {HTMLButtonElement} */ (byId('text-timing-split'));
  const badge = byId('text-timing-badge');
  const stageLabel = byId('text-timing-stage-label');
  const nextText = byId('text-timing-next-text');
  const progressFill = byId('text-timing-progress-fill');
  const queueHint = byId('text-timing-queue-hint');
  const status = byId('text-timing-status');
  const history = byId('text-timing-history');
  const preview = byId('text-timing-pointer');
  const waveform = byId('waveform-scroll');
  let lines = [];
  let cursor = 0;
  let session = 0;
  let armed = false;
  const placed = [];

  function current() {
    return armed && cursor < lines.length ? { session, index: cursor, text: lines[cursor] } : null;
  }

  function render() {
    const active = Boolean(current());
    const remaining = Math.max(0, lines.length - cursor);
    const state = !lines.length ? 'empty' : remaining === 0 ? 'done' : active ? 'armed' : 'ready';
    const shortcut = MaweShortcuts.bindings(undo).map(MaweShortcuts.displayChord).join(' / ');
    footer.textContent = shortcut
      ? MAWE_I18N.t('ui.drag.to.place.shortcut.undo.esc.close').replace('{shortcut}', shortcut)
      : MAWE_I18N.t('ui.drag.to.place.undo.button.esc.close');
    panel.dataset.state = state;
    input.readOnly = active;
    toggle.disabled = remaining === 0;
    split.disabled = active || !input.value.trim();
    toggle.setAttribute('aria-pressed', String(active));
    if (toggleLabel) toggleLabel.textContent = (active ? MAWE_I18N.t('ui.pause.continuous.input') : MAWE_I18N.t('ui.start.continuous.input'));
    else toggle.textContent = (active ? MAWE_I18N.t('ui.pause.continuous.input') : MAWE_I18N.t('ui.start.continuous.input'));
    if (toggleHint) {
      toggleHint.textContent = state === 'done'
        ? (shortcut
          ? MAWE_I18N.t('ui.press.shortcut.to.undo.or.paste.a.new.script').replace('{shortcut}', shortcut)
          : MAWE_I18N.t('ui.click.the.undo.button.to.undo.or.paste.a.new'))
        : (active ? MAWE_I18N.t('ui.pause.to.edit.the.remaining.script') : MAWE_I18N.t('ui.drag.on.the.waveform.to.time.each.line'));
    }
    if (badge) {
      badge.textContent = (state === 'armed' ? MAWE_I18N.t('ui.live')
          : state === 'done' ? MAWE_I18N.t('ui.done.3')
            : state === 'ready' ? MAWE_I18N.t('ui.ready')
              : MAWE_I18N.t('ui.waiting'));
    }
    if (stageLabel) {
      stageLabel.textContent = (state === 'armed' ? MAWE_I18N.t('ui.up.next')
          : state === 'done' ? MAWE_I18N.t('ui.all.lines.placed')
            : state === 'ready' ? MAWE_I18N.t('ui.next.line')
              : MAWE_I18N.t('ui.prepare.script'));
    }
    if (nextText) {
      const head = lines[cursor] || '';
      if (head) {
        nextText.textContent = head;
        nextText.title = head;
      } else {
        nextText.textContent = (state === 'done' ? MAWE_I18N.t('ui.all.queued.lines.are.placed.undo.to.adjust.or.paste') : MAWE_I18N.t('ui.paste.a.multi.line.script.below.then.drag.on.the'));
        nextText.removeAttribute('title');
      }
    }
    if (progressFill) {
      const pct = lines.length ? Math.round((cursor / lines.length) * 100) : 0;
      progressFill.style.width = `${pct}%`;
    }
    if (queueHint) {
      queueHint.textContent = (active ? MAWE_I18N.t('ui.locked.pause.to.edit') : MAWE_I18N.t('ui.blank.lines.skipped'));
    }
    status.textContent = remaining > 0
      ? `${MAWE_I18N.t('ui.left.2')} ${remaining} / ${lines.length}`
      : lines.length
        ? `${cursor} / ${lines.length}`
        : MAWE_I18N.t('ui.0.lines');
    waveform.classList.toggle('text-timing-active', active);
    if (!active) preview.hidden = true;
    if (!preview.hidden) showTextPreview();
  }

  function showTextPreview() {
    const text = lines[cursor] || '';
    const characters = [...text];
    preview.textContent = characters.length > 12 ? `${characters.slice(0, 12).join('')}…` : text;
  }

  function updateQueue() {
    input.value = lines.slice(cursor).join('\n');
    input.scrollTop = 0;
    render();
  }

  function renderHistory() {
    history.replaceChildren(...placed.slice(-3).reverse().map(text => {
      const item = document.createElement('li');
      item.textContent = text;
      item.title = text;
      return item;
    }));
  }

  function pause() {
    if (armed) MaweCoreState.waveformEditor?.cancelCueDrag({ textTimingOnly: true });
    armed = false;
    render();
  }

  const controller = MaweFloatingPanel.createFloatingPanel({
    panel,
    dragHandle: byId('text-timing-header'),
    manageButton: byId('text-timing-manage'),
    positionKey: 'moy.asr.editor.textTimingPanelPosition.v1',
    onOpen: () => requestAnimationFrame(() => {
      if (controller.isOpen()) {
        // 完成态把默认撤销交给编辑器；用户点进文本框仍能使用原生文本编辑。
        if (lines.length > 0 && cursor === lines.length) MaweCoreState.waveformEditor?.focusWaveform();
        else input.focus({ preventScroll: true });
        controller.reclamp();
      }
    }),
    onClose: pause,
  });
  byId('text-timing-close').addEventListener('click', controller.close);
  function draftLines(text) {
    return text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean);
  }

  function replaceDraft(nextLines) {
    MaweCoreState.waveformEditor?.cancelCueDrag({ textTimingOnly: true });
    session += 1;
    armed = false;
    lines = nextLines;
    cursor = 0;
  }

  input.addEventListener('input', () => {
    const nextLines = draftLines(input.value);
    // 原生撤销可能产生 input 事件，但没有改变待打轴的内容。
    if (nextLines.length !== lines.length - cursor || nextLines.some((line, index) => line !== lines[cursor + index])) {
      replaceDraft(nextLines);
    }
    render();
  });
  split.addEventListener('click', () => {
    const symbols = new Set(MaweSettings.EDITOR_SETTINGS.splitTrimSymbols);
    if (!symbols.size) {
      MaweHint.flashHint(MAWE_I18N.t('ui.choose.punctuation.to.trim.in.editor.settings.split.merge.first'), 'warning');
      return;
    }
    const digit = /[0-9]/u;
    const nextText = input.value.replace(/./gu, (character, offset, text) => {
      if (!symbols.has(character)) return character;
      // The shared defaults include ASCII comma and period. Leave them
      // inside numbers, such as prices and version strings.
      if ((character === '.' || character === ',')
        && digit.test(text.charAt(offset - 1)) && digit.test(text.charAt(offset + 1))) return character;
      return '\n';
    });
    if (nextText === input.value) return;
    replaceDraft(draftLines(nextText));
    updateQueue();
  });
  toggle.addEventListener('click', () => {
    if (current()) {
      pause();
      return;
    }
    const editor = MaweCoreState.waveformEditor;
    if (!editor?.durationMs) {
      MaweHint.flashHint(MAWE_I18N.t('ui.open.a.timeline.first'), 'warning');
      return;
    }
    armed = true;
    updateQueue();
    editor.focusWaveform();
  });
  waveform.addEventListener('pointermove', event => {
    if (!current() || !document.elementFromPoint(event.clientX, event.clientY)?.closest('.waveform-row')) {
      preview.hidden = true;
      return;
    }
    if (preview.hidden) showTextPreview();
    preview.hidden = false;
    preview.style.left = `${Math.max(4, Math.min(event.clientX + 14, window.innerWidth - preview.offsetWidth - 4))}px`;
    preview.style.top = `${Math.max(4, event.clientY - preview.offsetHeight - 12)}px`;
  });
  waveform.addEventListener('pointerleave', () => { preview.hidden = true; });
  window.addEventListener('blur', () => { preview.hidden = true; });
  document.addEventListener('mawe:languagechange', render);
  document.addEventListener('mawe:shortcutchange', render);

  MaweTextTiming = Object.freeze({
    current,
    consume(entry) {
      if (entry.session !== session || entry.index !== cursor) return;
      placed.push(entry.text);
      cursor += 1;
      updateQueue();
      renderHistory();
    },
    restore(entry, direction) {
      if (!entry) return;
      if (direction === 'undo') placed.pop();
      else placed.push(entry.text);
      if (entry.session === session) {
        cursor = direction === 'undo' ? entry.index : entry.index + 1;
        updateQueue();
      }
      renderHistory();
    },
    reset() {
      pause();
      controller.close();
      session += 1;
      cursor = 0;
      lines = [];
      placed.length = 0;
      updateQueue();
      renderHistory();
    },
  });
  render();
}
