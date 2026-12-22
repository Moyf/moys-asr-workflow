import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweState } from '../state/editor-state.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweServerSave } from './editor-server-save.js';
import { editorDialogs } from '../../shared/editor-dialogs.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';

const disclosure = [
  '未绑定工程的编辑会记录快照；恢复其他草稿前也会记录当前未保存的改动。草稿和在此创建的工程副本含字幕和本地路径，以明文保存在 MAW 用户数据目录的 editor-recovery 中，直到手动删除。不包含媒体文件；最后一次成功快照之后的改动和未提交的输入可能丢失。',
  'Unbound edits are snapshotted, and unsaved changes are also snapshotted before recovery replaces them. Drafts and project copies created here contain subtitles and local paths in plain text in the MAW user data directory (editor-recovery) until manually deleted. Media files are not copied. Changes after the last successful snapshot and uncommitted input may be lost.',
];
const privacyFailure = [
  '草稿目录或文件无法保证隐私。请检查 MAW 用户数据目录的访问权限；当前编辑仍在本窗口。',
  'The recovery folder or files could not be verified as private. Check access permissions for the MAW user data directory. Your edits are still in this window.',
];
const text = (zh, en) => MAWE_I18N?.language === 'en' ? en : zh;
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
    setText(button, text('恢复草稿', 'Recovery drafts'));
    setText(title, button.textContent);
    setText(policy, text(...disclosure));
    setText(bannerPolicy, policy.textContent);
    setText(close, text('关闭', 'Close'));
    if (session?.epoch !== MaweState.projectEpoch) {
      clearTimeout(timer);
      session = { epoch: MaweState.projectEpoch, id: null, revision: 0, acknowledged: null, pending: null, message: null, copyPath: null };
    }
    setText(status, session.message ? text(...session.message) : '');
    copy.hidden = !session.copyPath;
    if (copyPath.value !== (session.copyPath || '')) copyPath.value = session.copyPath || '';
    setText(copyLabel, text('最近成功创建的 v2 工程副本', 'Last successfully created v2 project copy'));
    setText(copyButton, text('复制路径', 'Copy path'));
    setText(copyHelp, text('在系统文件管理器中用此路径找到并复制文件。若媒体无法加载，请重新关联。副本需手动清理。',
      'Use this path in your file manager to locate and copy the file. If the media cannot be loaded, relink it. Delete the copy manually when no longer needed.'));
  }

  async function request(action, body = {}) {
    const response = await MaweHost.server.fetch(config.recoveryDraftUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-MAW-Request-Token': config.requestToken },
      body: JSON.stringify({ action, ...body }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw new Error(result.error, { cause: result.code });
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
          : ['未能创建工程副本。当前编辑仍保留在本窗口。', 'Could not create a project copy. Your edits are still in this window.'];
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
          else target.message = ['未能记录最新恢复快照；当前编辑仍保留在本窗口。',
            'The latest snapshot could not be recorded. Your edits are still in this window.'];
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
        target.message = ['已记录恢复快照。', 'Recovery snapshot recorded.'];
        return protect ? { dirtyEpoch, fingerprint } : true;
      } catch (error) {
        if (!protect && error.cause === 'draft_missing') {
          target.id = target.acknowledged = null;
          target.deletedAt = dirtyEpoch;
          target.message = ['原草稿已删除，未能记录本次快照。再次保存可创建新草稿。',
            'The draft was deleted and this snapshot could not be recorded. Save again to create a new draft.'];
          return false;
        }
        target.message = error.cause === 'draft_privacy' ? privacyFailure
          : ['未能记录最新恢复快照；当前编辑仍保留在本窗口。',
            'The latest snapshot could not be recorded. Your edits are still in this window.'];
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
      feedback.textContent = text('没有可恢复的草稿。', 'No recovery drafts.');
    }
    for (const draft of result.drafts) {
      const row = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = `${draft.name} · ${new Date(draft.updatedAt).toLocaleString()}`;
      row.append(name);
      for (const [action, label] of [['load', text('恢复副本', 'Recover copy')], ['delete', text('删除', 'Delete')]]) {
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
      ? text('永久删除所选草稿？', 'Permanently delete the selected draft?')
      : text('用所选草稿替换此窗口的内容？当前未保存的改动会先记录为另一份快照，原工程不会被覆盖。',
        'Replace this window’s contents with the selected draft? Unsaved changes will be snapshotted first. The original project will not be overwritten.');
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
        feedback.textContent = session.message === privacyFailure ? text(...privacyFailure)
          : text('无法保全当前编辑，已停止恢复。', 'Recovery stopped because the current edits could not be protected.');
        return;
      }
      const unchanged = () => current() && protectedState.dirtyEpoch === MaweState.getProjectDirtyEpoch()
        && protectedState.fingerprint === MaweState.projectFingerprint() && !hasPendingInput();
      if (!unchanged()) {
        feedback.textContent = text('当前工程已变化，请重新确认恢复。', 'The current project changed. Confirm recovery again.');
        return;
      }
      const result = await request(action, { draft_id: draft.id, revision: draft.revision });
      if (unchanged()) {
        const legacy = result.draft.requiresMigrationSaveAs !== false;
        MaweProjectLoad.applyCanonicalProject(result.draft.project, result.draft.name,
          { repaired: true, recovered: true, requiresMigrationSaveAs: legacy });
        refresh();
        session.acknowledged = MaweState.getProjectDirtyEpoch();
        session.message = legacy
          ? ['已恢复为未绑定副本。「导出工程」可在 MAW 用户数据目录创建新的 v2 文件。',
            'Recovered as an unbound copy. Export Project creates a new v2 file in the MAW user data directory.']
          : ['已恢复为未绑定副本；请导出工程保留副本。', 'Recovered as an unbound copy. Export the project to keep a separate file.'];
        refresh();
        dialog.close();
      } else {
        feedback.textContent = text('当前工程已变化，请重新确认恢复。', 'The current project changed. Confirm recovery again.');
      }
    } catch (error) {
      feedback.textContent = error.cause === 'draft_privacy' ? text(...privacyFailure)
        : text('草稿已变化或无法读取。关闭后重新打开列表再试。', 'The draft changed or is unavailable. Reopen the list and try again.');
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
      feedback.textContent = error.cause === 'draft_privacy' ? text(...privacyFailure)
        : text('无法读取草稿列表。', 'Could not read the recovery drafts.');
    } finally {
      listing = false;
    }
  });
  close.addEventListener('click', () => dialog.close());
  copyButton.addEventListener('click', async () => {
    const target = session;
    try {
      await navigator.clipboard.writeText(copyPath.value);
      target.message = ['已复制工程副本路径。', 'Project copy path copied.'];
    } catch {
      if (session !== target) return;
      copyPath.focus();
      copyPath.select();
      target.message = ['无法访问剪贴板。路径已选中，可以手动复制。', 'Clipboard unavailable. The path is selected for manual copying.'];
    }
    if (session === target) refresh();
  });
  document.addEventListener('mawe:languagechange', refresh);
  MaweState.onProjectDirtyChange(schedule);
  refresh();
  return { capture, exportCopy, refresh };
}
