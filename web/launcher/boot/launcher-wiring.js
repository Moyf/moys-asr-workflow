// 启动接线：事件绑定、监听注册与 init() 调用（模块求值期执行）。

const syncDefaultOutputPreview = () => { if (!state.initializing) void syncDefaultOutput(); };
const saveOutputPref = async (key) => { const on = $(key).checked; const previous = Boolean(state.config[key]); const result = await bridge("save_prefs", { [key]: on }); if (result.ok) { state.config[key] = on; setStatus(t("saved")); } else { $(key).checked = previous; state.config[key] = previous; applyErrorResult(result); } return result; };
$("outputSubfolder").addEventListener("change", async () => { await saveOutputPref("outputSubfolder"); syncDefaultOutputPreview(); });
$("perVideoSubfolder").addEventListener("change", async () => { await saveOutputPref("perVideoSubfolder"); syncDefaultOutputPreview(); });
$("attachModelName").addEventListener("change", async () => { await saveOutputPref("attachModelName"); syncDefaultOutputPreview(); });
$("notifyOnComplete").addEventListener("change", async () => { const wasEnabled = completionNotificationsEnabled(); const result = await saveOutputPref("notifyOnComplete"); if (result.ok && !wasEnabled && completionNotificationsEnabled()) sendSystemNotification(t("notify_enabled_title"), t("notify_enabled_body")); });
$("languageReset").addEventListener("click", () => { const el = $("language"); Array.from(el.options).forEach((o) => { o.selected = false; }); savePrefsDebounced({ language: "" }); });
$("saveSettings").addEventListener("click", async () => {
  const payload = formPayload();
  const current = provider();
  await saveKeySettings(payload, result => {
    resetKeyProbe();
    current.apiKey = payload.apiKey;
    current.maskedApiKey = result.maskedApiKey;
    state.config.apiKey = current.apiKey;
    state.config.maskedApiKey = result.maskedApiKey;
    if (current.id === "openai") {
      state.config.openaiBaseUrl = payload.openaiBaseUrl;
      state.config.openaiModel = payload.openaiModel;
    }
    renderKeyStatus();
    setStatus(t("saved"));
  });
});
for (const mode of ["single", "batch"]) {
  initOutputNames(mode);
  $(mode + "Formats").addEventListener("change", event => {
    if (event.target === $("singleVideo") && $("autoPostprocessEnabled").checked
        && $("autoStepBurn").checked !== $("singleVideo").checked) {
      $("autoStepBurn").click();
    }
    launcherWorkflow.refresh();
  });
}
$("start").addEventListener("click", async () => {
  if (!validateLocal()) return;
  const payload = formPayload();
  const multiAsr = $("multiAsrEnabled").checked ? await multiRecognition.confirmPlan(payload) : null;
  if (multiAsr === false) return;
  hideErrorNotice();
  $("retryPostprocess").classList.add("hidden");
  $("log").textContent = "";
  applyOutputs(payload, "single");
  if (multiAsr) payload.multiAsr = multiAsr;
  const result = await submitLauncherTask(payload.mediaPath, () => startBackgroundTask("start_transcription", payload), payload);
  if (!result.ok && result.code === "multi_asr_invalid") multiRecognition.error(result.detail || result.error);
  if (result.ok && state.running && payload.outputFormats.includes("srt") && result.outputPath && $("mediaPath").value.trim() === payload.mediaPath) {
    $("srtPath").value = result.outputPath;
    if (result.outputRenamed) setOutputNotice(t("output_collision"));
  }
});
$("stop").addEventListener("click", async () => { if (!state.running) return; $("stop").disabled = true; setStatus(t("batch_stopping")); const result = await bridge("cancel_transcription", taskPayload("transcription")); if (!result.ok) { $("stop").disabled = !state.running; setStatus(result.detail || result.error || errText(result.code)); } });
$("retryPostprocess").addEventListener("click", async () => {
  if (state.running) return;
  if (launcherResumeTask) return resumeLauncherTask(launcherResumeTask);
  // Only older backends without ledger ids own an in-memory retry context.
  if (launcherTaskIds.has("transcription")) return;
  const recoveryProject = state.errorReport?.recoveryProject;
  hideErrorNotice();
  $("retryPostprocess").classList.add("hidden");
  await submitLauncherTask(undefined, () => bridge("retry_postprocess"), undefined, { recoveryProject });
});
$("openMawe").addEventListener("click", () => { void openServerEditor({ resumeLast: true }); });
$("openSampleProject")?.addEventListener("click", openSampleProject); $("stopServer").addEventListener("click", stopEditorServer); $("openFolder").addEventListener("click", () => bridge("open_output_folder")); $("openLogFolder").addEventListener("click", () => bridge("open_log_folder"));
$("openMenu").addEventListener("click", () => $("htmlMenu").classList.toggle("hidden")); $("openHtml").addEventListener("click", () => { $("htmlMenu").classList.add("hidden"); bridge("open_html"); }); $("openBlankHtml").addEventListener("click", () => { $("htmlMenu").classList.add("hidden"); bridge("open_blank_html"); }); document.addEventListener("click", (event) => { if (!event.target.closest(".split-wrap")) $("htmlMenu").classList.add("hidden"); });
$("mediaCard").addEventListener("dragenter", onDragEnter); $("mediaCard").addEventListener("dragleave", onDragLeave);
bindDropField("mediaPath", "media");
bindDropField("qwenAudioHotwordsTextField", "text", "qwenAudioHotwords");
bindDropField("qwenAudioHotwordsFileField", "file", "qwenAudioHotwordsFile");
bindDropField("projectDrop", "json", "jsonPath");
bindDropField("projectDropZone", "json", "jsonPath");
bindDropField("serverMediaPath", "serverMedia");
bindDropField("localModelCachePath", "localModelCache");
bindDropField("localModelPath", "localModel");
bindDropField("localRuntimePath", "localRuntime");
bindDropField("ocrRuntimePath", "ocrRuntime");
bindDropField("ffmpegPath", "ffmpeg");
bindDropField("stickerDir", "stickerDir");
bindDropField("toolboxInputDropZone", "toolboxInput", "toolboxInputDropZone");
bindDropField("toolboxUtilityMediaDropZone", "toolboxUtilityMedia", "toolboxUtilityMediaDropZone");
bindDropField("toolboxTimestampMediaDropZone", "toolboxTimestampMedia", "toolboxTimestampMediaDropZone");
bindDropField("toolboxTimestampScriptDropZone", "toolboxTimestampScript", "toolboxTimestampScriptDropZone");
bindDropField("toolboxBurnSubtitleDropZone", "toolboxBurnSubtitle", "toolboxBurnSubtitleDropZone");
bindDropField("toolboxFfconcatDropZone", "toolboxFfconcat", "toolboxFfconcatDropZone");
bindDropField("toolboxAlignmentProjectDropZone", "toolboxAlignmentProject", "toolboxAlignmentProjectDropZone");
bindDropField("toolboxAlignmentScriptDropZone", "toolboxAlignmentScript", "toolboxAlignmentScriptDropZone");
bindDropField("ocrVideoPathField", "ocrVideo", "ocrVideoPathField");
bindDropField("postprocessScriptPath", "script");
document.addEventListener("dragover", (event) => { if (hasFileDrag(event)) event.preventDefault(); });
document.addEventListener("dragend", clearDropState);
document.addEventListener("dragleave", (event) => { if (!event.relatedTarget && event.target === document.documentElement) clearDropState(); });
// 真实后端模式下 drop 由 Python 侧异步回传事件，不能在这里清理 dropTarget，否则 handleRoutedDrop 读不到目标。
document.addEventListener("drop", (event) => {
  event.preventDefault();
  if (launcherRuntime.backend === "real") return;
  const files = Array.from(event.dataTransfer?.files || []);
  const file = files[0];
  if (files.length > 1 && (!state.dropTarget || state.dropTarget === "media")) {
    const paths = files.map((item) => item.path || item.name || "");
    if (paths.filter((path) => MEDIA_EXTS.has(ext(path))).length > 1) {
      clearDropState();
      launcherRuntime.addBatchPaths?.(paths);
      return;
    }
  }
  if (state.dropTarget) {
    handleRoutedDrop(file?.path || file?.name || "", files.length, event.target.id);
    return;
  }
  let handled = false;
  if (launcherRuntime?.onBatchDrop) files.forEach((item) => { handled = launcherRuntime.onBatchDrop(item.path || item.name || "") || handled; });
  if (handled) return;
  handleRoutedDrop(file?.path || file?.name || "", files.length, event.target.id);
});
setupScrollbarFlash();
syncFixedFooterClearance();
window.addEventListener("resize", syncFixedFooterClearance);
const footer = document.querySelector(".actions");
if (footer && window.ResizeObserver) new ResizeObserver(syncFixedFooterClearance).observe(footer);
document.addEventListener("DOMContentLoaded", () => {
  void init().catch((error) => {
    const message = error && error.message ? error.message : String(error);
    appendLog(`[init] ${message}`);
    setStatus(message);
    revealLauncher();
  });
});
document.addEventListener("keydown", handleZoomKeydown);
document.addEventListener("wheel", handleZoomWheel, { passive: false });

initLauncherBatch(launcherRuntime, {
  mediaExtensions: MEDIA_EXTS, videoExtensions: VIDEO_EXTS,
  batchSettings: createBatchSettings(), transcriptionStages, detailStage,
});
initLauncherPostprocess(launcherRuntime);
for (const id of ["autoPostprocessEnabled", "autoStepBurn"]) {
  $(id).addEventListener("change", () => launcherWorkflow?.refresh());
}
