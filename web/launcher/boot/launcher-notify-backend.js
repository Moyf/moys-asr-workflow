// 完成通知与后端事件分发（handleBackendEvent）。

function completionNotificationsEnabled() { return state.config?.notifyOnComplete === true; }
function baseName(path) { const value = String(path || ""); return value.split(/[\\/]/u).pop() || value; }
function resetBatchNotification(total = 0) {
  state.batchNotification = { total: Number(total) || 0, done: 0, partial: 0, failed: 0, statuses: new Map() };
}
function sendSystemNotification(title, message) {
  if (!completionNotificationsEnabled()) return;
  void bridge("send_notification", { title, message });
}
function notifySingleComplete(result, taskState) {
  if (!state.running) return;
  const name = baseName(result?.srtPath || result?.jsonPath || result?.txtPath || result?.videoPath || "");
  if (taskState === "partial") sendSystemNotification(t("background_status_partial"), name || "-");
  else sendSystemNotification(t("notify_single_title"), t("notify_single_body").replace("{name}", name || "-"));
}
function rememberBatchNotificationEvent(event) {
  const notification = state.batchNotification;
  if (!notification) return;
  const nested = event.item && typeof event.item === "object" ? event.item : {};
  const fileStatus = event.status || nested.status || "";
  if (!["done", "partial", "failed", "cancelled", "skipped"].includes(fileStatus)) return;
  const status = fileStatus === "done" && (event.postprocessStatus || nested.postprocessStatus) === "partial" ? "partial" : fileStatus;
  const key = String(event.itemId ?? event.id ?? nested.itemId ?? nested.id ?? (event.index ?? nested.index ?? ""));
  if (!key) return;
  const previous = notification.statuses.get(key);
  if (previous === status) return;
  if (previous === "done") notification.done -= 1;
  if (previous === "failed") notification.failed -= 1;
  if (previous === "partial") notification.partial -= 1;
  notification.statuses.set(key, status);
  if (status === "done") notification.done += 1;
  if (status === "failed") notification.failed += 1;
  if (status === "partial") notification.partial += 1;
}
function notifyBatchComplete(event) {
  if (!state.batchNotification) return;
  // 用户主动停止不算「完成」，不打扰。
  if (event.status === "cancelled" || event.cancelled) {
    state.batchNotification = null;
    return;
  }
  const { total: expected, ...counts } = state.batchNotification;
  const total = Number(event.total) || expected;
  const outcomes = Array.isArray(event.outcomes) ? event.outcomes : [];
  let { done, partial, failed } = counts;
  if (outcomes.length) {
    const completed = outcomes.filter(item => item?.status === "done");
    const postprocessPartial = completed.filter(item => (item.postprocessStatus || item.postprocess_status) === "partial").length;
    done = completed.length - postprocessPartial;
    partial = outcomes.filter(item => item?.status === "partial").length + postprocessPartial;
    failed = outcomes.filter(item => item?.status === "failed").length;
  }
  if (event.status === "failed" || event.status === "partial") {
    failed += Math.max(0, total - done - partial - failed);
    if (!done && !failed && !partial) failed = 1;
  } else if (!outcomes.length && !done && !partial && !failed) {
    // Static demo mode has no per-item results.
    done = total;
  }
  const reportFailed = event.code === "background_batch_manifest_failed";
  const incomplete = partial > 0 || event.status === "partial";
  const title = failed > 0 || event.status === "failed" ? "notify_batch_failed_title"
    : incomplete || reportFailed ? "background_status_partial" : "notify_batch_title";
  const summary = t(incomplete ? "batch_progress_partial" : failed ? "notify_batch_body" : "notify_batch_body_all")
    .replace("{done}", String(done)).replace("{partial}", String(partial)).replace("{failed}", String(failed));
  sendSystemNotification(t(title), reportFailed ? errText(event.code) : summary);
  state.batchNotification = null;
}

function notifySingleFailure(event) {
  if (!state.running || ["transcription_cancelled", "postprocess_cancelled"].includes(event.code)) return;
  const name = baseName($("mediaPath")?.value || event.originalSrtPath || event.originalProjectPath || "");
  const rawDetail = redactSensitive(compactDetail(event.detail || event.message || ""));
  const friendly = event.code ? errText(event.code, rawDetail, event) : rawDetail || t("failed");
  const error = [friendly, rawDetail && friendly !== rawDetail && !friendly.includes(rawDetail) ? rawDetail : ""]
    .filter(Boolean)
    .join(" ") || t("failed");
  const body = t("notify_single_failed_body")
    .replace("{name}", name || "-")
    .replace("{error}", error);
  sendSystemNotification(t("notify_single_failed_title"), body);
}

function localRuntimeIsInstalling() {
  return state.localRuntimeInstalling || state.config?.localRuntime?.status === "installing";
}

function handleBackendEvents(events) {
  let progress = null;
  const logs = [];
  function flushRuntimeUpdates() {
    if (progress) handleBackendEvent(progress);
    if (logs.length) appendRuntimeLogLines(logs);
    progress = null;
    logs.length = 0;
  }
  for (const event of events) {
    if (localRuntimeIsInstalling()) {
      if (event.type === "localRuntimeProgress") { progress = event; continue; }
      if (event.type === "log" && event.message?.startsWith("[runtime] ")) { logs.push(event.message); continue; }
    }
    flushRuntimeUpdates();
    handleBackendEvent(event);
  }
  flushRuntimeUpdates();
}

function recoveryStepLabel(step) {
  if (step === "alignment") return t("recovery_alignment");
  return ["match", "cleanup", "replace", "proofread", "resegment", "ocr", "translate", "burn"].includes(step)
    ? t("auto_step_" + step) : "";
}
function handleBackendEvent(event) {
  if (["ai_review", "ai_review_ready", "aiReviewReady"].includes(event.type)) {
    void launcherRuntime.reviewWorkbench?.poll();
    return;
  }
  if (deferOrIgnoreTaskTerminal(event)) return;
  if (event.type === "dropMediaBatch") {
    if (!state.dropTarget || state.dropTarget === "media") {
      clearDropState(); launcherRuntime.addBatchPaths?.(event.paths || []);
    } else handleRoutedDrop(event.paths?.[0] || "");
    return;
  }
  if (event.type?.startsWith("batch") && launcherRuntime.acceptBatchEvent?.(event) === false) return;
  onPreparePlanEvent(event);
  if (event.taskId && ["batch_done", "batchDone", "modelPrepared", "localPrepareCancelled", "alignmentModelPrepared",
    "alignmentPrepareCancelled", "localRuntimeReady", "localRuntimeCancelled", "ocrRuntimeReady", "ocrRuntimeCancelled"].includes(event.type)) {
    void refreshLauncherTasks();
  }
  if (event.type === "seriesShutdownPending") {
    setStatus(t("series_close"));
    return;
  }
  if (event.type === "editorShutdownPending") {
    setStatus(errText(event.windowOpen ? "webview_editor_already_open" : "server_stop_pending"));
    return;
  }
  if (event.type === "webviewEditorExited") {
    if (!event.requestId || event.requestId !== state.webviewEditorRequestId) return;
    state.webviewEditorRequestId = "";
    $("projectWebviewStatus").classList.add("hidden");
    renderServerButton();
    if (event.exitCode) applyErrorResult({ code: "webview_editor_exited", detail: String(event.exitCode) });
    return;
  }
  if (event.type === "batch_started" || event.type === "batchStarted") {
    resetBatchNotification(event.total);
  }
  if (event.type === "batch_item" || event.type === "batchItem") rememberBatchNotificationEvent(event);
  if (event.type === "done") notifySingleComplete(event.result, event.taskState);
  if (event.type === "batch_done" || event.type === "batchDone") notifyBatchComplete(event);
  if (["batchStarted", "batchItem", "batchItemLog", "batchItemStage", "batchDone",
    "batch_started", "batch_item", "batch_item_log", "batch_item_stage", "batch_done"].includes(event.type)) {
    launcherRuntime?.onBatchEvent?.(event);
  }
  if (event.type === "log") appendLog(event.message);
  if (event.type === "postprocess_status") launcherRuntime?.onPostprocessStatus?.(event);
  if (event.type === "postprocess_stream") launcherRuntime?.onPostprocessStream?.(event);
  if (event.type === "postprocess_pipeline") {
    launcherRuntime?.onPostprocessPipeline?.(event);
    const step = recoveryStepLabel(event.step);
    if (state.running && event.stage === "step_start" && step) setStatus(t("recovery_running_step").replace("{step}", step));
  }
  if (event.type === "ocr_terms_status") return ocrTerms.progress(event);
  if (event.type === "media_tool_log") launcherRuntime?.onMediaToolLog?.(event);
  if (event.type === "modelProgress") {
    if (!state.localPreparing) return;
    if (downloadTasks.model.cancelling) return;
    observeDownload("model", event);
    if (event.kind === "cache") state.localCacheProgressMessage = formatModelProgress(event);
    else {
      state.localProgressMessage = formatModelProgress(event);
      state.localProgress = event;
    }
    renderLocalModelProgress();
  }
  if (event.type === "modelPrepared") {
    finishDownload("model", true);
    state.localPreparing = false;
    state.localProgressMessage = "";
    state.localProgress = null; state.localCacheProgressMessage = "";
    const model = localModels().find((item) => item.id === event.modelId);
    if (model && event.status) model.localStatus = event.status;
    renderLocalModelStatus();
    setStatus(t("local_prepare_done"));
    appendLog(t("local_prepare_done"));
  }
  if (event.type === "localPrepareCancelled") {
    finishDownload("model", true);
    state.localPreparing = false;
    state.localProgressMessage = "";
    state.localProgress = null; state.localCacheProgressMessage = "";
    void refreshLocalModels();
    renderLocalModelStatus();
    setStatus(t("local_prepare_cancelled"));
    appendLog(t("local_prepare_cancelled"));
  }
  if (event.type === "alignmentModelProgress") {
    if (!state.alignmentPreparing) return;
    if (downloadTasks.alignment.cancelling) return;
    observeDownload("alignment", event);
    state.alignmentProgressMessage = formatModelProgress(event);
    // Do not rebuild selection buttons or steal focus for every progress tick.
    const model = (state.config?.alignmentModels || []).find(item => item.id === state.alignmentPreparing);
    if (model) {
      const status = alignmentModelStatus(model);
      if (state.alignmentModelManagementId === model.id) renderAlignmentModelStatus($("localAlignmentModelStatus"), model, status);
      if (state.alignmentModelSelection === model.id) renderAlignmentModelStatus($("recognitionAlignmentModelStatus"), model, status);
    }
  }
  if (event.type === "alignmentModelPrepared") {
    finishDownload("alignment", true);
    state.alignmentPreparing = "";
    state.alignmentProgressMessage = "";
    const model = (state.config?.alignmentModels || []).find((item) => item.id === event.modelId);
    if (model) {
      model.status = event.status || "installed";
      model.installed = true;
      model.runtimeAvailable = true;
    }
    renderLocalAlignmentModel();
    void refreshAlignmentModels();
    setStatus(t("alignment_model_ready"));
    appendLog(t("alignment_model_ready"));
  }
  if (event.type === "alignmentPrepareCancelled") {
    finishDownload("alignment", true);
    state.alignmentPreparing = "";
    state.alignmentProgressMessage = "";
    renderLocalAlignmentModel();
    void refreshAlignmentModels();
    setStatus(t("alignment_model_cancelled"));
  }
  if (event.type === "localRuntimeProgress") {
    if (localRuntimeIsInstalling()) {
      if (downloadTasks.runtime.cancelling) return;
      observeDownload("runtime", event);
      state.localRuntimeProgress = event.stage === "download" && Number.isFinite(event.percent) ? event.percent : null;
      state.localRuntimeProgressMessage = runtimeInstallMessage(event);
      if ($("localRuntimeProgress").classList.contains("hidden")) renderLocalRuntime();
      else renderLocalRuntimeProgress();
    }
  }
  if (event.type === "localRuntimeReady") {
    finishDownload("runtime", true);
    const runtime = state.config?.localRuntime || {};
    const wasInstalling = state.localRuntimeInstalling || runtime.status === "installing";
    state.localRuntimeInstalling = false;
    state.localRuntimeProgress = 100;
    state.localRuntimeProgressMessage = "";
    renderLocalRuntime();
    if (wasInstalling) {
      if (state.errorReport?.localRuntimeInstall) hideErrorNotice();
      void refreshLocalModels();
      if (alignmentRuntimeTarget || !managedLocalModel()) void refreshLocalRuntime();
      void refreshAlignmentModels();
      void refreshLocalRuntimeInventory();
      setStatus(t("local_runtime_install_done"));
      appendLog(t("local_runtime_install_done"));
    }
  }
  if (event.type === "localRuntimeCancelled") {
    finishDownload("runtime", true);
    const runtime = state.config?.localRuntime || {};
    const wasInstalling = state.localRuntimeInstalling || runtime.status === "installing";
    state.localRuntimeInstalling = false;
    state.localRuntimeProgressMessage = "";
    renderLocalRuntime();
    if (wasInstalling) {
      void refreshLocalModels();
      if (alignmentRuntimeTarget || !managedLocalModel()) void refreshLocalRuntime();
      void refreshAlignmentModels();
      setStatus(t("local_runtime_cancelled"));
      appendLog(t("local_runtime_cancelled"));
    }
  }
  if (event.type === "ocrRuntimeProgress") {
    const runtime = state.config?.ocrRuntime || {};
    if (state.ocrRuntimeInstalling || runtime.status === "installing") {
      if (downloadTasks.ocr.cancelling) return;
      observeDownload("ocr", event);
      state.ocrRuntimeProgress = event.stage === "download" && Number.isFinite(event.percent) ? event.percent : null;
      state.ocrRuntimeProgressMessage = runtimeInstallMessage(event);
      renderOcrRuntime();
    }
  }
  if (event.type === "ocrRuntimeReady") {
    finishDownload("ocr", true);
    const runtime = state.config?.ocrRuntime || {};
    const wasInstalling = state.ocrRuntimeInstalling || runtime.status === "installing";
    state.ocrRuntimeInstalling = false;
    state.ocrRuntimeProgress = 100;
    state.ocrRuntimeProgressMessage = "";
    renderOcrRuntime();
    if (wasInstalling) {
      void refreshOcrRuntime();
      setStatus(t("ocr_runtime_install_done"));
      appendLog(t("ocr_runtime_install_done"));
    }
  }
  if (event.type === "ocrRuntimeCancelled") {
    finishDownload("ocr", true);
    const runtime = state.config?.ocrRuntime || {};
    const wasInstalling = state.ocrRuntimeInstalling || runtime.status === "installing";
    state.ocrRuntimeInstalling = false;
    state.ocrRuntimeProgressMessage = "";
    renderOcrRuntime();
    if (wasInstalling) {
      void refreshOcrRuntime();
      setStatus(t("ocr_runtime_cancelled"));
      appendLog(t("ocr_runtime_cancelled"));
    }
  }
  const downloadKind = event.type === "error" && Object.hasOwn(downloadFailureKinds, event.code) ? downloadFailureKinds[event.code] : null;
  const failedTarget = downloadKind ? downloadTasks[downloadKind].target : undefined;
  if (downloadKind) finishDownload(downloadKind);
  if (event.type === "error" && event.code === "local_prepare_failed") {
    state.localPreparing = false;
    state.localProgressMessage = "";
    state.localProgress = null; state.localCacheProgressMessage = "";
    if (activePage === "transcribe") $("logTitle")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  if (event.type === "error" && event.code === "alignment_prepare_failed") {
    state.alignmentPreparing = "";
    state.alignmentProgressMessage = "";
    renderLocalAlignmentModel();
    void refreshAlignmentModels();
  }
  if (event.type === "error" && ["local_runtime_install_failed", "local_runtime_cancelled"].includes(event.code)) {
    const runtime = state.config?.localRuntime || {};
    if (state.localRuntimeInstalling || runtime.status === "installing") {
      if (event.code === "local_runtime_cancelled") finishDownload("runtime", true);
      state.localRuntimeInstalling = false;
      state.localRuntimeProgressMessage = "";
      void refreshLocalModels();
      if (alignmentRuntimeTarget || !managedLocalModel()) void refreshLocalRuntime();
      renderLocalRuntime();
      if (event.code === "local_runtime_cancelled") {
        setStatus(t("local_runtime_cancelled"));
        appendLog(t("local_runtime_cancelled"));
        if (event.detail) appendLog(`[detail] ${redactSensitive(event.detail)}`);
        return;
      }
      if (activePage === "transcribe") $("logTitle")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      return;
    }
  }
  if (event.type === "error" && ["ocr_runtime_install_failed", "ocr_runtime_cancelled"].includes(event.code)) {
    const runtime = state.config?.ocrRuntime || {};
    if (state.ocrRuntimeInstalling || runtime.status === "installing") {
      state.ocrRuntimeInstalling = false;
      state.ocrRuntimeProgressMessage = "";
      if (event.code === "ocr_runtime_cancelled") {
        finishDownload("ocr", true);
        renderOcrRuntime();
        void refreshOcrRuntime();
        setStatus(t("ocr_runtime_cancelled"));
        return;
      }
      void refreshOcrRuntime();
      renderOcrRuntime();
      if (activePage === "transcribe") $("logTitle")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      return;
    }
  }
  if (event.type === "error") {
    if (event.taskId) void refreshLauncherTasks();
    const step = recoveryStepLabel(event.failedStep);
    // Downloads can fail while a separate transcription still owns the Stop button.
    if (!downloadKind) {
      launcherResumeTask = event.canRetry ? event.taskId || "" : "";
      notifySingleFailure(event);
      setRunning(false);
      const retry = $("retryPostprocess");
      retry.dataset.i18n = event.failedStep === "alignment" ? "retry_alignment" : "retry_postprocess";
      retry.textContent = t(retry.dataset.i18n);
      // Older launchers identify the saved transcription by its original output.
      const legacyRetry = !launcherTaskIds.has("transcription") && (event.originalProjectPath || event.originalSrtPath);
      retry.disabled = !event.canRetry || !(launcherResumeTask || legacyRetry);
      retry.classList.toggle("hidden", retry.disabled);
      if (launcherWorkflow?.taskMatchesSelection() !== false) {
        if (event.originalSrtPath) $("srtPath").value = String(event.originalSrtPath);
        if (event.originalProjectPath) setJsonPath(String(event.originalProjectPath));
        if (event.originalSrtPath || event.originalProjectPath) $("openFolder")?.classList.remove("hidden");
      }
    }
    const detail = redactSensitive(event.detail || event.message || "");
    const diagnostics = diagnosticText(event.diagnostics);
    const baseMessage = event.code ? errText(event.code, detail, event) : detail || t("failed");
    const hint = downloadKind ? event.downloadHint : null;
    const guidance = hint?.reason === "disk" ? t("download_disk_help") + (hint.path ? "\n" + t("download_disk_path") + redactSensitive(hint.path) : "")
      : hint?.reason === "network" ? t("download_network_help") : "";
    const message = [baseMessage, guidance, event.billingUnknown && errText("background_billing_unknown")].filter(Boolean).join("\n");
    // 友好提示归错误卡片与 status；复制报告同时保留 detail 和诊断信息。
    setStatus(message);
    if (detail) appendLog(`[detail] ${detail}`);
    if (diagnostics) appendLog("[diagnostics] " + diagnostics);
    showErrorNotice(message, event.code || "", detail, diagnostics, event.errorContext, {
      localRuntimeInstall: event.code === "local_runtime_install_failed",
      recoveryProject: String(event.originalProjectPath || ""),
      failedStep: step,
      completedSteps: Array.isArray(event.completedSteps) ? event.completedSteps.map(recoveryStepLabel).filter(Boolean) : [],
      downloadKind, downloadTarget: failedTarget,
    });
    renderLocalModelStatus();
  }
  if (event.type === "background_task_finished") {
    setRunning(false);
    setStatus(t("background_status_" + event.taskState));
    void refreshLauncherTasks();
  }
  if (event.type === "done") {
    if (event.taskId) void refreshLauncherTasks();
    launcherProjects?.remember(event.result?.jsonPath);
    setRunning(false);
    hideErrorNotice();
    $("retryPostprocess")?.classList.add("hidden");
    const matches = launcherWorkflow?.taskMatchesSelection() === true;
    if (matches) {
      state.result = event.result;
      if (event.result?.srtPath) $("srtPath").value = event.result.srtPath;
      setJsonPath(event.result?.jsonPath || "");
      $("openMawe").classList.toggle("attention", Boolean(event.result?.jsonPath));
      $("openFolder").classList.add("hidden");
      syncHtmlMenu();
    }
    const completionLabel = event.taskState === "partial" ? "background_status_partial" : "done";
    appendLog(t(completionLabel));
    if (event.result?.videoPath) appendLog(`${t("toolbox_burn_done")}\n${event.result.videoPath}`);
    void checkExistingServer(t(matches ? completionLabel : "ready"));
  }
  if (!downloadKind) launcherWorkflow?.onEvent(event);
  if (event.type === "dropMedia" && !state.dropTarget && launcherRuntime?.onBatchDrop?.(event.path || "")) return;
  if (event.type === "dropReject" && !state.dropTarget && launcherRuntime?.onBatchDropReject?.(event.path || "")) return;
  if (event.type === "dropMedia" || event.type === "dropJson" || event.type === "dropSubtitle" || event.type === "dropHotwordFile" || event.type === "dropFfconcat" || event.type === "dropReject") handleRoutedDrop(event.path || "", event.fileCount, event.targetId);
}
const launcherRuntime = { backend: "pending", config: null, languagePayload, taskPrompt: (key) => STRINGS[state.lang === "en" ? "en" : "zh"][key] || "", callBackend: bridge, startBackgroundTask, translate: t, errorText: errText, revealFeedback: revealLauncherFeedback, viewportPixelsToPage, openSettings, closeSettings, showPage, navigateTo, getActivePage: () => activePage, setJsonPath, openServerEditor, getAudioTrackForMedia, getTranscriptionPayload: formPayload, setInputSourceMode, validateApiKey, appendLog, confirm: confirmAction, confirmResolve: null, onBackendEvent: handleBackendEvent, onBackendEvents: handleBackendEvents, onBatchStart() { hideErrorNotice(); resetBatchNotification(); }, onBatchError: (result) => { state.batchNotification = null; applyErrorResult(result, false); }, onLanguageChanged() {}, onProjectPathChanged() {}, onAlignmentModelsChanged() {}, onMediaPathChanged() {}, onTranscribeModeChanged };
launcherRuntime.createPostprocessUI = createLauncherPostprocessUI;
document.addEventListener("maw:backend-events", event => {
  if (Array.isArray(event.detail)) handleBackendEvents(event.detail);
});

$("interfaceLanguage").addEventListener("change", (event) => setLanguage(event.target.value));
for (let percent = ZOOM_MIN; percent <= ZOOM_MAX; percent += ZOOM_STEP) {
  $("interfaceZoom").add(new Option(String(percent) + "%", String(percent)));
}
$("interfaceZoom").addEventListener("change", (event) => persistZoomPercent(event.target.value));

$("themeLight").addEventListener("click", () => setTheme("light")); $("themeDark").addEventListener("click", () => setTheme("dark")); $("themeSystem").addEventListener("click", () => setTheme("system"));
document.querySelectorAll("[data-settings-tab]").forEach((tab) => {
  tab.addEventListener("click", () => selectSettingsTab(tab.dataset.settingsTab));
  tab.addEventListener("keydown", (event) => {
    if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(event.key)) moveSettingsFocus(event);
  });
});
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (state.theme === "system") applyTheme(); });
$("homeLink").addEventListener("click", () => bridge("open_url", { url: HOME_URL }));
$("tutorialVideoLink").addEventListener("click", () => bridge("open_url", { url: TUTORIAL_VIDEO_URL }));
$("websiteLink").addEventListener("click", () => bridge("open_url", { url: WEBSITE_URL }));
const supportGitHubStar = bindGitHubStar({
  entry: $("supportGitHubActions"), button: $("supportGitHubStar"), thanks: $("supportGitHubThanks"),
  fallbackFocus: $("supportClose"),
  check: () => api?.github_star_status?.({}),
  write: () => api?.github_star?.({}),
});
$("supportLink").addEventListener("click", () => {
  $("supportModal").classList.remove("hidden"); $("supportClose").focus();
  void supportGitHubStar.open();
});
function closeSupportModal() {
  $("supportModal").classList.add("hidden");
  $("supportLink").focus({ preventScroll: true });
}
$("supportClose").addEventListener("click", closeSupportModal);
$("supportBackdrop").addEventListener("click", closeSupportModal);
$("errorNoticeClose").addEventListener("click", hideErrorNotice);
$("errorNoticeCopy").addEventListener("click", () => { void copyErrorReport(); });
$("errorNoticeFaq").addEventListener("click", () => { void openErrorFaq(); });
$("errorNoticeIssue").addEventListener("click", () => { void openErrorIssue(); });
$("errorNoticeAction").addEventListener("click", () => {
  const action = $("errorNotice").dataset.action;
  if (action === "log-folder") void bridge("open_log_folder");
  if (action === "recover-project" && state.errorReport?.recoveryProject) {
    // Even if jsonPath already equals the saved file, a prior manual media
    // override must never become this recovery project's remembered source.
    resetServerMediaSelection();
    setJsonPath(state.errorReport.recoveryProject);
    void openServerEditor();
  }
  if (action === "download-retry") { retryDownload(state.errorReport); return; }
  if (action === "ffmpeg-settings") openSettings("ffmpegSettingsSection", "ffmpegPath");
  if (action === "api-key") {
    closeSettings();
    navigateTo("transcribe");
    launcherWorkflow?.openModel("apiKey");
    $("apiKey").scrollIntoView({ behavior: "smooth", block: "center" });
    $("apiKey").focus({ preventScroll: true });
  }
  if (action === "audio-track") {
    closeSettings();
    navigateTo("transcribe");
    launcherWorkflow?.revealMediaFields();
    const field = $("audioTrackField").classList.contains("hidden") ? $("mediaPath") : $("audioTrack");
    field.scrollIntoView({ behavior: "smooth", block: "center" });
    field.focus({ preventScroll: true });
  }
});
$("provider").addEventListener("change", () => applyProvider(true)); $("model").addEventListener("change", () => { applySelectedModel(true); if (isLocalProvider()) { void refreshLocalRuntime(); void refreshLocalModels(); } }); $("fireRedPunc").addEventListener("change", () => setError("fireRedPunc", "")); $("language").addEventListener("change", () => savePrefsDebounced({ language: languageValue() })); $("audioTrack").addEventListener("change", () => { const value = Number($("audioTrack").value); if (Number.isInteger(value) && value >= 0) state.audioTrack = value; });
// 断句与标点五字段持久化（issue #355）：输入/确认都触发防抖保存并同步 state.config（openSettings 回填以此为源）；非法值仍由任务提交时 validateSegmentation 拦截，这里只存原样字符串。
const segmentationInputs = ["gapSplit", "minLen", "maxLen", "minWords", "maxWords"];
function persistSegmentation() {
  const snapshot = segmentationPrefsPayload();
  savePrefsDebounced(snapshot);
  Object.assign(state.config, snapshot);
}
for (const field of segmentationInputs) {
  const persist = () => { setError(field, ""); persistSegmentation(); };
  $(field).addEventListener("input", persist);
  $(field).addEventListener("change", persist);
}
$("resetSegmentation").addEventListener("click", () => {
  for (const field of segmentationInputs) {
    $(field).value = "";
    setError(field, "");
  }
  persistSegmentation();
  renderCurrentAsrPreset();
});
$("testRun").addEventListener("change", syncTestRun);
$("openaiModel").addEventListener("input", () => { if (isCustomOpenAiModel()) state.config.openaiCustomModel = $("openaiModel").value.trim(); });
$("generateHtml").addEventListener("change", syncHtmlMenu);
$("generateKeyframes").addEventListener("change", syncThumbnailFields);
$("mediaPath").addEventListener("input", () => { setError("mediaPath", ""); setOutputNotice(""); syncFlvHints(); syncDefaultOutput(); syncThumbnailFields(); scheduleAudioTrackProbe($("mediaPath").value); });
$("outputFolder").addEventListener("input", () => {
  state.outputFolderAuto = false;
  state.outputStem = state.outputName.replace(/\.srt$/iu, "");
  setError("srtPath", "");
  setOutputNotice("");
  launcherWorkflow?.refresh();
});
$("pickMedia").addEventListener("click", async () => { const result = await bridge("choose_file", { kind: "media" }); if (!result.ok) return; if (!MEDIA_EXTS.has(ext(result.path))) { setError("mediaPath", mediaDropError()); return; } setMedia(result.path); });
$("qwenAudioHotwordsModeText").addEventListener("click", () => { setHotwordsMode("text"); setError("qwenAudioHotwordsFile", ""); }); $("qwenAudioHotwordsModeFile").addEventListener("click", () => { setHotwordsMode("file"); setError("qwenAudioHotwordsFile", ""); }); $("pickQwenAudioHotwordsFile").addEventListener("click", async () => { const result = await bridge("choose_file", { kind: "hotwords" }); if (result.ok) await loadHotwordFile(result.path || "", false); });
$("pickJson").addEventListener("click", async () => { const result = await bridge("choose_file", { kind: "json" }); if (result.ok) setJsonPath(result.path); });
$("serverMediaPath").addEventListener("input", syncServerMediaChoice);
$("jsonPath").addEventListener("input", () => { setError("jsonPath", ""); resetServerMediaSelection(); }); $("jsonPath").addEventListener("change", refreshServerMedia); $("pickServerMedia").addEventListener("click", async () => { const result = await bridge("choose_file", { kind: "media" }); if (result.ok) setServerMedia(result.path || ""); });
 ["apiKey", "openaiBaseUrl", "openaiModel", "openaiPrompt", "openaiKeywords", "mossKeyterms", "workspaceId", "qwenAudioContext", "qwenAudioHotwords", "qwenAudioHotwordsFile", "qwenAudioHotwordWeight", "sonioxContextGeneral", "sonioxContextText", "sonioxContextTerms", "sonioxContextTranslationTerms", "serverMediaPath", "port", "ffmpegPath", "stickerDir"].forEach((field) => { const el = $(field); el?.addEventListener("input", () => { setError(field, ""); if (field === "openaiBaseUrl") { renderModelNote(); syncOpenAiAdvancedOptions(selectedModel()); } if (field === "qwenAudioContext") renderPromptCharacterCount(); if (field.startsWith("sonioxContext")) renderSonioxContextCharacterCount(); if (field === "qwenAudioHotwords") renderHotwordWarnings(); if (field === "qwenAudioHotwordWeight") renderHotwordWarnings(); if (field === "serverMediaPath") syncFlvHints(); if (field === "port") { stopServerStatusMonitor(); serverRestartProjectPath = null; state.serverRunning = false; state.serverProjectPath = ""; state.detectedServerUrl = ""; renderServerButton(); } }); el?.addEventListener("change", () => { setError(field, ""); if (field === "openaiBaseUrl") { renderModelNote(); syncOpenAiAdvancedOptions(selectedModel()); } if (field.startsWith("sonioxContext")) renderSonioxContextCharacterCount(); if (field === "qwenAudioHotwordWeight") renderHotwordWarnings(); if (field === "serverMediaPath") syncFlvHints(); if (field === "port") void checkExistingServer(); }); });
$("refreshServerStatus").addEventListener("click", async () => { $("refreshServerStatus").disabled = true; try { await checkExistingServer(); } finally { $("refreshServerStatus").disabled = false; } });
$("openKeyUrl").addEventListener("click", () => bridge("open_url", { url: provider().keyUrl }));
$("mossCreditsUrl").addEventListener("click", () => bridge("open_url", { url: provider().secondaryKeyUrl || "https://create.moss.cn/" }));
$("openRouterKeyUrl").addEventListener("click", () => bridge("open_url", { url: provider().secondaryKeyUrl || "https://openrouter.ai/keys" }));
$("pickLocalModelPath").addEventListener("click", async () => { const result = await bridge("choose_folder", { kind: "model" }); if (result.ok) { $("localModelPath").value = result.path; state.localModelPaths[selectedModel().id] = result.path; setError("localModelPath", ""); await savePrefsNow({ localModelPaths: { ...state.localModelPaths } }); await refreshLocalModels(); } });
$("pickLocalModelCachePath").addEventListener("click", async () => { const result = await bridge("choose_folder", { kind: "model-cache" }); if (result.ok) { $("localModelCachePath").value = result.path; await saveLocalModelCache(result.path); } });
$("localModelCachePath").addEventListener("input", () => setError("localModelCachePath", ""));
$("localModelCachePath").addEventListener("change", async () => { await saveLocalModelCache($("localModelCachePath").value); });
$("pickOcrRuntimePath").addEventListener("click", async () => { const result = await bridge("choose_folder", { kind: "ocr-runtime" }); if (result.ok) { $("ocrRuntimePath").value = result.path; await saveOcrRuntimePath(result.path); } });
$("ocrRuntimePath").addEventListener("input", () => setError("ocrRuntimePath", ""));
$("ocrRuntimePath").addEventListener("change", async () => { await saveOcrRuntimePath($("ocrRuntimePath").value); });
$("pickLocalRuntimePath").addEventListener("click", async () => { const result = await bridge("choose_folder", { kind: "runtime" }); if (result.ok) { $("localRuntimePath").value = result.path; await saveLocalRuntimePath(result.path); } });
$("localRuntimePath").addEventListener("input", () => setError("localRuntimePath", ""));
$("localRuntimePath").addEventListener("change", async () => { await saveLocalRuntimePath($("localRuntimePath").value); });
$("refreshOcrRuntime").addEventListener("click", async () => { $("refreshOcrRuntime").disabled = true; try { await refreshOcrRuntime(); } finally { $("refreshOcrRuntime").disabled = false; } });
$("installOcrRuntime").addEventListener("click", async () => { const runtime = state.config?.ocrRuntime || {}; if (state.ocrRuntimeInstalling || runtime.status === "installing") { await stopDownload("ocr", "cancel_ocr_runtime", renderOcrRuntime); return; } startDownload("ocr"); state.ocrRuntimeInstalling = true; state.ocrRuntimeProgress = null; state.ocrRuntimeProgressMessage = t("ocr_runtime_installing"); renderOcrRuntime(); appendLog(t("ocr_runtime_installing")); const result = await submitDownload("ocr", "install_ocr_runtime", { repair: state.config.ocrRuntime?.status === "broken" }); if (!result.ok) { finishDownload("ocr"); state.ocrRuntimeInstalling = false; state.ocrRuntimeProgressMessage = ""; applyErrorResult(result); renderOcrRuntime(); } });
$("localModelPath").addEventListener("input", () => {
  setError("localModelPath", "");
  const model = managedLocalModel();
  if (!model) return;
  state.localModelPaths[model.id] = $("localModelPath").value.trim();
  syncCacheInventorySelection();
  savePrefsDebounced({ localModelPaths: { ...state.localModelPaths } });
  void refreshLocalModels();
});
$("clearLocalModelPath").addEventListener("click", async () => {
  const model = managedLocalModel();
  if (!model) return;
  const previous = String((state.localModelPaths || {})[model.id] || "");
  state.localModelPaths[model.id] = "";
  $("localModelPath").value = "";
  setError("localModelPath", "");
  const result = await savePrefsNow({ localModelPaths: { ...state.localModelPaths } });
  if (!result.ok) {
    // 保存期间用户可能已切换模型或输入新路径；不要覆盖新操作。
    if (state.localModelPaths[model.id] === "") {
      state.localModelPaths[model.id] = previous;
      if (managedLocalModel()?.id === model.id) $("localModelPath").value = previous;
    }
    await refreshLocalModels();
    return;
  }
  await refreshLocalModels();
  setStatus(t("saved"));
});
$("refreshLocalRuntime").addEventListener("click", async () => { $("refreshLocalRuntime").disabled = true; try { await refreshLocalRuntime(); await refreshLocalModels(); } finally { $("refreshLocalRuntime").disabled = false; } });
$("toggleLocalRuntimeInventory").addEventListener("click", () => { void toggleLocalRuntimeInventory(); });
$("openLocalRuntimeSettings").addEventListener("click", () => { openSettings("localRuntimePanel"); void refreshLocalRuntime(); });
$("openLocalModelSettings").addEventListener("click", () => {
  syncLocalModelPath(selectedModel());
  renderLocalModelStatus();
  openSettings("localAsrModelSettingsSection");
});
for (const [buttonId, modelId] of [
  ["openRecognitionAlignmentSettings", "recognitionAlignmentModel"],
  ["openAlignmentModelSettings", "toolboxTimestampModel"],
  ["openScriptAlignmentModelSettings", "toolboxScriptAlignmentModel"],
]) {
  $(buttonId).addEventListener("click", () => {
    const selectedId = $(modelId).value;
    if (state.config.alignmentModels?.some((model) => model.id === selectedId)) {
      selectAlignmentModelForManagement(selectedId);
    }
    renderLocalAlignmentModel();
    openSettings("alignmentModelSettingsSection", "prepareAlignmentModel");
  });
}
$("openDashscopeRegionSettings").addEventListener("click", () => { $("dashscopeRegionOptions").open = true; openSettings("dashscopeRegionPanel"); });
$("openLanguageSettings").addEventListener("click", () => openSettings("settingsLanguageSection"));
$("saveDashscopeRegionSettings").addEventListener("click", async () => {
  const payload = { ...formPayload(), apiKey: provider().apiKey || "" };
  await saveKeySettings(payload, () => {
    state.config.region = payload.region;
    state.config.workspaceId = payload.workspaceId;
    setStatus(t("saved"));
  });
});
$("installLocalRuntime").addEventListener("click", async () => {
  const runtime = state.config?.localRuntime || {};
  if (state.localRuntimeInstalling || runtime.status === "installing") { await stopDownload("runtime", "cancel_local_runtime", renderLocalRuntime); return; }
  startDownload("runtime");
  state.localRuntimeInstalling = true;
  state.localRuntimeProgress = null;
  state.localRuntimeProgressMessage = t("local_runtime_installing");
  renderLocalRuntime();
  appendLog(t("local_runtime_installing"));
  const result = await submitDownload("runtime", "install_local_runtime", { modelId: localRuntimeModelId(), repair: Boolean(runtime.status && runtime.status !== "missing") });
  if (!result.ok) {
    finishDownload("runtime");
    state.localRuntimeInstalling = false;
    state.localRuntimeProgressMessage = "";
    applyErrorResult(result, true, { localRuntimeInstall: true });
    renderLocalRuntime();
  }
});
 $("refreshLocalModels").addEventListener("click", async () => { $("refreshLocalModels").disabled = true; try { await refreshLocalModels(); } finally { $("refreshLocalModels").disabled = false; } });
$("prepareLocalModel").addEventListener("click", async () => {
  const model = managedLocalModel();
  if (!model) return;
  if (state.localPreparing) { await stopDownload("model", "cancel_local_model", renderLocalModelStatus); return; }
  startDownload("model");
  state.localPreparing = true;
  state.localProgressMessage = t("local_prepare_running");
  state.localProgress = null;
  state.localCacheProgressMessage = "";
  renderLocalModelStatus();
  appendLog(t("local_prepare_running"));
  const result = await submitDownload("model", "prepare_local_model", {
    modelId: model.id, modelPath: $("localModelPath").value.trim(), device: $("localDevice").value,
  });
  if (!result.ok || result.alreadyInstalled) {
    finishDownload("model");
    state.localPreparing = false;
    state.localProgressMessage = "";
    state.localProgress = null;
    state.localCacheProgressMessage = "";
    renderLocalModelStatus();
    if (!result.ok) applyErrorResult(result);
    else setStatus(t("local_installed"));
  }
});
$("recognitionAlignmentModel").addEventListener("change", () => { state.alignmentModelSelection = $("recognitionAlignmentModel").value; setError("recognitionAlignmentModel", ""); renderLocalAlignmentModel(); });
$("prepareAlignmentModel").addEventListener("click", async () => {
  const modelId = state.alignmentModelManagementId;
  if (!modelId) return;
  if (state.alignmentPreparing) {
    if (state.alignmentPreparing !== modelId) return;
    await stopDownload("alignment", "cancel_alignment_model", renderLocalAlignmentModel);
    return;
  }
  const selected = state.config.alignmentModels?.find(item => item.id === modelId);
  if (savingModelCache || !alignmentModelMissing(selected)) return;
  startDownload("alignment");
  state.alignmentPreparing = modelId;
  state.alignmentProgressMessage = t("alignment_model_downloading");
  renderLocalAlignmentModel();
  appendLog(t("alignment_model_downloading"));
  const result = await submitDownload("alignment", "prepare_alignment_model", { modelId });
  if (!result.ok) {
    const failedTarget = downloadTasks.alignment.target;
    finishDownload("alignment");
    state.alignmentPreparing = "";
    state.alignmentProgressMessage = "";
    applyErrorResult(result, true, { downloadKind: "alignment", downloadTarget: failedTarget });
    renderLocalAlignmentModel();
    await refreshAlignmentModels();
  } else if (result.alreadyInstalled) {
    finishDownload("alignment");
    state.alignmentPreparing = "";
    state.alignmentProgressMessage = "";
    await refreshAlignmentModels();
    setStatus(t("alignment_model_ready"));
  }
});
$("ffmpegHelp").addEventListener("click", () => bridge("open_url", { url: "https://ffmpeg.org/download.html" }));
$("batchConfirmYes").addEventListener("click", () => finishConfirm(true)); $("batchConfirmNo").addEventListener("click", () => finishConfirm(false));
$("batchConfirmModal").querySelector(".modal-backdrop").addEventListener("click", () => finishConfirm(false));
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
  if (!$("batchConfirmModal").classList.contains("hidden")) finishConfirm(false);
  else if (!$("supportModal").classList.contains("hidden")) closeSupportModal();
  else return;
  event.preventDefault();
  event.stopImmediatePropagation();
}, true);
$("jumpToAlignmentModels").addEventListener("click", () => {
  openSettings("alignmentModelSettingsSection", "alignmentSettingsTitle");
});
$("manageAlignmentModels").addEventListener("click", () => {
  openSettings("alignmentModelSettingsSection", "alignmentSettingsTitle");
});
$("changeFfmpeg").addEventListener("click", () => {
  $("ffmpegPathBox").classList.remove("hidden");
  $("ffmpegPath").focus();
});
$("saveFfmpeg").addEventListener("click", async () => { const result = await bridge("save_ffmpeg_path", { path: $("ffmpegPath").value.trim() }); if (!result.ok) { const message = ffmpegSaveError(result); setError("ffmpegPath", message); setStatus(message); return; } setError("ffmpegPath", ""); await refreshFfmpeg(); setStatus(t("saved")); });
$("pickStickerDir").addEventListener("click", async () => { const result = await bridge("choose_folder"); if (result.ok) await saveStickerDirectory(result.path); });
$("stickerDir").addEventListener("change", async () => { const path = $("stickerDir").value.trim(); if (path) await saveStickerDirectory(path); });
$("stickerCurrent").addEventListener("click", async () => { const result = await bridge("open_sticker_folder"); if (!result.ok) setStatus(errText(result.code, result.detail || result.error, result)); });
$("showRareLangs").addEventListener("change", async () => { state.config.showRareLangs = $("showRareLangs").checked; applyProviderLanguages(provider(), selectedModel()); const result = await bridge("save_prefs", { showRareLangs: state.config.showRareLangs }); if (result.ok) setStatus(t("saved")); else applyErrorResult(result); });
