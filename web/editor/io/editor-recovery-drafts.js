import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweState } from '../state/editor-state.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweServerSave } from './editor-server-save.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';

const disclosure = () => MAWE_I18N.t('editor.recovery.disclosure');
const draftSaveFailure = () => MAWE_I18N.t('editor.recovery.saveFailed');
const privacyFailure = () => MAWE_I18N.t('editor.recovery.privacyFailed');
function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

export function initRecoveryDrafts(serialize, hasPendingInput) {
  const config = MaweBoot.SERVER_CONFIG;
  const button = document.getElementById('recovery-drafts');
  if (!config?.recoveryDraftUrl || !button) return null;
  const banner = document.getElementById('recovery-draft-banner');
  const status = document.getElementById('recovery-draft-status');
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('recovery-drafts-dialog'));
  const list = document.getElementById('recovery-drafts-list');
  const feedback = document.getElementById('recovery-drafts-feedback');
  const title = document.getElementById('recovery-drafts-title');
  const policy = document.getElementById('recovery-drafts-policy');
  const bannerPolicy = document.getElementById('recovery-draft-policy');
  const close = document.getElementById('recovery-drafts-close');
  const copy = document.getElementById('recovery-project-copy');
  const copyLabel = document.getElementById('recovery-project-copy-label');
  const copyPath = /** @type {HTMLInputElement} */ (document.getElementById('recovery-project-copy-path'));
  const copyButton = document.getElementById('recovery-project-copy-button');
  const copyHelp = document.getElementById('recovery-project-copy-help');
  const owner = crypto.randomUUID().replaceAll('-', '');
  const isUnbound = () => !config.canSave && !MaweServerSave.projectFileHandle && !MaweState.projectLoadPending;
  let timer;
  let session = null;
  let listing = false;

  function refresh() {
    const active = isUnbound();
    banner.hidden = !active;
    button.hidden = false;
    setText(button, MAWE_I18N.t('ui.recovery.drafts'));
    setText(title, button.textContent);
    setText(policy, disclosure());
    setText(bannerPolicy, MaweServerSave.canPickDraftFile()
      ? MAWE_I18N.t('editor.recovery.savePolicy')
      : MAWE_I18N.t('editor.recovery.exportPolicy'));
    setText(close, MAWE_I18N.t('ui.close'));
    if (session?.epoch !== MaweState.projectEpoch) {
      clearTimeout(timer);
      session = { epoch: MaweState.projectEpoch, id: null, revision: 0, acknowledged: null, pending: null, message: null, copyPath: null };
    }
    setText(status, session.message ? session.message() : '');
    copy.hidden = !session.copyPath;
    if (copyPath.value !== (session.copyPath || '')) copyPath.value = session.copyPath || '';
    setText(copyLabel, MAWE_I18N.t('editor.recovery.lastCopy'));
    setText(copyButton, MAWE_I18N.t('editor.recovery.copyPath'));
    setText(copyHelp, MAWE_I18N.t('editor.recovery.copyHelp'));
  }

  async function request(action, body = {}) {
    const response = await MaweHost.server.fetch(config.recoveryDraftUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MAW-Request-Token': config.requestToken },
      body: JSON.stringify({ action, ...body }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw new Error(MAWE_I18N.feedback(result), { cause: result.code });
    }
    return result;
  }

  async function exportCopy(project) {
    refresh();
    if (!isUnbound()) return false;
    const target = session;
    const generation = MaweState.projectLoadGeneration;
    const current = () => isUnbound() && target.epoch === MaweState.projectEpoch && generation === MaweState.projectLoadGeneration;
    try {
      const result = await request('export', { project });
      if (typeof result.path !== 'string' || !result.path) throw new Error('Missing path to project copy');
      if (!current()) return false;
      target.copyPath = result.path;
      target.message = null;
      refresh();
      copyPath.focus();
      copyPath.select();
      return true;
    } catch (error) {
      if (current()) {
        target.message = error.cause === 'draft_privacy' ? privacyFailure
          : () => MAWE_I18N.t('editor.recovery.copyFailed');
        refresh();
      }
      return false;
    }
  }

  async function capture({ flush = false, protect = false } = {}) {
    refresh();
    const target = session;
    const generation = MaweState.projectLoadGeneration;
    const available = () => target.epoch === MaweState.projectEpoch && generation === MaweState.projectLoadGeneration
      && !MaweState.projectLoadPending && (protect || isUnbound());
    if (!available()) return false;
    if (target.pending) {
      if (!flush) return false;
      await target.pending;
      if (session !== target || !available() || target.pending) return false;
    }
    let dirtyEpoch = MaweState.getProjectDirtyEpoch();
    if (!flush && target.deletedAt === dirtyEpoch) return false;
    if (!flush && target.acknowledged === dirtyEpoch) return true;
    target.pending = (async () => {
      try {
        const project = serialize(flush);
        if (!project) {
          if (!flush) schedule(); // An active drag is not yet safe to snapshot.
          else target.message = draftSaveFailure;
          return false;
        }
        dirtyEpoch = MaweState.getProjectDirtyEpoch();
        const fingerprint = protect ? MaweState.projectFingerprint() : null;
        const revision = ++target.revision;
        const result = await request('save', {
          draft_id: protect ? null : target.id, revision, owner, project,
          name: `${MaweBoot.FILENAME_BASE || 'untitled'}.mosp`,
          requiresMigrationSaveAs: MaweServerSave.requiresMigrationSaveAs,
        });
        if (typeof result.id !== 'string' || !result.id) throw new Error('Invalid recovery snapshot acknowledgement');
        target.id = result.id;
        target.acknowledged = dirtyEpoch;
        target.deletedAt = null;
        target.message = () => MAWE_I18N.t('editor.recovery.saved');
        return protect ? { dirtyEpoch, fingerprint } : true;
      } catch (error) {
        if (!protect && error.cause === 'draft_missing') {
          target.id = target.acknowledged = null;
          target.deletedAt = dirtyEpoch;
          target.message = () => MAWE_I18N.t('editor.recovery.deleted');
          return false;
        }
        target.message = error.cause === 'draft_privacy' ? privacyFailure : draftSaveFailure;
        return false;
      }
    })();
    try {
      return await target.pending;
    } finally {
      target.pending = null;
      if (session === target) {
        refresh();
        if (!protect && MaweState.getProjectDirtyEpoch() !== dirtyEpoch) schedule();
      }
    }
  }

  function schedule() {
    if (!isUnbound()) return;
    clearTimeout(timer);
    const epoch = MaweState.projectEpoch;
    timer = window.setTimeout(() => {
      if (epoch === MaweState.projectEpoch && MaweServerSave.hasUnsavedProjectChanges()) void capture();
    }, 750);
  }

  async function populate() {
    list.replaceChildren();
    feedback.textContent = '';
    const result = await request('list');
    if (!result.drafts.length) {
      feedback.textContent = MAWE_I18N.t('editor.recovery.empty');
    }
    for (const draft of result.drafts) {
      const row = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = `${draft.name} · ${new Date(draft.updatedAt).toLocaleString()}`;
      row.append(name);
      for (const [action, label] of [['load', MAWE_I18N.t('editor.recovery.recover')], ['delete', MAWE_I18N.t('ui.delete')]]) {
        const control = document.createElement('button');
        control.type = 'button';
        control.textContent = label;
        control.addEventListener('click', () => { void act(action, draft); });
        row.append(control);
      }
      list.append(row);
    }
  }

  async function act(action, draft) {
    if (listing || MaweState.projectLoadPending || MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) return;
    const confirm = action === 'delete'
      ? MAWE_I18N.t('editor.recovery.deleteConfirm')
      : MAWE_I18N.t('editor.recovery.replaceConfirm');
    if (!editorDialogs.confirm(confirm)) return;
    const epoch = MaweState.projectEpoch;
    const generation = MaweState.projectLoadGeneration;
    const current = () => dialog.open && epoch === MaweState.projectEpoch && generation === MaweState.projectLoadGeneration
      && !MaweState.projectLoadPending && !MaweServerSave.projectSaveInFlight && !MaweServerSave.projectCheckpointInFlight;
    listing = true;
    try {
      if (action === 'delete') {
        await request(action, { draft_id: draft.id, revision: draft.revision });
        if (session?.id === draft.id) {
          clearTimeout(timer);
          session.id = session.acknowledged = session.message = null;
          session.deletedAt = MaweState.getProjectDirtyEpoch();
          refresh();
        }
        await populate();
        return;
      }
      const protectedState = MaweServerSave.hasUnsavedProjectChanges() || hasPendingInput()
        ? await capture({ flush: true, protect: true })
        : { dirtyEpoch: MaweState.getProjectDirtyEpoch(), fingerprint: MaweState.projectFingerprint() };
      if (!protectedState) {
        feedback.textContent = session.message === privacyFailure ? privacyFailure()
          : MAWE_I18N.t('editor.recovery.backupFailed');
        return;
      }
      const unchanged = () => current() && protectedState.dirtyEpoch === MaweState.getProjectDirtyEpoch()
        && protectedState.fingerprint === MaweState.projectFingerprint() && !hasPendingInput();
      if (!unchanged()) {
        feedback.textContent = MAWE_I18N.t('editor.recovery.projectChanged');
        return;
      }
      const result = await request(action, { draft_id: draft.id, revision: draft.revision });
      if (unchanged()) {
        const legacy = result.draft.requiresMigrationSaveAs !== false;
        MaweProjectLoad.applyCanonicalProject(result.draft.project, result.draft.name,
          { repaired: true, recovered: true, requiresMigrationSaveAs: legacy });
        refresh();
        session.acknowledged = MaweState.getProjectDirtyEpoch();
        session.message = legacy && !MaweServerSave.canPickDraftFile()
          ? () => MAWE_I18N.t('editor.recovery.restoredLegacy')
          : () => MAWE_I18N.t('editor.recovery.restored');
        refresh();
        dialog.close();
      } else {
        feedback.textContent = MAWE_I18N.t('editor.recovery.projectChanged');
      }
    } catch (error) {
      feedback.textContent = error.cause === 'draft_privacy' ? privacyFailure()
        : MAWE_I18N.t('editor.recovery.changed');
    } finally {
      listing = false;
    }
  }

  button.addEventListener('click', async () => {
    if (listing) return;
    dialog.showModal();
    listing = true;
    try {
      await populate();
    } catch (error) {
      feedback.textContent = error.cause === 'draft_privacy' ? privacyFailure()
        : MAWE_I18N.t('editor.recovery.readFailed');
    } finally {
      listing = false;
    }
  });
  close.addEventListener('click', () => dialog.close());
  copyButton.addEventListener('click', async () => {
    const target = session;
    try {
      await navigator.clipboard.writeText(copyPath.value);
      target.message = () => MAWE_I18N.t('editor.recovery.copied');
    } catch {
      if (session !== target) return;
      copyPath.focus();
      copyPath.select();
      target.message = () => MAWE_I18N.t('editor.recovery.clipboard');
    }
    if (session === target) refresh();
  });
  document.addEventListener('mawe:languagechange', refresh);
  MaweState.onProjectDirtyChange(schedule);
  refresh();
  return { capture, exportCopy, refresh };
}
