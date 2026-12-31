import { applySearch } from './editor-search.js';
import { applyCharCount, setTextHtml } from './editor-cue-elements.js';
import { scrollCueToCenter } from './editor-cue-list-anchor.js';
import { getCurrentCuePanelTarget, setCurrentCuePanelExtensionIndex, updateCuePanelMetrics } from './editor-cue-panel.js';
import { hideCueSplitPreview, scheduleCueSplitPreview } from './editor-nav-preview.js';
import { captureBoundSelectionHint, selectExtensionRange, selectOnlyExtension, toggleExtensionSelection } from './editor-selection.js';
import { toggleDisabled } from './editor-sticker-picker.js';
import { seekFromWaveform } from './editor-text-cleanup.js';
import { syncTextChange } from './editor-word-timing.js';

// 行内编辑：主/副字幕就地编辑状态机与光标定位。
// 状态由 MaweState 持有；保留旧接口供尚未迁移的消费者使用，外部仅经
// window.MaweInlineEdit 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。
// 行内编辑：主/副字幕就地编辑状态机与光标定位。 ESM init 模块：initMaweInlineEdit 在原清单位次执行原 IIFE 体（挂
// 状态由 MaweState 持有；保留旧接口供尚未迁移的消费者使用，外部仅经
// window.MaweInlineEdit 冻结门面访问（可变状态为访问器属性，赋值语义不变）。
// 清单位置在 editor.js 之前；editor.js 全局仅在延迟执行的回调中访问。

// window.MaweInlineEdit 冻结门面——classic 侧出接口）；底部具名导出经门面在调用时转发，
// 兄弟模块可静态 import。
export function initMaweInlineEdit() {
(function initMaweInlineEdit(global) {
  'use strict';

  function deferCaretPlacement(textEl, applyCaret) {
    // A new user action owns the caret, even if the native double-click repair
    // timer has not run yet. Observe capture phase before keyboard guards.
    const root = textEl.ownerDocument;
    const events = ['beforeinput', 'keydown', 'pointerdown'];
    let untouched = true;
    const cancel = () => { untouched = false; };
    events.forEach(type => root.addEventListener(type, cancel, { once: true, capture: true }));
    setTimeout(() => {
      events.forEach(type => root.removeEventListener(type, cancel, true));
      if (untouched) applyCaret();
    }, 0);
  }



  // === 编辑 ===







  function startExtensionEdit(
    el,
    index,
    track = MaweMultiSubtitleCore.getActiveExtensionTrack(),
    clickX,
    clickY,
    { deferCaret = false } = {},
  ) {
    if (!el || !track?.segments?.[index]) return;
    hideCueSplitPreview();
    if (MaweState.editing.editingState) finishEdit(true);
    if (MaweState.editing.extensionEditingState) finishExtensionEdit(true);
    setCurrentCuePanelExtensionIndex(index, track);
    const textEl = el.querySelector('.text') || el;
    const segment = track.segments[index];
    let caretCharOffset = null;
    if (typeof clickX === 'number' && typeof clickY === 'number') {
      caretCharOffset = caretCharFromPoint(textEl, clickX, clickY);
    }
    const session = {
      el, index, trackId: track.id, textEl, original: segment.text || '', caretCharOffset,
    };
    MaweState.editing.extensionEditingState = session;
    el.classList.add('editing');
    textEl.setAttribute('contenteditable', 'plaintext-only');
    textEl.innerText = segment.text || '';
    textEl.focus();
    const applyCaret = () => {
      if (MaweState.editing.extensionEditingState !== session) return;
      const selection = window.getSelection();
      selection.removeAllRanges();
      if (caretCharOffset !== null && textEl.firstChild) {
        const range = document.createRange();
        const node = textEl.firstChild;
        const pos = Math.max(0, Math.min(caretCharOffset, node.textContent.length));
        range.setStart(node, pos);
        range.setEnd(node, pos);
        selection.addRange(range);
        return;
      }
      const range = document.createRange();
      range.selectNodeContents(textEl);
      selection.addRange(range);
    };
    applyCaret();
    if (deferCaret) deferCaretPlacement(textEl, applyCaret);
  }



  function syncCuePanelAfterInlineEdit(kind, index, trackId = null) {
    const target = getCurrentCuePanelTarget();
    if (!target || target.kind !== kind || target.index !== index) return;
    if (kind === 'extension' && target.trackId !== trackId) return;
    if (MaweDom.cuePanelText && document.activeElement !== MaweDom.cuePanelText) {
      MaweDom.cuePanelText.value = target.segment?.text || '';
      if (kind === 'extension') updateCuePanelMetrics(target);
    }
  }



  function finishExtensionEdit(save) {
    if (!MaweState.editing.extensionEditingState) return;
    const { el, index, trackId, textEl, original } = MaweState.editing.extensionEditingState;
    const track = MaweMultiSubtitleCore.getExtensionTrack(trackId);
    const segment = track?.segments?.[index];
    textEl.removeAttribute('contenteditable');
    el.classList.remove('editing');
    if (segment && save) {
      const nextText = textEl.innerText.replace(/\r\n?/g, '\n').trimEnd();
      if (nextText !== original) {
        MaweCommands.run('编辑副字幕', () => {
          segment.text = nextText;
          segment._dirty = true;
          MaweMultiSubtitleCore.markMultiSubtitleDirty();

        });
        applySearch(MaweDom.searchEl.value, { refreshText: false });
        MaweExportSrt.updateSubtitleExportUi();
      }
    }
    if (segment) {
      setTextHtml(textEl, segment.text || '', MaweDom.searchEl.value);
      applyCharCount(
        el.querySelector('.charcount'),
        segment.text || '',
        MaweMultiSubtitleCore.getExtensionSubtitleSplitMode(track, segment),
      );
    }
    MaweCoreState.waveformEditor?.refreshExtensionCueLabel(index, trackId);
    syncCuePanelAfterInlineEdit('extension', index, trackId);
    MaweState.editing.extensionEditingState = null;
    MaweViewUpdates.invalidate({ preview: 'refresh' });
  }



  function bindExtensionCueEvents(el, index, track = MaweMultiSubtitleCore.getActiveExtensionTrack(), dualRow = null) {
  if (!el || !track?.segments?.[index]) return;
  let pointerDown = null;
  el.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || (MaweState.editing.extensionEditingState?.el === el)) return;
    event.stopPropagation();
    if (event.altKey) {
      event.preventDefault();
      toggleDisabled([index], track);
      pointerDown = null;
      return;
    }
    pointerDown = { x: event.clientX, y: event.clientY,
      boundHint: captureBoundSelectionHint('extension', index, event, track) };
    if (event.shiftKey && MaweSelection.lastClickedExtensionIdx >= 0) selectExtensionRange(MaweSelection.lastClickedExtensionIdx, index);
    else if (event.ctrlKey || event.metaKey) toggleExtensionSelection(index);
    else selectOnlyExtension(index);
    MaweSelection.lastClickedExtensionIdx = index;
  });
  el.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!pointerDown) return;
    const boundHint = pointerDown.boundHint;
    pointerDown = null;
    if (event.isTrusted) boundHint?.();
    const segment = track.segments[index];
    const previousSuppress = MawePlaybackLoop.suppressCueListAutoScroll;
    // 副字幕点击后 seek 会同步刷新主字幕 active 状态；这次刷新不能把
    // 列表从刚点击的副字幕行再次滚到对应的主字幕行。
    MawePlaybackLoop.suppressCueListAutoScroll = true;
    try {
      MaweCoreState.waveformEditor?.revealTime(segment.start, true);
      if (MaweSettings.EDITOR_SETTINGS.clickBehavior !== 'select-only') {
        seekFromWaveform(segment.start / 1000, { mouseClick: true });
      }
    } finally {
      MawePlaybackLoop.suppressCueListAutoScroll = previousSuppress;
    }
    if (MaweSettings.EDITOR_SETTINGS.cueListAutoScrollOnClick) {
      const currentRow = MaweCoreState.container.querySelector(
        `.multi-dual-cue[data-ext-idx="${index}"], .multi-extension-cue[data-ext-idx="${index}"]`,
      );
      scrollCueToCenter(currentRow || dualRow || el);
    }
  });
  el.addEventListener('pointermove', (event) => {
    event.stopPropagation();
    if (MaweState.editing.extensionEditingState?.el === el) {
      hideCueSplitPreview();
      return;
    }
    MaweNavPreview.cueListPointer = {
      kind: 'extension',
      idx: index,
      trackId: track.id,
      x: event.clientX,
      y: event.clientY,
    };
    scheduleCueSplitPreview(index, event.clientX, event.clientY, 'extension', track.id);
  });
  el.addEventListener('pointerleave', () => {
    if (MaweNavPreview.cueListPointer?.kind === 'extension'
        && MaweNavPreview.cueListPointer.idx === index
        && MaweNavPreview.cueListPointer.trackId === track.id) {
      MaweNavPreview.cueListPointer = null;
      hideCueSplitPreview();
    }
  });
  el.addEventListener('dblclick', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    startExtensionEdit(el, index, track, event.clientX, event.clientY, { deferCaret: true });
  });
  // 面板失焦会重绘双语行；鼠标按下时就失焦会让 Chromium 把右键菜单发给
  // 重绘前后的共同父节点（主字幕）。先确定副字幕目标，再提交旧面板。
  el.addEventListener('mousedown', (event) => {
    if (event.button === 2 && document.activeElement === MaweDom.cuePanelText) event.preventDefault();
  });
  el.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (document.activeElement === MaweDom.cuePanelText) {
      const target = track.segments[index];
      MaweDom.cuePanelText.blur();
      if (track !== MaweMultiSubtitleCore.getActiveExtensionTrack() || track.segments[index] !== target) return;
    }
    MaweContextMenus.showExtensionContextMenu(event.clientX, event.clientY, index, null, track);
  });
}



  function startEdit(el, idx, clickX, clickY, { deferCaret = false } = {}) {
    if (MaweState.editing.editingState) finishEdit(true);
    hideCueSplitPreview();
    const textEl = el.querySelector('.text');
    if (!textEl) return;
    const seg = MaweBoot.DATA.segments[idx];
    let caretCharOffset = null;
    if (typeof clickX === 'number' && typeof clickY === 'number') {
      caretCharOffset = caretCharFromPoint(textEl, clickX, clickY);
    }
    const session = { el, idx, textEl, original: seg.text };
    MaweState.editing.editingState = session;
    el.classList.add('editing');
    textEl.setAttribute('contenteditable', 'plaintext-only');
    textEl.innerText = seg.text;
    textEl.focus();
    const applyCaret = () => {
      if (MaweState.editing.editingState !== session) return;
      const sel = window.getSelection();
      sel.removeAllRanges();
      if (caretCharOffset !== null && textEl.firstChild) {
        const range = document.createRange();
        const node = textEl.firstChild;
        const pos = Math.max(0, Math.min(caretCharOffset, node.textContent.length));
        range.setStart(node, pos);
        range.setEnd(node, pos);
        sel.addRange(range);
      } else {
        const range = document.createRange();
        range.selectNodeContents(textEl);
        sel.addRange(range);
      }
    };
    // 浏览器可能在 dblclick 处理器返回后执行原生的“双击选词”，覆盖刚设置的光标。
    // 延后一轮事件循环，确保双击编辑最终落在鼠标对应的字符位置。
    // 先同步放置一次光标，让编辑状态立即可见；双击原生选词可能在事件返回后
    // 覆盖它，再用下一轮事件循环恢复到鼠标位置。
    applyCaret();
    if (deferCaret) deferCaretPlacement(textEl, applyCaret);
  }



  function setEditingCaretOffset(offset) {
    const textEl = MaweState.editing.editingState?.textEl;
    const node = textEl?.firstChild;
    if (!node || !Number.isFinite(offset)) return false;
    const pos = Math.max(0, Math.min(Math.round(offset), node.textContent.length));
    const range = document.createRange();
    range.setStart(node, pos);
    range.setEnd(node, pos);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    return true;
  }



  function caretOffsetInText(textEl) {
    if (!textEl) return null;
    const selection = window.getSelection();
    if (!selection?.rangeCount) return null;
    const range = selection.getRangeAt(0);
    if (!textEl.contains(range.startContainer) && range.startContainer !== textEl) return null;
    const preRange = range.cloneRange();
    preRange.selectNodeContents(textEl);
    preRange.setEnd(range.startContainer, range.startOffset);
    return preRange.toString().length;
  }



  function caretInfoFromPoint(root, x, y) {
    if (!root) return null;
    let range = null;
    if (document.caretRangeFromPoint) range = document.caretRangeFromPoint(x, y);
    else if (document.caretPositionFromPoint) {
      const pos = document.caretPositionFromPoint(x, y);
      if (pos) { range = document.createRange(); range.setStart(pos.offsetNode, pos.offset); }
    }
    if (!range || (!root.contains(range.startContainer) && range.startContainer !== root)) return null;
    const pre = document.createRange();
    pre.selectNodeContents(root);
    pre.setEnd(range.startContainer, range.startOffset);
    return { offset: pre.toString().length, rect: range.getBoundingClientRect() };
  }



  function caretCharFromPoint(root, x, y) {
    return caretInfoFromPoint(root, x, y)?.offset ?? null;
  }



  function finishEdit(save) {
    if (!MaweState.editing.editingState) return;
    const { el, idx, textEl, original } = MaweState.editing.editingState;
    textEl.removeAttribute('contenteditable');
    el.classList.remove('editing');
    if (save) {
      const newText = textEl.innerText.replace(/\r\n?/g, '\n').trimEnd();
      if (newText !== original) {
        MaweCommands.run('编辑文本', () => {
          const segment = MaweBoot.DATA.segments[idx];
          const previousText = segment.text;
          segment.text = newText;
          segment._dirty = true;
          syncTextChange(segment, previousText);
          el.classList.add('dirty');

        });
      }
    }
    setTextHtml(textEl, MaweBoot.DATA.segments[idx].text, MaweDom.searchEl.value);
    const cntEl = el.querySelector('.charcount');
    if (cntEl) applyCharCount(
      cntEl, MaweBoot.DATA.segments[idx].text, MaweMultiSubtitleCore.getMainSubtitleSplitMode(MaweBoot.DATA.segments[idx]),
    );
    MaweCoreState.waveformEditor?.refreshCueLabel(idx);
    syncCuePanelAfterInlineEdit('main', idx);
    MaweState.editing.editingState = null;
    MaweViewUpdates.invalidate({ preview: 'refresh' });
  }

  global.MaweInlineEdit = Object.freeze({
    get editingState() { return MaweState.editing.editingState; },
    set editingState(v) { MaweState.editing.editingState = v; },
    get extensionEditingState() { return MaweState.editing.extensionEditingState; },
    set extensionEditingState(v) { MaweState.editing.extensionEditingState = v; },
    startExtensionEdit,
    syncCuePanelAfterInlineEdit,
    finishExtensionEdit,
    bindExtensionCueEvents,
    startEdit,
    setEditingCaretOffset,
    caretOffsetInText,
    caretInfoFromPoint,
    caretCharFromPoint,
    finishEdit
  });
})(typeof window !== 'undefined' ? window : globalThis);
}

export function startExtensionEdit(...args) { return window.MaweInlineEdit.startExtensionEdit(...args); }
export function syncCuePanelAfterInlineEdit(...args) { return window.MaweInlineEdit.syncCuePanelAfterInlineEdit(...args); }
export function finishExtensionEdit(...args) { return window.MaweInlineEdit.finishExtensionEdit(...args); }
export function bindExtensionCueEvents(...args) { return window.MaweInlineEdit.bindExtensionCueEvents(...args); }
export function startEdit(...args) { return window.MaweInlineEdit.startEdit(...args); }
export function setEditingCaretOffset(...args) { return window.MaweInlineEdit.setEditingCaretOffset(...args); }
export function caretOffsetInText(...args) { return window.MaweInlineEdit.caretOffsetInText(...args); }
export function caretInfoFromPoint(...args) { return window.MaweInlineEdit.caretInfoFromPoint(...args); }
export function caretCharFromPoint(...args) { return window.MaweInlineEdit.caretCharFromPoint(...args); }
export function finishEdit(...args) { return window.MaweInlineEdit.finishEdit(...args); }
