import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweState } from '../state/editor-state.js';
import { MaweHint } from '../ui/editor-hint.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { MaweAiTasks } from './editor-ai-tasks.js';
import { MaweAiTextTasks } from './editor-ai-text-tasks.js';
import { hasAiReview } from './editor-ai-review.js';


// Capture the source before the task starts. Only this digest, the cue ID,
// proposed text and current check mark are needed to reconstruct a review.
export async function originalDigests(cues) {
  const originals = new Map();
  await Promise.all(cues.map(async cue => {
    const { id, text, segment, extension, bindingSnapshot } = cue;
    const bytes = new TextEncoder().encode(JSON.stringify([
      id, text, segment.start, segment.end, segment.items ?? null, extension, bindingSnapshot,
    ]));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    originals.set(id, Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join(''));
  }));
  return originals;
}

export function wireSuggestionDrafts(preview) {
  const config = MaweBoot.SERVER_CONFIG;
  const save = /** @type {HTMLButtonElement} */ (document.getElementById('ai-preview-save'));
  const banner = document.getElementById('ai-saved-entry');
  const restore = /** @type {HTMLButtonElement} */ (document.getElementById('ai-saved-open'));
  const remove = /** @type {HTMLButtonElement} */ (document.getElementById('ai-saved-delete'));
  if (!config?.recoveryDraftUrl || !save || !banner || !crypto.subtle) return;
  let binding = null;
  const valid = (expected = binding) => expected && expected === binding && config.canSave
    && config.bindingGeneration === expected.bindingGeneration && config.sourceMediaId === expected.sourceMediaId
    && !MaweState.projectLoadPending;
  let saved, attached = null, active = null, timer, latest = '', ready = false;
  let queue = Promise.resolve();
  let saving = false;
  const warn = error => MaweHint.flashHint(error?.message ? MAWE_I18N.feedback(error) : MAWE_I18N.t('ui.ai.lab.draft.failed'), 'warning');

  const request = async (action, extra = {}) => {
    if (!valid()) throw new Error('工程或媒体已切换');
    const response = await MaweHost.server.fetch(config.recoveryDraftUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MAW-Request-Token': config.requestToken },
      body: JSON.stringify({ action, binding, ...extra }),
    });
    const body = await response.json();
    if (!body.ok || !response.ok) throw new Error(MAWE_I18N.feedback(body) || '无法保存本机核对草稿');
    return body;
  };
  function display() {
    const canSave = Boolean(ready && valid() && active?.draft && !active.rows.some(row => row.textBeforeStructure != null));
    save.hidden = !canSave;
    save.disabled = saving || Boolean(active?.busy);
    save.textContent = (saving ? MAWE_I18N.t('ui.ai.lab.draft.saving') : attached ? MAWE_I18N.t('ui.ai.lab.draft.saved') : MAWE_I18N.t('ui.ai.lab.draft.save'));
    banner.hidden = !valid() || !saved?.draft || Boolean(active);
    if (!banner.hidden) document.getElementById('ai-saved-status').textContent =
      MAWE_I18N.t('ui.ai.lab.draft.pending') + ' · ' + saved.draft.rows.length;
    restore.disabled = remove.disabled = saving;
  }
  // Serialize writes and compare an opaque revision on every save/delete.
  // A newer save from another window is never silently overwritten.
  function update(draft) {
    clearTimeout(timer);
    const encoded = JSON.stringify(draft);
    if (encoded === latest) return;
    latest = encoded;
    saving = true;
    display();
    const expected = binding;
    queue = queue.then(async () => {
      if (!valid(expected)) return;
      const result = await request(draft ? 'ai-save' : 'ai-delete', {
        stamp: saved?.stamp ?? null, ...(draft ? { draft } : {}),
      });
      if (valid(expected)) saved = { draft, stamp: result.stamp };
    }).catch(error => {
      if (!valid(expected)) return;
      if (encoded === latest) { latest = ''; attached = null; }
      warn(error);
    }).finally(() => {
      if (valid(expected) && (encoded === latest || !latest)) { saving = false; display(); }
    });
  }
  function persist() {
    if (active && attached === active.identity && active.draft && !active.busy) {
      update(active.draft.capture(active.rows));
    }
  }
  function sync(pending, immediate = false) {
    active = pending;
    if (pending?.draft?.resumed) {
      attached = pending.identity;
      pending.draft.resumed = false;
    }
    display();
    if (!attached) return;
    clearTimeout(timer);
    if (immediate) persist();
    else timer = setTimeout(persist, 300);
  }
  function clear(pending) {
    clearTimeout(timer);
    if (attached && attached === pending?.identity) {
      attached = null;
      update(null);
    }
    active = null;
    display();
  }
  save.onclick = () => {
    if (!active?.draft || !ready || !valid() || saving) return;
    if (saved?.draft && !attached && !confirm(MAWE_I18N.t('ui.ai.lab.draft.replace'))) return;
    attached = active.identity;
    persist();
  };
  remove.onclick = () => {
    if (!saving && saved?.draft && confirm(MAWE_I18N.t('ui.ai.lab.draft.delete.confirm'))) update(null);
  };
  restore.onclick = async () => {
    if (saving || !saved?.draft || !valid()) return;
    if (MaweAiTasks.active) return warn(new Error(MAWE_I18N.t('ui.an.ai.task.is.already.running.wait.for.it')));
    if (preview.hasPending() || hasAiReview()) return warn(new Error('请先处理或丢弃已有的 AI 建议'));
    restore.disabled = remove.disabled = true;
    try {
      const { draft } = saved;
      await MaweAiTextTasks.resumeDraft(draft);
    } catch (error) { warn(error); }
    finally { display(); }
  };
  // A cancelled or invalid file open leaves the same native project in place.
  // Wait for earlier writes and check the binding again after the load settles.
  async function readSaved() {
    if (!config.canSave || MaweState.projectLoadPending) return;
    binding = { bindingGeneration: config.bindingGeneration, sourceMediaId: config.sourceMediaId };
    const expected = binding;
    const current = () => valid(expected);
    await queue;
    if (!current()) return;
    try {
      const result = await request('ai-read');
      if (!current()) return;
      saved = result;
      latest = JSON.stringify(result.draft);
      ready = true;
      display();
    } catch (error) { if (current()) warn(error); }
  }
  function detach() {
    clearTimeout(timer);
    binding = null;
    attached = null;
    ready = saving = false;
    latest = '';
    saved = null;
    display();
  }
  preview.setRecovery({ sync, clear, persist });
  MaweState.observeProjectLoad(() => {
    detach();
    if (active?.draft) preview.clear();
  }, readSaved);
  // A confirmed Save As changes the destination without a project load.
  // Keep the preview, but never auto-save or delete the old project's draft.
  document.addEventListener('mawe:projectbindingchange', () => {
    detach();
    void readSaved();
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) persist(); });
  document.addEventListener('mawe:languagechange', display);
  void readSaved();
}
