import { MaweHost } from '../boot/editor-host.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweSelection } from '../cues/editor-selection.js';
import { getCurrentCuePanelTarget } from '../cues/editor-cue-panel.js';
import { MaweSegmentOps } from '../cues/editor-segment-ops.js';
import { MaweNavPreview } from '../cues/editor-nav-preview.js';
import { MaweHint } from './editor-hint.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { getSubtitleTimelineDuration } from '../state/editor-multi-subtitle-core.js';
import { MaweState } from '../state/editor-state.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweProjectSave } from '../io/editor-project-save.js';
import { MaweServerSave } from '../io/editor-server-save.js';
import { MaweSettingsPanels } from './editor-settings-panels.js';
import { MaweHelpPanel } from './editor-help-panel.js';
import { cueCommands } from './editor-cue-commands.js';
import { registerBuiltinCommands } from './editor-command-defs.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweShortcuts, isShortcutRecordingTarget } from '../cues/editor-shortcuts.js';
import { isNativeActivationTarget, isPlaybackKeyboardTarget, isTextEditingTarget } from '../cues/editor-keyboard-targets.js';

const RECENTS_KEY = 'mawe-command-palette-recents';
const RECENTS_LIMIT = 8;
const SUGGESTIONS = [
  'edit.merge', 'edit.edit', 'edit.split', 'edit.merge-prev', 'edit.merge-next',
  'panel.plain-text', 'file.open', 'panel.speakers', 'file.save', 'edit.search',
  'panel.text-process', 'edit.undo', 'edit.redo', 'edit.select-all', 'settings.global', 'help.shortcuts',
];

export function createCommandRegistry({
  storage, translate = text => text, localeAliases = () => [], shortcutFor = () => '', reportError = console.error,
} = {}) {
  const normalize = value => value.normalize('NFKC').toLowerCase().trim();

  function score(text, term) {
    if (text === term) return 400;
    if (text.startsWith(term)) return 300;
    if (text.includes(term)) return 200;
    let offset = 0;
    let start = -1;
    for (const char of term) {
      const match = text.indexOf(char, offset);
      if (match < 0) return 0;
      if (start < 0) start = match;
      offset = match + char.length;
    }
    return 100 - Math.min(99, offset - start - term.length);
  }

  const commands = new Map();
  const providers = new Set();
  let recents = [];
  try {
    const saved = JSON.parse(storage?.getItem(RECENTS_KEY) ?? '[]');
    if (Array.isArray(saved)) recents = [...new Set(saved.filter(id => typeof id === 'string'))].slice(0, RECENTS_LIMIT);
  } catch { /* Unavailable or corrupt storage must not disable the palette. */ }

  function validate(def) {
    if (!def || typeof def.id !== 'string' || !/^[\w-]+(?:\.[\w-]+)+$/.test(def.id)
        || typeof def.title !== 'string' || !def.title.trim()
        || typeof def.category !== 'string' || !def.category.trim()
        || typeof def.run !== 'function' || (def.when != null && typeof def.when !== 'function')
        || (def.shortcut != null && typeof def.shortcut !== 'string')
        || (def.keywords != null && (!Array.isArray(def.keywords) || def.keywords.some(k => typeof k !== 'string')))) {
      throw new TypeError('Invalid command definition');
    }
    return Object.freeze({ ...def, keywords: Object.freeze([...(def.keywords ?? [])]) });
  }

  function register(def) {
    const command = validate(def);
    if (commands.has(command.id)) throw new Error(`Duplicate command: ${command.id}`);
    commands.set(command.id, command);
    return () => commands.get(command.id) === command && unregister(command.id);
  }

  function unregister(id) { return commands.delete(id); }

  function registerProvider(provider) {
    if (typeof provider !== 'function') throw new TypeError('Expected a command provider');
    providers.add(provider);
    return () => providers.delete(provider);
  }

  function available(command) {
    try { return command.when?.() !== false; }
    catch (error) { reportError(error); return false; }
  }

  function list(query = '') {
    const terms = normalize(query).split(/\s+/).filter(Boolean);
    // Many rows share a title/category (e.g. one command per speaker). Keep
    // search text local to this query so language and shortcut changes are live.
    const variants = new Map();
    function localized(text) {
      if (!variants.has(text)) variants.set(text, [...new Set([text, translate(text), ...localeAliases(text)].map(normalize))]);
      return variants.get(text);
    }
    const all = new Map(commands);
    for (const provider of providers) {
      try {
        for (const def of provider() ?? []) {
          const command = validate(def);
          if (!all.has(command.id)) all.set(command.id, command);
        }
      } catch (error) { reportError(error); }
    }
    const results = [];
    for (const command of all.values()) {
      const enabled = available(command);
      if (!enabled && (!terms.length || !command.unavailableReason)) continue;
      const disabledReason = enabled ? '' : command.unavailableReason;
      const { title, category, keywords } = command;
      const shortcut = command.shortcutId ? shortcutFor(command.shortcutId) : command.shortcut;
      let rank = 0;
      if (terms.length) {
        const titles = localized(title);
        const aliases = [command.id, ...keywords, command.detail || '',
          ...(shortcut ? [shortcut, shortcut.replaceAll('Ctrl', 'Cmd'), shortcut.replaceAll('Cmd', 'Ctrl')] : [])].map(normalize);
        aliases.push(...localized(category));
        for (const term of terms) {
          let match = 0;
          for (const text of titles) match = Math.max(match, score(text, term) * 2);
          if (match < 400) for (const text of aliases) match = Math.max(match, score(text, term));
          if (!match) { rank = 0; break; }
          rank += match;
        }
        if (!rank) continue;
        if (command.action) rank++;
      }
      const recent = recents.indexOf(command.id);
      const suggestion = SUGGESTIONS.indexOf(command.id);
      results.push({ command, shortcut, rank, recent, suggestion, disabledReason });
    }
    const priority = index => index < 0 ? Infinity : index;
    return results.sort((a, b) => terms.length ? b.rank - a.rank :
      (Number(!!b.command.contextual) - Number(!!a.command.contextual)
        || priority(a.recent) - priority(b.recent) || priority(a.suggestion) - priority(b.suggestion)));
  }

  function markUsed(id) {
    recents = [id, ...recents.filter(recent => recent !== id)].slice(0, RECENTS_LIMIT);
    try { storage?.setItem(RECENTS_KEY, JSON.stringify(recents)); }
    catch { /* Keep the in-memory history. */ }
  }

  return Object.freeze({ register, unregister, registerProvider, list, available, markUsed });
}

export let MaweCommandPalette;

export function initMaweCommandPalette(fileActions) {
  const button = document.getElementById('command-palette-open');
  const dialog = document.getElementById('command-palette');
  if (!button || !dialog?.showModal) return;
  const input = document.getElementById('command-palette-query');
  const closeButton = document.getElementById('command-palette-close');
  const list = document.getElementById('command-palette-results');
  const empty = document.getElementById('command-palette-empty');
  const translate = (text, language) => MAWE_I18N?.translateText(text, language) ?? text;
  const registry = createCommandRegistry({
    storage: MaweHost.storage,
    translate: text => translate(text, 'en'),
    localeAliases: text => {
      const current = MAWE_I18N?.language;
      return current === 'ja' || current === 'zh-TW' ? [translate(text, current)] : [];
    },
    shortcutFor: MaweShortcuts.shortcutLabel,
  });
  const mac = /Mac|iPhone|iPad/.test(navigator.platform);
  const modifierLabel = shortcut => mac ? shortcut.replace('Ctrl', 'Cmd') : shortcut;
  let previousFocus, rows = [], active = -1;

  function select(index, scroll = true) {
    if (!rows.length) return;
    list.children[active]?.setAttribute('aria-selected', 'false');
    active = Math.max(0, Math.min(rows.length - 1, index));
    const option = list.children[active];
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    if (scroll) option.scrollIntoView({ block: 'nearest' });
  }

  function createOption({ command, shortcut, disabledReason }, showRecent) {
    const option = document.createElement('li');
    option.dataset.commandId = command.id;
    if (disabledReason) option.setAttribute('aria-disabled', 'true');
    option.setAttribute('role', 'option');
    option.setAttribute('aria-selected', 'false');
    const label = document.createElement('span');
    const category = document.createElement('span');
    category.className = 'command-palette-category';
    category.textContent = `${translate(command.category)}: `;
    label.append(category, translate(command.title));
    if (command.detail) {
      const detail = document.createElement('bdi');
      detail.dataset.speakerProjectContent = '';
      detail.textContent = command.detail;
      label.append(' · ', detail);
    }
    if (command.color) {
      const swatch = document.createElement('i');
      swatch.className = 'command-color';
      swatch.style.backgroundColor = command.color;
      option.append(swatch);
    }
    option.append(label);
    if (disabledReason) {
      const reason = document.createElement('small');
      reason.textContent = translate(disabledReason);
      option.append(reason);
    }
    if (showRecent) {
      const badge = document.createElement('small');
      badge.textContent = MAWE_I18N.t('ui.recent');
      option.append(badge);
    }
    if (shortcut) {
      const badge = document.createElement('kbd');
      badge.textContent = modifierLabel(shortcut);
      option.append(badge);
    }
    return option;
  }

  // Reuse matching options as the query narrows. Always refresh the command
  // objects: the selection or provider may have changed since the last input.
  let rendered = new Map();
  function render(keepSelection = false) {
    const previous = keepSelection ? rows[active]?.command.id : null;
    const query = input.value.trim();
    const resetScroll = dialog.open && list.scrollTop > 0;
    rows = registry.list(query);
    list.children[active]?.setAttribute('aria-selected', 'false');
    active = -1;
    input.removeAttribute('aria-activedescendant');
    const next = new Map();
    rows.forEach((row, index) => {
      const { command, shortcut, recent, disabledReason } = row;
      const showRecent = !query && recent >= 0;
      const key = JSON.stringify([MAWE_I18N.language, command.title, command.category, command.detail,
        command.color, shortcut, disabledReason, showRecent]);
      const cached = rendered.get(command.id);
      const option = cached?.key === key ? cached.option : createOption(row, showRecent);
      if (option.dataset.index !== String(index)) {
        option.id = `command-palette-option-${index}`;
        option.dataset.index = String(index);
      }
      next.set(command.id, { key, option });
    });
    for (const [id, { option }] of rendered) {
      if (next.get(id)?.option !== option) option.remove();
    }
    let cursor = list.firstChild;
    for (const { option } of next.values()) {
      if (cursor === option) cursor = cursor.nextSibling;
      else list.insertBefore(option, cursor);
    }
    rendered = next;
    empty.hidden = rows.length !== 0;
    input.setAttribute('aria-expanded', String(rows.length !== 0));
    if (resetScroll) list.scrollTop = 0;
    const index = rows.findIndex(row => row.command.id === previous);
    select(index, index > 0);
  }

  // Don't layer commands that can replace an in-flight edit over a blocking editor dialog.
  function open(focusTarget = document.activeElement) {
    if (!MaweShortcuts.isDialogModalOpen()) showPalette(focusTarget);
  }

  function showPalette(focusTarget) {
    previousFocus = focusTarget;
    input.value = '';
    render();
    dialog.showModal();
    list.scrollTop = 0;
    input.focus({ preventScroll: true });
  }

  function close() {
    if (!dialog.open) return;
    dialog.close();
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    previousFocus = null;
  }

  async function execute(index) {
    const id = rows[index]?.command.id;
    if (!dialog.open || !id) return;
    // A provider or a registration may have changed since the last render.
    const command = registry.list().find(row => row.command.id === id)?.command;
    if (!command || rows[index].disabledReason || command.subject !== rows[index].command.subject) {
      render(true);
      return;
    }
    close();
    try {
      // Invoke before awaiting to preserve native picker/fullscreen user activation.
      if (await command.run() !== false && !command.subject) registry.markUsed(command.id);
    } catch (error) {
      MaweHint.flashHint(MAWE_I18N.t('ui.unable.to.run.command'), 'warning', { error });
    }
  }

  const paletteShortcut = MaweShortcuts.commands.find(entry => entry.id === 'command-palette');
  function refreshShortcutBadge() {
    const shortcuts = MaweShortcuts.bindings(paletteShortcut).map(MaweShortcuts.displayChord);
    const keyLabel = shortcuts.join(' / ');
    button.title = keyLabel ? `${MAWE_I18N.t('ui.search.commands')} (${keyLabel})` : MAWE_I18N.t('ui.search.commands');
    if (shortcuts.length) button.setAttribute('aria-keyshortcuts', shortcuts.map(shortcut =>
      shortcut.replace(/^Cmd\+/, 'Meta+').replace(/^Ctrl\+/, 'Control+')).join(' '));
    else button.removeAttribute('aria-keyshortcuts');
  }
  refreshShortcutBadge();
  document.addEventListener('mawe:shortcutchange', refreshShortcutBadge);
  document.addEventListener('mawe:languagechange', refreshShortcutBadge);
  button.addEventListener('click', () => open(button));
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  input.addEventListener('input', () => render());
  list.addEventListener('mousedown', event => { if (event.target.closest('[role="option"]')) event.preventDefault(); });
  list.addEventListener('click', event => {
    const option = event.target.closest('[data-index]');
    if (option) void execute(Number(option.dataset.index));
  });
  for (const event of ['mawe:languagechange', 'mawe:shortcutchange']) {
    document.addEventListener(event, () => { if (dialog.open) render(true); });
  }

  function canToggleFrom(event, chord) {
    if (chord === 'Space') {
      // Capture precedes document guards, so leave physical native activation
      // alone except on playback controls where Space already toggles playback.
      if (isNativeActivationTarget(event) && !isPlaybackKeyboardTarget(event)) return false;
    }
    if (!isTextEditingTarget(event) || paletteShortcut.defaults.includes(chord)) return true;
    // A Ctrl/Cmd remap can close the palette from its own search input, but
    // must not claim those modifiers in unrelated text fields or capture typing.
    return dialog.open && event.target === input && (event.ctrlKey || event.metaKey)
      && !event.getModifierState('AltGraph');
  }

  // Window capture runs before document-level bindings, including global save and Escape.
  window.addEventListener('keydown', event => {
    const composing = event.isComposing || event.keyCode === 229;
    const chord = MaweShortcuts.chord(event);
    const toggle = !composing && !isShortcutRecordingTarget(event)
      && MaweShortcuts.effectiveBindings(paletteShortcut).some(binding => binding.chord === chord)
      && canToggleFrom(event, chord);
    if (!dialog.open && !toggle) return;
    if (toggle) {
      if (!dialog.open && MaweShortcuts.isDialogModalOpen()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) { if (dialog.open) close(); else showPalette(document.activeElement); }
      return;
    }
    event.stopImmediatePropagation();
    if (composing) return;
    const key = event.key;
    if (key === 'Escape') { event.preventDefault(); close(); return; }
    // Let the close button handle Enter and Space without running a result.
    if (event.target === closeButton && (key === 'Enter' || key === ' ')) return;
    // Don't fall back to the browser's Save Page command when editor save is isolated.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && key.toLowerCase() === 's') event.preventDefault();
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) void execute(active);
    } else if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Home' || key === 'End') {
      event.preventDefault();
      select(key === 'Home' ? 0 : key === 'End' ? rows.length - 1 : active + (key === 'ArrowDown' ? 1 : -1));
    }
  }, true);
  window.addEventListener('keyup', event => { if (dialog.open) event.stopImmediatePropagation(); }, true);

  registerBuiltinCommands(registry, {
    MaweBoot, MaweSelection, getCurrentCuePanelTarget, getSubtitleTimelineDuration, MaweSegmentOps, MaweNavPreview,
    MaweCoreState, MaweState, MaweMediaPlayback, MaweProjectSave, MaweServerSave, MaweSettingsPanels, MaweHelpPanel,
  }, document, fileActions);
  registry.registerProvider(() => cueCommands(translate));
  MaweCommandPalette = Object.freeze({ ...registry, open, close });
}
