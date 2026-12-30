import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { seekFromWaveform } from '../cues/editor-text-cleanup.js';
import { preferExplicitSeek } from '../media/editor-project-playhead.js';
import { MaweMediaPlayback } from '../media/editor-media-playback.js';
import { MaweMediaLoad } from '../media/editor-media-load.js';
import { MaweCoreState } from '../state/editor-core-state.js';
import { MaweState } from '../state/editor-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MaweProjectLoad } from './editor-project-load.js';
import { MaweProjectSave } from './editor-project-save.js';
import { MaweServerSave } from './editor-server-save.js';

const SEEK_KEY = 'mawe-protocol-seek';
let pendingMetadataSeek;

function isLocalProject() {
  // A browser file handle wins over the original server target. Imports and
  // recovered drafts detach it until a server save establishes a new binding.
  return !!MaweServerSave.projectFileHandle || MaweBoot.SERVER_CONFIG?.sourceMediaId === null;
}

function seekToLinkTime(timeMs) {
  pendingMetadataSeek?.abort();
  if (MaweProjectSave.jsonNameEl?.classList.contains('empty') && !isLocalProject()) {
    MaweHint.flashHint(MAWE_I18N.t('ui.no.project.is.open.open.a.project.and.click.the'), 'warning');
    return;
  }
  const player = MaweCoreState.player;
  preferExplicitSeek(player);
  const waveform = MaweCoreState.waveformEditor;
  if (MaweMediaPlayback.hasLoadedMedia() && player.readyState < HTMLMediaElement.HAVE_METADATA) {
    const epoch = MaweState.projectEpoch;
    const media = player.currentSrc || player.src || player.querySelector('source')?.src;
    const events = new AbortController();
    pendingMetadataSeek = events;
    function fail() {
      events.abort();
      if (epoch === MaweState.projectEpoch) {
        MaweHint.flashHint(MAWE_I18N.t('ui.unable.to.read.the.media.or.seek.to.the.linked'), 'warning');
      }
    }
    const timeout = window.setTimeout(fail, 10_000);
    events.signal.addEventListener('abort', () => window.clearTimeout(timeout), { once: true });
    player.addEventListener('loadedmetadata', () => {
      events.abort();
      if (epoch === MaweState.projectEpoch && player.currentSrc === media) seekToLinkTime(timeMs);
    }, { once: true, signal: events.signal });
    // A failed <source> dispatches its own non-bubbling error event.
    player.addEventListener('error', fail, { capture: true, once: true, signal: events.signal });
    player.addEventListener('emptied', () => events.abort(), { once: true, signal: events.signal });
    return;
  }
  const durationMs = Math.max(Number(player.duration) * 1000 || 0, waveform?.durationMs || 0);
  if (!(durationMs > 0)) {
    MaweHint.flashHint(MAWE_I18N.t('ui.the.current.project.has.no.timeline.to.seek'), 'warning');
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
  let committedLocalSeek = null;

  function mediaSnapshot() {
    const player = MaweCoreState.player;
    return { player, mediaGeneration: MaweMediaLoad.mediaLoadGeneration,
      source: player.getAttribute('src') || player.querySelector('source')?.getAttribute('src') || '',
      sourceObject: player.srcObject };
  }

  function sameMedia(item) {
    const current = mediaSnapshot();
    return item.player === current.player && item.mediaGeneration === current.mediaGeneration
      && item.source === current.source && item.sourceObject === current.sourceObject;
  }

  function retireCommittedLocalSeek(item, warn = false) {
    if (committedLocalSeek !== item) return;
    committedLocalSeek = null;
    window.clearTimeout(item.timer);
    item.player.removeEventListener('error', item.onError, true);
    item.player.removeEventListener('loadedmetadata', item.onMetadata);
    if (warn && MaweState.projectEpoch === item.epoch && MaweState.projectLoadGeneration === item.generation) {
      MaweHint.flashHint(MAWE_I18N.t('ui.unable.to.read.the.media.or.seek.to.the.linked'), 'warning');
    }
  }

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
      throw Object.assign(new Error(MAWE_I18N.feedback(result) || '无法处理 MAW 链接'), { status: response.status });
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
        const temporarySample = config.sampleSession && !MaweServerSave.projectFileHandle;
        const saved = !temporarySample && (MaweServerSave.projectSaveTargetEnabled() || MaweServerSave.requiresMigrationSaveAs)
          ? await MaweProjectSave.saveCurrentProject({ requireConfirmedWrite: true })
          : await MaweProjectSave.saveProjectAsToFile({ requireConfirmedWrite: true });
        if (!saved || MaweServerSave.hasUnsavedProjectChanges() || generation !== MaweState.projectLoadGeneration) {
          message.textContent = MAWE_I18N.t('ui.project.unchanged.save.your.edits.and.retry.or.cancel');
          return;
        }
      }
      if (MaweState.projectLoadPending || MaweServerSave.projectSaveInFlight || MaweServerSave.projectCheckpointInFlight) {
        message.textContent = MAWE_I18N.t('ui.another.project.operation.is.in.progress.try.again.when.it');
        return;
      }
      switchStarted = true;
      message.textContent = MAWE_I18N.t('ui.opening.the.linked.project');
      const result = await MaweServerSave.openProtocolProject(pending.id);
      if (!result) return;
      if (MaweServerSave.hasUnsavedProjectChanges()) {
        MaweProjectLoad.detachServerProjectSaving();
        MaweHint.flashHint(MAWE_I18N.t('ui.there.are.unsaved.changes.save.a.copy.of.the.current'), 'warning');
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
    return !document.hidden && document.hasFocus()
      && !MaweState.projectLoadPending && MaweState.projectEpoch === link.epoch
      && MaweState.projectLoadGeneration === link.generation
      && isLocalProject();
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
    if (MaweState.projectEpoch !== item.epoch
        || MaweState.projectLoadGeneration !== item.generation
        || !isLocalProject() || !sameMedia(item)) {
      retireCommittedLocalSeek(item);
      return;
    }
    if (!item.accepted) return;
    if (document.hidden || !document.hasFocus() || MaweState.projectLoadPending) return;
    if (MaweMediaPlayback.hasLoadedMedia() && MaweCoreState.player.readyState < HTMLMediaElement.HAVE_METADATA) return;
    retireCommittedLocalSeek(item);
    seekToLinkTime(item.timeMs);
  }

  async function finishLocal(seek) {
    const link = pending;
    if (!localCurrent(link)) { retireLocalDialog(); return; }
    const media = seek ? mediaSnapshot() : null;
    setBusy(true);
    let item = null;
    try {
      if (seek) {
        if (committedLocalSeek) retireCommittedLocalSeek(committedLocalSeek);
        item = { ...media, epoch: link.epoch, generation: link.generation, accepted: false, timer: null };
        item.onError = () => retireCommittedLocalSeek(item, sameMedia(item));
        item.onMetadata = () => { window.clearTimeout(item.timer); applyCommittedLocalSeek(); };
        item.player.addEventListener('error', item.onError, true);
        item.player.addEventListener('loadedmetadata', item.onMetadata);
        committedLocalSeek = item;
        if (MaweMediaPlayback.hasLoadedMedia() && item.player.readyState < HTMLMediaElement.HAVE_METADATA) {
          item.timer = window.setTimeout(() => retireCommittedLocalSeek(item, sameMedia(item)), 10_000);
        }
      }
      const result = await post(seek ? 'local-seek' : 'local-dismiss', link.id, link.scope);
      if (item && committedLocalSeek === item) {
        item.timeMs = result.timeMs;
        item.accepted = true;
        applyCommittedLocalSeek();
      }
    } catch (error) {
      if (item) retireCommittedLocalSeek(item);
      if (error.status === 409) staleSeekId = link.id;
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
    applyCommittedLocalSeek();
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
        if (link.id === staleSeekId) return;
        if (isLocalProject()) {
          const local = { ...link, local: true, epoch: MaweState.projectEpoch, generation: MaweState.projectLoadGeneration };
          const scope = await MaweServerSave.localProtocolScope();
          if (!canPoll() || !localCurrent(local)) return;
          if (!scope) {
            // Keep the request available to a tab which still owns its binding.
            staleSeekId = link.id;
            MaweHint.flashHint(MAWE_I18N.t('ui.could.not.confirm.the.project.switch.export.the.current'), 'warning');
            return;
          }
          pending = { ...local, scope };
          file.textContent = `${link.timeMs} ms`;
          message.textContent = MAWE_I18N.t('ui.seek.to.the.linked.time.in.the.current.local.project');
          open.textContent = MAWE_I18N.t('ui.seek.to.time');
          dialog.showModal();
          return;
        }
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
      message.textContent = dirty ? MAWE_I18N.t('ui.save.the.current.changes.before.opening.the.linked.project') : MAWE_I18N.t('ui.open.the.project.from.this.link');
      open.textContent = dirty ? MAWE_I18N.t('ui.save.and.open') : MAWE_I18N.t('ui.open.project');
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
  window.setInterval(() => void poll(), 1000);
  void poll();
}
