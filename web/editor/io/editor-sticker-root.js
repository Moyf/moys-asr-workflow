import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { renderAll } from '../cues/editor-cue-panel.js';
import { MaweStickerOverlay } from '../media/editor-sticker-overlay.js';
import { MaweAssFrame } from '../styles/editor-wiring-ass-frame.js';
import { MaweExportTimeline } from './editor-export-timeline.js';
import { MaweServerSave } from './editor-server-save.js';
export let MaweStickerRoot;
export function initStickerRootModule() {
  // Personal default directory and project override share the existing validated server endpoint.
  const DEFAULT_ROOT_KEY = 'moy.asr.editor.sticker-root.v1';
  const defaultInput = /** @type {HTMLInputElement} */ (document.getElementById('sticker-root-input'));
  const defaultButton = /** @type {HTMLButtonElement} */ (document.getElementById('sticker-root-read'));
  const defaultBrowse = /** @type {HTMLButtonElement} */ (document.getElementById('sticker-root-browse'));
  const defaultStatus = document.getElementById('sticker-root-status');
  const projectInput = /** @type {HTMLInputElement} */ (document.getElementById('project-sticker-root-input'));
  const projectButton = /** @type {HTMLButtonElement} */ (document.getElementById('project-sticker-root-read'));
  const projectBrowse = /** @type {HTMLButtonElement} */ (document.getElementById('project-sticker-root-browse'));
  const projectStatus = document.getElementById('project-sticker-root-status');
  const overrideToggle = /** @type {HTMLInputElement} */ (document.getElementById('project-sticker-root-override'));
  const serverEnabled = Boolean(MaweBoot.SERVER_CONFIG?.stickerRootUrl);
  let epoch = 0, busy = false, pending = Promise.resolve(), queued = 0;
  function normalizeRoot(value) {
    const root = String(value || '').trim().replace(/\\/g, '/');
    return root === '/' || /^[A-Za-z]:\/$/.test(root) ? root : root.replace(/\/+$/, '');
  }
  function getDefaultRoot() {
    try { return normalizeRoot(MaweHost.storage.getItem(DEFAULT_ROOT_KEY)); } catch (_) { return ''; }
  }
  function projectRoot() { return normalizeRoot(MaweBoot.DATA.sticker_root); }
  let picking = false;
  function syncControls(refreshValues = true) {
    if (!busy && refreshValues) {
      defaultInput.value = getDefaultRoot(); projectInput.value = projectRoot();
      overrideToggle.checked = Boolean(projectRoot());
    }
    projectInput.disabled = busy || !overrideToggle.checked;
    projectButton.disabled = busy || !overrideToggle.checked;
    defaultInput.disabled = busy; defaultButton.disabled = busy; overrideToggle.disabled = busy;
    defaultBrowse.disabled = picking || defaultInput.disabled;
    projectBrowse.disabled = picking || projectInput.disabled;
    if (!serverEnabled) {
      defaultStatus.textContent = MAWE_I18N.t('ui.the.portable.editor.saves.directory.settings.reading.local.images');
      projectStatus.textContent = defaultStatus.textContent;
    }
  }
  function enableNativePicker() {
    const pick = window.pywebview?.api?.editor_pick_sticker_root;
    if (!serverEnabled || typeof pick !== 'function') return;
    defaultBrowse.hidden = projectBrowse.hidden = false;
    defaultBrowse.onclick = () => browse(defaultInput, defaultStatus);
    projectBrowse.onclick = () => browse(projectInput, projectStatus);
    async function browse(input, status) {
      if (picking || input.disabled) return;
      const generation = epoch, previous = input.value;
      picking = true;
      syncControls(false);
      try {
        const result = await pick();
        if (!result || generation !== epoch || input.disabled || input.value !== previous) return;
        if ('error' in result) throw new Error();
        input.value = normalizeRoot(result.path);
        status.textContent = MAWE_I18N.t('ui.click.apply.to.read.the.selected.folder');
      } catch {
        if (generation === epoch) status.textContent = MAWE_I18N.t('ui.could.not.open.the.folder.picker');
      } finally {
        picking = false;
        syncControls(false);
      }
    }
  }
  async function requestRoot(root, activate) {
    if (!serverEnabled) return null;
    const response = await MaweHost.server.fetch(MaweBoot.SERVER_CONFIG.stickerRootUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestToken: MaweBoot.SERVER_CONFIG.requestToken, path: root, activate }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.ok) {
      // The local server returns these statuses before activating the root.
      throw Object.assign(new Error(MAWE_I18N.feedback(result) || String(response.status)), {
        activeRootUnchanged: !response.ok && (response.status === 400 || response.status === 403),
      });
    }
    if (activate && (typeof result.stickerRevision !== 'string' || !result.stickerRevision)) throw new Error('Missing sticker revision');
    return result;
  }
  function publish(root, result) {
    MaweBoot.STICKER_ROOT = root;
    if (result) {
      MaweBoot.STICKERS.splice(0, MaweBoot.STICKERS.length, ...result.stickers);
      MaweBoot.SERVER_CONFIG.initialStickerCount = result.count;
      if (result.stickerRevision) MaweBoot.SERVER_CONFIG.stickerRevision = result.stickerRevision;
    }
    MaweStickerOverlay.stickerAssetRevision += 1;
    MaweAssFrame?.syncWindowStickers?.();
    MaweExportTimeline.updateStickerExportButtons();
    // Picker assets are read when it opens. Only assigned stickers can change
    // the existing cue list, panel or waveform badges when the root refreshes.
    if (MaweBoot.DATA.subtitle_groups?.sticker?.length !== 0) renderAll();
  }
  function invalidateActiveLibrary() {
    // A request may fail after the server has already activated a new root;
    // in that case the previously published IDs cannot safely be retained.
    try { publish('', { stickers: [], count: 0 }); } catch (_) { /* data was cleared before view refresh */ }
  }
  function enqueue(action) {
    queued += 1;
    pending = pending.catch(() => {}).then(action).finally(() => { queued -= 1; });
    return pending;
  }
  async function applyRoot(scope, value) {
    const root = normalizeRoot(value), generation = ++epoch;
    const status = scope === 'default' ? defaultStatus : projectStatus;
    // Applying a directory restores both fields to their saved values.
    (scope === 'default' ? projectStatus : defaultStatus).textContent = '';
    let activeRequest = false;
    busy = true; syncControls(); status.textContent = MAWE_I18N.t('ui.reading.and.validating.the.sticker.directory');
    try {
      await enqueue(async () => {
        if (generation !== epoch) return;
        const active = scope === 'project' || !projectRoot();
        activeRequest = active && serverEnabled;
        const effective = scope === 'project' ? root || getDefaultRoot() : root;
        const result = await requestRoot(effective, active);
        if (generation !== epoch) return;
        const checked = result?.root || effective;
        if (scope === 'default') MaweHost.storage.setItem(DEFAULT_ROOT_KEY, root ? checked : '');
        else { MaweBoot.DATA.sticker_root = root ? checked : ''; MaweServerSave.projectImportDirty = true; }
        if (active) publish(checked, result);
        syncControls();
        status.textContent = result ? '目录已应用，读取 ' + result.count + ' 张图片。' : MAWE_I18N.t('ui.directory.settings.saved');
        MaweServerSave.scheduleAutoSave();
      });
    } catch (error) {
      if (generation === epoch) {
        if (activeRequest && !error?.activeRootUnchanged) invalidateActiveLibrary();
        status.textContent = '读取失败：' + (error?.message || error) + '。请重新读取表情包目录。';
      }
    } finally { if (generation === epoch) { busy = false; syncControls(); } }
  }
  function activateProjectRoot({ useProjectRoot = true } = {}) {
    const generation = ++epoch, root = (useProjectRoot && projectRoot()) || getDefaultRoot();
    defaultStatus.textContent = projectStatus.textContent = '';
    busy = false; syncControls();
    return enqueue(async () => {
      if (generation !== epoch) return;
      try {
        const result = await requestRoot(root, true);
        if (generation === epoch) publish(result?.root || root, result);
      } catch (error) {
        if (generation === epoch) {
          if (serverEnabled && !error?.activeRootUnchanged) invalidateActiveLibrary();
          projectStatus.textContent = '目录读取失败：' + (error?.message || error);
        }
      }
    });
  }
  if (typeof MaweBoot.DATA.sticker_root !== 'string') MaweBoot.DATA.sticker_root = '';
  MaweStickerRoot = Object.freeze({
    getDefaultRoot, projectRoot, syncControls, enableNativePicker, applyRoot, activateProjectRoot,
    get loading() { return queued > 0; },
    // Wait for the queue to settle without retaining its rejection for new reads.
    whenReady: () => pending.catch(() => {}),
    defaultInput, defaultButton, projectInput, projectButton, overrideToggle,
  });
}
