import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MaweExportTimeline } from '../io/editor-export-timeline.js';
import { MaweHint } from '../ui/editor-hint.js';
import { getAssStyleLibrary, getAssStyleTransferState, persistAssStyleLibrary, importAssStyleLibrary, reloadAssStyleLibrary, readAssStyleLibraryBackup, waitForAssStyleLibraryLoad } from './editor-wiring-ass-storage.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { AsrEditorUtils } from '../../shared/editor-utils.js';

// File transfer is intentionally separate from project snapshots and subtitle export.
export function createAssStyleTransfer(utils, t = MAWE_I18N.t) {
  const clone = value => JSON.parse(JSON.stringify(value));
  const idPattern = /^[a-z][a-z0-9_-]{0,63}$/u;
  const builtins = new Set(['default', 'ass', 'ass-extension']);
  const schema = 'moy.asr.ass_styles.transfer.v1';
  const comparable = item => {
    const { id, builtin, name, ...fields } = item;
    return JSON.stringify(fields);
  };
  function validate(input) {
    const wrapped = input?.schema === schema;
    if (wrapped && (input.version !== 1 || input.kind !== 'library')) throw new Error(t('ui.ass.library.version'));
    const raw = wrapped ? input.library : input;
    if (!raw || raw.schema !== 'moy.asr.ass_styles.v1' || ![1, 2].includes(raw.version)) {
      throw new Error(t('ui.ass.library.unsupported'));
    }
    for (const key of Object.keys(raw)) if (!['schema', 'version', 'styles', 'assProfiles', 'assignments'].includes(key)) {
      throw new Error(t('ui.unsupported.library.field.0', key));
    }
    if (!Array.isArray(raw.styles) || !Array.isArray(raw.assProfiles) || !raw.assignments
      || raw.styles.length > 65 || raw.assProfiles.length > 64) throw new Error(t('ui.ass.library.invalid-limits'));
    const sets = [];
    for (const entries of [raw.styles, raw.assProfiles]) {
      const ids = new Set();
      for (const item of entries) {
        if (!item || typeof item !== 'object' || Array.isArray(item) || !idPattern.test(item.id || '') || ids.has(item.id)) {
          throw new Error(t('ui.ass.library.invalid-id'));
        }
        ids.add(item.id);
      }
      sets.push(ids);
    }
    for (const profile of raw.assProfiles) if (!sets[0].has(profile.styleId)) throw new Error(t('ui.profile.0.references.a.missing.style', profile.name || profile.id));
    for (const [key, ids] of [['srtBurnStyleId', sets[0]], ['assExportProfileId', sets[1]], ['assExtensionStyleId', sets[0]]]) {
      if (raw.version === 1 && key === 'assExtensionStyleId' && !(key in raw.assignments)) continue;
      if (!ids.has(raw.assignments[key])) throw new Error(t('ui.default.setting.0.references.a.missing.entry', key));
    }
    const normalized = utils.normalizeAssStyleLibrary(raw);
    const changes = [];
    const compare = (value, result, path) => {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error(t('ui.invalid.format.0', path));
        if (raw.version === 2) for (const key of Object.keys(result)) {
          if (!(key in value)) {
            // Libraries saved before either animation group was added use its disabled defaults.
            if ((key === 'pop' || key === 'karaoke') && /^assProfiles\.[^.]+\.animations$/u.test(path)) {
              changes.push(() => t('ui.migrated.0.uses.its.default.value', `${path}.${key}`));
              continue;
            }
            // These MASS fields were added after v2 had already shipped.
            if (['commentColor', 'commentStyle', 'commentScale', 'outlineOpacity', 'backOpacity'].includes(key) && /^styles\.[^.]+$/u.test(path)) {
              changes.push(() => t('ui.migrated.0.uses.its.default.value', `${path}.${key}`));
              continue;
            }
            throw new Error(t('ui.missing.field.0', `${path}.${key}`));
          }
        }
        for (const key of Object.keys(value)) {
          if (!(key in result)) throw new Error(t('ui.unsupported.field.0', `${path}.${key}`));
          compare(value[key], result[key], `${path}.${key}`);
        }
      } else if (JSON.stringify(value) !== JSON.stringify(result)) {
        const knownMigration = (path === 'styles.default.name' && value === 'SRT 默认')
          || (path === 'styles.ass.name' && value === 'ASS')
          || (path === 'assProfiles.ass.name' && value === 'ASS')
          || (path === 'styles.ass-extension.primaryColor' && value === '#ffd34d');
        if (raw.version === 1 || knownMigration) changes.push(() => t('ui.migrated.0', path));
        else throw new Error(t('ui.invalid.value.or.cannot.import.unchanged.0', path));
      }
    };
    if (raw.version === 2 && (normalized.styles.length !== raw.styles.length || normalized.assProfiles.length !== raw.assProfiles.length)) {
      throw new Error(t('ui.ass.library.missing-builtins'));
    }
    for (const [key, items] of [['styles', raw.styles], ['assProfiles', raw.assProfiles]]) {
      for (const item of items) compare(item, normalized[key].find(entry => entry.id === item.id), `${key}.${item.id}`);
    }
    compare(raw.assignments, normalized.assignments, 'assignments');
    return { library: normalized, get warnings() {
      return [
        ...(raw.version === 1 ? [t('ui.ass.library.migrations')] : []),
        ...changes.map(label => label()),
      ];
    } };
  }
  function nextId(source, entries, kind) {
    const existing = new Set(entries.map(item => item.id));
    let hash = 2166136261;
    for (const char of JSON.stringify(source)) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619); }
    const base = `import-${kind}-${(hash >>> 0).toString(36)}`;
    let id = base, index = 2;
    while (existing.has(id)) id = `${base}-${index++}`;
    return id;
  }
  function importedNamePrefix(name) {
    return `${name.slice(0, 68).replace(/[\uD800-\uDBFF]$/u, '').trimEnd()} (导入`;
  }
  function uniqueName(name, entries) {
    const names = new Set(entries.map(item => item.name));
    if (!names.has(name)) return name;
    const prefix = importedNamePrefix(name);
    let index = 1, candidate;
    do { candidate = `${prefix}${index === 1 ? '' : ` ${index}`})`; index += 1; } while (names.has(candidate));
    return candidate;
  }
  function merge(current, incoming) {
    const result = clone(current), styleMap = new Map(), added = [], reused = [];
    for (const source of incoming.styles) {
      const prefix = importedNamePrefix(source.name);
      const match = result.styles.find(item => comparable(item) === comparable(source) &&
        (item.name === source.name || item.name.startsWith(prefix)));
      if (match) { styleMap.set(source.id, match.id); reused.push(t('ui.style.0', source.name)); continue; }
      const idTaken = result.styles.some(item => item.id === source.id);
      const id = builtins.has(source.id) || idTaken ? nextId(source, result.styles, 'style') : source.id;
      const name = uniqueName(source.name, result.styles);
      result.styles.push({ ...clone(source), id, name, builtin: false });
      styleMap.set(source.id, id); added.push(t('ui.style.0', name));
    }
    for (const source of incoming.assProfiles) {
      const mapped = { ...clone(source), styleId: styleMap.get(source.styleId) };
      const prefix = importedNamePrefix(source.name);
      const match = result.assProfiles.find(item => comparable(item) === comparable(mapped) &&
        (item.name === source.name || item.name.startsWith(prefix)));
      if (match) { reused.push(t('ui.profile.0', source.name)); continue; }
      const id = source.id === 'ass' || result.assProfiles.some(item => item.id === source.id)
        ? nextId(mapped, result.assProfiles, 'profile') : source.id;
      const name = uniqueName(source.name, result.assProfiles);
      result.assProfiles.push({ ...mapped, id, name, builtin: false });
      added.push(t('ui.profile.0', name));
    }
    if (result.styles.length > 65 || result.assProfiles.length > 64) throw new Error(t('ui.ass.library.merge-limits'));
    if (new Blob([JSON.stringify(result)]).size > 500 * 1024) throw new Error(t('ui.ass.library.merged-too-large'));
    return { library: result, added, reused };
  }
  return { schema, validate, merge };
}

export function initAssStyleTransfer() {
  const MaweAssTransfer = createAssStyleTransfer(AsrEditorUtils);
  const dialog = document.getElementById('ass-style-import-dialog');
  const input = document.getElementById('ass-style-import-file');
  const preview = document.getElementById('ass-style-import-preview');
  const summaryText = document.getElementById('ass-style-import-summary');
  const confirmButton = document.getElementById('ass-style-import-confirm');
  const cancelButton = document.getElementById('ass-style-import-cancel');
  const modeControls = [...dialog.querySelectorAll('input[name="ass-style-import-mode"]')];
  let imported = null, baseRevision = 0, proposed = null;
  let importing = false;
  const message = text => MaweHint.flashHint(text, 'warning');
  const mode = () => dialog.querySelector('input[name="ass-style-import-mode"]:checked')?.value || 'merge';
  function render() {
    try {
      proposed = mode() === 'merge' ? MaweAssTransfer.merge(getAssStyleLibrary(), imported.library) : { library: imported.library };
      const source = imported.library;
      const slotNames = library => {
        const a = library.assignments;
        const name = (items, id) => items.find(item => item.id === id)?.name || id;
        return MAWE_I18N.t('ui.srt.0.ass.1.secondary.2', name(library.styles, a.srtBurnStyleId), name(library.assProfiles, a.assExportProfileId), name(library.styles, a.assExtensionStyleId));
      };
      const summary = (mode() === 'merge'
        ? [MAWE_I18N.t('ui.add.0.reuse.1.current.defaults.stay.unchanged', proposed.added.length, proposed.reused.length), ...proposed.added.map(x => `＋ ${x}`), ...proposed.reused.map(x => `＝ ${x}`)]
        : [MAWE_I18N.t('ui.replace.all.0.current.styles.1.profiles.and.defaults', getAssStyleLibrary().styles.length, getAssStyleLibrary().assProfiles.length),
          MAWE_I18N.t('ui.current.defaults.0', slotNames(getAssStyleLibrary())), MAWE_I18N.t('ui.restored.defaults.0', slotNames(source)),
          ...getAssStyleLibrary().styles.map(x => MAWE_I18N.t('ui.current.style.0', x.name)), ...getAssStyleLibrary().assProfiles.map(x => MAWE_I18N.t('ui.current.profile.0', x.name)),
          MAWE_I18N.t('ui.restore.0.styles.and.1.profiles', source.styles.length, source.assProfiles.length),
          ...source.styles.map(x => MAWE_I18N.t('ui.style.0', x.name)), ...source.assProfiles.map(x => MAWE_I18N.t('ui.profile.0', x.name))]);
      const fonts = [...new Set(source.styles.map(style => style.fontName))].join('、');
      const unchanged = JSON.stringify(proposed.library) === JSON.stringify(getAssStyleLibrary());
      summaryText.textContent = summary[0];
      preview.textContent = [...summary.slice(1), ...imported.warnings,
        MAWE_I18N.t('ui.fonts.not.checked.verify.on.the.destination.0', fonts),
        unchanged ? MAWE_I18N.t('ui.the.library.is.unchanged.the.previous.backup.is.retained')
          : MAWE_I18N.t('ui.a.backup.of.the.current.library.will.be.kept')].join('\n');
      confirmButton.disabled = unchanged;
    } catch (error) { proposed = null; summaryText.textContent = ''; preview.textContent = error.message || String(error); confirmButton.disabled = true; }
  }
  document.getElementById('ass-style-export-library')?.addEventListener('click', async () => {
    await waitForAssStyleLibraryLoad();
    const payload = { schema: MaweAssTransfer.schema, version: 1, kind: 'library', library: AsrEditorUtils.normalizeAssStyleLibrary(getAssStyleLibrary()) };
    try { await MaweExportTimeline.downloadFile(JSON.stringify(payload, null, 2), 'MAW-ASS样式库.json', 'application/json',
      { desc: 'MAW ASS 样式库', types: { 'application/json': ['.json'] } }); }
    catch (error) { message(MAWE_I18N.t('editor.styles.exportFailed', error.message || String(error))); }
  });
  document.getElementById('ass-style-import-library')?.addEventListener('click', () => { input.value = ''; input.click(); });
  async function openImport(value, selectedMode = 'merge') {
    await waitForAssStyleLibraryLoad();
    if (getAssStyleTransferState().dirty) {
      await persistAssStyleLibrary();
      if (getAssStyleTransferState().dirty) throw new Error(MAWE_I18N.t('ui.ass.library.save-first'));
    }
    imported = MaweAssTransfer.validate(value);
    baseRevision = getAssStyleTransferState().revision;
    dialog.querySelector(`input[value="${selectedMode}"]`).checked = true;
    render(); dialog.showModal();
  }
  input?.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (file.size > 512 * 1024) throw new Error(MAWE_I18N.t('ui.ass.library.file-size'));
      await openImport(JSON.parse(await file.text()));
    } catch (error) { message(MAWE_I18N.t('editor.styles.cannotImport', error.message || String(error))); }
  });
  document.getElementById('ass-style-restore-backup')?.addEventListener('click', async () => {
    document.querySelector('.ass-style-more-actions')?.removeAttribute('open');
    try {
      const backup = await readAssStyleLibraryBackup();
      await openImport(backup, 'restore');
    } catch (error) { message(MAWE_I18N.t('editor.styles.cannotRestore', MAWE_I18N.feedback(error))); }
  });
  document.addEventListener('mawe:languagechange', () => { if (dialog.open && imported && !importing) render(); });
  modeControls.forEach(el => el.addEventListener('change', render));
  dialog.addEventListener('cancel', event => { if (importing) event.preventDefault(); });
  cancelButton?.addEventListener('click', () => { if (!importing) dialog.close(); });
  confirmButton?.addEventListener('click', async () => {
    if (importing) return;
    if (!proposed || baseRevision !== getAssStyleTransferState().revision || getAssStyleTransferState().dirty) { message(MAWE_I18N.t('ui.ass.library.changed')); dialog.close(); return; }
    importing = true;
    confirmButton.disabled = true;
    cancelButton.disabled = true;
    modeControls.forEach(control => { control.disabled = true; });
    try {
      await importAssStyleLibrary(proposed.library, baseRevision);
      dialog.close();
    } catch (error) { preview.textContent = `${MAWE_I18N.t('editor.styles.importFailed', MAWE_I18N.feedback(error))}\n\n${preview.textContent}`; }
    finally {
      importing = false;
      confirmButton.disabled = false;
      cancelButton.disabled = false;
      modeControls.forEach(control => { control.disabled = false; });
    }
  });
  document.getElementById('ass-style-reload-library')?.addEventListener('click', async () => {
    document.querySelector('.ass-style-more-actions')?.removeAttribute('open');
    if (getAssStyleTransferState().dirty && !editorDialogs.confirm(MAWE_I18N.t('ui.reloading.will.discard.unsaved.changes.you.can.export.the'))) return;
    await reloadAssStyleLibrary();
  });
}
