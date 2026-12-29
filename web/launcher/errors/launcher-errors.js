// 消息与错误报告：日志追加、错误面板渲染、复制与反馈链接。

function appendMessageText(container, text) {
  String(text).split("\n").forEach((part, index) => {
    if (index > 0) container.append(document.createElement("br"));
    if (part) container.append(document.createTextNode(part));
  });
}
function renderMessage(container, message) {
  container.replaceChildren();
  const value = String(message || "");
  const urlPattern = /https?:\/\/[^\s<>"'|)\]}，。；：！？）】》」』]+/gi;
  let cursor = 0;
  for (const match of value.matchAll(urlPattern)) {
    const index = match.index ?? cursor;
    const rawUrl = match[0];
    const url = rawUrl.replace(/[),.;:!?，。；：！？）】》]+$/u, "");
    const trailing = rawUrl.slice(url.length);
    if (index > cursor) appendMessageText(container, value.slice(cursor, index));
    if (!url) {
      appendMessageText(container, rawUrl);
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.textContent = url;
      link.className = "status-link";
      link.addEventListener("click", (event) => { event.preventDefault(); bridge("open_url", { url }); });
      container.append(link);
      if (trailing) appendMessageText(container, trailing);
    }
    cursor = index + rawUrl.length;
  }
  if (cursor < value.length) appendMessageText(container, value.slice(cursor));
}
const setStatus = (message) => { if (state.detectedServerUrl) setServerStatus(state.detectedServerUrl, true, message); else renderMessage($("status"), message); };
// 错误面板内容同时镜像到 DevTools 控制台（带前缀、错误码与诊断），
// 用户截图/反馈后维护者仍可回查；输出前先脱敏，与页内日志口径一致。
const mawConsoleMirror = createConsoleMirror({ prefix: "[MAW Launcher]" });
function syncFixedFooterClearance() {
  const footer = document.querySelector(".actions");
  if (!footer) return;
  const footerTop = footer.getBoundingClientRect().top;
  const clearance = Math.max(116, Math.ceil(window.innerHeight - footerTop + 24));
  document.documentElement.style.setProperty("--launcher-footer-clearance", `${clearance}px`);
  const shellScroll = document.querySelector(".shell-scroll");
  const notice = $("errorNotice");
  const status = $("status");
  if (shellScroll?.contains(notice) && !notice.classList.contains("hidden")) {
    const noticeBottom = notice.getBoundingClientRect().bottom;
    const statusBottom = status?.getBoundingClientRect().bottom || noticeBottom;
    if (noticeBottom > footerTop || statusBottom > footerTop) shellScroll.scrollTop = shellScroll.scrollHeight;
  }
}
const launcherFeedbackMessages = new WeakMap();
function revealLauncherFeedback(element, message) {
  if (!element) return;
  const value = String(message || "").trim();
  if (!value) {
    launcherFeedbackMessages.delete(element);
    return;
  }
  if (launcherFeedbackMessages.get(element) === value) return;
  launcherFeedbackMessages.set(element, value);
  window.requestAnimationFrame(() => {
    if (!element.isConnected) return;
    const rect = element.getBoundingClientRect();
    let visibleTop = Math.max(0, rect.top);
    let visibleBottom = Math.min(window.innerHeight, rect.bottom);
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const style = window.getComputedStyle(parent);
      if (!/(auto|scroll|hidden|clip)/.test(style.overflowY)) continue;
      const clip = parent.getBoundingClientRect();
      visibleTop = Math.max(visibleTop, clip.top);
      visibleBottom = Math.min(visibleBottom, clip.bottom);
    }
    if (visibleTop <= rect.top + 1 && visibleBottom >= rect.bottom - 1) return;
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "center", inline: "nearest" });
  });
}
function revealErrorNotice(notice) {
  if (notice.parentElement === $("webviewEditorFeedback")) return;
  if (notice.closest("#pageProjects")) {
    // The port field may also request scrolling. Leave this report in view.
    window.requestAnimationFrame(() => {
      if (notice.getClientRects().length) notice.scrollIntoView({ behavior: "instant", block: "center" });
    });
    return;
  }
  syncFixedFooterClearance();
  const shellScroll = document.querySelector(".shell-scroll");
  if (shellScroll) {
    shellScroll.scrollTop = shellScroll.scrollHeight;
    return;
  }
  revealLauncherFeedback(notice, notice.textContent);
  window.requestAnimationFrame(() => {
    const footer = document.querySelector(".actions");
    if (!footer) return;
    const overlap = notice.getBoundingClientRect().bottom - footer.getBoundingClientRect().top + 1;
    if (overlap > 0) window.scrollBy({ top: overlap, behavior: "smooth" });
  });
}
function placeWebviewErrorNotice(notice) {
  if (activePage === "toolbox" || activePage === "settings") $("webviewEditorFeedback").append(notice);
}
function redactSensitive(value) {
  // Cover common key/value forms and HTTP Authorization: Bearer <token>
  // output before an error report is copied out of the local Launcher.
  return String(value || "")
    .replace(/\bsk-[A-Za-z0-9_-]{4,}\b/gu, "[REDACTED_API_KEY]")
    .replace(/(["']?\b[\w.-]*(?:api[-_ ]?key|(?:access[-_ ]?)?token|secret(?:[-_ ]?(?:key|id))?|password)\b["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/giu, "$1[REDACTED]")
    .replace(/(["']?\bauthorization\b["']?\s*[:=]\s*bearer\s+|\bbearer\s*(?::|=|\s)\s*)("[^"]*"|'[^']*'|[^\s,;]+)/giu, "$1[REDACTED]");
}
function renderErrorContext() {
  const report = state.errorReport;
  const zh = state.lang === "zh";
  const sep = state.lang === "en" ? ": " : "：";
  $("errorNoticeContext").textContent = report ? displayCopy("label_version", zh ? "版本" : "Version") + sep + report.version
    + "\n" + displayCopy("label_time", zh ? "发生时间" : "Occurred at") + sep + report.occurredAt.replace("T", " ") : "";
}
function clearErrorReport() {
  state.errorReport = null;
  renderErrorContext();
  if (state.errorCopyTimer) { clearTimeout(state.errorCopyTimer); state.errorCopyTimer = 0; }
  const button = $("errorNoticeCopy");
  if (button) { button.disabled = false; button.textContent = t("error_copy_report"); }
  const diagnostics = $("errorNoticeDiagnostics");
  if (diagnostics) { diagnostics.replaceChildren(); diagnostics.classList.add("hidden"); }
}
function placeErrorNoticeInSettings(notice) {
  const settings = $("pageSettings");
  if (settings.classList.contains("hidden")) return null;
  const scroll = settings.querySelector(".settings-scroll");
  if (!scroll.contains(notice)) {
    scroll.prepend(notice);
    $("errorNoticeDetails").tabIndex = 0;
  }
  return scroll;
}
function restoreMainErrorNotice(notice) {
  if (!$("pageSettings").contains(notice)) return false;
  $("errorNoticeDetails").removeAttribute("tabindex");
  // The redesigned workflow moves status into the footer; the notice stays with the log.
  $("logCard").after(notice);
  return true;
}
function hideErrorNotice() {
  const notice = $("errorNotice");
  const hadFocus = notice.contains(document.activeElement);
  notice.classList.add("hidden");
  if (restoreMainErrorNotice(notice) && hadFocus) $("settingsButton").focus({ preventScroll: true });
  notice.dataset.action = "";
  revealLauncherFeedback(notice, "");
  clearErrorReport();
}
function showErrorNotice(message, code = "", detail = "", diagnostics = "", context = null, { localRuntimeInstall = false, recoveryProject = "", failedStep = "", completedSteps = [], downloadKind = null, downloadTarget = undefined } = {}) {
  const notice = $("errorNotice");
  const action = $("errorNoticeAction");
  const issue = $("errorNoticeIssue");
  if (code === "webview_editor_exited") placeWebviewErrorNotice(notice);
  else if (notice.parentElement === $("webviewEditorFeedback")) $("logCard").after(notice);
  if (localRuntimeInstall || downloadKind) notice.classList.add("hidden");
  const settingsScroll = localRuntimeInstall || downloadKind ? placeErrorNoticeInSettings(notice) : null;
  if (!settingsScroll) {
    const hadFocus = notice.contains(document.activeElement);
    if (restoreMainErrorNotice(notice) && hadFocus) $("settingsButton").focus({ preventScroll: true });
  }
  revealLauncherFeedback(notice, "");
  clearErrorReport();
  const diagnostic = diagnosticText(diagnostics);
  mawConsoleMirror.mirrorFeedback(redactSensitive(message), "warning", {
    detail: { code: code || "backend_error", detail: redactSensitive(detail), diagnostics: redactSensitive(diagnostic) },
  });
  const version = context?.version || state.config?.appVersion || $("appVersion")?.textContent?.trim().replace(/^v/, "") || "unknown";
  const occurredAt = context?.occurredAt || new Date().toISOString();
  state.errorReport = { code: code || "backend_error", message: String(message || ""), detail: String(detail || ""), diagnostics: diagnostic, version, occurredAt, localRuntimeInstall, recoveryProject, downloadKind, downloadTarget };
  renderErrorContext();
  const title = $("errorNoticeTitle");
  title.dataset.i18n = recoveryProject ? "recovery_title" : "error_notice_title";
  title.textContent = t(title.dataset.i18n);
  if (recoveryProject) {
    const summary = [];
    if (completedSteps.length) summary.push(t("recovery_completed").replace("{steps}", completedSteps.join(" → ")));
    if (failedStep) summary.push(t("recovery_failed").replace("{step}", failedStep));
    if (summary.length) message = summary.join(" · ") + "\n" + message;
  }
  renderMessage($("errorNoticeMessage"), message);
  const diagnosticNode = $("errorNoticeDiagnostics");
  if (diagnosticNode) {
    renderMessage(diagnosticNode, diagnostic);
    diagnosticNode.classList.toggle("hidden", !diagnostic);
  }
  if (recoveryProject) {
    notice.dataset.action = "recover-project";
    action.textContent = t("recovery_open_project");
    action.classList.remove("hidden");
  } else if (downloadKind && downloadTarget !== undefined) {
    notice.dataset.action = "download-retry";
    action.textContent = t("download_retry");
    action.classList.remove("hidden");
  } else if (code === "ffmpeg_missing") {
    notice.dataset.action = "ffmpeg-settings";
    action.textContent = t("error_open_ffmpeg_settings");
    action.classList.remove("hidden");
  } else if (["api_key_missing", "api_key_invalid_format", "asr_auth_failed"].includes(code)) {
    notice.dataset.action = "api-key";
    action.textContent = t("error_check_api_key");
    action.classList.remove("hidden");
  } else if (["asr_empty_result_multitrack", "audio_tracks_missing", "audio_track_invalid", "audio_extraction_failed"].includes(code)) {
    notice.dataset.action = "audio-track";
    action.textContent = t("error_check_audio_track");
    action.classList.remove("hidden");
  } else if (code === "webview_editor_exited") {
    notice.dataset.action = "log-folder";
    action.textContent = t("open_log_folder");
    action.classList.remove("hidden");
  } else {
    notice.dataset.action = "";
    action.classList.add("hidden");
  }
  // The worker uses transcription_failed as its catch-all for unclassified
  // runtime exceptions, so it must retain the Issue route despite having a
  // friendly localized message.
  const knownCode = Boolean(code && code !== "transcription_failed" && Object.prototype.hasOwnProperty.call(ERROR_TEXT.zh, code));
  issue.classList.toggle("hidden", knownCode);
  notice.classList.remove("hidden");
  if (settingsScroll) settingsScroll.scrollTop = 0;
  else revealErrorNotice(notice);
}
function errorReportText() {
  const report = state.errorReport;
  if (!report) return "";
  const version = report.version;
  const log = redactSensitive($("log")?.textContent || "");
  const labels = state.lang === "zh"
    ? { title: "MAW Launcher 错误报告", version: "版本", code: "错误码", message: "提示", detail: "详细信息", diagnostics: "诊断信息", log: "日志" }
    : { title: "MAW Launcher error report", version: "Version", code: "Error code", message: "Message", detail: "Detail", diagnostics: "Diagnostics", log: "Log" };
  for (const key of Object.keys(labels)) labels[key] = displayCopy("label_" + (key === "title" ? "report" : key), labels[key]);
  const message = compactDetail(report.message);
  const detail = compactDetail(report.detail);
  const diagnostics = compactDetail(report.diagnostics);
  return [
    labels.title,
    ...(diagnostics ? [labels.diagnostics + ": " + redactSensitive(report.diagnostics)] : []),
    `${labels.version}: ${redactSensitive(version)}`,
    `${displayCopy("label_time", state.lang === "zh" ? "发生时间" : "Occurred at")}: ${report.occurredAt}`,
    `${labels.code}: ${redactSensitive(report.code)}`,
    `${labels.message}: ${redactSensitive(report.message)}`,
    ...(detail && detail !== message ? [`${labels.detail}: ${redactSensitive(report.detail)}`] : []),
    `${labels.log}:`,
    log,
  ].join("\n");
}
function fallbackCopy(text) {
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.append(area);
  area.select();
  let copied = false;
  try { copied = document.execCommand("copy"); } finally { area.remove(); }
  return copied;
}
function setCopyReportButton(key) {
  const button = $("errorNoticeCopy");
  if (!button) return;
  button.disabled = key !== "error_copy_report";
  button.textContent = t(key);
  if (state.errorCopyTimer) clearTimeout(state.errorCopyTimer);
  if (key !== "error_copy_report") {
    state.errorCopyTimer = setTimeout(() => { state.errorCopyTimer = 0; if (state.errorReport) setCopyReportButton("error_copy_report"); }, 2200);
  }
}
async function copyErrorReport() {
  const text = errorReportText();
  if (!text) return;
  try {
    if (navigator.clipboard?.writeText) {
      try { await navigator.clipboard.writeText(text); }
      catch (_error) { if (!fallbackCopy(text)) throw new Error("clipboard fallback failed"); }
    } else if (!fallbackCopy(text)) {
      throw new Error("clipboard fallback failed");
    }
    setCopyReportButton("error_copy_report_success");
  } catch (_error) {
    setCopyReportButton("error_copy_report_failed");
  }
}
async function openErrorFaq() {
  try {
    const result = await launcherRuntime.callBackend("open_faq");
    if (result?.ok) return;
    const detail = result?.detail || result?.error || t("error_open_faq_failed");
    setStatus(detail);
    appendLog(`[error] open_faq: ${detail}`);
  } catch (error) {
    const detail = error?.message || String(error || t("error_open_faq_failed"));
    setStatus(detail);
    appendLog(`[error] open_faq: ${detail}`);
  }
}
async function openErrorIssue() {
  try {
    const result = await launcherRuntime.callBackend("open_url", { url: "https://github.com/Moyf/moys-asr-workflow" });
    if (result?.ok) return;
    const detail = result?.detail || result?.error || t("error_open_issue_failed");
    setStatus(detail);
    appendLog(`[error] open_issue: ${detail}`);
  } catch (error) {
    const detail = error?.message || String(error || t("error_open_issue_failed"));
    setStatus(detail);
    appendLog(`[error] open_issue: ${detail}`);
  }
}
