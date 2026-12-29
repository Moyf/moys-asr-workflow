// 编辑器服务器状态监控与轮询，含 appendLog/confirm 桥。
let recentProjectsReadyServer = "";

function setServerStatus(url, alreadyRunning = false, prefix = "") {
  const status = $("status");
  status.replaceChildren();
  if (prefix) { renderMessage(status, prefix); status.append(document.createTextNode(" ")); }
  status.append(document.createTextNode(alreadyRunning ? `${t("server_already_running")} ` : `${t("server_address")} `));
  const link = document.createElement("a");
  link.href = url;
  link.textContent = url;
  link.className = "status-link";
  link.addEventListener("click", (event) => { event.preventDefault(); void openEditorInBrowser(url); });
  status.append(link);
}
function currentServerPort() { return $("port").value || "8350"; }
function stopServerStatusMonitor() {
  serverStatusMonitorEnabled = false;
  serverStatusMonitorState = "idle";
  serverStatusMonitorFailureCount = 0;
  if (serverStatusMonitorTimer) {
    window.clearTimeout(serverStatusMonitorTimer);
    serverStatusMonitorTimer = 0;
  }
}
function scheduleServerStatusMonitor(delayMs = SERVER_STATUS_MONITOR_INTERVAL_MS) {
  if (!serverStatusMonitorEnabled || serverStatusMonitorTimer) return;
  serverStatusMonitorTimer = window.setTimeout(() => {
    serverStatusMonitorTimer = 0;
    void monitorServerStatus();
  }, Math.max(0, delayMs));
}
function startServerStatusMonitor() {
  recentProjectsReadyServer = "";
  serverStatusMonitorEnabled = true;
  serverStatusMonitorState = "connected";
  serverStatusMonitorFailureCount = 0;
  scheduleServerStatusMonitor();
}
function handleServerStatusMonitorHealthy(result) {
  const serverKey = `${result.url}|${result.pid || ""}`;
  if (result.startupStatus !== "ready") recentProjectsReadyServer = "";
  else if (recentProjectsReadyServer !== serverKey) {
    recentProjectsReadyServer = serverKey;
    void loadRecentProjects().then((refresh) => {
      if (!refresh?.ok && recentProjectsReadyServer === serverKey) recentProjectsReadyServer = "";
    });
  }
  const wasDisconnected = serverStatusMonitorState === "disconnected";
  serverStatusMonitorFailureCount = 0;
  serverStatusMonitorState = "connected";
  if (!wasDisconnected) return;
  serverRestartProjectPath = null;
  state.serverRunning = false;
  state.serverProjectPath = "";
  state.detectedServerUrl = result.url;
  setServerStatus(result.url, true, t("server_reconnected"));
  renderServerButton();
}
function handleServerStatusMonitorFailure() {
  recentProjectsReadyServer = "";
  serverStatusMonitorFailureCount += 1;
  if (serverStatusMonitorFailureCount < SERVER_STATUS_MONITOR_FAILURE_THRESHOLD || serverStatusMonitorState === "disconnected") return;
  serverStatusMonitorState = "disconnected";
  const wasActive = Boolean(state.serverRunning || state.detectedServerUrl);
  state.serverRunning = false;
  state.serverProjectPath = "";
  state.detectedServerUrl = "";
  if (wasActive) {
    serverRestartProjectPath = $("jsonPath").value.trim();
    setStatus(t("server_disconnected"));
  }
  renderServerButton();
}
async function monitorServerStatus() {
  if (!serverStatusMonitorEnabled) return;
  if (serverStatusMonitorInFlight) {
    scheduleServerStatusMonitor();
    return;
  }
  const requestId = ++serverStatusRequest;
  const port = currentServerPort();
  serverStatusMonitorInFlight = true;
  let result;
  try {
    const callBackend = launcherRuntime?.callBackend || bridge;
    result = await callBackend("get_server_status", serverPayload());
  } catch (_error) {
    result = { ok: false };
  } finally {
    serverStatusMonitorInFlight = false;
  }
  if (!serverStatusMonitorEnabled || requestId !== serverStatusRequest || port !== currentServerPort()) {
    scheduleServerStatusMonitor();
    return;
  }
  if (result?.ok && result.running && result.url) handleServerStatusMonitorHealthy(result);
  else handleServerStatusMonitorFailure();
  scheduleServerStatusMonitor();
}
// 用户向上翻阅时保留阅读位置，回到底部后继续跟随新消息。
function appendLogText(text) {
  const log = $("log");
  const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 2;
  log.append(text);
  if (follow) log.scrollTop = log.scrollHeight;
}
function appendLog(text, { inline = false } = {}) {
  const last = $("log").lastChild?.textContent;
  const space = inline && last && !last.endsWith("\n") ? " " : "";
  appendLogText(space + redactSensitive(text) + (inline ? "" : "\n"));
}
function appendRuntimeLogLines(messages) {
  appendLogText(messages.map(redactSensitive).join("\n") + "\n");
}
function confirmAction(message, { cancelFirst = false } = {}) {
  const modal = $("batchConfirmModal");
  launcherRuntime.confirmOpener = document.activeElement;
  $("batchConfirmMessage").textContent = String(message || "");
  // A native model sheet makes the rest of the document inert. Keep the
  // existing confirmation controls reachable for a billable sample request.
  const sheet = document.querySelector("#asrModelSheet[open], #asrApiSheet[open]");
  if (sheet) {
    const home = document.createComment("confirmation");
    modal.before(home);
    const layer = document.createElement("dialog");
    layer.className = "asr-confirmation";
    layer.setAttribute("aria-labelledby", "batchConfirmTitle");
    layer.append(modal);
    document.body.append(layer);
    layer.addEventListener("cancel", event => { event.preventDefault(); finishConfirm(false); });
    layer.showModal();
    launcherRuntime.closeConfirmation = () => {
      layer.close();
      home.replaceWith(modal);
      layer.remove();
    };
  }
  modal.classList.remove("hidden");
  // The second click on Restore must not land on Delete in the next prompt.
  const first = $(cancelFirst ? "batchConfirmNo" : "batchConfirmYes");
  if (first.previousElementSibling) first.parentElement.prepend(first);
  first.focus();
  return new Promise(resolve => { launcherRuntime.confirmResolve = resolve; });
}
function finishConfirm(value) {
  const resolve = launcherRuntime.confirmResolve;
  launcherRuntime.confirmResolve = null;
  $("batchConfirmModal").classList.add("hidden");
  launcherRuntime.closeConfirmation?.();
  launcherRuntime.closeConfirmation = null;
  const opener = launcherRuntime.confirmOpener;
  launcherRuntime.confirmOpener = null;
  if (opener?.isConnected) opener.focus({ preventScroll: true });
  resolve?.(value);
}
