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
  const shortcutLabels = {
    'play': () => MAWE_I18N.t('ui.play.pause'),
    'reverse': () => MAWE_I18N.t('ui.reverse.decrease.speed'),
    'stop': () => MAWE_I18N.t('ui.stop.reset.speed'),
    'forward': () => MAWE_I18N.t('ui.forward.increase.speed'),
    'nav-a': () => MAWE_I18N.t('ui.previous.subtitle.horizontal'),
    'extend-a': () => MAWE_I18N.t('ui.extend.selection.previous.subtitle.horizontal'),
    'nav-d': () => MAWE_I18N.t('ui.next.subtitle.horizontal'),
    'extend-d': () => MAWE_I18N.t('ui.extend.selection.next.subtitle.horizontal'),
    'nav-w': () => MAWE_I18N.t('ui.previous.subtitle.vertical'),
    'extend-w': () => MAWE_I18N.t('ui.extend.selection.previous.subtitle.vertical'),
    'nav-s': () => MAWE_I18N.t('ui.next.subtitle.vertical'),
    'extend-s': () => MAWE_I18N.t('ui.extend.selection.next.subtitle.vertical'),
    'seek-ArrowLeft': () => MAWE_I18N.t('ui.earlier.seek.move.subtitle'),
    'snap-ArrowLeft': () => MAWE_I18N.t('ui.earlier.snap.to.boundary'),
    'start-ArrowLeft': () => MAWE_I18N.t('ui.earlier.adjust.start'),
    'end-ArrowLeft': () => MAWE_I18N.t('ui.earlier.adjust.end'),
    'independent-ArrowLeft': () => MAWE_I18N.t('ui.earlier.move.invert.linking'),
    'independent-start-ArrowLeft': () => MAWE_I18N.t('ui.earlier.adjust.start.invert.linking'),
    'independent-end-ArrowLeft': () => MAWE_I18N.t('ui.earlier.adjust.end.invert.linking'),
    'seek-ArrowRight': () => MAWE_I18N.t('ui.later.seek.move.subtitle'),
    'snap-ArrowRight': () => MAWE_I18N.t('ui.later.snap.to.boundary'),
    'start-ArrowRight': () => MAWE_I18N.t('ui.later.adjust.start'),
    'end-ArrowRight': () => MAWE_I18N.t('ui.later.adjust.end'),
    'independent-ArrowRight': () => MAWE_I18N.t('ui.later.move.invert.linking'),
    'independent-start-ArrowRight': () => MAWE_I18N.t('ui.later.adjust.start.invert.linking'),
    'independent-end-ArrowRight': () => MAWE_I18N.t('ui.later.adjust.end.invert.linking'),
    'track-up': () => MAWE_I18N.t('ui.switch.to.the.subtitle.track.above'),
    'track-down': () => MAWE_I18N.t('ui.switch.to.the.subtitle.track.below'),
    'home': () => MAWE_I18N.t('ui.jump.to.start'),
    'end': () => MAWE_I18N.t('ui.jump.to.end'),
    'select-all': () => MAWE_I18N.t('ui.select.all.subtitles'),
    'deselect': () => MAWE_I18N.t('ui.deselect.2'),
    'merge-prev': () => MAWE_I18N.t('ui.merge.previous.subtitle'),
    'merge-next': () => MAWE_I18N.t('ui.merge.next.subtitle'),
    'split': () => MAWE_I18N.t('ui.split.subtitle'),
    'merge': () => MAWE_I18N.t('ui.merge.selected.subtitles'),
    'edit': () => MAWE_I18N.t('ui.focus.subtitle.editor'),
    'preview': () => MAWE_I18N.t('ui.seek.to.and.play.selected.subtitle'),
    'cue-start': () => MAWE_I18N.t('ui.jump.to.cue.start'),
    'cue-end': () => MAWE_I18N.t('ui.jump.to.cue.end'),
    'trim-start': () => MAWE_I18N.t('ui.set.start.to.timing.reference'),
    'trim-end': () => MAWE_I18N.t('ui.set.end.to.timing.reference'),
    'add': () => MAWE_I18N.t('ui.create.subtitle'),
    'bind': () => MAWE_I18N.t('ui.bind.main.and.secondary.subtitles'),
    'unbind': () => MAWE_I18N.t('ui.unbind.secondary.subtitle'),
    'align': () => MAWE_I18N.t('ui.align.secondary.subtitle.timing'),
    'sticker': () => MAWE_I18N.t('ui.assign.sticker'),
    'select-tool': () => MAWE_I18N.t('ui.select.tool'),
    'razor-tool': () => MAWE_I18N.t('ui.razor.tool'),
    'delete': () => MAWE_I18N.t('ui.delete.selected.subtitles'),
    'undo': () => MAWE_I18N.t('ui.undo.2'),
    'redo': () => MAWE_I18N.t('ui.redo'),
    'save': () => MAWE_I18N.t('ui.save.project'),
    'save-as': () => MAWE_I18N.t('ui.save.project.as'),
    'color-0': () => MAWE_I18N.t('ui.clear.color'),
    'color-1': () => MAWE_I18N.t('ui.assign.color.1'),
    'color-2': () => MAWE_I18N.t('ui.assign.color.2'),
    'color-3': () => MAWE_I18N.t('ui.assign.color.3'),
    'color-4': () => MAWE_I18N.t('ui.assign.color.4'),
    'color-5': () => MAWE_I18N.t('ui.assign.color.5'),
    'color-6': () => MAWE_I18N.t('ui.assign.color.6'),
    'color-7': () => MAWE_I18N.t('ui.assign.color.7'),
    'color-8': () => MAWE_I18N.t('ui.assign.color.8'),
    'color-9': () => MAWE_I18N.t('ui.assign.color.9'),
    'command-palette': () => MAWE_I18N.t('ui.search.commands'),
    'format-emphasis': () => MAWE_I18N.t('ui.toggle.emphasis.on.selected.text'),
    'format-italic': () => MAWE_I18N.t('ui.toggle.italics.on.selected.text'),
    'format-muted': () => MAWE_I18N.t('ui.toggle.muted.style.on.selected.text'),
    'settings-project': () => MAWE_I18N.t('ui.project.settings'),
    'settings-global': () => MAWE_I18N.t('ui.global.settings'),
    'settings-shortcuts': () => MAWE_I18N.t('ui.keyboard.shortcut.settings'),
  };
  const entryLabel = entry => shortcutLabels[entry.id]?.() ?? entry.label;
  // Keep the stored chord stable and localize only the label on the keycap.
  const displayChord = value => MaweShortcuts.displayChord(value).replace(/\bSpace$/, () => MAWE_I18N.t('ui.space'));
  const savedWarnings = MaweShortcuts.takeSavedBindingWarnings();
  if (savedWarnings.length) {
    const template = MAWE_I18N.t('ui.ignored.invalid.saved.shortcut.label.chord.reason.detail.other');
    const notice = savedWarnings.map(warning => template
      .replaceAll('{label}', MAWE_I18N.feedback(warning.label))
      .replaceAll('{chord}', warning.chord)
      .replaceAll('{reason}', MAWE_I18N.feedback(warning.reason))
      .replaceAll('{detail}', MAWE_I18N.feedback(warning.detail || ''))).join('\n');
    MaweHint.flashHint(notice, 'warning', { durationMs: 8000 });
  }
  const groups = [
    ['settings', () => MAWE_I18N.t('ui.settings')],
    ['playback', () => MAWE_I18N.t('ui.playback.controls')], ['navigation', () => MAWE_I18N.t('ui.navigation.and.selection')], ['timing', () => MAWE_I18N.t('ui.timing.adjustments')],
    ['editing', () => MAWE_I18N.t('ui.subtitle.editing')], ['bilingual', () => MAWE_I18N.t('ui.main.and.secondary.subtitles')], ['appearance', () => MAWE_I18N.t('ui.colors.and.stickers')], ['project', () => MAWE_I18N.t('ui.project.saving')],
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
    status.textContent = text;
    status.classList.toggle('shortcut-settings-error', error);
    if (error) MaweHint.flashHint(status.textContent, 'warning', { durationMs: 4000 });
  }
  function keyTitle(entry) {
    return entry.id === 'edit' ? MAWE_I18N.t('ui.unmodified.enter.is.reserved.for.activating.the.subtitle.editor')
      : MAWE_I18N.t('ui.default.2') + (entry.defaults.map(displayChord).join(' / ') || MAWE_I18N.t('ui.unassigned'));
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
    keySearch.textContent = MAWE_I18N.t('ui.search.by.key');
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
        proposal = { id, value, next,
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
        ? MAWE_I18N.t('ui.shortcut.saved.the.system.or.browser.may.intercept.it.2')
        : MAWE_I18N.t('ui.shortcut.saved.the.system.or.browser.may.intercept.it')) : MAWE_I18N.t('ui.shortcut.saved'));
    } catch (error) {
      if (approve) focusKey(id);
      const messageText = error.message || '';
      const arrowPrefix = '方向键保留给原有方向键操作：';
      const clipboardPrefix = '快捷键保留给复制、粘贴和剪切：';
      const duplicatePrefix = '拆分快捷键派生组合发生冲突，无法区分三种拆分操作：';
      const altDuplicatePrefix = '键盘快捷键的 Alt 派生组合冲突，无法保留原修饰键语义：';
      message(messageText.startsWith(arrowPrefix)
        ? MAWE_I18N.t('ui.arrow.keys.are.reserved.for.their.original.arrow.key') + '：' + messageText.slice(arrowPrefix.length)
        : messageText.startsWith(clipboardPrefix)
        ? MAWE_I18N.t('ui.shortcut.reserved.for.copy.paste.and.cut') + '：' + messageText.slice(clipboardPrefix.length)
        : messageText.startsWith('快捷键冲突：')
        ? MAWE_I18N.t('ui.shortcut.conflict') + MAWE_I18N.feedback(messageText.slice(6))
        : messageText.startsWith(duplicatePrefix)
            ? MAWE_I18N.t('ui.derived.split.shortcuts.collide.so.the.three.split.operations') + messageText.slice(duplicatePrefix.length)
          : messageText.startsWith(altDuplicatePrefix)
            ? MAWE_I18N.t('ui.this.alt.modified.shortcut.conflicts.so.the.original.modifier') + messageText.slice(altDuplicatePrefix.length)
          : error.messageId ? MAWE_I18N.feedback(error) : MAWE_I18N.t('ui.unable.to.save.shortcuts.check.browser.storage.permissions'), true);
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
      actions: pending.released.map(entryLabel).join(' / '),
      target: entryLabel(entry),
    };
    question.textContent = MAWE_I18N.t('ui.chord.is.assigned.to.actions.remove.the.conflicting.binding.and')
      .replace(/\{(chord|actions|target)\}/g, (_, key) => fields[key]);
    if (pending.released.some(entry => entry.chords.some(chord => chord !== pending.value))) {
      const released = pending.released.map(entry => entryLabel(entry) + '：'
        + entry.chords.map(displayChord).join(' / ')).join('；');
      question.textContent += ' ' + MAWE_I18N.t('ui.bindings.to.remove.bindings').replace('{bindings}', released);
    }
    const actions = document.createElement('div');
    actions.className = 'shortcut-settings-transfer-actions';
    for (const [kind, label, handler] of [
      ['confirm', MAWE_I18N.t('ui.unbind.and.assign'), () => change(pending.id, pending.value, pending.next, pending)],
      ['cancel', MAWE_I18N.t('ui.cancel'), () => removeProposal(true)],
    ]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `shortcut-settings-transfer-${kind}`;
      button.textContent = label;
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
    return !query || [entry.label, entryLabel(entry), ...values.map(displayChord), ...values.map(MaweShortcuts.displayChord)]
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
      summary.textContent = groupLabel();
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
        label.textContent = entryLabel(entry);
        if (customized) {
          const badge = document.createElement('span');
          badge.className = 'shortcut-settings-customized';
          badge.textContent = MAWE_I18N.t('ui.customized');
          label.append(badge);
        }
        if (MaweShortcuts.effectiveBindings(entry).some(binding => mayReload(binding.chord))) {
          const badge = document.createElement('span');
          badge.className = 'shortcut-settings-customized';
          badge.textContent = MAWE_I18N.t('ui.may.reload.the.page');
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
          button.setAttribute('aria-label', entryLabel(entry) + ' — ' + title);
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
            message(MAWE_I18N.t('ui.press.a.new.shortcut.esc.cancels'));
          });
          button.setAttribute('aria-pressed', String(active));
          if (kind === 'key') {
            button.className = 'shortcut-settings-key';
            button.title = keyTitle(entry);
          }
          button.textContent = active ? MAWE_I18N.t('ui.press.a.key') : kind === 'add' ? '+' : title;
          return button;
        }
        current.forEach((value, index) => {
          const pair = document.createElement('div');
          pair.className = 'shortcut-binding';
          const key = recorder('key', index, displayChord(value));
          pair.append(key);
          if (entry.id === 'edit' && value === 'Enter') key.disabled = true;
          else {
            const clear = control('clear', index, MAWE_I18N.t('ui.clear.2') + ' ' + displayChord(value),
              () => change(entry.id, '', current.filter((_, i) => i !== index)));
            clear.textContent = '×';
            pair.append(clear);
          }
          controls.append(pair);
        });
        controls.append(current.length
          ? recorder('add', current.length, MAWE_I18N.t('ui.shortcut.add'))
          : recorder('key', 0, MAWE_I18N.t('ui.unassigned')));
        if (customized) {
          const reset = control('reset', 0, MAWE_I18N.t('ui.restore.defaults'), () => change(entry.id, null));
          reset.textContent = MAWE_I18N.t('ui.restore.defaults');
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
      empty.textContent = MAWE_I18N.t('ui.no.matching.shortcuts');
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
      if (event.key === 'Tab') { cancel(); message(MAWE_I18N.t('ui.recording.cancelled')); return; }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') { cancel(); message(MAWE_I18N.t('ui.recording.cancelled')); return; }
      if (event.isComposing || event.repeat) return;
      const value = MaweShortcuts.chord(event);
      if (!value) return;
      keyFilter = value;
      filter.value = displayChord(value);
      cancel();
      message(MAWE_I18N.t('ui.filtered.by.current.binding'));
      return;
    }
    if (!recording) return;
    const button = event.target.closest?.('[data-shortcut-control][aria-pressed="true"]');
    if (!button || button.dataset.shortcutId !== recording) { cancel(); return; }
    if (event.key === 'Tab') { cancel(); message(MAWE_I18N.t('ui.recording.cancelled')); return; }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape') { cancel(); message(MAWE_I18N.t('ui.recording.cancelled')); return; }
    if (event.isComposing || event.repeat) return;
    const value = MaweShortcuts.chord(event);
    if (!value) return;
    const entry = MaweShortcuts.commands.find(item => item.id === recording);
    const next = [...MaweShortcuts.bindings(entry)];
    if (next.some((key, index) => key === value && index !== recordingIndex)) {
      message(MAWE_I18N.t('ui.shortcut.duplicate'), true);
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
    if (searching) { cancel(); message(MAWE_I18N.t('ui.recording.cancelled')); return; }
    cancel();
    searching = true;
    keySearch.setAttribute('aria-pressed', 'true');
    keySearch.textContent = MAWE_I18N.t('ui.press.a.key');
    keySearch.focus();
    message(MAWE_I18N.t('ui.press.a.shortcut.to.search.esc.cancels'));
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
      message(MAWE_I18N.t('ui.default.shortcuts.restored'));
    } catch (error) {
      message(error.messageId
        ? MAWE_I18N.feedback(error) : MAWE_I18N.t('ui.unable.to.save.shortcuts.check.browser.storage.permissions'), true);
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
