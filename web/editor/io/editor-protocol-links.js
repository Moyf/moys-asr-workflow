import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { seekFromWaveform } from '../cues/editor-text-cleanup.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweState } from '../state/editor-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweProjectSave } from './editor-project-save.js';
import { MaweServerSave } from './editor-server-save.js';

const SEEK_KEY = 'mawe-protocol-seek';
let pendingMetadataSeek;

function seekToLinkTime(timeMs, current = () => true) {
  pendingMetadataSeek?.abort();
  if (MaweProjectSave.jsonNameEl?.classList.contains('empty')
      && MaweProjectLoad.localProtocolEpoch !== MaweState.projectEpoch) {
    MaweHint.flashHint('尚未打开工程，请先打开工程后重新点击链接', 'warning');
    return;
  }
  const player = MaweCoreState.player;
  const waveform = MaweCoreState.waveformEditor;
  if (MaweMediaPlayback.hasLoadedMedia() && player.readyState < HTMLMediaElement.HAVE_METADATA) {
    const epoch = MaweState.projectEpoch;
    const media = player.currentSrc || player.src || player.querySelector('source')?.src;
    const events = new AbortController();
    pendingMetadataSeek = events;
    function fail() {
      events.abort();
      if (epoch === MaweState.projectEpoch) {
        MaweHint.flashHint('媒体无法读取，未跳转到链接时间', 'warning');
      }
    }
    const timeout = window.setTimeout(fail, 10_000);
    events.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true });
    player.addEventListener('loadedmetadata', () => {
      events.abort();
      if (current() && epoch === MaweState.projectEpoch && player.currentSrc === media) seekToLinkTime(timeMs, current);
    }, { once: true, signal: events.signal });
    // A failed <source> dispatches its own non-bubbling error event.
    player.addEventListener('error', fail, { capture: true, once: true, signal: events.signal });
    player.addEventListener('emptied', () => events.abort(), { once: true, signal: events.signal });
    return;
  }
  const durationMs = Math.max(Number(player.duration) * 1000 || 0, waveform?.durationMs || 0);
  if (!(durationMs > 0)) {
    MaweHint.flashHint('当前工程没有可定位的时间轴', 'warning');
    return;
  }
  const targetMs = Math.min(timeMs, durationMs);
  seekFromWaveform(targetMs / 1000);
  waveform?.revealTime(targetMs, true);
}

export function initEditorProtocolLinks() {
  const config = MaweBoot.SERVER_CONFIG;
  if (!config?.protocolLinks) return;
  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('protocol-link-dialog'));
  const open = /** @type {HTMLButtonElement} */ (document.getElementById('protocol-link-open'));
  const cancel = /** @type {HTMLButtonElement} */ (document.getElementById('protocol-link-cancel'));
  const message = document.getElementById('protocol-link-message');
  const file = document.getElementById('protocol-link-file');
  let pending = null;
  let dismissed = null;
  let staleSeekId = null;
  let busy = false;
  let localSeekSequence = 0;
  let committedLocalSeek = null;

  async function post(action, requestId, scope = {}) {
    const binding = action === 'seek'
      ? { bindingGeneration: config.bindingGeneration, sourceMediaId: config.sourceMediaId }
      : {};
    const response = await MaweHost.server.fetch('/api/project/protocol-link', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, requestId, requestToken: config.requestToken, ...binding, ...scope }),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw Object.assign(new Error(result.error || '无法处理 MAW 链接'), { status: response.status });
    }
    return result;
  }

  function setBusy(value) {
    busy = value;
    open.disabled = value;
    cancel.disabled = value;
  }

  async function dismiss() {
    if (!pending || busy) return;
    if (pending.local) {
      await finishLocal(false);
      return;
    }
    dismissed = pending.id;
    pending = null;
    dialog.close();
    setBusy(true);
    try {
      await post('dismiss', dismissed);
      dismissed = null;
    } catch (error) {
      MaweHint.flashHint(error.message, 'warning');
    } finally {
      setBusy(false);
    }
  }

  async function openProject() {
    if (!pending || busy) return;
    if (pending.local) {
      await finishLocal(true);
      return;
    }
    setBusy(true);
    let switchStarted = false;
    try {
      const generation = MaweState.projectLoadGeneration;
      if (MaweServerSave.hasUnsavedProjectChanges()) {
        const saved = MaweServerSave.projectSaveTargetEnabled() || MaweServerSave.requiresMigrationSaveAs
          ? await MaweProjectSave.saveCurrentProject({ requireConfirmedWrite: true })
          : await MaweProjectSave.saveProjectAsToFile({ requireConfirmedWrite: true });
        if (!saved || MaweServerSave.hasUnsavedProjectChanges() || generation !== MaweState.projectLoadGeneration) {
          message.textContent = '未切换工程。请保存当前修改后重试，或取消链接。';
          return;
        }
      }
      if (MaweState.projectLoadPending || MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) {
        message.textContent = '另一个工程操作尚未完成，请稍后重试。';
        return;
      }
      switchStarted = true;
      message.textContent = '正在打开链接中的工程…';
      const result = await MaweServerSave.openProtocolProject(pending.id);
      if (!result) return;
      if (MaweServerSave.hasUnsavedProjectChanges()) {
        MaweProjectLoad.detachServerProjectSaving();
        MaweHint.flashHint('仍有未保存的修改。请先另存当前工程，再刷新页面。', 'warning');
        return;
      }
      if (Number.isSafeInteger(result.timeMs)) {
        try {
          window.sessionStorage.setItem(SEEK_KEY, JSON.stringify({
            bindingGeneration: result.bindingGeneration, sourceMediaId: result.sourceMediaId, timeMs: result.timeMs,
          }));
        } catch {
          // Storage is optional; use a same-page fragment for this one reload.
          history.replaceState(null, '', `#maw-seek=${result.sourceMediaId}:${result.timeMs}`);
        }
      }
      MaweProjectLoad.detachServerProjectSaving();
      window.location.reload();
    } catch (error) {
      MaweHint.flashHint(error.message, 'warning');
    } finally {
      if (switchStarted) {
        pending = null;
        dialog.close();
      }
      setBusy(false);
    }
  }

  function localCurrent(link) {
    return pending === link && !document.hidden && document.hasFocus()
      && !MaweState.projectLoadPending && MaweState.projectEpoch === link.epoch
      && MaweState.projectLoadGeneration === link.generation
      && MaweProjectLoad.localProtocolEpoch === link.epoch;
  }

  function retireLocalDialog() {
    if (pending?.local && !localCurrent(pending)) {
      pending = null;
      if (dialog.open) dialog.close();
    }
  }

  function applyCommittedLocalSeek() {
    const item = committedLocalSeek;
    if (!item) return;
    if (item.sequence !== localSeekSequence || MaweState.projectEpoch !== item.epoch
        || MaweState.projectLoadGeneration !== item.generation
        || MaweProjectLoad.localProtocolEpoch !== item.epoch) {
      committedLocalSeek = null;
      return;
    }
    if (document.hidden || !document.hasFocus() || MaweState.projectLoadPending) return;
    if (MaweMediaPlayback.hasLoadedMedia() && MaweCoreState.player.readyState < HTMLMediaElement.HAVE_METADATA) return;
    committedLocalSeek = null;
    seekToLinkTime(item.timeMs);
  }

  async function finishLocal(seek) {
    const link = pending;
    if (!localCurrent(link)) { retireLocalDialog(); return; }
    setBusy(true);
    try {
      const scope = await MaweServerSave.localProtocolScope();
      if (!scope || !localCurrent(link)) return;
      const sequence = seek ? ++localSeekSequence : localSeekSequence;
      const result = await post(seek ? 'local-seek' : 'local-dismiss', link.id, scope);
      if (seek && sequence === localSeekSequence) {
        committedLocalSeek = { timeMs: result.timeMs, epoch: link.epoch, generation: link.generation, sequence };
        applyCommittedLocalSeek();
      }
    } catch (error) {
      MaweHint.flashHint(error.message, 'warning');
    } finally {
      if (pending === link) { pending = null; if (dialog.open) dialog.close(); }
      setBusy(false);
    }
  }

  function applyReloadSeek() {
    let seek;
    try {
      seek = JSON.parse(window.sessionStorage.getItem(SEEK_KEY) || 'null');
      window.sessionStorage.removeItem(SEEK_KEY);
    } catch {
      // The fallback below also works when browser storage is unavailable.
    }
    const fragment = /^#maw-seek=([\w-]+):(\d+)$/.exec(window.location.hash);
    if (fragment) {
      history.replaceState(null, '', window.location.pathname + window.location.search);
      seek = { bindingGeneration: config.bindingGeneration, sourceMediaId: fragment[1], timeMs: Number(fragment[2]) };
    }
    if (seek && seek.bindingGeneration === config.bindingGeneration && seek.sourceMediaId === config.sourceMediaId
        && Number.isSafeInteger(seek.timeMs)) {
      seekToLinkTime(seek.timeMs);
    }
  }

  function canPoll() {
    return config.startupStatus !== 'loading' && !document.hidden && document.hasFocus()
      && !MaweState.projectLoadPending && !MaweCoreState.waveformEditor?.drag
      && !document.querySelector('dialog[open], .modal-mask.show');
  }

  async function poll() {
    retireLocalDialog();
    if (busy || pending || !canPoll()) return;
    busy = true;
    try {
      const { link } = await post('peek');
      if (dismissed && link?.id === dismissed) {
        await post('dismiss', dismissed);
        dismissed = null;
        return;
      }
      dismissed = null;
      if (!link || !canPoll()) return;
      if (!link.file) {
        if (MaweProjectLoad.localProtocolEpoch === MaweState.projectEpoch) {
          pending = { ...link, local: true, epoch: MaweState.projectEpoch, generation: MaweState.projectLoadGeneration };
          file.textContent = `${link.timeMs} ms`;
          message.textContent = '是否在当前本地工程定位到链接时间？';
          open.textContent = '跳转到时间';
          dialog.showModal();
          return;
        }
        if (link.id === staleSeekId) return;
        const generation = MaweState.projectLoadGeneration;
        try {
          const result = await post('seek', link.id);
          if (generation === MaweState.projectLoadGeneration) seekToLinkTime(result.timeMs);
        } catch (error) {
          if (error.status === 409) {
            staleSeekId = link.id;
            MaweHint.flashHint(error.message, 'warning');
          }
        }
        return;
      }
      const dirty = MaweServerSave.hasUnsavedProjectChanges();
      pending = link;
      file.textContent = link.file;
      message.textContent = dirty ? '当前工程有未保存的修改。请先保存，再打开链接中的工程。' : '是否打开链接中的工程？';
      open.textContent = dirty ? '保存后打开' : '打开工程';
      dialog.showModal();
    } catch {
      // The editor server may have been stopped while this tab was still open.
    } finally {
      busy = false;
    }
  }

  open.addEventListener('click', () => void openProject());
  cancel.addEventListener('click', () => void dismiss());
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    void dismiss();
  });
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  applyReloadSeek();
  window.addEventListener('focus', () => { applyCommittedLocalSeek(); void poll(); });
  window.addEventListener('blur', retireLocalDialog);
  document.addEventListener('visibilitychange', () => { retireLocalDialog(); applyCommittedLocalSeek(); });
  // Loading local media can replace the player element; capture its event on
  // the document so pending requests follow the current player, not the old one.
  document.addEventListener('loadedmetadata', event => {
    if (event.target === MaweCoreState.player) applyCommittedLocalSeek();
  }, true);
  window.setInterval(() => void poll(), 1000);
  void poll();
}
