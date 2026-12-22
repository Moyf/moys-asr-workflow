import { MaweBoot } from '../boot/editor-boot.js';
import { MaweHost } from '../boot/editor-host.js';
import { MaweCommands } from '../state/editor-commands.js';
import { MaweState } from '../state/editor-state.js';
import { MaweCommandPalette } from '../ui/editor-command-palette.js';
import { MAWE_I18N } from '../../shared/editor-i18n.js';

const ROOT = '/api/agent-bridge/editor/';
const MAX_REPLY_BYTES = 4 * 1024 * 1024;
const TITLE = '外部 Agent 只读配对';

export function initEditorAgentBridge() {
  const config = MaweBoot.SERVER_CONFIG;
  if (!config?.agentBridge || config.startupStatus !== 'ready'
      || window.location.protocol !== 'http:' || window.location.hostname !== '127.0.0.1') return;

  const dialog = /** @type {HTMLDialogElement} */ (document.getElementById('agent-bridge-dialog'));
  const form = /** @type {HTMLFormElement} */ (document.getElementById('agent-bridge-form'));
  const approval = /** @type {HTMLInputElement} */ (document.getElementById('agent-bridge-approval'));
  const includeSecondary = /** @type {HTMLInputElement} */ (document.getElementById('agent-bridge-secondary'));
  const pairing = /** @type {HTMLTextAreaElement} */ (document.getElementById('agent-bridge-pairing'));
  const grant = document.getElementById('agent-bridge-grant');
  const status = document.getElementById('agent-bridge-status');
  const retry = /** @type {HTMLButtonElement} */ (document.getElementById('agent-bridge-retry'));
  const submit = /** @type {HTMLButtonElement} */ (form.querySelector('button[type="submit"]'));
  let active = true;
  let lifetime = 0;
  let connection = null;
  let retiring = null;
  let expiryTimer = 0;
  let statusText = '';

  function showStatus(text = statusText) {
    statusText = text;
    status.textContent = MAWE_I18N.translateText(text);
  }

  function clearGrant() {
    window.clearTimeout(expiryTimer);
    pairing.value = '';
    grant.hidden = true;
  }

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
        showStatus('服务端已确认撤销。');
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

  function retire() {
    if (connection) {
      const { keys, controller } = connection;
      connection = null;
      controller.abort();
      retiring = { keys, promise: null };
      clearGrant();
    }
    return confirmClose();
  }

  function ready() {
    return active && !MaweState.projectLoadPending;
  }

  async function poll(target) {
    const current = () => target === connection && ready();
    if (!current()) return;
    const options = { signal: target.controller.signal };
    try {
      const response = await post('poll', target.keys, options);
      if (!current()) return;
      if (!response.ok) throw new Error();
      const { delivery } = await response.json();
      if (!delivery || !current()) return;
      const envelope = { ...target.keys, deliveryId: delivery.id };
      let result;
      try {
        result = MaweCommands.inspectExternal(delivery.command, delivery.secondaryTrackId);
        const reply = JSON.stringify({ ...envelope, result });
        if (new TextEncoder().encode(reply).length > MAX_REPLY_BYTES) result = { ok: false };
      } catch {
        result = { ok: false };
      }
      // The relay stages the data but cannot hand it off until this page
      // observes the stage acknowledgement while still paired.
      const staged = await post('reply', { ...envelope, result }, options);
      if (staged.ok && current()) await post('commit', envelope, options);
    } catch {
      if (current()) void retire();
    } finally {
      if (current()) window.setTimeout(() => { void poll(target); }, 350);
    }
  }

  function pause() {
    lifetime += 1;
    approval.value = '';
    includeSecondary.checked = false;
    void retire();
  }
  MaweState.observeProjectLoad(pause);
  window.addEventListener('pagehide', () => { active = false; pause(); });
  window.addEventListener('pageshow', () => { active = true; });
  document.addEventListener('mawe:languagechange', () => showStatus());
  dialog.addEventListener('close', () => { approval.value = ''; includeSecondary.checked = false; });
  document.getElementById('agent-bridge-close').addEventListener('click', () => dialog.close());
  document.getElementById('agent-bridge-revoke').addEventListener('click', pause);
  retry.addEventListener('click', () => { void confirmClose(); });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || !ready()) return;
    const generation = lifetime;
    const sameProject = () => ready() && generation === lifetime;
    const code = approval.value.trim();
    const secondaryAllowed = includeSecondary.checked;
    approval.value = '';
    includeSecondary.checked = false;
    submit.disabled = true;
    let target = null;
    try {
      if (!await retire() || !sameProject()) return;
      showStatus('正在配对。');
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
      target = { keys, controller: new AbortController() };
      connection = target;
      const response = await post('pair', { ...keys, includeSecondary: secondaryAllowed },
        { signal: target.controller.signal });
      if (!response.ok) throw new Error();
      const { credential, expiresIn } = await response.json();
      if (target !== connection || !sameProject()) return;
      pairing.value = JSON.stringify({ server: window.location.origin, windowId: keys.windowId, credential });
      grant.hidden = false;
      showStatus(secondaryAllowed ? '已授权只读访问；每次指定的双语轨也可读取。' : '已授权只读访问。');
      expiryTimer = window.setTimeout(() => { void retire(); }, expiresIn * 1000);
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
    id: 'agent.read-only', title: TITLE, category: '工程', keywords: ['Orca', 'pair', 'bridge'],
    run: () => dialog.showModal(),
  });
}
