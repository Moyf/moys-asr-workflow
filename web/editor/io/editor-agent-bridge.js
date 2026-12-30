import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweState } from '../state/editor-state.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';
import { createAgentSession, pinAgentSelection } from '../ai/editor-agent-session.js';
import { getAiRecords, clearAiRecords } from '../ai/editor-ai-batch.js';
import { aiReviewEnabled, setAiReviewEnabled, subscribeAiReviewPreferences } from '../ai/editor-ai-preferences.js';
import { aiReviewReason, aiReviewLabel, aiRecordDescription } from '../ai/editor-ai-review.js';

const ROOT = '/api/agent-bridge/editor/';
const MAX_REPLY_BYTES = 4 * 1024 * 1024;
/** @type {(refs?: Array<{track_id: string, segment_id: string}>, prompt?: string) => void} */
let openTask = (_refs = null, _prompt = '') => {};
export function openAgentTask(refs, prompt = '') { openTask(refs, prompt); }

/** @param {{register: (command: {id: string, title: string, category: string, keywords: string[], run: () => void}) => void}} MaweCommandPalette */
export function initEditorAgentBridge(MaweCommandPalette) {
  const config = MaweBoot.SERVER_CONFIG;
  const available = Boolean(config?.agentBridge && config.startupStatus === 'ready'
      && window.location.protocol === 'http:' && window.location.hostname === '127.0.0.1');
  const refreshReviewPreferences = () => { for (const source of ['internal', 'external']) aiReviewEnabled(source); };
  subscribeAiReviewPreferences((source, enabled) => {
    const toggle = /** @type {HTMLInputElement} */ (document.getElementById(`agent-bridge-review-${source}`));
    toggle.checked = enabled;
  });
  for (const source of ['internal', 'external']) {
    const toggle = /** @type {HTMLInputElement} */ (document.getElementById(`agent-bridge-review-${source}`));
    toggle.checked = aiReviewEnabled(source);
    toggle.addEventListener('change', () => { if (!setAiReviewEnabled(source, toggle.checked)) toggle.checked = aiReviewEnabled(source); });
  }
  window.addEventListener('storage', refreshReviewPreferences);
  window.addEventListener('pageshow', refreshReviewPreferences);
  document.addEventListener('focusin', refreshReviewPreferences);
  document.getElementById('editor-settings-tab-ai')?.addEventListener('click', refreshReviewPreferences);
  const settingsObserver = new MutationObserver(refreshReviewPreferences);
  for (const id of ['editor-settings-panel', 'editor-settings-page-ai']) {
    const panel = document.getElementById(id);
    if (panel) settingsObserver.observe(panel, { attributes: true, attributeFilter: ['hidden', 'aria-hidden', 'class'] });
  }

  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('agent-bridge-dialog'));
  const form = /** @type {HTMLFormElement} */ (document.getElementById('agent-bridge-form'));
  const approval = /** @type {HTMLInputElement} */ (document.getElementById('agent-bridge-approval'));
  const includeSecondary = /** @type {HTMLInputElement} */ (document.getElementById('agent-bridge-secondary'));
  const pairing = /** @type {HTMLTextAreaElement} */ (document.getElementById('agent-bridge-pairing'));
  const grant = document.getElementById('agent-bridge-grant');
  const renew = /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-renew'));
  const keep = document.getElementById('agent-bridge-edit-cancel');
  const legacy = /** @type {HTMLDetailsElement} */ (document.getElementById('agent-bridge-legacy'));
  const editNote = document.getElementById('agent-bridge-edit-note');
  const mcpForm = document.getElementById('agent-bridge-mcp');
  const mcpCode = /** @type {HTMLInputElement} */ (document.getElementById('agent-bridge-mcp-code'));
  const mcpLink = /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-mcp-link'));
  const mcpStatus = document.getElementById('agent-bridge-mcp-status');
  const status = document.getElementById('agent-bridge-status');
  const retry = /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-retry'));
  const submit = /** @type {HTMLButtonElement} */ (form.querySelector('button[type="submit"]'));
  const scope = /** @type {HTMLSelectElement} */ (document.getElementById('agent-bridge-scope'));
  const taskDialog = /** @type {HTMLDialogElement} */ (document.getElementById('agent-bridge-task-dialog'));
  const taskForm = document.getElementById('agent-bridge-task-form');
  const taskPrompt = /** @type {HTMLTextAreaElement} */ (document.getElementById('agent-bridge-prompt'));
  const taskError = document.getElementById('agent-bridge-task-error');
  const taskStatus = document.getElementById('agent-bridge-task-status');
  const records = document.getElementById('agent-bridge-record-list');
  const notification = document.getElementById('agent-bridge-notification');
  let taskRefs = [];
  let active = true;
  let lifetime = 0;
  let connection = null;
  let retiring = null;
  let expiryTimer = 0;
  let statusText = () => MAWE_I18N.t('ui.not.paired.enter.an.approval.code');
  let scopeExplicit = false;
  let grantDetails = null;
  let previousTaskStatus = null;
  const notice = notification.parentElement;
  let noticeTimer = 0;
  let noticeGeneration = 0;
  let noticeKind = '';
  let noticeDuration = 0;
  function clearNotice() {
    window.clearTimeout(noticeTimer);
    noticeGeneration += 1;
    noticeKind = '';
    notification.textContent = '';
    notice.hidden = true;
  }
  function scheduleNotice() {
    window.clearTimeout(noticeTimer);
    if (notice.hidden || notice.matches(':hover') || notice.contains(document.activeElement)) return;
    const generation = noticeGeneration;
    noticeTimer = window.setTimeout(() => { if (generation === noticeGeneration) clearNotice(); }, noticeDuration);
  }
  function showNotice(text, external = false, kind = 'status') {
    if (!external && noticeKind === 'external' && !notice.hidden) return;
    window.clearTimeout(noticeTimer);
    noticeGeneration += 1;
    noticeKind = external ? 'external' : kind;
    noticeDuration = external ? 12000 : 6000;
    document.getElementById('agent-bridge-notice-source').textContent = external ? MAWE_I18N.t('editor.ai.review.external') : MAWE_I18N.t('editor.agent.status');
    notification.textContent = text; notice.hidden = false;
    scheduleNotice();
  }
  notice.addEventListener('mouseenter', () => window.clearTimeout(noticeTimer));
  notice.addEventListener('mouseleave', scheduleNotice);
  notice.addEventListener('focusin', () => window.clearTimeout(noticeTimer));
  notice.addEventListener('focusout', () => window.setTimeout(scheduleNotice, 0));
  function resetForm() {
    mcpCode.value = '';
    form.querySelectorAll('.agent-bridge-permissions input').forEach(node => { /** @type {HTMLInputElement} */ (node).checked = false; });
    scope.value = 'tracks'; scopeExplicit = false; approval.value = ''; includeSecondary.checked = false;
  }
  function editGrant(editing = false) {
    const current = Boolean(grantDetails);
    form.hidden = current && !editing;
    keep.hidden = editNote.hidden = !current || !editing;
    renew.disabled = editing;
    approval.value = '';
    if (current && editing) {
      for (const field of form.querySelectorAll('.agent-bridge-permissions input')) {
        const input = /** @type {HTMLInputElement} */ (field);
        input.checked = grantDetails.permissions.includes(input.value);
      }
      includeSecondary.checked = grantDetails.includeSecondary;
      scope.value = grantDetails.scope;
      scopeExplicit = scope.value === 'selection' || grantDetails.permissions.length > 0;
      approval.focus();
      dialog.scrollTop = 0;
    }
  }
  function countdown() {
    const timer = document.getElementById('agent-bridge-timer');
    const seconds = connection && !connection.invalid ? Math.max(0, Math.ceil((connection.deadline - Date.now()) / 1000)) : 0;
    timer.textContent = seconds ? MAWE_I18N.t('ui.ai.lab.grant.time') + ' ' + Math.floor(seconds / 60) + ':'
      + String(seconds % 60).padStart(2, '0') : '';
  }
  function renderGrant() {
    countdown();
    const summary = document.getElementById('agent-bridge-grant-summary');
    if (connection?.invalid) { summary.textContent = MAWE_I18N.t('ui.the.originally.authorized.subtitles.are.no.longer.available.pair.again'); return; }
    if (!grantDetails) { summary.textContent = ''; return; }
    const names = grantDetails.permissions.map(value => form.querySelector(`input[value="${value}"]`)?.parentElement?.textContent.trim() || value);
    summary.textContent = `${MAWE_I18N.t('ui.ai.lab.grant.scope')}: ${grantDetails.scope === 'selection' ? MAWE_I18N.t('ui.ai.lab.grant.selection') + ' (' + grantDetails.count + ')' : MAWE_I18N.t('editor.agent.tracks')} · ${grantDetails.includeSecondary ? MAWE_I18N.t('ui.ai.lab.grant.secondary') : MAWE_I18N.t('ui.ai.lab.grant.no.secondary')} · ${MAWE_I18N.t('ui.ai.lab.grant.permissions')} ${names.length}: ${names.join('、') || MAWE_I18N.t('ui.ai.lab.grant.read')}`;
  }

  function showStatus(text = statusText) {
    statusText = text;
    status.textContent = text();
  }

  function renderTask() {
    const task = connection?.session?.task();
    if (noticeKind === 'waiting' && task?.status !== 'queued') clearNotice();
    if (!task && previousTaskStatus === 'queued' && connection?.session) showNotice(MAWE_I18N.t('editor.agent.ended'));
    previousTaskStatus = task?.status || null;
    const labels = { queued: MAWE_I18N.t('editor.agent.queued'), task: MAWE_I18N.t('editor.agent.claimed'), pending: MAWE_I18N.t('editor.agent.pending') };
    taskStatus.textContent = task ? `${MAWE_I18N.t('editor.agent.status')}: ${labels[task.status] || task.status}` : MAWE_I18N.t('editor.agent.empty');
    /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-task-cancel')).disabled = !task;
    /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-task-open')).disabled = !connection?.session || !!connection.invalid;
  }
  function markInvalid(target) {
    if (!target || target !== connection || target.invalid) return;
    target.invalid = true;
    renderMcp();
    pairing.value = '';
    /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-copy')).disabled = true;
    showStatus(() => MAWE_I18N.t('ui.the.originally.authorized.subtitles.are.no.longer.available.pair.again'));
    showNotice(MAWE_I18N.t('ui.the.originally.authorized.subtitles.are.no.longer.available.pair.again'));
    renderGrant(); renderTask();
  }
  function openManager() {
    if (connection?.session?.checkAuthorization() === false) markInvalid(connection);
    if (!available) showStatus(() => MAWE_I18N.t('ui.local.pairing.is.unavailable'));
    else showStatus();
    if (!dialog.open) dialog.showModal();
    renderGrant();
    renderTask();
  }
  openTask = (refs = null, prompt = '') => {
    const authorization = connection?.session?.checkAuthorization();
    if (authorization === false) markInvalid(connection);
    if (connection?.session && authorization !== true && !connection.invalid) { showStatus(() => MAWE_I18N.t('ui.connection.expired.or.its.lease.was.lost')); openManager(); return; }
    if (connection?.invalid) { showStatus(() => MAWE_I18N.t('ui.the.originally.authorized.subtitles.are.no.longer.available.pair.again')); openManager(); return; }
    if (!connection?.session) { showStatus(() => MAWE_I18N.t('ui.connect.external.ai.before.sending.a.task')); openManager(); return; }
    taskRefs = (Array.isArray(refs) ? refs : MaweState.selection.getSelectedCueRefs()).map(ref => ({ ...ref }));
    if (!taskRefs.length) { showStatus(() => MAWE_I18N.t('ui.select.subtitles.first')); openManager(); return; }
    taskError.textContent = '';
    taskPrompt.value = prompt;
    if (dialog.open) dialog.close();
    if (!taskDialog.open) taskDialog.showModal();
  };
  document.getElementById('agent-bridge-task-open').addEventListener('click', () => openTask());
  document.getElementById('agent-bridge-task-cancel').addEventListener('click', () => { previousTaskStatus = null; connection?.session?.cancelTask(); showStatus(() => MAWE_I18N.t('ui.task.cancelled')); showNotice(MAWE_I18N.t('ui.task.cancelled')); renderTask(); });
  taskDialog.addEventListener('close', () => { taskPrompt.value = ''; taskRefs = []; });
  taskForm.addEventListener('submit', async event => {
    event.preventDefault();
    const session = connection?.session;
    const result = session ? await session.enqueue(taskPrompt.value.trim(), taskRefs) : { status: 'error', reason: 'inactive' };
    if (result.status === 'error' && result.reason === 'inactive' && session === connection?.session) markInvalid(connection);
    if (result.status === 'queued') { taskDialog.close(); if (session?.task()?.status === 'queued') showNotice(MAWE_I18N.t('editor.agent.sent'), false, 'waiting'); }
    else { const reasons = { busy: MAWE_I18N.t('editor.agent.busy'), selection_empty: MAWE_I18N.t('ui.select.subtitles.first'), selection_limit: MAWE_I18N.t('editor.agent.selectionLimit'), selection_unavailable: MAWE_I18N.t('editor.agent.unavailable'), secondary_mismatch: MAWE_I18N.t('editor.agent.bilingual'), outside_scope: MAWE_I18N.t('editor.agent.scope'), context_limit: MAWE_I18N.t('editor.agent.limit'), inactive: MAWE_I18N.t('ui.the.originally.authorized.subtitles.are.no.longer.available.pair.again'), invalid_request: MAWE_I18N.t('editor.agent.instructions') }; taskError.textContent = reasons[result.reason] || MAWE_I18N.t('editor.agent.sendFailed'); }
  });
  document.getElementById('agent-bridge-records').addEventListener('click', () => {
    records.replaceChildren();
    const items = getAiRecords();
    if (!items.length) { records.textContent = MAWE_I18N.t('editor.agent.noRecords'); return; }
    for (const item of items) {
      const row = document.createElement('details');
      const statuses = { pending: MAWE_I18N.t('editor.agent.record.pending'), applied: MAWE_I18N.t('editor.agent.record.applied'), skipped: MAWE_I18N.t('editor.agent.record.skipped'), cancelled: MAWE_I18N.t('editor.agent.record.cancelled'), rejected: MAWE_I18N.t('editor.agent.record.rejected'), busy: MAWE_I18N.t('editor.agent.record.busy'), undone: MAWE_I18N.t('editor.agent.record.undone'), redone: MAWE_I18N.t('editor.agent.record.redone') };
      const actions = { replace_text: MAWE_I18N.t('editor.agent.edit'), set_color: MAWE_I18N.t('ui.agent.color'), add_review: MAWE_I18N.t('editor.agent.review'), add_marker: MAWE_I18N.t('ui.agent.marker'), add_gap: MAWE_I18N.t('ui.agent.gap'), bind_sticker: MAWE_I18N.t('ui.agent.sticker') };
      const applied = item.results.filter(result => ['applied', 'redone'].includes(result.status)).length;
      const skipped = item.results.filter(result => result.status === 'skipped').length;
      const summary = document.createElement('summary');
      summary.textContent = `${new Date(item.time).toLocaleString()} · ${item.source === 'internal' ? MAWE_I18N.t('editor.agent.internal') : MAWE_I18N.t('editor.agent.external')} · ${aiReviewLabel(item.label || '', item.source)} · ${statuses[item.status] || item.status} · ${MAWE_I18N.t('editor.agent.success')} ${applied}, ${MAWE_I18N.t('editor.agent.skipped')} ${skipped} · ID: ${item.batchId}`;
      row.appendChild(summary);
      row.addEventListener('toggle', () => {
        while (row.children.length > 1) row.lastElementChild.remove();
        if (!row.open) return;
        for (const result of item.results) {
          const line = document.createElement('p');
          const detail = result.detail;
          const target = detail ? ` [${detail.trackId} / ${detail.segmentId}]` : '';
          const description = aiRecordDescription(detail, result.action);
          const reason = result.reason ? ` (${aiReviewReason(result.reason)})` : '';
          line.textContent = `${actions[result.action] || result.action || ''} (${result.id})${target}: ${statuses[result.status] || result.status}${reason}${description}`;
          row.appendChild(line);
        }
      });
      records.appendChild(row);
    }
  });
  scope.addEventListener('change', () => { scopeExplicit = true; });
  form.querySelector('.agent-bridge-permissions').addEventListener('change', () => {
    if (!scopeExplicit) scope.value = form.querySelector('.agent-bridge-permissions input:checked') ? 'selection' : 'tracks';
  });
  document.getElementById('agent-bridge-dismiss').addEventListener('click', clearNotice);
  document.getElementById('agent-bridge-copy').addEventListener('click', async () => { const authorization = connection?.session?.checkAuthorization(); if (authorization === false) markInvalid(connection); if (authorization !== true || !connection?.session || connection.invalid || !pairing.value) return; try { await navigator.clipboard.writeText(pairing.value); showStatus(() => MAWE_I18N.t('ui.pairing.credential.copied')); } catch { showStatus(() => MAWE_I18N.t('ui.copy.failed.copy.the.credential.manually')); } });

  function clearGrant() {
    window.clearTimeout(expiryTimer);
    mcpCode.value = '';
    renderMcp();
    pairing.value = '';
    /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-copy')).disabled = true;
    grant.hidden = true;
    grantDetails = null; editGrant(); renderGrant();
  }

  const mcpMessages = {
    linked: () => MAWE_I18N.t('ui.mcp.linked'),
    linking: () => MAWE_I18N.t('ui.mcp.linking'),
    invalid: () => MAWE_I18N.t('ui.mcp.invalid'),
    unknown: () => MAWE_I18N.t('ui.mcp.unknown'),
  };
  function renderMcp() {
    const state = connection?.mcp;
    mcpCode.disabled = mcpLink.disabled = !connection || connection.invalid || (!!state && state !== 'invalid');
    if (mcpCode.disabled) mcpCode.value = '';
    mcpForm.classList.toggle('is-linked', state === 'linked');
    const client = document.getElementById('agent-bridge-client');
    client.textContent = state === 'linked' && !connection.invalid
      ? (connection.clientName ? MAWE_I18N.t('ui.ai.lab.grant.client') + ' · ' + connection.clientName
        : MAWE_I18N.t('ui.ai.lab.grant.unknown')) : '';
    mcpStatus.textContent = state && !connection.invalid ? mcpMessages[state]() : '';
  }
  mcpForm.addEventListener('submit', async event => {
    event.preventDefault();
    const target = connection;
    if (!target?.session || mcpLink.disabled || !ready()) return;
    const authorized = target.session.checkAuthorization();
    if (authorized === false) markInvalid(target);
    if (authorized !== true) return;
    const code = mcpCode.value.replace(/[ -]/g, '').toUpperCase();
    if (!/^[0-9A-F]{10}$/.test(code)) {
      target.mcp = 'invalid'; renderMcp(); mcpCode.focus(); return;
    }
    target.mcp = 'linking'; renderMcp();
    try {
      const response = await post('link-mcp', { ...target.keys, code }, { signal: target.controller.signal });
      if (response.status === 403) target.mcp = 'invalid';
      else {
        const result = response.ok && await response.json();
        target.mcp = result?.ok === true ? 'linked' : 'unknown';
        if (target === connection && target.mcp === 'linked') {
          target.clientName = result.clientName;
          legacy.open = false;
          renew.focus();
        }
      }
    } catch {
      target.mcp = 'unknown';
    }
    if (target === connection) renderMcp();
  });

  /** @param {string} action @param {object} body @param {{signal?: AbortSignal, keepalive?: boolean}} [options] */
  function post(action, body, { signal, keepalive = false } = {}) {
    const timeout = AbortSignal.timeout(3500);
    return MaweHost.server.fetch(ROOT + action, {
      method: 'POST', mode: 'same-origin', credentials: 'omit', cache: 'no-store', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-MAW-Request-Token': config.requestToken },
      body: JSON.stringify(body), keepalive, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  function confirmClose() {
    if (!retiring) return Promise.resolve(true);
    const closing = retiring;
    if (closing.promise) return closing.promise;
    retry.hidden = true;
    showStatus(() => MAWE_I18N.t('ui.this.window.has.paused.replies.waiting.for.the.server.to'));
    closing.promise = (async () => {
      try {
        const response = await post('close', closing.keys, { keepalive: true });
        if (!response.ok || (await response.json()).ok !== true) throw new Error();
        retiring = null;
        showStatus(() => closing.expired ? MAWE_I18N.t('ui.connection.expired.or.its.lease.was.lost') : MAWE_I18N.t('ui.the.server.confirmed.revocation'));
        return true;
      } catch {
        retry.hidden = false;
        showStatus(() => MAWE_I18N.t('ui.connection.lost.or.no.acknowledgment.received.server.revocation.is.unconfirmed'));
        return false;
      } finally {
        closing.promise = null;
      }
    })();
    return closing.promise;
  }

  function retire(expired = false) {
    if (connection) {
      const { keys, controller } = connection;
      connection.session?.dispose();
      connection = null;
      clearNotice();
      controller.abort();
      retiring = { keys, promise: null, expired };
      clearGrant();
      renderTask();
    }
    return confirmClose();
  }

  function ready() {
    return active && !MaweState.projectLoadPending;
  }

  async function poll(target) {
    const current = () => target === connection && ready() && Date.now() < target.deadline && Date.now() < target.leaseDeadline;
    if (!current()) return;
    const options = { signal: target.controller.signal };
    try {
      const pollStarted = Date.now();
      const response = await post('poll', target.keys, options);
      if (!current()) return;
      if (!response.ok) throw new Error();
      target.leaseDeadline = pollStarted + 11000;
      const { delivery } = await response.json();
      if (!delivery || !current()) return;
      const envelope = { ...target.keys, deliveryId: delivery.id };
      let result;
      try {
        result = await target.session.handle(delivery);
        if (result?.status === 'error' && result.reason === 'inactive') markInvalid(target);
        if (result?.status === 'error' && result.reason === 'context_limit') showNotice(delivery.command === 'editor.nextTask' ? MAWE_I18N.t('editor.agent.taskTooLarge') : MAWE_I18N.t('editor.agent.readTooLarge'));
        const reply = JSON.stringify({ ...envelope, result });
        if (new TextEncoder().encode(reply).length > MAX_REPLY_BYTES) result = delivery.command === 'editor.snapshot' || delivery.command === 'editor.probe' ? { ok: false } : { status: 'error', reason: 'reply_limit' };
      } catch {
        result = delivery.command === 'editor.snapshot' || delivery.command === 'editor.probe' ? { ok: false } : { status: 'error', reason: 'operation_failed' };
      }
      // The relay stages the data but cannot hand it off until this page
      // observes the stage acknowledgement while still paired.
      const staged = await post('reply', { ...envelope, result }, options);
      if (staged.ok && current()) await post('commit', envelope, options);
    } catch {
      if (current()) void retire();
    } finally {
      if (current()) window.setTimeout(() => { void poll(target); }, 350);
      else if (target === connection) { showStatus(() => MAWE_I18N.t('ui.connection.expired.or.its.lease.was.lost')); void retire(true); }
    }
  }

  function pause() {
    lifetime += 1;
    approval.value = '';
    includeSecondary.checked = false;
    clearNotice();
    resetForm();
    if (taskDialog.open) taskDialog.close();
    void retire();
    renderTask();
  }
  MaweState.observeProjectLoad(() => { pause(); clearAiRecords(); records.replaceChildren(); });
  window.addEventListener('pagehide', () => { active = false; pause(); });
  window.addEventListener('pageshow', () => { active = true; });
  document.addEventListener('mawe:languagechange', () => { showStatus(); renderTask(); renderGrant(); renderMcp(); });
  dialog.addEventListener('close', () => {
    if (!grantDetails) resetForm();
    mcpCode.value = '';
    legacy.open = false;
    editGrant();
  });
  renew.addEventListener('click', () => editGrant(true));
  keep.addEventListener('click', () => { editGrant(); renew.focus(); });
  document.getElementById('agent-bridge-revoke').addEventListener('click', pause);
  retry.addEventListener('click', () => { void confirmClose(); });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (form.hidden || submit.disabled || !ready() || !available) { showStatus(() => MAWE_I18N.t('ui.local.pairing.is.unavailable')); return; }
    const generation = lifetime;
    const sameProject = () => ready() && generation === lifetime;
    const code = approval.value.replaceAll(' ', '');
    const secondaryAllowed = includeSecondary.checked;
    const permissions = [...form.querySelectorAll('.agent-bridge-permissions input:checked')].map(input => /** @type {HTMLInputElement} */ (input).value);
    const selectedScope = scope.value;
    const refs = MaweState.selection.getSelectedCueRefs().map(ref => ({ ...ref }));
    if (selectedScope === 'selection' && !refs.length) { showStatus(() => MAWE_I18N.t('ui.select.subtitles.first.or.explicitly.choose.all.subtitles')); return; }
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(code)) { approval.value = ''; showStatus(() => MAWE_I18N.t('ui.enter.a.valid.local.approval.code')); return; }
    let pinnedRefs;
    try { pinnedRefs = selectedScope === 'selection' ? pinAgentSelection(refs) : undefined; }
    catch { showStatus(() => MAWE_I18N.t('ui.the.selected.subtitles.are.no.longer.available.select.them.again')); return; }
    if (selectedScope === 'selection' && !pinnedRefs) { showStatus(() => MAWE_I18N.t('ui.the.selected.subtitles.are.no.longer.available.select.them.again')); return; }
    approval.value = '';
    submit.disabled = true;
    let target = null;
    try {
      if (!await retire() || !sameProject()) return;
      showStatus(() => MAWE_I18N.t('ui.pairing'));
      const registerStarted = Date.now();
      const registered = await post('register', { approval: code });
      if (registered.status === 503) {
        if (sameProject()) showStatus(() => MAWE_I18N.t('ui.the.paired.window.limit.was.reached.close.or.revoke.another'));
        return;
      }
      if (registered.status === 403) {
        if (sameProject()) showStatus(() => MAWE_I18N.t('ui.pairing.denied.check.the.local.approval.code'));
        return;
      }
      if (!registered.ok) throw new Error();
      const keys = await registered.json();
      if (!sameProject()) {
        // This registration has no grant and cannot poll or admit requests.
        void post('close', keys, { keepalive: true }).catch(() => {});
        return;
      }
      target = { keys, controller: new AbortController(), deadline: registerStarted + 11000, leaseDeadline: registerStarted + 11000, session: null, invalid: false };
      connection = target;
      const pairStarted = Date.now();
      const response = await post('pair', { ...keys, includeSecondary: secondaryAllowed, permissions, scope: selectedScope },
        { signal: target.controller.signal });
      if (!response.ok) throw new Error();
      const { credential, expiresIn } = await response.json();
      if (target !== connection || !sameProject()) return;
      if (!Number.isFinite(expiresIn) || expiresIn <= 0) throw new Error();
      target.deadline = pairStarted + expiresIn * 1000;
      target.session = createAgentSession({ permissions, scope: selectedScope, refs, pinnedRefs, includeSecondary: secondaryAllowed,
        current: () => target === connection && sameProject() && Date.now() < target.deadline && Date.now() < target.leaseDeadline,
        notify: text => showNotice(text, true), changed: event => { if (target !== connection) return; if (event === 'authorization_invalid') { markInvalid(target); return; } if (event === 'no_changes') { previousTaskStatus = null; showNotice(MAWE_I18N.t('editor.agent.completed')); } renderTask(); } });
      pairing.value = JSON.stringify({ server: window.location.origin, windowId: keys.windowId, credential });
      /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-copy')).disabled = false;
      grant.hidden = false;
      renderMcp();
      const count = refs.filter(ref => secondaryAllowed || !MaweBoot.DATA.tracks.some(track =>
        track.id === ref.track_id && track.role === 'secondary')).length;
      grantDetails = { permissions, scope: selectedScope, includeSecondary: secondaryAllowed, count };
      legacy.open = dialog.open;
      editGrant();
      renderGrant();
      showStatus(() => permissions.length ? MAWE_I18N.t('ui.mcp.authorized') : secondaryAllowed ? MAWE_I18N.t('ui.read.only.access.granted.including.the.bilingual.track.when.explicitly') : MAWE_I18N.t('ui.read.only.access.granted'));
      renderTask();
      if (dialog.open) { mcpCode.focus({ preventScroll: true }); dialog.scrollTop = 0; }
      expiryTimer = window.setTimeout(() => { showStatus(() => MAWE_I18N.t('ui.connection.expired.or.its.lease.was.lost')); void retire(true); renderTask(); }, Math.max(0, target.deadline - Date.now()));
      void poll(target);
    } catch {
      if (target && target === connection) {
        if (await retire() && sameProject()) showStatus(() => MAWE_I18N.t('ui.pairing.did.not.complete.the.server.confirmed.revocation.you.can'));
      } else if (!target && sameProject()) {
        showStatus(() => MAWE_I18N.t('ui.the.connection.was.lost.and.no.usable.pairing.was.established'));
      }
    } finally {
      submit.disabled = false;
    }
  });

  MaweCommandPalette?.register({
    id: 'agent.read-only', title: '外部 Agent 连接与配对', category: '工程', keywords: ['外部 AI 连接', 'External AI connection', 'Orca', 'pair', 'bridge', 'MCP'],
    run: openManager,
  });
  MaweCommandPalette?.register({
    id: 'agent.send-task', title: '交给外部 AI…', category: '工程', keywords: ['Orca', 'agent', 'task'],
    run: () => openTask(),
  });
  window.setInterval(() => { if (connection) { if (Date.now() >= connection.deadline || Date.now() >= connection.leaseDeadline) { showStatus(() => MAWE_I18N.t('ui.connection.expired.or.its.lease.was.lost')); void retire(true); } if (dialog.open) countdown(); renderTask(); } }, 1000);
}
