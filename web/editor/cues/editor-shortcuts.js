// 快捷键共用件：拦截提示、空格拦截与播放速率档位格式化。
import { MaweHint } from '../ui/editor-hint.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweDom } from '../ui/editor-dom.js';
import { MaweInlineEdit } from './editor-inline-edit.js';
import { isNativeActivationTarget, isTextEditingTarget } from './editor-keyboard-targets.js';

export function isShortcutRecordingTarget(event) {
  return Boolean(event.target?.closest?.(
    '[data-shortcut-control][aria-pressed="true"], #shortcuts-key-search[aria-pressed="true"]',
  ));
}

export let MaweShortcuts;
export function initMaweShortcuts() {
  function showShortcutBlocked(message) {
    MaweHint.flashHint(message, 'invalid');
  }



  // 空格播放/暂停。捕获阶段先于原生媒体控件处理，避免控件获得焦点后执行默认行为。
  let interceptedSpace = false;
  let interceptedSpaceCode = null;



  // J/K/L 播放控制的两种模式：旧模式是慢速/重置/倍速；新模式是倒放/停止/1×播放。
  // HTML5 playbackRate 多数浏览器钳在 [0.0625, 16]，反向播放由时间轴驱动。
  const PLAYBACK_RATE_MIN = 0.0625;


  const PLAYBACK_RATE_MAX = 16;


  function fmtRate(r) {
    // 保留必要小数位：0.5/2/4 不带小数；0.25/0.0625 带
    if (Number.isInteger(r)) return r + '×';
    // 去掉尾部 0
    return r.toFixed(4).replace(/0+$/, '').replace(/\.$/, '') + '×';
  }


  // Bindings describe the existing command vocabulary. resolveEvent projects a
  // physical chord onto it, so domain handlers retain their selection/focus guards
  // and operate on the original event (no synthetic keyboard dispatch).
  const BINDINGS_KEY = 'moy.asr.editor.shortcuts.v1';
  const enterReservation = '裸 Enter 固定用于激活字幕编辑区';
  const commands = [];
  function command(id, label, ...defaults) {
    commands.push(Object.freeze({ id, label, defaults: Object.freeze(defaults) }));
  }
  command('play', '播放 / 暂停', 'Space');
  command('reverse', '倒放 / 降低速度', 'j');
  command('stop', '停止 / 重置速度', 'k');
  command('forward', '正放 / 提高速度', 'l');
  for (const [key, label] of [['a', '上一条字幕（横向）'], ['d', '下一条字幕（横向）'], ['w', '上一条字幕（纵向）'], ['s', '下一条字幕（纵向）']]) {
    command('nav-' + key, label, key);
    command('extend-' + key, '追加选择：' + label, 'Shift+' + key);
  }
  for (const [key, label] of [['ArrowLeft', '向前'], ['ArrowRight', '向后']]) {
    command('seek-' + key, label + '跳转 / 移动字幕', key);
    command('snap-' + key, label + '贴合边界', 'Shift+' + key);
    command('start-' + key, label + '微调起点', 'Mod+' + key);
    command('end-' + key, label + '微调终点', 'Mod+Shift+' + key);
    command('independent-' + key, label + '移动（反转联动）', 'Alt+' + key);
    command('independent-start-' + key, label + '微调起点（反转联动）', 'Mod+Alt+' + key);
    command('independent-end-' + key, label + '微调终点（反转联动）', 'Mod+Alt+Shift+' + key);
  }
  command('track-up', '切换到上方字幕轨', 'ArrowUp');
  command('track-down', '切换到下方字幕轨', 'ArrowDown');
  command('home', '跳转到开头', 'Home');
  command('end', '跳转到结尾', 'End');
  command('select-all', '选中所有字幕', 'Mod+a');
  command('deselect', '取消选择', 'Mod+d');
  command('merge-prev', '合并前一条字幕', 'Mod+Shift+a');
  command('merge-next', '合并后一条字幕', 'Mod+Shift+d');
  command('split', '拆分字幕', 'b');
  command('merge', '合并选中字幕', 'c');
  command('edit', '激活字幕编辑区', 'Enter');
  command('preview', '跳转并播放选中字幕', 'f');
  command('cue-start', '跳到字幕起点', 'i');
  command('cue-end', '跳到字幕终点', 'o');
  command('trim-start', '起点定位到时间基准', 'z');
  command('trim-end', '终点定位到时间基准', 'x');
  command('add', '创建字幕', 'n');
  command('bind', '绑定主副字幕', 'g');
  command('unbind', '解绑副字幕', 'Shift+g');
  command('align', '对齐副字幕时间', 'h');
  command('sticker', '分配表情包', 't');
  command('select-tool', '选择工具', 'v');
  command('razor-tool', '分割工具', 'r');
  command('delete', '删除选中字幕', 'Delete', 'Backspace');
  command('undo', '撤销', 'Mod+z');
  command('redo', '重做', 'Mod+Shift+z', 'Mod+y');
  command('save', '保存工程', 'Mod+s');
  command('save-as', '工程另存为', 'Mod+Shift+s');
  // These legacy handlers are contextual and remain outside the customizable
  // command list. Reserve their physical chords so remapping cannot double-fire.
  const fixedBindings = [
    { chord: 'm', owner: null, label: '固定快捷键 M（切换标记编辑）' },
    { chord: 'q', owner: null, label: '固定快捷键 Q（切换字词时间码）' },
    { chord: 'c', owner: 'merge', label: '固定快捷键 C（字词选区合并）' },
    { chord: 'Shift+c', owner: 'merge', label: '固定快捷键 Shift+C（字词选区合并）' },
    { chord: 'f', owner: 'preview', label: '固定快捷键 F（字词选区试听）' },
  ];
  // 2.0dev supports five or nine active colour slots; all nine remain
  // remappable, while inactive slots safely no-op in the domain handler.
  for (let i = 0; i <= 9; i++) command('color-' + i, i ? '分配颜色 ' + i : '清除颜色', String(i));
  // Older saved overrides take precedence over these new defaults.
  command('command-palette', '搜索命令', 'Mod+k');
  command('format-emphasis', '选中文字切换强调', 'Mod+b');
  command('format-italic', '选中文字切换斜体', 'Mod+i');
  command('format-muted', '选中文字切换弱化', 'Mod+/');
  command('settings-project', '工程设置');
  command('settings-global', '全局设置', 'Mod+Alt+s', 'Mod+,');
  command('settings-shortcuts', '快捷键设置');
  Object.freeze(commands);

  function chord(event) {
    let key = event.key;
    if (key === ' ' || key === 'Spacebar') key = 'Space';
    if (event.code === 'Comma' && (event.ctrlKey || event.metaKey)) key = ',';
    if (/^Digit[0-9]$/.test(event.code || '')) key = event.code.slice(5);
    else if ((event.altKey || key?.length === 1 && !/^[a-z]$/i.test(key)) && /^Key[A-Z]$/.test(event.code || '')) key = event.code.slice(3);
    if (key?.length === 1) key = key.toLowerCase();
    if (!key || ['Control', 'Meta', 'Alt', 'Shift', 'Dead', 'Process', 'Unidentified'].includes(key)) return null;
    return [event.ctrlKey || event.metaKey ? 'Mod' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', key].filter(Boolean).join('+');
  }

  function validChord(value) {
    return typeof value === 'string'
      && /^(Mod\+)?(Alt\+)?(Shift\+)?([a-z0-9/,]|Space|Enter|Delete|Backspace|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown|F[1-9]|F1[0-2])$/.test(value);
  }

  function addModifiers(value, additions) {
    const parts = value.split('+');
    const key = parts.pop();
    const modifiers = new Set([...parts, ...additions]);
    return ['Mod', 'Alt', 'Shift'].filter(modifier => modifiers.has(modifier)).concat(key).join('+');
  }

  function invalidChordError() {
    return Object.assign(new Error('该按键不可用'), { messageId: 'ui.this.key.is.unavailable' });
  }

  let overrides = {};
  const savedBindingWarnings = [];
  function bindings(entry, source = overrides) {
    if (entry.id === 'edit' && source.edit) {
      return [...new Set([...entry.defaults, ...source.edit])];
    }
    return source[entry.id] || entry.defaults;
  }
  function effectiveBindings(entry, source = overrides) {
    const active = bindings(entry, source);
    if (entry.id.startsWith('format-') && active.some(value => !value.startsWith('Mod+'))) {
      throw Object.assign(new Error('文字格式快捷键必须包含 Ctrl/Cmd'), { messageId: 'ui.formatting.shortcuts.must.include.ctrl.cmd' });
    }
    if (entry.id !== 'edit' && active.includes('Enter')) throw Object.assign(new Error(enterReservation), { messageId: 'ui.unmodified.enter.is.reserved.for.activating.the.subtitle.editor' });
    if (entry.id !== 'split') {
      const preserveAltSemantics = /^(?:nav|extend)-[adws]$/.test(entry.id)
        || /^snap-Arrow(?:Left|Right)$/.test(entry.id);
      // These handlers intentionally accept Shift without changing the action.
      const preserveShiftSemantics = ['play', 'reverse', 'stop', 'forward', 'delete'].includes(entry.id);
      const historyCommand = entry.id === 'undo' || entry.id === 'redo';
      const result = [];
      const mapped = new Map();
      for (const value of active) {
        const target = entry.defaults.includes(value) ? value : entry.defaults[0] || 'Unidentified';
        const variants = [[value, target]];
        if (preserveAltSemantics) variants.push([
          addModifiers(value, ['Alt']),
          addModifiers(target, ['Alt']),
        ]);
        if (preserveShiftSemantics && !value.split('+').includes('Shift')) variants.push([
          addModifiers(value, ['Shift']),
          addModifiers(target, ['Shift']),
        ]);
        if (historyCommand) {
          // History accepts Alt for undo/redo and Shift for redo, including
          // Ctrl/Cmd+Shift+Y. System and browser keys may still intercept events.
          const modifiers = value.split('+');
          const extraVariants = [['Alt']];
          if (entry.id === 'redo') extraVariants.push(['Shift'], ['Alt', 'Shift']);
          for (const extra of extraVariants) {
            if (extra.every(modifier => modifiers.includes(modifier))) continue;
            const derived = addModifiers(value, extra);
            if (validChord(derived)) variants.push([derived, addModifiers(target, extra)]);
          }
        }
        for (const [chordValue, targetValue] of variants) {
          if (mapped.has(chordValue)) {
            const previousTarget = mapped.get(chordValue);
            const sameShiftAction = preserveShiftSemantics
              && addModifiers(previousTarget, ['Shift']) === addModifiers(targetValue, ['Shift']);
            const normalizeHistoryTarget = chordValue => chordValue.replace(/(?:Alt|Shift)\+/g, '');
            const sameHistoryAction = historyCommand && normalizeHistoryTarget(previousTarget) === normalizeHistoryTarget(targetValue);
            if (previousTarget !== targetValue && !sameShiftAction && !sameHistoryAction) {
              throw new Error('键盘快捷键的 Alt 派生组合冲突，无法保留原修饰键语义：' + displayChord(chordValue));
            }
            continue;
          }
          mapped.set(chordValue, targetValue);
          result.push({ chord: chordValue, target: targetValue });
        }
      }
      return result;
    }
    const result = [];
    const mapped = new Map();
    for (const value of active) {
      const variants = [
        [value, 'b'],
        [addModifiers(value, ['Shift']), 'Shift+b'],
        [addModifiers(value, ['Mod', 'Shift']), 'Mod+Shift+b'],
      ];
      for (const [chordValue, target] of variants) {
        if (!validChord(chordValue)) throw invalidChordError();
        if (mapped.has(chordValue)) {
          if (mapped.get(chordValue).target !== target) {
            throw new Error('拆分快捷键派生组合发生冲突，无法区分三种拆分操作：' + displayChord(chordValue));
          }
          continue;
        }
        mapped.set(chordValue, { target });
        result.push({ chord: chordValue, target });
      }
    }
    return result;
  }
  function defaultPhysicalBindings(entry) {
    if (/^(?:nav|extend)-[adws]$/.test(entry.id) || /^snap-Arrow(?:Left|Right)$/.test(entry.id)) {
      return [...new Set(entry.defaults.flatMap(value => [value, addModifiers(value, ['Alt'])]))];
    }
    if (entry.id === 'undo' || entry.id === 'redo') {
      const variants = entry.id === 'redo' ? [[], ['Alt'], ['Shift'], ['Alt', 'Shift']] : [[], ['Alt']];
      return [...new Set(entry.defaults.flatMap(value => variants.map(extra => addModifiers(value, extra))))];
    }
    if (['play', 'reverse', 'stop', 'forward', 'delete'].includes(entry.id)) {
      return entry.defaults.flatMap(value => [value, addModifiers(value, ['Shift'])]);
    }
    if (entry.id !== 'split') return entry.defaults;
    return ['b', 'Shift+b', 'Mod+Shift+b'];
  }
  function suppressesOldChord(entry, physical) {
    const defaults = defaultPhysicalBindings(entry);
    if (/^(?:nav|extend)-[adws]$/.test(entry.id)) return defaults.includes(physical);
    return defaults.includes(physical)
      || defaults.includes(physical.replace(/(?:Alt|Shift)\+/g, ''));
  }
  function isOverriddenSaveChord(physical) {
    if (!physical) return false;
    return commands.some(entry => ['save', 'save-as'].includes(entry.id)
      && defaultPhysicalBindings(entry).includes(physical)
      && !effectiveBindings(entry).some(binding => binding.chord === physical));
  }
  // Many keyboard handlers check this on the same keydown, even for Ctrl
  // alone. Live collections track inserted/removed dialogs without repeatedly
  // searching thousands of cue rows. Read open/show synchronously on each check.
  const dialogs = document.getElementsByTagName('dialog');
  const visibleMasks = document.getElementsByClassName('modal-mask show');
  function isNativeDialogOpen() {
    for (const dialog of dialogs) if (dialog.open) return true;
    return false;
  }
  function isDialogModalOpen() { return isNativeDialogOpen() || visibleMasks.length > 0; }
  function isModalOpen() {
    return isDialogModalOpen() || Boolean(document.querySelector('#ctxmenu.show'));
  }
  // Modal handlers can close the foreground before a later document listener
  // runs. Preserve the state at dispatch so that the same Escape cannot also
  // close or alter a background surface.
  const modalAtKeydown = new WeakMap();
  window.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const dialog = isDialogModalOpen();
    modalAtKeydown.set(event, { dialog, modal: dialog || Boolean(document.querySelector('#ctxmenu.show')) });
  }, true);
  function wasModalOpen(event) { return modalAtKeydown.get(event)?.modal ?? isModalOpen(); }
  function wasDialogModalOpen(event) { return modalAtKeydown.get(event)?.dialog ?? isDialogModalOpen(); }
  const arrowReservation = '方向键保留给原有方向键操作';
  const clipboardReservation = '快捷键保留给复制、粘贴和剪切';
  function validateClipboardBinding(value) {
    if (['Mod+c', 'Mod+v', 'Mod+x'].includes(value)) {
      throw new Error(clipboardReservation + '：' + displayChord(value));
    }
  }
  function validateArrowBinding(entry, value) {
    if (/Arrow(?:Left|Right|Up|Down)$/.test(value) && !defaultPhysicalBindings(entry).includes(value)) {
      throw new Error(arrowReservation + '：' + displayChord(value));
    }
  }
  function validate(source, changedId = null) {
    const used = new Map();
    for (const entry of commands) {
      for (const { chord: value } of effectiveBindings(entry, source)) {
        if (!validChord(value)) throw invalidChordError();
        validateArrowBinding(entry, value);
        validateClipboardBinding(value);
        const fixed = fixedBindings.find(binding => binding.chord === value && binding.owner !== entry.id);
        if (fixed) {
          throw Object.assign(new Error('快捷键冲突：' + fixed.label), {
            shortcutConflict: { previousId: fixed.owner, currentId: entry.id, chord: value, fixed: true,
              labels: { [entry.id]: fixed.label } },
          });
        }
        if (used.has(value) && used.get(value).id !== entry.id) {
          const previous = used.get(value);
          throw Object.assign(new Error('快捷键冲突：' + (previous.id === changedId ? entry.label : previous.label)), {
            shortcutConflict: { previousId: previous.id, currentId: entry.id, chord: value,
              labels: { [previous.id]: entry.label, [entry.id]: previous.label } },
          });
        }
        used.set(value, entry);
      }
    }
  }
  function describeSavedBindingWarning(entry, value, error) {
    const messageText = error?.message || '保存格式无效';
    if (messageText.startsWith(arrowReservation + '：')) {
      return { label: entry.label, chord: messageText.slice(arrowReservation.length + 1), reason: arrowReservation };
    }
    if (messageText.startsWith(clipboardReservation + '：')) {
      return { label: entry.label, chord: messageText.slice(clipboardReservation.length + 1), reason: clipboardReservation };
    }
    const altDerivedCollisionPrefix = '键盘快捷键的 Alt 派生组合冲突，无法保留原修饰键语义：';
    if (messageText.startsWith(altDerivedCollisionPrefix)) {
      return { label: entry.label, chord: messageText.slice(altDerivedCollisionPrefix.length), reason: altDerivedCollisionPrefix };
    }
    const splitCollisionPrefix = '拆分快捷键派生组合发生冲突，无法区分三种拆分操作：';
    if (messageText.startsWith(splitCollisionPrefix)) {
      return { label: entry.label, chord: messageText.slice(splitCollisionPrefix.length), reason: splitCollisionPrefix };
    }
    const conflictPrefix = '快捷键冲突：';
    if (messageText.startsWith(conflictPrefix)) {
      return { label: entry.label, chord: Array.isArray(value) ? value.join(', ') : String(value),
        reason: conflictPrefix, detail: messageText.slice(conflictPrefix.length) };
    }
    return { label: entry.label, chord: Array.isArray(value) ? value.join(', ') : String(value), reason: messageText };
  }
  let loadedBindingSource = null;
  try {
    loadedBindingSource = MaweHost.storage.getItem(BINDINGS_KEY);
    const saved = JSON.parse(loadedBindingSource || '{}');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
      const candidate = {};
      const removedEnterBindings = [];
      for (const entry of commands) {
        if (Object.hasOwn(saved, entry.id)) {
          const value = saved[entry.id];
          try {
            if (!Array.isArray(value)) throw new Error('保存格式无效');
            // Keep valid siblings when one of several shortcuts is unavailable.
            const accepted = [];
            for (const chordValue of new Set(value)) {
              try {
                if (!validChord(chordValue)) throw invalidChordError();
                for (const binding of effectiveBindings(entry, { [entry.id]: [...accepted, chordValue] })) {
                  if (!validChord(binding.chord)) throw invalidChordError();
                  validateArrowBinding(entry, binding.chord);
                  validateClipboardBinding(binding.chord);
                }
                accepted.push(chordValue);
              } catch (error) {
                savedBindingWarnings.push(describeSavedBindingWarning(entry, [chordValue], error));
              }
            }
            if (entry.id === 'edit') {
              const additional = accepted.filter(chordValue => chordValue !== 'Enter');
              if (additional.length) candidate.edit = additional;
              continue;
            }
            if (value.length && !accepted.length) {
              if (value.includes('Enter')) {
                candidate[entry.id] = [];
                removedEnterBindings.push(entry.id);
              }
              continue;
            }
            const isolated = { [entry.id]: accepted };
            for (const binding of effectiveBindings(entry, isolated)) {
              if (!validChord(binding.chord)) throw invalidChordError();
              validateArrowBinding(entry, binding.chord);
              validateClipboardBinding(binding.chord);
            }
            Object.assign(candidate, { [entry.id]: accepted });
          } catch (error) {
            savedBindingWarnings.push(describeSavedBindingWarning(entry, value, error));
          }
        }
      }
      // Validate the complete migrated set first. Otherwise an early saved
      // override can be rejected against a default chord that a later override
      // legally moves away from (for example play=J, reverse=P).
      while (true) {
        try {
          validate(candidate);
          break;
        } catch (error) {
          const conflict = error.shortcutConflict;
          // Preserve older custom shortcuts and keep any unclaimed settings default.
          if (conflict?.currentId === 'settings-global' && !Object.hasOwn(saved, conflict.currentId)
              && Object.hasOwn(candidate, conflict.previousId)) {
            const entry = commands.find(item => item.id === conflict.currentId);
            candidate[entry.id] = bindings(entry, candidate).filter(value => value !== conflict.chord);
            continue;
          }
          if ((conflict?.currentId === 'command-palette' || conflict?.currentId?.startsWith('format-'))
              && !Object.hasOwn(candidate, conflict.currentId)
              && Object.hasOwn(candidate, conflict.previousId)) {
            candidate[conflict.currentId] = [];
            continue;
          }
          const overridden = conflict
            ? [conflict.previousId, conflict.currentId].filter(id => id && Object.hasOwn(candidate, id))
            : [];
          if (!overridden.length) break;
          // Keep the earliest valid saved command when two saved overrides
          // collide; if only one side is overridden, defaults win over it.
          const dropId = overridden.includes(conflict.currentId) ? conflict.currentId : overridden[0];
          const droppedEntry = commands.find(item => item.id === dropId);
          const warningError = conflict.labels?.[dropId]
            ? new Error('快捷键冲突：' + conflict.labels[dropId]) : error;
          // The reported conflict may be a derived chord. Find the saved
          // physical binding that produced it and retain other valid siblings.
          const index = candidate[dropId].findIndex(value => effectiveBindings(
            droppedEntry, { [dropId]: [value] },
          ).some(binding => binding.chord === conflict.chord));
          const dropped = index < 0 ? saved[dropId] : [candidate[dropId][index]];
          savedBindingWarnings.push(describeSavedBindingWarning(droppedEntry, dropped, warningError));
          if (index < 0) delete candidate[dropId];
          else {
            candidate[dropId].splice(index, 1);
            if (!candidate[dropId].length) delete candidate[dropId];
          }
        }
      }
      // Restore defaults only when they do not displace a valid saved binding
      // (a default key may have been transferred before Enter was reserved).
      for (const id of removedEnterBindings) {
        delete candidate[id];
        try { validate(candidate); } catch (_) { candidate[id] = []; }
      }
      overrides = candidate;
    }
  } catch (_) { /* Unavailable storage or invalid saved data: use defaults. */ }

  const shortcutSnapshots = new WeakMap();
  function setBinding(id, value, { transfer = false, expectedState = null } = {}) {
    const snapshot = expectedState && shortcutSnapshots.get(expectedState);
    if (expectedState && (snapshot?.overrides !== overrides || snapshot?.id !== id || snapshot?.value !== JSON.stringify(value))) {
      throw shortcutSettingsChanged();
    }
    if (!commands.some(entry => entry.id === id)) throw new Error('Unknown shortcut');
    const next = { ...overrides };
    if (value === null) delete next[id];
    else {
      const selected = [...new Set(Array.isArray(value) ? value : value === '' ? [] : [value])];
      next[id] = id === 'edit' ? selected.filter(key => key !== 'Enter') : selected;
      if (id === 'edit' && !next[id].length) delete next[id];
    }
    const competitors = new Map();
    while (true) {
      try {
        validate(next, id);
        break;
      } catch (error) {
        const conflict = value && error.shortcutConflict;
        if (!conflict || conflict.fixed || ![conflict.previousId, conflict.currentId].includes(id)) throw error;
        const otherId = conflict.previousId === id ? conflict.currentId : conflict.previousId;
        const other = commands.find(entry => entry.id === otherId);
        const previous = bindings(other, next);
        const remaining = previous.filter(binding => !effectiveBindings(
          other, { [otherId]: [binding] },
        ).some(item => item.chord === conflict.chord));
        if (remaining.length === previous.length) throw error;
        next[otherId] = remaining;
        const released = competitors.get(otherId) || { id: otherId, label: other.label, chords: [] };
        released.chords.push(...previous.filter(binding => !remaining.includes(binding)));
        competitors.set(otherId, released);
      }
    }
    // Another editor window can change the saved map while we record or confirm.
    // Do not overwrite an owner the current in-memory map may not know about.
    if (MaweHost.storage.getItem(BINDINGS_KEY) !== loadedBindingSource) {
      throw shortcutSettingsChanged();
    }
    if (competitors.size && !transfer) {
      const shortcutReleased = [...competitors.values()];
      const shortcutCompetitors = shortcutReleased.map(item => item.label);
      const shortcutState = {};
      shortcutSnapshots.set(shortcutState, { overrides, id, value: JSON.stringify(value) });
      throw Object.assign(new Error('快捷键冲突：' + shortcutCompetitors.join('、')), { shortcutCompetitors, shortcutReleased, shortcutState });
    }
    // A denied write must leave the live binding unchanged, too.
    const serialized = JSON.stringify(next);
    MaweHost.storage.setItem(BINDINGS_KEY, serialized);
    loadedBindingSource = serialized;
    overrides = next;
  }
  function shortcutSettingsChanged() {
    return Object.assign(new Error('快捷键设置已在其他地方变更。请重新打开编辑器后再试。'), { messageId: 'ui.shortcut.settings.changed.elsewhere.reopen.the.editor.before.trying.again' });
  }
  function resetBindings() {
    if (MaweHost.storage.getItem(BINDINGS_KEY) !== loadedBindingSource) throw shortcutSettingsChanged();
    MaweHost.storage.setItem(BINDINGS_KEY, '{}');
    loadedBindingSource = '{}';
    overrides = {};
  }
  function takeSavedBindingWarnings() { return savedBindingWarnings.splice(0); }
  function displayChord(value) {
    return value.split('+').map(part => part === 'Mod'
      ? (/Mac|iPhone|iPad/.test(window.navigator?.platform || '') ? 'Cmd' : 'Ctrl')
      : part.length === 1 ? part.toUpperCase() : part).join('+');
  }
  function shortcutLabel(id) {
    const entry = commands.find(item => item.id === id);
    return entry ? bindings(entry).map(displayChord).join(' / ') : '';
  }
  function splitVariantLabel(target) {
    const entry = commands.find(item => item.id === 'split');
    return effectiveBindings(entry).filter(item => item.target === target)
      .map(binding => displayChord(binding.chord)).join(' / ');
  }
  const resolvedEvents = new WeakMap();
  const projectedEvents = new WeakMap();
  function projectedEvent(event, value) {
    const parts = value.split('+');
    const key = parts.pop();
    const fields = { key: key === 'Space' ? ' ' : key, code: key === 'Space' ? 'Space' : '',
      ctrlKey: parts.includes('Mod') && !event.metaKey, metaKey: parts.includes('Mod') && Boolean(event.metaKey),
      altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift') };
    const projected = new Proxy(event, { get(target, name) {
      if (Object.hasOwn(fields, name)) return fields[name];
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    } });
    projectedEvents.set(projected, event);
    return projected;
  }
  function physicalCode(event) { return projectedEvents.get(event)?.code || event?.code || event?.key || null; }
  function resolveEvent(event) {
    if (resolvedEvents.has(event)) return resolvedEvents.get(event);
    let result = event;
    const physical = chord(event);
    const textEditing = isTextEditingTarget(event);
    const subtitleEditing = textEditing && (MaweInlineEdit?.editingState
      || MaweInlineEdit?.extensionEditingState || (MaweDom?.cuePanelText && event.target === MaweDom.cuePanelText)
      || event.target?.closest?.('.waveform-cue-quick-edit-text'));
    if (event.isComposing || event.keyCode === 229) result = projectedEvent(event, 'Unidentified');
    else if (physical) {
      const overridden = commands.some(item => Object.hasOwn(overrides, item.id)
        && suppressesOldChord(item, physical));
      const localArrow = /^Arrow(?:Left|Right|Up|Down)$/.test(event.key)
        && event.target?.closest?.('#ass-cue-position, .ass-cue-drag-target, .geo-box, .editor-settings-nav-tab');
      const localEnter = physical === 'Enter' && isNativeActivationTarget(event);
      if (localArrow || localEnter) {
        // Local controls receive the original physical event; editor-wide
        // consumers must not also react during capture or bubbling.
        result = projectedEvent(event, 'Unidentified');
      } else if (isModalOpen()) {
        // Consumers of this projection are background editor handlers. They may
        // accept modifiers beyond the registered bindings, so exact chord checks
        // cannot protect a modal. The original event still reaches modal handlers.
        // Escape remains available to existing modal-aware close/cleanup guards.
        if (physical !== 'Escape') result = projectedEvent(event, 'Unidentified');
      } else if (subtitleEditing && physical === 'Mod+s') {
        // The inline editor owns this physical chord even if another command
        // uses it outside editing. Leave it intact for the project-save handler.
        result = event;
      } else {
        const match = commands.flatMap(item => effectiveBindings(item).map(binding => ({ item, ...binding })))
          .find(binding => binding.chord === physical);
        const entry = match?.item;
        // Subtitle text editing keeps physical Mod+S independently of remaps.
        // Do not project a different configured save chord into that context;
        // leave the original event available to native text editing.
        const remappedSave = subtitleEditing && ['save', 'save-as'].includes(entry?.id)
          && !entry.defaults.includes(physical);
        if (remappedSave) result = projectedEvent(event, 'Unidentified');
        // Other text inputs retain their existing modifier-based save behavior.
        else if (!textEditing || (event.ctrlKey || event.metaKey) && (entry?.id === 'save' || entry?.id === 'save-as'
            || commands.some(item => ['save', 'save-as'].includes(item.id) && item.defaults.includes(physical)))) {
          if (entry) result = projectedEvent(event, entry.id === 'command-palette' || entry.id.startsWith('settings-') || entry.id.startsWith('format-') ? 'Unidentified' : match.target);
          else if (overridden) result = projectedEvent(event, 'Unidentified');
        }
      }
    }
    resolvedEvents.set(event, result);
    return result;
  }

  MaweShortcuts = Object.freeze({
    commands, chord, validChord, bindings, setBinding, resetBindings, takeSavedBindingWarnings, displayChord, resolveEvent,
    effectiveBindings, shortcutLabel, splitVariantLabel, physicalCode, isOverriddenSaveChord, isModalOpen, isDialogModalOpen, isNativeDialogOpen, wasModalOpen, wasDialogModalOpen,
    showShortcutBlocked,
    get interceptedSpace() { return interceptedSpace; },
    set interceptedSpace(v) { interceptedSpace = v; },
    get interceptedSpaceCode() { return interceptedSpaceCode; },
    set interceptedSpaceCode(v) { interceptedSpaceCode = v; },
    PLAYBACK_RATE_MIN,
    PLAYBACK_RATE_MAX,
    fmtRate
  });
}

export function showShortcutBlocked(...args) { return MaweShortcuts.showShortcutBlocked(...args); }
export function PLAYBACK_RATE_MIN(...args) { return MaweShortcuts.PLAYBACK_RATE_MIN(...args); }
export function PLAYBACK_RATE_MAX(...args) { return MaweShortcuts.PLAYBACK_RATE_MAX(...args); }
export function fmtRate(...args) { return MaweShortcuts.fmtRate(...args); }
export function resolveEvent(...args) { return MaweShortcuts.resolveEvent(...args); }
export function splitVariantLabel(...args) { return MaweShortcuts.splitVariantLabel(...args); }
export function isModalOpen(...args) { return MaweShortcuts.isModalOpen(...args); }
export function isDialogModalOpen(...args) { return MaweShortcuts.isDialogModalOpen(...args); }
export function isNativeDialogOpen(...args) { return MaweShortcuts.isNativeDialogOpen(...args); }
export function wasModalOpen(...args) { return MaweShortcuts.wasModalOpen(...args); }
