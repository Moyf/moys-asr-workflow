// 完成通知与后端事件分发（handleBackendEvent）。

function completionNotificationsEnabled() { return state.config?.notifyOnComplete === true; }
function baseName(path) { const value = String(path || ""); return value.split(/[\\/]/u).pop() || value; }
function resetBatchNotification(total = 0) {
  state.batchNotification = { total: Number(total) || 0, done: 0, failed: 0, statuses: new Map() };
}
function sendSystemNotification(title, message) {
  if (!completionNotificationsEnabled()) return;
  void bridge("send_notification", { title, message });
}
function notifySingleComplete(result) {
  if (!state.running) return;
  const name = baseName(result?.srtPath || result?.jsonPath || "");
  sendSystemNotification(t("notify_single_title"), t("notify_single_body").replace("{name}", name || "-"));
}
function rememberBatchNotificationEvent(event) {
  const notification = state.batchNotification;
  if (!notification) return;
  const nested = event.item && typeof event.item === "object" ? event.item : {};
  const fileStatus = event.status || nested.status || "";
  if (!["done", "failed", "cancelled", "skipped"].includes(fileStatus)) return;
  const status = fileStatus === "done" && (event.postprocessStatus || nested.postprocessStatus) === "partial" ? "partial" : fileStatus;
  const key = String(event.itemId ?? event.id ?? nested.itemId ?? nested.id ?? (event.index ?? nested.index ?? ""));
  if (!key) return;
  const previous = notification.statuses.get(key);
  if (previous === status) return;
  if (previous === "done" || previous === "partial") notification.done -= 1;
  if (previous === "failed") notification.failed -= 1;
  notification.statuses.set(key, status);
  if (status === "done" || status === "partial") notification.done += 1;
  if (status === "failed") notification.failed += 1;
}
function notifyBatchComplete(event) {
  if (!state.batchNotification) return;
  // 用户主动停止不算「完成」，不打扰。
  if (event.status === "cancelled" || event.cancelled) {
    state.batchNotification = null;
    return;
  }
  const outcomes = Array.isArray(event.outcomes) ? event.outcomes : [];
  let done = 0;
  let partial = 0;
  let failed = 0;
  outcomes.forEach((outcome) => {
    if (!outcome || typeof outcome !== "object") return;
    if (outcome.status === "done") {
      done += 1;
      if ((outcome.postprocessStatus || outcome.postprocess_status) === "partial") partial += 1;
    } else if (outcome.status === "failed") failed += 1;
  });
  if (!outcomes.length) {
    // worker 异常可能没有产出 outcomes；沿用已收到的逐条事件，并把
    // 尚未落到终态的当前批次条目按失败计入，不能误报为「全部完成」。
    const total = Number(event.total) || Number(state.batchNotification?.total) || 0;
    done = Number(state.batchNotification?.done) || 0;
    partial = [...state.batchNotification.statuses.values()].filter(status => status === "partial").length;
    failed = Number(state.batchNotification?.failed) || 0;
    if (event.status === "failed") {
      failed += Math.max(0, total - done - failed);
      if (!failed && !done) failed = 1;
    } else if (!done && !failed) {
      // 静态演示模式没有逐条结果。
      done = total;
    }
  } else if (event.status === "failed") {
    const total = Number(event.total) || Number(state.batchNotification?.total) || 0;
    failed += Math.max(0, total - done - failed);
    if (!failed && !done) failed = 1;
  }
  const body = partial > 0
    ? t("batch_progress_partial").replace("{done}", String(done - partial)).replace("{partial}", String(partial)).replace("{failed}", String(failed))
    : failed > 0
    ? t("notify_batch_body").replace("{done}", String(done)).replace("{failed}", String(failed))
    : t("notify_batch_body_all").replace("{done}", String(done));
  sendSystemNotification(failed > 0 || event.status === "failed" ? t("notify_batch_failed_title") : t("notify_batch_title"), body);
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
  onPreparePlanEvent(event);
  if (event.type === "editorWindowActive" || event.type === "editorWindowExited") {
    setStatus(errText(event.type === "editorWindowActive" ? "editor_window_active" : "editor_window_exited"));
    return;
  }
  if (event.type === "editorShutdownPending") {
    setStatus(errText("server_stop_pending"));
    return;
  }
  if (event.type === "batch_started" || event.type === "batchStarted") {
    resetBatchNotification(event.total);
  }
  if (event.type === "batch_item" || event.type === "batchItem") rememberBatchNotificationEvent(event);
  if (event.type === "done") notifySingleComplete(event.result);
  if (event.type === "batch_done" || event.type === "batchDone") notifyBatchComplete(event);
  if (["batchStarted", "batchItem", "batchItemLog", "batchDone", "batch_started", "batch_item", "batch_item_log", "batch_done"].includes(event.type)) window.MAWLauncher?.onBatchEvent?.(event);
  if (event.type === "log") appendLog(event.message, { quietLatest: Boolean(state.localRuntimeInstalling || state.ocrRuntimeInstalling || state.alignmentPreparing) });
  if (event.type === "postprocess_status") window.MAWLauncher?.onPostprocessStatus?.(event);
  if (event.type === "postprocess_stream") window.MAWLauncher?.onPostprocessStream?.(event);
  if (state.running && event.type === "transcriptionStage" && event.stage === "alignment") {
    setStatus(t("recovery_running_step").replace("{step}", t("recovery_alignment")));
  }
  if (event.type === "postprocess_pipeline") {
    window.MAWLauncher?.onPostprocessPipeline?.(event);
    const step = recoveryStepLabel(event.step);
    if (state.running && event.stage === "step_start" && step) setStatus(t("recovery_running_step").replace("{step}", step));
  }
  if (event.type === "media_tool_log") window.MAWLauncher?.onMediaToolLog?.(event);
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
    const model = provider().models.find((item) => item.id === event.modelId);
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
      if (!isLocalProvider()) void refreshLocalRuntime();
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
      if (!isLocalProvider()) void refreshLocalRuntime();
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
    if ($("settingsModal").classList.contains("hidden")) $("logTitle")?.scrollIntoView({ behavior: "smooth", block: "start" });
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
      if (!isLocalProvider()) void refreshLocalRuntime();
      renderLocalRuntime();
      if (event.code === "local_runtime_cancelled") {
        setStatus(t("local_runtime_cancelled"));
        appendLog(t("local_runtime_cancelled"));
        if (event.detail) appendLog(`[detail] ${redactSensitive(event.detail)}`);
        return;
      }
      if ($("settingsModal").classList.contains("hidden")) $("logTitle")?.scrollIntoView({ behavior: "smooth", block: "start" });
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
      if ($("settingsModal").classList.contains("hidden")) $("logTitle")?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      return;
    }
  }
  if (event.type === "error") {
    const step = recoveryStepLabel(event.failedStep);
    // Downloads can fail while a separate transcription still owns the Stop button.
    if (!downloadKind) {
      notifySingleFailure(event);
      setRunning(false);
      const retry = $("retryPostprocess");
      retry.dataset.i18n = event.failedStep === "alignment" ? "retry_alignment" : "retry_postprocess";
      retry.textContent = t(retry.dataset.i18n);
      retry.classList.toggle("hidden", !event.canRetry);
      if (event.originalSrtPath) $("srtPath").value = String(event.originalSrtPath);
      if (event.originalProjectPath) setJsonPath(String(event.originalProjectPath));
      if (event.originalSrtPath || event.originalProjectPath) $("openFolder")?.classList.remove("hidden");
    }
    const detail = redactSensitive(event.detail || event.message || "");
    const diagnostics = diagnosticText(event.diagnostics);
    const baseMessage = event.code ? errText(event.code, detail, event) : detail || t("failed");
    const hint = downloadKind ? event.downloadHint : null;
    const guidance = hint?.reason === "disk" ? t("download_disk_help") + (hint.path ? "\n" + t("download_disk_path") + redactSensitive(hint.path) : "")
      : hint?.reason === "network" ? t("download_network_help") : "";
    const message = [baseMessage, guidance].filter(Boolean).join("\n");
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
  if (event.type === "done") {
    state.result = event.result;
    setRunning(false);
    hideErrorNotice();
    $("retryPostprocess")?.classList.add("hidden");
    if (event.result?.srtPath) $("srtPath").value = event.result.srtPath;
    setJsonPath(event.result?.jsonPath || "");
    $("openMawe").classList.add("attention");
    $("openFolder").classList.remove("hidden");
    syncHtmlMenu();
    appendLog(t("done"));
    if (event.result?.videoPath) appendLog(`${t("toolbox_burn_done")}\n${event.result.videoPath}`);
    void checkExistingServer(t("done"));
  }
  if (event.type === "dropMedia" && !state.dropTarget && window.MAWLauncher?.onBatchDrop?.(event.path || "")) return;
  if (event.type === "dropReject" && !state.dropTarget && window.MAWLauncher?.onBatchDropReject?.(event.path || "")) return;
  if (event.type === "dropMedia" || event.type === "dropJson" || event.type === "dropSubtitle" || event.type === "dropHotwordFile" || event.type === "dropFfconcat" || event.type === "dropReject") handleRoutedDrop(event.path || "", event.fileCount, event.targetId);
}
window.MAWLauncher = { backend: "pending", config: null, callBackend: bridge, translate: t, errorText: errText, revealFeedback: revealLauncherFeedback, viewportPixelsToPage, openSettings, closeSettings, setJsonPath, openServerEditor, getAudioTrackForMedia, getTranscriptionPayload: formPayload, validateApiKey, appendLog, confirm: confirmAction, confirmResolve: null, onBackendEvent: handleBackendEvent, onBackendEvents: handleBackendEvents, onBatchStart() { hideErrorNotice(); resetBatchNotification(); }, onBatchError: (result) => { state.batchNotification = null; applyErrorResult(result, false); }, onLanguageChanged() {}, onProjectPathChanged() {}, onAlignmentModelsChanged() {}, onMediaPathChanged() {} };
window.MAWLauncher.getRecordingReviewTranscriptionPayload = recordingReviewTranscriptionPayload;
window.MAWLauncher.setInputSourceMode = setInputSourceMode;

$("langZh").addEventListener("click", () => setLanguage("zh"));
$("langEn").addEventListener("click", () => setLanguage("en"));
$("themeLight").addEventListener("click", () => setTheme("light")); $("themeDark").addEventListener("click", () => setTheme("dark")); $("themeSystem").addEventListener("click", () => setTheme("system"));
document.querySelectorAll("[data-settings-tab]").forEach((tab) => {
  tab.addEventListener("click", () => selectSettingsTab(tab.dataset.settingsTab));
  tab.addEventListener("keydown", (event) => {
    if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(event.key)) moveSettingsFocus(event);
  });
});
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (state.theme === "system") applyTheme(); });
$("homeLink").addEventListener("click", () => bridge("open_url", { url: HOME_URL }));
$("websiteLink").addEventListener("click", () => bridge("open_url", { url: WEBSITE_URL }));
const supportGitHubStar = bindGitHubStar({
  entry: $("supportGitHubActions"),
  button: $("supportGitHubStar"),
  thanks: $("supportGitHubThanks"),
  fallbackFocus: $("supportClose"),
  check: () => api?.github_star_status?.({}),
  write: () => api?.github_star?.({}),
});
$("supportLink").addEventListener("click", () => {
  $("supportModal").classList.remove("hidden");
  $("supportClose").focus();
  void supportGitHubStar.open();
});
$("supportClose").addEventListener("click", () => $("supportModal").classList.add("hidden"));
$("supportBackdrop").addEventListener("click", () => $("supportModal").classList.add("hidden"));
document.addEventListener("keydown", (event) => { if (event.key === "Escape") $("supportModal").classList.add("hidden"); });
$("errorNoticeClose").addEventListener("click", hideErrorNotice);
$("errorNoticeCopy").addEventListener("click", () => { void copyErrorReport(); });
$("errorNoticeFaq").addEventListener("click", () => { void openErrorFaq(); });
$("errorNoticeIssue").addEventListener("click", () => { void openErrorIssue(); });
$("errorNoticeAction").addEventListener("click", () => {
  const action = $("errorNotice").dataset.action;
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
    $("apiKey").scrollIntoView({ behavior: "smooth", block: "center" });
    $("apiKey").focus({ preventScroll: true });
  }
  if (action === "audio-track") {
    closeSettings();
    const field = $("audioTrackField").classList.contains("hidden") ? $("mediaPath") : $("audioTrack");
    field.scrollIntoView({ behavior: "smooth", block: "center" });
    field.focus({ preventScroll: true });
  }
});
$("provider").addEventListener("change", () => applyProvider(true)); $("model").addEventListener("change", () => { applySelectedModel(true); if (isLocalProvider()) { void refreshLocalRuntime(); void refreshLocalModels(); } }); $("fireRedPunc").addEventListener("change", () => setError("fireRedPunc", "")); $("language").addEventListener("change", () => savePrefsDebounced({ language: languageValue() })); $("audioTrack").addEventListener("change", () => { const value = Number($("audioTrack").value); if (Number.isInteger(value) && value >= 0) state.audioTrack = value; }); $("advancedToggle").addEventListener("click", () => toggle("advancedCard"));
// 断句与标点五字段持久化（issue #355）：输入/确认都触发防抖保存并同步 state.config（openSettings 回填以此为源）；非法值仍由任务提交时 validateSegmentation 拦截，这里只存原样字符串。
["gapSplit", "minLen", "maxLen", "minWords", "maxWords"].forEach((field) => { const persist = () => { setError(field, ""); const snapshot = segmentationPrefsPayload(); savePrefsDebounced(snapshot); Object.assign(state.config, snapshot); }; $(field).addEventListener("input", persist); $(field).addEventListener("change", persist); });
$("testRun").addEventListener("change", syncTestRun);
$("openaiModel").addEventListener("input", () => { if (isCustomOpenAiModel()) state.config.openaiCustomModel = $("openaiModel").value.trim(); });
$("generateHtml").addEventListener("change", syncHtmlMenu);
$("generateKeyframes").addEventListener("change", syncThumbnailFields);
$("mediaPath").addEventListener("input", () => { setError("mediaPath", ""); setOutputNotice(""); syncFlvHints(); syncDefaultOutput(); syncThumbnailFields(); scheduleAudioTrackProbe($("mediaPath").value); }); $("srtPath").addEventListener("input", () => { state.srtAuto = false; state.testSuffixAdded = false; setError("srtPath", ""); setOutputNotice(""); });
$("pickMedia").addEventListener("click", async () => { const result = await bridge("choose_file", { kind: "media" }); if (!result.ok) return; if (!MEDIA_EXTS.has(ext(result.path))) { setError("mediaPath", mediaDropError()); return; } setMedia(result.path); });
$("qwenAudioHotwordsModeText").addEventListener("click", () => { setHotwordsMode("text"); setError("qwenAudioHotwordsFile", ""); }); $("qwenAudioHotwordsModeFile").addEventListener("click", () => { setHotwordsMode("file"); setError("qwenAudioHotwordsFile", ""); }); $("pickQwenAudioHotwordsFile").addEventListener("click", async () => { const result = await bridge("choose_file", { kind: "hotwords" }); if (result.ok) await loadHotwordFile(result.path || "", false); });
$("pickJson").addEventListener("click", async () => { const result = await bridge("choose_file", { kind: "json" }); if (result.ok) setJsonPath(result.path); });
$("jsonPath").addEventListener("input", () => { projectDropRevision += 1; setError("jsonPath", ""); resetServerMediaSelection(); }); $("jsonPath").addEventListener("change", refreshServerMedia); $("pickServerMedia").addEventListener("click", async () => { const result = await bridge("choose_file", { kind: "media" }); if (result.ok) setServerMedia(result.path || ""); });
$("serverMediaPath").addEventListener("input", () => { serverMediaDropRevision += 1; });
$("recentProjectsToggle").addEventListener("click", (event) => {
  setRecentProjectsExpanded(event.currentTarget.getAttribute("aria-expanded") !== "true");
});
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
$("installOcrRuntime").addEventListener("click", async () => { const runtime = state.config?.ocrRuntime || {}; if (state.ocrRuntimeInstalling || runtime.status === "installing") { await stopDownload("ocr", "cancel_ocr_runtime", renderOcrRuntime); return; } startDownload("ocr"); state.ocrRuntimeInstalling = true; state.ocrRuntimeProgress = null; state.ocrRuntimeProgressMessage = t("ocr_runtime_installing"); renderOcrRuntime(); appendLog(t("ocr_runtime_installing")); const result = await bridge("install_ocr_runtime", { repair: state.config.ocrRuntime?.status === "broken" }); if (!result.ok) { finishDownload("ocr"); state.ocrRuntimeInstalling = false; state.ocrRuntimeProgressMessage = ""; applyErrorResult(result); renderOcrRuntime(); } });
$("localModelPath").addEventListener("input", () => { setError("localModelPath", ""); if (isLocalProvider()) { state.localModelPaths[selectedModel().id] = $("localModelPath").value.trim(); savePrefsDebounced({ localModelPaths: { ...state.localModelPaths } }); void refreshLocalModels(); } });
$("clearLocalModelPath").addEventListener("click", async () => {
  const model = selectedModel();
  if (!isLocalProvider() || !model) return;
  const previous = String((state.localModelPaths || {})[model.id] || "");
  state.localModelPaths[model.id] = "";
  $("localModelPath").value = "";
  setError("localModelPath", "");
  const result = await savePrefsNow({ localModelPaths: { ...state.localModelPaths } });
  if (!result.ok) {
    // 保存期间用户可能已切换模型或输入新路径；不要覆盖新操作。
    if (state.localModelPaths[model.id] === "") {
      state.localModelPaths[model.id] = previous;
      if (isLocalProvider() && selectedModel()?.id === model.id) $("localModelPath").value = previous;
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
$("openLocalModelSettings").addEventListener("click", () => { openSettings("localAsrModelSettingsSection"); void refreshLocalModels(); void refreshAlignmentModels(); });
for (const [buttonId, modelId] of [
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
  const result = await bridge("install_local_runtime", { modelId: localRuntimeModelId(), repair: Boolean(runtime.status && runtime.status !== "missing") });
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
  if (!isLocalProvider()) return;
  if (state.localPreparing) { await stopDownload("model", "cancel_local_model", renderLocalModelStatus); return; }
  startDownload("model");
  state.localPreparing = true;
  state.localProgressMessage = t("local_prepare_running");
  state.localProgress = null;
  state.localCacheProgressMessage = "";
  renderLocalModelStatus();
  appendLog(t("local_prepare_running"));
  const result = await bridge("prepare_local_model", {
    modelId: $("model").value, modelPath: $("localModelPath").value.trim(), device: $("localDevice").value,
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
  const result = await bridge("prepare_alignment_model", { modelId });
  if (!result.ok) {
    finishDownload("alignment");
    state.alignmentPreparing = "";
    state.alignmentProgressMessage = "";
    applyErrorResult(result);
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
$("settingsButton").addEventListener("click", openSettings); $("settingsClose").addEventListener("click", closeSettings); $("settingsBackdrop").addEventListener("click", closeSettings); document.addEventListener("keydown", (event) => { if (event.key === "Escape") closeSettings(); });
$("batchConfirmYes").addEventListener("click", () => finishConfirm(true)); $("batchConfirmNo").addEventListener("click", () => finishConfirm(false));
$("changeFfmpeg").addEventListener("click", () => $("ffmpegPathBox").classList.remove("hidden"));
$("saveFfmpeg").addEventListener("click", async () => { const result = await bridge("save_ffmpeg_path", { path: $("ffmpegPath").value.trim() }); if (!result.ok) { const message = ffmpegSaveError(result); setError("ffmpegPath", message); setStatus(message); return; } setError("ffmpegPath", ""); await refreshFfmpeg(); setStatus(t("saved")); });
$("pickStickerDir").addEventListener("click", async () => { const result = await bridge("choose_folder"); if (result.ok) await saveStickerDirectory(result.path); });
$("stickerDir").addEventListener("change", async () => { const path = $("stickerDir").value.trim(); if (path) await saveStickerDirectory(path); });
$("stickerCurrent").addEventListener("click", async () => { const result = await bridge("open_sticker_folder"); if (!result.ok) setStatus(errText(result.code, result.detail || result.error)); });
$("showRareLangs").addEventListener("change", async () => { state.config.showRareLangs = $("showRareLangs").checked; applyProviderLanguages(provider(), selectedModel()); const result = await bridge("save_prefs", { showRareLangs: state.config.showRareLangs }); if (result.ok) setStatus(t("saved")); else applyErrorResult(result); });
