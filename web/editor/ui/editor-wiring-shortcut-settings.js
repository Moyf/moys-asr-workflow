import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { isNativeActivationTarget, isTextEditingTarget } from '../cues/editor-keyboard-targets.js';
import { isShortcutRecordingTarget, MaweShortcuts } from '../cues/editor-shortcuts.js';
import { refreshSplitKeyHelp } from '../cues/editor-split-mode.js';
import { MaweHint } from './editor-hint.js';
import { MaweSettingsPanels } from './editor-settings-panels.js';

// Record physical keys before any command handler sees them.
export function initMaweShortcutSettingsWiring() {
(function wireShortcutSettings() {
  'use strict';
  const list = document.getElementById('shortcuts-list');
  const status = document.getElementById('shortcuts-status');
  if (!list || !status) return;
  let recording = null;
  let recordingIndex = 0;
  let proposal = null;
  let searching = false;
  let keyFilter = null;
  const filter = document.getElementById('shortcuts-filter');
  const keySearch = document.getElementById('shortcuts-key-search');
  const translate = text => MAWE_I18N.translateText(text);
  // Keep the stored chord stable and localize only the label on the keycap.
  const displayChord = value => MaweShortcuts.displayChord(value).replace(/\bSpace$/, () => translate('空格'));
  const savedWarnings = MaweShortcuts.takeSavedBindingWarnings();
  if (savedWarnings.length) {
    const template = translate('已忽略无效的已保存快捷键设置：{label}（{chord}）：{reason}{detail}；其余有效自定义快捷键已保留。');
    const notice = savedWarnings.map(warning => template
      .replaceAll('{label}', translate(warning.label))
      .replaceAll('{chord}', warning.chord)
      .replaceAll('{reason}', translate(warning.reason))
      .replaceAll('{detail}', translate(warning.detail || ''))).join('\n');
    MaweHint.flashHint(notice, 'warning', { durationMs: 8000 });
  }
  const groups = [
    ['settings', '设置'],
    ['playback', '播放控制'], ['navigation', '导航与选择'], ['timing', '时间微调'],
    ['editing', '字幕编辑'], ['bilingual', '主副字幕'], ['appearance', '颜色与表情包'], ['project', '工程保存'],
  ];
  const openGroups = new Set(groups.map(([id]) => id));
  let renderedFiltering = false;
  function groupFor(entry) {
    if (entry.id.startsWith('settings-')) return 'settings';
    if (['play', 'reverse', 'stop', 'forward'].includes(entry.id)) return 'playback';
    if (/^(nav-|extend-|track-)/.test(entry.id) || ['home', 'end', 'select-all', 'deselect', 'preview', 'cue-start', 'cue-end', 'command-palette'].includes(entry.id)) return 'navigation';
    if (/^(seek-|snap-|start-|end-|independent-|trim-)/.test(entry.id)) return 'timing';
    if (['bind', 'unbind', 'align'].includes(entry.id)) return 'bilingual';
    if (entry.id === 'sticker' || entry.id.startsWith('color-')) return 'appearance';
    if (['save', 'save-as'].includes(entry.id)) return 'project';
    return 'editing';
  }

  function message(text, error = false) {
    status.textContent = translate(text);
    status.classList.toggle('shortcut-settings-error', error);
    if (error) MaweHint.flashHint(status.textContent, 'warning', { durationMs: 4000 });
  }
  function keyTitle(entry) {
    return entry.id === 'edit' ? translate('裸 Enter 固定用于激活字幕编辑区')
      : translate('默认：') + (entry.defaults.map(displayChord).join(' / ') || translate('未分配'));
  }
  function focusKey(id) {
    const key = list.querySelector(`[data-shortcut-id="${id}"][data-shortcut-control="key"]`);
    if (key?.disabled) list.querySelector(`[data-shortcut-id="${id}"][data-shortcut-control="add"]`)?.focus();
    else if (key?.getClientRects().length) key.focus();
    else filter.focus();
  }
  function removeProposal(restoreFocus = false) {
    if (!proposal) return;
    const { id } = proposal;
    proposal = null;
    const transfer = list.querySelector('.shortcut-settings-transfer');
    const key = transfer?.closest('.shortcut-settings-row')?.querySelector('.shortcut-settings-key');
    const entry = MaweShortcuts.commands.find(item => item.id === id);
    if (key instanceof HTMLElement) key.title = keyTitle(entry);
    transfer?.remove();
    message('');
    if (restoreFocus) focusKey(id);
  }
  function cancel() {
    removeProposal();
    recording = null;
    searching = false;
    keySearch.setAttribute('aria-pressed', 'false');
    keySearch.textContent = translate('按键检索');
    render();
  }
  function mayReload(value) {
    const parts = value.split('+');
    const key = parts.pop();
    return key === 'F5' || (key === 'r' && parts.includes('Mod'));
  }
  function change(id, value, next = value, approve = null) {
    removeProposal();
    try {
      try {
        MaweShortcuts.setBinding(id, next, approve ? {
          transfer: true, expectedState: approve.state,
        } : undefined);
      } catch (error) {
        if (approve || !error.shortcutCompetitors) throw error;
        proposal = { id, value, next, occupants: error.shortcutCompetitors,
          released: error.shortcutReleased, state: error.shortcutState };
        recording = null;
        searching = false;
        message('');
        render();
        list.querySelector('.shortcut-settings-transfer-cancel')?.focus();
        return;
      }
      refreshSplitKeyHelp();
      document.dispatchEvent(new Event('mawe:shortcutchange'));
      recording = null;
      render();
      if (approve || !list.contains(document.activeElement)) focusKey(id);
      const entry = MaweShortcuts.commands.find(item => item.id === id);
      const reload = entry && MaweShortcuts.effectiveBindings(entry).some(binding => mayReload(binding.chord));
      message(value ? (reload
        ? '快捷键已保存。按键可能被系统或浏览器截获，也可能刷新页面。'
        : '快捷键已保存。按键可能被系统或浏览器截获。') : '快捷键已保存');
    } catch (error) {
      if (approve) focusKey(id);
      const messageText = error.message || '';
      const arrowPrefix = '方向键保留给原有方向键操作：';
      const clipboardPrefix = '快捷键保留给复制、粘贴和剪切：';
      const duplicatePrefix = '拆分快捷键派生组合发生冲突，无法区分三种拆分操作：';
      const altDuplicatePrefix = '键盘快捷键的 Alt 派生组合冲突，无法保留原修饰键语义：';
      message(messageText.startsWith(arrowPrefix)
        ? translate('方向键保留给原有方向键操作') + '：' + messageText.slice(arrowPrefix.length)
        : messageText.startsWith(clipboardPrefix)
        ? translate('快捷键保留给复制、粘贴和剪切') + '：' + messageText.slice(clipboardPrefix.length)
        : messageText.startsWith('快捷键冲突：')
        ? translate('快捷键冲突：') + translate(messageText.slice(6))
        : messageText.startsWith(duplicatePrefix)
            ? translate(duplicatePrefix) + messageText.slice(duplicatePrefix.length)
          : messageText.startsWith(altDuplicatePrefix)
            ? translate(altDuplicatePrefix) + messageText.slice(altDuplicatePrefix.length)
          : translate(['该按键不可用', '裸 Enter 固定用于激活字幕编辑区', '文字格式快捷键必须包含 Ctrl/Cmd', '快捷键设置已在其他地方变更。请重新打开编辑器后再试。'].includes(messageText)
            ? messageText : '无法保存快捷键，请检查浏览器存储权限'), true);
    }
  }
  function renderProposal(entry) {
    const pending = proposal;
    const row = document.createElement('div');
    row.className = 'shortcut-settings-transfer';
    row.setAttribute('role', 'group');
    row.setAttribute('aria-labelledby', 'shortcut-settings-transfer-label');
    const question = document.createElement('p');
    question.id = 'shortcut-settings-transfer-label';
    const fields = {
      chord: displayChord(pending.value),
      actions: pending.occupants.map(translate).join(' / '),
      target: translate(entry.label),
    };
    question.textContent = translate('「{chord}」已被「{actions}」占用。解除冲突的绑定，改派给「{target}」？')
      .replace(/\{(chord|actions|target)\}/g, (_, key) => fields[key]);
    if (pending.released.some(entry => entry.chords.some(chord => chord !== pending.value))) {
      const released = pending.released.map(entry => translate(entry.label) + '：'
        + entry.chords.map(displayChord).join(' / ')).join('；');
      question.textContent += ' ' + translate('将实际解除：{bindings}。').replace('{bindings}', released);
    }
    const actions = document.createElement('div');
    actions.className = 'shortcut-settings-transfer-actions';
    for (const [kind, label, handler] of [
      ['confirm', '解除并分配', () => change(pending.id, pending.value, pending.next, pending)],
      ['cancel', '取消', () => removeProposal(true)],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `shortcut-settings-transfer-${kind}`;
      button.textContent = translate(label);
      button.setAttribute('aria-describedby', question.id);
      button.addEventListener('click', () => {
        if (proposal === pending && row.getClientRects().length) handler();
      });
      actions.append(button);
    }
    row.append(question, actions);
    return row;
  }
  function filterActive() { return keyFilter !== null || filter.value.trim() !== ''; }
  function matches(entry) {
    const values = MaweShortcuts.effectiveBindings(entry).map(binding => binding.chord);
    if (keyFilter !== null) return values.includes(keyFilter);
    const query = filter.value.trim().toLocaleLowerCase();
    return !query || [entry.label, translate(entry.label), ...values.map(displayChord), ...values.map(MaweShortcuts.displayChord)]
      .some(value => value.toLocaleLowerCase().includes(query));
  }
  function render() {
    const focused = document.activeElement;
    const focusId = focused?.dataset.shortcutId;
    const focusKind = focused?.dataset.shortcutControl;
    const focusIndex = focused?.dataset.shortcutIndex;
    // Native details toggle events are queued; snapshot the current DOM before
    // filtering so a just-clicked group is retained even before toggle fires.
    if (!renderedFiltering) {
      for (const section of list.querySelectorAll('.shortcut-settings-group')) {
        if (section.open) openGroups.add(section.dataset.shortcutGroup);
        else openGroups.delete(section.dataset.shortcutGroup);
      }
    }
    renderedFiltering = filterActive();
    list.replaceChildren();
    for (const [groupId, groupLabel] of groups) {
      const entries = MaweShortcuts.commands.filter(entry => groupFor(entry) === groupId && matches(entry));
      if (!entries.length) continue;
      const section = document.createElement('details');
      section.className = 'shortcut-settings-group';
      section.dataset.shortcutGroup = groupId;
      section.open = filterActive() || openGroups.has(groupId);
      const summary = document.createElement('summary');
      summary.textContent = translate(groupLabel);
      const count = document.createElement('span');
      count.className = 'shortcut-settings-count';
      count.textContent = String(entries.length);
      summary.append(count);
      const body = document.createElement('div');
      body.className = 'shortcut-settings-group-body';
      section.append(summary, body);
      list.append(section);
      for (const entry of entries) {
        const row = document.createElement('div');
        row.className = 'shortcut-settings-row';
        const current = MaweShortcuts.bindings(entry);
        const customized = current.length !== entry.defaults.length
          || current.some(value => !entry.defaults.includes(value));
        row.classList.toggle('is-customized', customized);
        const label = document.createElement('span');
        label.className = 'shortcut-settings-label';
        label.textContent = translate(entry.label);
        if (customized) {
          const badge = document.createElement('span');
          badge.className = 'shortcut-settings-customized';
          badge.textContent = translate('已自定义');
          label.append(badge);
        }
        if (MaweShortcuts.effectiveBindings(entry).some(binding => mayReload(binding.chord))) {
          const badge = document.createElement('span');
          badge.className = 'shortcut-settings-customized';
          badge.textContent = translate('可能刷新页面');
          label.append(badge);
        }
        const controls = document.createElement('div');
        controls.className = 'shortcut-settings-controls';
        function control(kind, index, title, action) {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.shortcutId = entry.id;
          button.dataset.shortcutControl = kind;
          button.dataset.shortcutIndex = String(index);
          button.title = title;
          button.setAttribute('aria-label', translate(entry.label) + ' — ' + title);
          button.addEventListener('click', action);
          return button;
        }
        function recorder(kind, index, title) {
          const active = recording === entry.id && recordingIndex === index;
          const button = control(kind, index, title, () => {
            removeProposal();
            recording = entry.id;
            recordingIndex = index;
            render();
            list.querySelector('[aria-pressed="true"]')?.focus();
            message('请按下新快捷键，Esc 取消');
          });
          button.setAttribute('aria-pressed', String(active));
          if (kind === 'key') {
            button.className = 'shortcut-settings-key';
            button.title = keyTitle(entry);
          }
          button.textContent = active ? translate('请按键…') : kind === 'add' ? '+' : title;
          return button;
        }
        current.forEach((value, index) => {
          const pair = document.createElement('div');
          pair.className = 'shortcut-binding';
          const key = recorder('key', index, displayChord(value));
          pair.append(key);
          if (entry.id === 'edit' && value === 'Enter') key.disabled = true;
          else {
            const clear = control('clear', index, translate('清除') + ' ' + displayChord(value),
              () => change(entry.id, '', current.filter((_, i) => i !== index)));
            clear.textContent = '×';
            pair.append(clear);
          }
          controls.append(pair);
        });
        controls.append(current.length
          ? recorder('add', current.length, translate('添加快捷键'))
          : recorder('key', 0, translate('未分配')));
        if (customized) {
          const reset = control('reset', 0, translate('恢复默认'), () => change(entry.id, null));
          reset.textContent = translate('恢复默认');
          controls.append(reset);
        }
        row.append(label, controls);
        if (proposal?.id === entry.id) row.append(renderProposal(entry));
        body.append(row);
      }
    }
    if (!list.childElementCount) {
      const empty = document.createElement('p');
      empty.className = 'editor-settings-hint';
      empty.textContent = translate('没有匹配的快捷键');
      list.append(empty);
    }
    if (focusId) list.querySelector(`[data-shortcut-id="${focusId}"][data-shortcut-control="${focusKind}"][data-shortcut-index="${focusIndex}"]`)?.focus();
  }
  document.addEventListener('keydown', event => {
    if (proposal && event.key === 'Escape' && list.contains(event.target)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      removeProposal(true);
      return;
    }
    if (searching) {
      if (event.target !== keySearch) { cancel(); return; }
      if (event.key === 'Tab') { cancel(); message('已取消录入'); return; }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') { cancel(); message('已取消录入'); return; }
      if (event.isComposing || event.repeat) return;
      const value = MaweShortcuts.chord(event);
      if (!value) return;
      keyFilter = value;
      filter.value = displayChord(value);
      cancel();
      message('已按当前绑定过滤');
      return;
    }
    if (!recording) return;
    const button = event.target.closest?.('[data-shortcut-control][aria-pressed="true"]');
    if (!button || button.dataset.shortcutId !== recording) { cancel(); return; }
    if (event.key === 'Tab') { cancel(); message('已取消录入'); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape') { cancel(); message('已取消录入'); return; }
    if (event.isComposing || event.repeat) return;
    const value = MaweShortcuts.chord(event);
    if (!value) return;
    const entry = MaweShortcuts.commands.find(item => item.id === recording);
    const next = [...MaweShortcuts.bindings(entry)];
    if (next.some((key, index) => key === value && index !== recordingIndex)) {
      message('此操作已绑定该快捷键', true);
      return;
    }
    next[recordingIndex] = value;
    change(recording, value, next);
  }, true);
  function dismissOutsideProposal(event) {
    const activeRow = list.querySelector('.shortcut-settings-transfer')?.closest('.shortcut-settings-row');
    if (activeRow && !activeRow.contains(event.target)) removeProposal();
  }
  document.addEventListener('focusin', dismissOutsideProposal);
  document.addEventListener('pointerdown', event => {
    dismissOutsideProposal(event);
    if ((recording && event.target.dataset?.shortcutId !== recording)
        || (searching && event.target !== keySearch)) cancel();
  }, true);
  filter.addEventListener('input', () => { keyFilter = null; cancel(); message(''); });
  keySearch.addEventListener('click', () => {
    if (searching) { cancel(); message('已取消录入'); return; }
    cancel();
    searching = true;
    keySearch.setAttribute('aria-pressed', 'true');
    keySearch.textContent = translate('请按键…');
    keySearch.focus();
    message('按下要检索的快捷键，Esc 取消');
  });
  document.getElementById('shortcuts-filter-clear').addEventListener('click', () => {
    keyFilter = null;
    filter.value = '';
    cancel();
    message('');
    filter.focus();
  });
  const resetDialog = document.getElementById('shortcuts-reset-dialog');
  document.getElementById('shortcuts-reset').addEventListener('click', () => {
    cancel();
    resetDialog.returnValue = 'cancel';
    resetDialog.showModal();
  });
  resetDialog.addEventListener('close', () => {
    document.getElementById('shortcuts-reset').focus({ preventScroll: true });
    if (resetDialog.returnValue !== 'reset') return;
    try {
      MaweShortcuts.resetBindings();
      refreshSplitKeyHelp();
      document.dispatchEvent(new Event('mawe:shortcutchange'));
      cancel();
      message('已恢复默认快捷键');
    } catch (error) {
      message(error.message === '快捷键设置已在其他地方变更。请重新打开编辑器后再试。'
        ? error.message : '无法保存快捷键，请检查浏览器存储权限', true);
    }
  });
  const openShortcuts = () => MaweSettingsPanels.openEditorSettingsAtTab('editor-settings-tab-shortcuts');
  document.getElementById('help-custom-shortcuts').addEventListener('click', openShortcuts);
  const settingsActions = {
    'settings-project': () => MaweSettingsPanels.projectFloatingPanel.open(),
    'settings-global': () => MaweSettingsPanels.editorSettingsFloatingPanel.open(),
    'settings-shortcuts': openShortcuts,
  };
  const settingsCommands = MaweShortcuts.commands.filter(entry => Object.hasOwn(settingsActions, entry.id));
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229
        || isShortcutRecordingTarget(event) || event.getModifierState('AltGraph')) return;
    const value = MaweShortcuts.chord(event);
    const entry = settingsCommands.find(item => MaweShortcuts.bindings(item).includes(value));
    if (!entry || MaweShortcuts.isModalOpen() || (value === 'Space' && isNativeActivationTarget(event))
        || (isTextEditingTarget(event) && !entry.defaults.includes(value))) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) settingsActions[entry.id]();
  }, true);
  const settingsPanel = list.closest('#editor-settings-panel');
  const shortcutsPage = list.closest('[role="tabpanel"]');
  const visibility = new MutationObserver(() => {
    if (settingsPanel?.getAttribute('aria-hidden') === 'true' || shortcutsPage?.hidden) {
      if (recording || searching) { cancel(); message(''); }
      else removeProposal();
    }
  });
  if (settingsPanel) visibility.observe(settingsPanel, { attributes: true, attributeFilter: ['aria-hidden'] });
  if (shortcutsPage) visibility.observe(shortcutsPage, { attributes: true, attributeFilter: ['hidden'] });
  document.addEventListener('mawe:languagechange', () => { cancel(); message(''); });
  render();
})();
}
