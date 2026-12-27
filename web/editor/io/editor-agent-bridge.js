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
  const bilingual = (zh, en) => MAWE_I18N?.language === 'en' ? en : zh;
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
  function translateAgentUi() {
    document.querySelectorAll('[data-agent-en]').forEach(node => { const el = /** @type {HTMLElement} */ (node); el.textContent = bilingual(el.dataset.agentZh, el.dataset.agentEn); });
  }
  translateAgentUi();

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
  let statusText = '尚未配对，请输入批准码。';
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
    document.getElementById('agent-bridge-notice-source').textContent = external ? bilingual('外部 AI', 'External AI') : bilingual('任务状态', 'Task status');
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
    timer.textContent = seconds ? MAWE_I18N.translateText('授权剩余') + ' ' + Math.floor(seconds / 60) + ':'
      + String(seconds % 60).padStart(2, '0') : '';
  }
  function renderGrant() {
    countdown();
    const summary = document.getElementById('agent-bridge-grant-summary');
    if (connection?.invalid) { summary.textContent = MAWE_I18N.translateText('原授权字幕已失效，请重新配对。'); return; }
    if (!grantDetails) { summary.textContent = ''; return; }
    const names = grantDetails.permissions.map(value => form.querySelector(`input[value="${value}"]`)?.parentElement?.textContent.trim() || value);
    summary.textContent = `${bilingual('已授权范围', 'Authorized scope')}: ${grantDetails.scope === 'selection' ? bilingual('授权时固定的选区', 'Selection fixed at authorization') + ' (' + grantDetails.count + ')' : bilingual('授权轨道的全部字幕', 'All subtitles in authorized tracks')} · ${grantDetails.includeSecondary ? bilingual('包含指定双语轨', 'Bilingual track allowed') : bilingual('不含双语轨', 'No bilingual track')} · ${bilingual('权限', 'Permissions')} ${names.length}: ${names.join('、') || bilingual('只读', 'Read only')}`;
  }

  function showStatus(text = statusText) {
    statusText = text;
    status.textContent = MAWE_I18N.translateText(text);
  }

  function renderTask() {
    const task = connection?.session?.task();
    if (noticeKind === 'waiting' && task?.status !== 'queued') clearNotice();
    if (!task && previousTaskStatus === 'queued' && connection?.session) showNotice(bilingual('任务已结束或等待领取超时。', 'The task ended or timed out waiting to be claimed.'));
    previousTaskStatus = task?.status || null;
    const labels = { queued: ['等待领取', 'Waiting to be claimed'], task: ['已领取', 'Claimed'], pending: ['等待核对', 'Awaiting review'] };
    taskStatus.textContent = task ? `${bilingual('任务状态', 'Task status')}: ${bilingual(...(labels[task.status] || [task.status, task.status]))}` : bilingual('当前没有任务。', 'No current task.');
    /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-task-cancel')).disabled = !task;
    /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-task-open')).disabled = !connection?.session || !!connection.invalid;
  }
  function markInvalid(target) {
    if (!target || target !== connection || target.invalid) return;
    target.invalid = true;
    renderMcp();
    pairing.value = '';
    /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-copy')).disabled = true;
    showStatus('原授权字幕已失效，请重新配对。');
    showNotice(bilingual('原授权字幕已失效，请重新配对。', 'The originally authorized subtitles are no longer available. Pair again.'));
    renderGrant(); renderTask();
  }
  function openManager() {
    if (connection?.session?.checkAuthorization() === false) markInvalid(connection);
    if (!available) showStatus('本机配对不可用。');
    else showStatus();
    if (!dialog.open) dialog.showModal();
    renderGrant();
    renderTask();
  }
  openTask = (refs = null, prompt = '') => {
    const authorization = connection?.session?.checkAuthorization();
    if (authorization === false) markInvalid(connection);
    if (connection?.session && authorization !== true && !connection.invalid) { showStatus('连接已过期或失去租约。'); openManager(); return; }
    if (connection?.invalid) { showStatus('原授权字幕已失效，请重新配对。'); openManager(); return; }
    if (!connection?.session) { showStatus('请先连接外部 AI，再发送任务。'); openManager(); return; }
    taskRefs = (Array.isArray(refs) ? refs : MaweState.selection.getSelectedCueRefs()).map(ref => ({ ...ref }));
    if (!taskRefs.length) { showStatus('请先选择字幕。'); openManager(); return; }
    taskError.textContent = '';
    taskPrompt.value = prompt;
    if (dialog.open) dialog.close();
    if (!taskDialog.open) taskDialog.showModal();
  };
  document.getElementById('agent-bridge-task-open').addEventListener('click', () => openTask());
  document.getElementById('agent-bridge-task-close').addEventListener('click', () => taskDialog.close());
  document.getElementById('agent-bridge-task-cancel').addEventListener('click', () => { previousTaskStatus = null; connection?.session?.cancelTask(); showStatus('任务已取消。'); showNotice(bilingual('任务已取消。', 'Task cancelled.')); renderTask(); });
  taskDialog.addEventListener('close', () => { taskPrompt.value = ''; taskRefs = []; });
  taskForm.addEventListener('submit', async event => {
    event.preventDefault();
    const session = connection?.session;
    const result = session ? await session.enqueue(taskPrompt.value.trim(), taskRefs) : { status: 'error', reason: 'inactive' };
    if (result.status === 'error' && result.reason === 'inactive' && session === connection?.session) markInvalid(connection);
    if (result.status === 'queued') { taskDialog.close(); if (session?.task()?.status === 'queued') showNotice(bilingual('任务已发送，等待领取。', 'Task sent, waiting to be claimed.'), false, 'waiting'); }
    else { const reasons = { busy: ['已有任务，请先取消或等待完成。', 'A task is already active; cancel it or wait.'], selection_empty: ['请先选择字幕。', 'Select subtitles first.'], selection_limit: ['所选字幕数量或内容过多，请缩小选区。', 'The selection is too large; select fewer subtitles.'], selection_unavailable: ['部分字幕已失效，请重新选择。', 'Some subtitles are unavailable; select them again.'], secondary_mismatch: ['任务只能包含一条双语轨，请重新选择。', 'A task can contain only one bilingual track.'], outside_scope: ['部分字幕超出授权范围，请选择授权范围内的字幕。', 'Some subtitles are outside the authorized scope. Select only authorized subtitles.'], context_limit: ['选区超出任务限制，请缩小选区或避开超长项后重试。', 'The selection exceeds the task limit. Select fewer subtitles or avoid oversized items and try again.'], inactive: ['原授权字幕已失效，请重新配对。', 'The originally authorized subtitles are no longer available. Pair again.'], invalid_request: ['请输入 1–2000 字的任务要求。', 'Enter instructions of 1–2000 characters.'] }; taskError.textContent = bilingual(...(reasons[result.reason] || ['无法发送任务，请重试。', 'Could not send task; try again.'])); }
  });
  document.getElementById('agent-bridge-records').addEventListener('click', () => {
    records.replaceChildren();
    const items = getAiRecords();
    if (!items.length) { records.textContent = bilingual('暂无记录。', 'No records.'); return; }
    for (const item of items) {
      const row = document.createElement('details');
      const statuses = { pending: '等待核对', applied: '已执行', skipped: '已跳过', cancelled: '已取消', rejected: '已拒绝', busy: '忙碌', undone: '已撤销', redone: '已重做' };
      const actions = { replace_text: ['修改文字', 'Edit text'], set_color: ['设置颜色', 'Set color'], add_review: ['复核标记', 'Review marker'], add_marker: ['添加标记', 'Add marker'], add_gap: ['建议空隙', 'Suggest gap'], bind_sticker: ['绑定表情包', 'Bind sticker'] };
      const applied = item.results.filter(result => ['applied', 'redone'].includes(result.status)).length;
      const skipped = item.results.filter(result => result.status === 'skipped').length;
      const summary = document.createElement('summary');
      summary.textContent = `${new Date(item.time).toLocaleString()} · ${bilingual(item.source === 'internal' ? '内置' : '外部', item.source)} · ${aiReviewLabel(item.label || '', item.source)} · ${bilingual(statuses[item.status] || item.status, item.status)} · ${bilingual('成功', 'Applied')} ${applied}, ${bilingual('跳过', 'Skipped')} ${skipped} · ID: ${item.batchId}`;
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
          line.textContent = `${bilingual(...(actions[result.action] || [result.action || '', result.action || '']))} (${result.id})${target}: ${bilingual(statuses[result.status] || result.status, result.status)}${reason}${description}`;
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
  document.getElementById('agent-bridge-copy').addEventListener('click', async () => { const authorization = connection?.session?.checkAuthorization(); if (authorization === false) markInvalid(connection); if (authorization !== true || !connection?.session || connection.invalid || !pairing.value) return; try { await navigator.clipboard.writeText(pairing.value); showStatus('已复制配对凭据。'); } catch { showStatus('复制失败，请手动复制配对凭据。'); } });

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
    linked: 'MCP 已连接。回到同一客户端，重新调用刚才的工具。',
    linking: '正在连接 MCP…',
    invalid: '连接码无效、已使用或已过期。请在客户端重新获取。',
    unknown: '未能确认连接状态。请撤销此窗口授权后重新配对。',
  };
  function renderMcp() {
    const state = connection?.mcp;
    mcpCode.disabled = mcpLink.disabled = !connection || connection.invalid || (!!state && state !== 'invalid');
    if (mcpCode.disabled) mcpCode.value = '';
    mcpForm.classList.toggle('is-linked', state === 'linked');
    const client = document.getElementById('agent-bridge-client');
    client.textContent = state === 'linked' && !connection.invalid
      ? (connection.clientName ? MAWE_I18N.translateText('MCP 客户端（自报）') + ' · ' + connection.clientName
        : MAWE_I18N.translateText('MCP 客户端未提供名称')) : '';
    mcpStatus.textContent = state && !connection.invalid ? MAWE_I18N.translateText(mcpMessages[state]) : '';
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
    showStatus('已暂停本窗口回执，正在等待服务端确认撤销。');
    closing.promise = (async () => {
      try {
        const response = await post('close', closing.keys, { keepalive: true });
        if (!response.ok || (await response.json()).ok !== true) throw new Error();
        retiring = null;
        showStatus(closing.expired ? '连接已过期或失去租约。' : '服务端已确认撤销。');
        return true;
      } catch {
        retry.hidden = false;
        showStatus('连接丢失或未收到确认。服务端撤销尚未确认；本窗口不会继续发送回执。');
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
        if (result?.status === 'error' && result.reason === 'context_limit') showNotice(delivery.command === 'editor.nextTask' ? bilingual('任务内容超出限制，请先取消任务，再缩小选区或避开超长项后重新发送。', 'Task context exceeds the limit. Cancel the task, then select fewer subtitles or avoid oversized items and resend.') : bilingual('读取内容超出限制，请缩小授权范围或缩短字幕后重新配对。', 'The read context exceeds the limit. Pair again with a smaller scope or shorten the subtitles.'));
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
      else if (target === connection) { showStatus('连接已过期或失去租约。'); void retire(true); }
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
  document.addEventListener('mawe:languagechange', () => { translateAgentUi(); showStatus(); renderTask(); renderGrant(); renderMcp(); });
  dialog.addEventListener('close', () => {
    if (!grantDetails) resetForm();
    mcpCode.value = '';
    legacy.open = false;
    editGrant();
  });
  renew.addEventListener('click', () => editGrant(true));
  keep.addEventListener('click', () => { editGrant(); renew.focus(); });
  document.getElementById('agent-bridge-close').addEventListener('click', () => dialog.close());
  document.getElementById('agent-bridge-revoke').addEventListener('click', pause);
  retry.addEventListener('click', () => { void confirmClose(); });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (form.hidden || submit.disabled || !ready() || !available) { showStatus('本机配对不可用。'); return; }
    const generation = lifetime;
    const sameProject = () => ready() && generation === lifetime;
    const code = approval.value.replaceAll(' ', '');
    const secondaryAllowed = includeSecondary.checked;
    const permissions = [...form.querySelectorAll('.agent-bridge-permissions input:checked')].map(input => /** @type {HTMLInputElement} */ (input).value);
    const selectedScope = scope.value;
    const refs = MaweState.selection.getSelectedCueRefs().map(ref => ({ ...ref }));
    if (selectedScope === 'selection' && !refs.length) { showStatus('请先选择字幕，或主动将范围改为全部字幕。'); return; }
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(code)) { approval.value = ''; showStatus('请填写有效的本机批准码。'); return; }
    let pinnedRefs;
    try { pinnedRefs = selectedScope === 'selection' ? pinAgentSelection(refs) : undefined; }
    catch { showStatus('选中的字幕已失效，请重新选择。'); return; }
    if (selectedScope === 'selection' && !pinnedRefs) { showStatus('选中的字幕已失效，请重新选择。'); return; }
    approval.value = '';
    submit.disabled = true;
    let target = null;
    try {
      if (!await retire() || !sameProject()) return;
      showStatus('正在配对。');
      const registerStarted = Date.now();
      const registered = await post('register', { approval: code });
      if (registered.status === 503) {
        if (sameProject()) showStatus('已达配对窗口上限，请关闭或撤销其他配对后重试。');
        return;
      }
      if (registered.status === 403) {
        if (sameProject()) showStatus('配对被拒绝，请检查本机批准码。');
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
        notify: text => showNotice(text, true), changed: event => { if (target !== connection) return; if (event === 'authorization_invalid') { markInvalid(target); return; } if (event === 'no_changes') { previousTaskStatus = null; showNotice(bilingual('任务完成，无需修改。', 'Task complete; no changes needed.')); } renderTask(); } });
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
      showStatus(permissions.length ? '已授权此窗口。' : secondaryAllowed ? '已授权只读访问；每次指定的双语轨也可读取。' : '已授权只读访问。');
      renderTask();
      if (dialog.open) { mcpCode.focus({ preventScroll: true }); dialog.scrollTop = 0; }
      expiryTimer = window.setTimeout(() => { showStatus('连接已过期或失去租约。'); void retire(true); renderTask(); }, Math.max(0, target.deadline - Date.now()));
      void poll(target);
    } catch {
      if (target && target === connection) {
        if (await retire() && sameProject()) showStatus('配对未完成；服务端已确认撤销。你可以重新配对。');
      } else if (!target && sameProject()) {
        showStatus('连接丢失，未建立可用配对。请重试。');
      }
    } finally {
      submit.disabled = false;
    }
  });

  MaweCommandPalette?.register({
    id: 'agent.read-only', title: '外部 Agent 连接与配对', category: '工程', keywords: ['Orca', 'pair', 'bridge', 'MCP'],
    run: openManager,
  });
  MaweCommandPalette?.register({
    id: 'agent.send-task', title: '交给外部 AI…', category: '工程', keywords: ['Orca', 'agent', 'task'],
    run: () => openTask(),
  });
  window.setInterval(() => { if (connection) { if (Date.now() >= connection.deadline || Date.now() >= connection.leaseDeadline) { showStatus('连接已过期或失去租约。'); void retire(true); } if (dialog.open) countdown(); renderTask(); } }, 1000);
}
