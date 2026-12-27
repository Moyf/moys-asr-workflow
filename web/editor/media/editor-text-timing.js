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
  const translate = text => MAWE_I18N?.translateText(text) ?? text;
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
      ? translate('左键拖动划出时间 · {shortcut} 撤销 · Esc 关闭').replace('{shortcut}', shortcut)
      : translate('左键拖动划出时间 · 撤销按钮 · Esc 关闭');
    panel.dataset.state = state;
    input.readOnly = active;
    toggle.disabled = remaining === 0;
    split.disabled = active || !input.value.trim();
    toggle.setAttribute('aria-pressed', String(active));
    if (toggleLabel) toggleLabel.textContent = translate(active ? '暂停连续输入' : '开始连续输入');
    else toggle.textContent = translate(active ? '暂停连续输入' : '开始连续输入');
    if (toggleHint) {
      toggleHint.textContent = state === 'done'
        ? (shortcut
          ? translate('可按 {shortcut} 撤销最后一句或粘贴新文稿').replace('{shortcut}', shortcut)
          : translate('可点击撤销按钮撤销最后一句或粘贴新文稿'))
        : translate(active ? '点击暂停后可继续编辑文稿' : '在波形上左键拖动划出时间');
    }
    if (badge) {
      badge.textContent = translate(
        state === 'armed' ? '打轴中'
          : state === 'done' ? '已完成'
            : state === 'ready' ? '就绪'
              : '待粘贴',
      );
    }
    if (stageLabel) {
      stageLabel.textContent = translate(
        state === 'armed' ? '即将上屏'
          : state === 'done' ? '全部打轴完成'
            : state === 'ready' ? '下一句'
              : '准备文稿',
      );
    }
    if (nextText) {
      const head = lines[cursor] || '';
      if (head) {
        nextText.textContent = head;
        nextText.title = head;
      } else {
        nextText.textContent = translate(
          state === 'done' ? '当前队列已全部上屏，可撤销调整或粘贴新文稿' : '在下方粘贴多行文稿，开启后拖动波形即可依次上屏',
        );
        nextText.removeAttribute('title');
      }
    }
    if (progressFill) {
      const pct = lines.length ? Math.round((cursor / lines.length) * 100) : 0;
      progressFill.style.width = `${pct}%`;
    }
    if (queueHint) {
      queueHint.textContent = translate(active ? '队列锁定 · 暂停可编辑' : '空行自动跳过');
    }
    status.textContent = remaining > 0
      ? `${translate('剩余')} ${remaining} / ${lines.length}`
      : lines.length
        ? `${cursor} / ${lines.length}`
        : translate('0 行');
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
      MaweHint.flashHint('请先在全局设置的「拆分合并」中配置要移除的标点符号', 'warning');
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
      MaweHint.flashHint('请先打开可用的时间轴', 'warning');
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
