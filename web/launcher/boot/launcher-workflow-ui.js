// 转写页状态与摘要。进度来自后端事件，费用只在本次任务有时长和适用单价时估算。
let launcherWorkflow = null;
// 胶囊只显示主名：后端 label 的「（备注）」拆到悬浮提示，避免胶囊过长。
function chipEntry(value) {
  const label = String(value ?? "");
  const match = label.match(/^(.*?)[（(]([^（()]*)[）)]$/u);
  return match && match[1].trim() ? { text: match[1].trim(), title: label } : { text: label };
}

// Use stage ordinals, never an estimate of elapsed time or of the number of ASR chunks.
const detailStage = { upload: "server", queued: "server", parse: "asr", waveform_skipped: "waveform" };
function transcriptionStages(progress) {
  const stages = ["prepare", "server", "asr"];
  if (progress.align === "before_cache") stages.push("align");
  if (!progress.srtOnly) stages.push("waveform");
  stages.push("write");
  if (progress.align === "after_write") stages.push("align");
  if (progress.postprocess) stages.push("post");
  return stages;
}

function initializeLauncherWorkflow() {
  const $ = (id) => document.getElementById(id);
  const controls = transcriptionControls();
  const recognition = initRecognitionSheet(controls);
  const mediaCard = setupSelectedMedia(controls);
  const stepProgress = setupPostprocessProgress(controls);
  const taskPanel = setupTranscriptionPanel(controls);
  enableSheetNavigation();
  let phase = "empty";
  let estimate = null;
  let stepTotal = 0;
  let startedAt = 0;
  let elapsed = 0;
  let lastResult = null;
  let resultDismissed = false;
  let taskMedia = null;
  let taskErrorNode = null;
  let activeStep = "";
  let activeCombo;
  const stepLabel = (id, options) => id === "combo" ? launcherRuntime.autoStepLabel(id, options) : t("auto_step_" + id);
  let progress = null;
  let timer = null;
  const stageLabel = key => t("task_progress_" + key);
  function updateElapsed() {
    const total = Math.floor((performance.now() - startedAt) / 1000);
    const clock = [Math.floor(total / 60), total % 60].map(n => String(n).padStart(2, "0")).join(":");
    $("taskProgressElapsed").textContent = stageLabel("elapsed").replace("{time}", clock);
  }

  function renderProgress() {
    const panel = $("taskProgress");
    const running = phase === "running" && progress;
    const completed = (phase === "done" || phase === "partial") && lastResult && !resultDismissed;
    panel.classList.toggle("hidden", !running && !completed);
    panel.setAttribute("aria-labelledby", completed ? "transcriptionResultTitle" : "taskProgressTitle");
    $("taskProgressLive").classList.toggle("hidden", !running);
    $("transcriptionResult").classList.toggle("hidden", !completed);
    if (!running) {
      if (timer !== null) clearInterval(timer);
      timer = null;
      if (completed) {
        const frames = $("transcriptionResultFrames");
        const status = progress?.frameState;
        const show = progress?.frames && !["waiting", "done"].includes(status);
        frames.classList.toggle("hidden", !show);
        const detail = show ? stageLabel(progress.exact ? "frames" : "keyframes") + " · " + stageLabel(status) : "";
        if (frames.textContent !== detail) frames.textContent = detail;
      }
      return;
    }
    updateElapsed();
    if (timer === null) timer = setInterval(updateElapsed, 1000);
    const { current, detail, local, frames, exact, frameState } = progress;
    const label = key => key === "write" && progress.srtOnly
      ? t(progress.omitSrt ? "outputs_writing" : "batch_write_srt")
      : stageLabel(key === "server" && local ? "local" : key);
    const steps = $("taskProgressSteps");
    const fragment = document.createDocumentFragment();
    function add(key, title, status) {
      const row = document.createElement("li");
      row.className = "task-step";
      row.dataset.step = key;
      row.dataset.state = status;
      row.dataset.number = String(fragment.childElementCount + 1);
      row.title = title + " · " + stageLabel(status);
      row.setAttribute("aria-label", row.title);
      if (status === "active") row.setAttribute("aria-current", "step");
      row.textContent = ["waiting", "active", "done"].includes(status) ? title : row.title;
      fragment.append(row);
    }
    const stages = transcriptionStages(progress);
    const postLabel = activeStep === "combo" ? t("toolbox_combo") : activeStep && stepLabel(activeStep);
    for (const key of stages) {
      const state = key === "waveform" && progress.waveformSkipped ? "skipped"
        : stages.indexOf(key) < stages.indexOf(current) ? "done"
        : key === current ? "active" : "waiting";
      add(key, key === "post" && postLabel ? postLabel : label(key), state);
    }
    // Frame caching can run concurrently with alignment or post-processing.
    taskPanel.renderStages(fragment.children, local, frames && !["waiting", "done"].includes(frameState)
      ? stageLabel(exact ? "frames" : "keyframes") + " · " + stageLabel(frameState) : "");
    steps.replaceChildren(fragment);
    const message = detail === "asr" ? stageLabel(local ? "local_asr" : "server_asr")
      : current === "post" && activeStep ? stepLabel(activeStep, activeCombo)
      : label(detail);
    if ($("taskProgressDetail").textContent !== message) $("taskProgressDetail").textContent = message;
  }

  function trackStage(event) {
    if (!progress) return;
    if (event.type === "transcription_frames") {
      if (!progress.frames || event.runId !== progress.runId) return;
      const statuses = { queued: "pending", running: "background", done: "done", failed: "failed", skipped: "skipped", partial: "partial" };
      if (!Object.hasOwn(statuses, event.status)) return;
      progress.frameState = statuses[event.status];
    } else {
      if (phase !== "running") return;
      if (event.stage === "prepare" && !progress.runId) {
        progress.runId = event.runId;
        progress.local = event.local;
        progress.align = event.align;
        progress.postprocess = event.postprocess;
        progress.srtOnly = event.srtOnly;
        progress.omitSrt = event.omitSrt;
        progress.frames = event.frames && VIDEO_EXTS.has(ext(taskMedia || ""));
        progress.exact = event.exact;
      }
      if (progress.runId !== event.runId) return;
      const next = detailStage[event.stage] || event.stage;
      const stages = transcriptionStages(progress);
      if (stages.indexOf(next) < stages.indexOf(progress.current)) return;
      if (event.stage === "waveform_skipped") progress.waveformSkipped = true;
      if (event.stage === "align" && progress.align === "after_write") {
        setStatus(t("recovery_running_step").replace("{step}", t("recovery_alignment")));
      }
      progress.current = next;
      progress.detail = event.stage;
    }
    renderProgress();
  }
  const selectedMedia = () => $("mediaPath").value.trim();
  const taskMatchesSelection = () => taskMedia === null ? undefined : taskMedia === selectedMedia();
  let footerPage = "transcribe";
  const pageStatusNodes = { transcribe: [], batch: [] };
  const artifacts = [];
  let resegmentSummary = null;
  const footer = document.querySelector("#pageTranscribe > .actions");
  const singleScroll = document.querySelector("#pageTranscribe > .shell-scroll");
  $("status").classList.add("workflow-status-detail");
  const footerStatus = footer.querySelector(".workflow-footer-status");
  footerStatus.append($("status"), $("progress"));
  // The readiness line is translated live. Do not repeat the old locale's generic status beneath it.
  const genericStatuses = new Set(Object.values(STRINGS).flatMap(strings => [strings.ready, strings.done, strings.running]));
  const syncDetail = () => {
    const detail = $("status").textContent.trim();
    $("status").classList.toggle("hidden", !detail || genericStatuses.has(detail) || detail === $("workflowReadiness").textContent);
  };
  new MutationObserver(syncDetail).observe($("status"), { childList: true, characterData: true, subtree: true });
  const setExpanded = (expanded) => {
    $("recognitionSettingsBody").classList.toggle("hidden", !expanded);
    $("recognitionExpand").setAttribute("aria-expanded", String(expanded));
    $("recognitionExpand").textContent = t(expanded ? "asr_collapse" : "asr_expand");
  };
  $("recognitionExpand").addEventListener("click", () => setExpanded($("recognitionSettingsBody").classList.contains("hidden")));
  $("replaceMedia").addEventListener("click", () => $("pickMedia").click());
  function resetTranscriptionInput() {
    if (state.running || phase === "running") return;
    // Reset the single-file form only. The project selected for the editor is independent.
    taskMedia = null;
    phase = "empty";
    lastResult = null;
    progress = null;
    taskErrorNode = null;
    activeStep = "";
    artifacts.length = 0;
    state.result = null;
    state.outputFolderAuto = true;
    state.outputName = "";
    $("outputFolder").value = "";
    $("srtPath").value = "";
    $("outputFolder").placeholder = "";
    setError("srtPath", "");
    $("mediaCard").classList.remove("media-fields-visible");
    $("openFolder").classList.add("hidden");
    $("retryPostprocess").classList.add("hidden");
    hideErrorNotice();
    setStatus(t("ready"));
    setMedia("");
    singleScroll.scrollTop = 0;
    $("dropZone").focus({ preventScroll: true });
  }
  $("clearMedia").addEventListener("click", resetTranscriptionInput);
  $("nextTranscription").addEventListener("click", resetTranscriptionInput);
  $("mediaOpenBatch").addEventListener("click", () => navigateTo("batch"));
  $("dropZone").setAttribute("role", "button");
  $("dropZone").tabIndex = 0;
  $("dropZone").addEventListener("click", () => $("pickMedia").click());
  $("dropZone").addEventListener("keydown", (event) => { if (["Enter", " "].includes(event.key)) { event.preventDefault(); $("pickMedia").click(); } });
  $("closeTranscriptionResult").addEventListener("click", () => {
    resultDismissed = true;
    renderProgress();
    ($("start").disabled ? $("openMawe") : $("start")).focus({ preventScroll: true });
  });
  const outputPath = () => lastResult?.srtPath || lastResult?.jsonPath || lastResult?.translatedSrtPath || lastResult?.videoPath || lastResult?.txtPath;
  async function openResultFolder(path) {
    if (!path || !taskMatchesSelection()) return;
    const result = lastResult;
    const response = await launcherRuntime.callBackend("open_containing_folder", { path });
    if (!response?.ok && lastResult === result) setStatus(t("redesign_folder_failed"));
  }
  $("openResultFolder").addEventListener("click", () => openResultFolder(outputPath()));
  $("reviewTranscription").addEventListener("click", async () => {
    if (!lastResult?.jsonPath || !taskMatchesSelection()) return;
    setJsonPath(lastResult.jsonPath);
    await openServerEditor();
  });
  const log = $("log");
  const latest = $("jumpToLatestLog");
  const syncLatest = () => {
    latest.classList.toggle("hidden", log.scrollHeight - log.clientHeight - log.scrollTop < 2);
  };
  log.addEventListener("scroll", syncLatest);
  new ResizeObserver(syncLatest).observe(log);
  latest.addEventListener("click", () => {
    log.scrollTop = log.scrollHeight;
    log.focus({ preventScroll: true });
  });
  const toggleLog = () => {
    const open = $("logCard").classList.contains("hidden");
    $("logCard").classList.toggle("hidden", !open);
    $("toggleTaskLog").setAttribute("aria-expanded", String(open));
    if (open) {
      log.scrollTop = log.scrollHeight;
      syncLatest();
      $("logCard").scrollIntoView({ block: "nearest" });
    }
  };
  $("toggleTaskLog").addEventListener("click", toggleLog);
  for (const node of [$("toggleTaskLog"), $("logCard")]) {
    node.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || $("logCard").classList.contains("hidden")) return;
      toggleLog();
      $("toggleTaskLog").focus();
    });
  }
  $("batchEditSettings").addEventListener("click", () => {
    navigateTo("transcribe"); setExpanded(true); $("recognitionCard").scrollIntoView({ block: "start" });
  });
  $("batchDropZone").addEventListener("click", () => $("batchAddFiles").click());
  const optionsText = (id) => [...$(id).selectedOptions].map((option) => option.textContent).join(" / ");
  function fillSummary(node, entries) {
    node.replaceChildren();
    entries.filter(Boolean).forEach((entry) => {
      const chip = document.createElement("span");
      chip.className = "summary-chip";
      const text = typeof entry === "string" ? entry : entry.text;
      chip.textContent = text;
      if (typeof entry === "object" && entry.title && entry.title !== text) chip.title = entry.title;
      node.append(chip);
    });
  }
  function refresh() {
    if (!state.config) return;
    const current = provider();
    const media = selectedMedia();
    if (taskMatchesSelection() === false && phase !== "running") {
      // Discard only the old task's status, never a newer notice or a batch message.
      if (taskErrorNode && footerPage === "transcribe" && taskErrorNode === $("status").firstChild) setStatus(t("ready"));
      taskErrorNode = null;
      lastResult = null;
      phase = media ? "ready" : "empty";
    }
    if (!["running", "done", "partial", "failed"].includes(phase)) phase = media ? "ready" : "empty";
    const keyRequired = current.requiresApiKey !== false && !isLocalProvider();
    const keyReady = !keyRequired || Boolean($("apiKey").value.trim() || current.apiKey || current.maskedApiKey);
    let missing = !media ? t("redesign_need_media") : !keyReady ? t("redesign_need_key") : "";
    // 本地运行时 / 模型的瞬态（检查中、部分安装）不禁用开始：
    // validateLocal 会给出精确原因并定位设置项；这里只挡便宜的硬缺口。
    if (!missing && keyRequired && apiKeyFormatInvalid($("apiKey").value.trim())) missing = t("redesign_need_valid_key");
    if (!missing && !selectedOutputPath()) missing = t("redesign_need_output");
    if (!missing && state.audioTrackCount === 0) missing = errText("audio_tracks_missing", "");
    if (isDeepSeekProvider()) missing = t("redesign_choose_asr_provider");
    const outputError = refreshOutputs("single", state.running, !media || VIDEO_EXTS.has(ext(media)));
    if (!missing) missing = outputError;
    $("start").disabled = state.running || Boolean(missing);
    const batchPage = launcherRuntime.getActivePage() === "batch";
    let readiness = missing || t("redesign_ready");
    let indicator = missing ? "waiting" : "ready";
    if (batchPage) {
      readiness = launcherRuntime.refreshBatchSettings();
      indicator = "batch";
    } else if (state.running) {
      readiness = activeStep ? t("asr_post_running") : t("running");
      indicator = "running";
    } else if (phase === "failed") {
      readiness = missing || t("redesign_state_failed");
      indicator = "failed";
    } else if (lastResult) {
      readiness = t(phase === "partial" ? "background_status_partial" : "redesign_result_ready");
    }
    footerStatus.dataset.state = indicator;
    if ($("workflowReadiness").textContent !== readiness) $("workflowReadiness").textContent = readiness;
    syncDetail();
    renderProgress();
    const stage = $("workflowStages");
    stage.classList.toggle("hidden", batchPage || !state.running || !activeStep);
    if (activeStep) stage.textContent = t("redesign_stage_recognition_done") + " › " + stepLabel(activeStep, activeCombo);
    $("transcriptionArtwork").dataset.state = phase;
    const artworkKey = { empty: "redesign_state_empty", ready: "redesign_state_ready", running: "redesign_state_running", done: "redesign_state_done", partial: "background_status_partial", failed: "redesign_state_failed" }[phase];
    $("transcriptionArtworkLabel").textContent = t(artworkKey);
    $("transcriptionArtwork").setAttribute("aria-label", t(artworkKey));
    $("transcriptionArtwork").classList.toggle("hidden", phase === "ready" || phase === "empty");
    $("singleMediaFields").classList.toggle("hidden", !media && !$("mediaCard").classList.contains("media-fields-visible"));
    $("selectedMediaSummary").classList.toggle("hidden", !media);
    $("clearMedia").classList.toggle("hidden", state.running || phase === "running");
    $("selectedMediaName").textContent = baseName(media);
    $("selectedMediaName").title = media;
    $("dropZone").classList.toggle("hidden", Boolean(media));
    $("mediaCard").classList.toggle("media-selected", Boolean(media));
    const summary = [chipEntry(optionsText("provider")), chipEntry(optionsText("model")), `${t("language")}：${optionsText("language") || t("redesign_auto")}`];
    const hotwordCount = splitHotwordEntries($("qwenAudioHotwords").value).length;
    if (current.id === "qwen" && hotwordCount) summary.push(t("redesign_hotwords_count").replace("{count}", String(hotwordCount)));
    if (keyRequired) summary.push(t(keyReady ? "redesign_key_ready" : "redesign_key_missing"));
    if (isCustomOpenAiModel()) {
      summary[1] = { text: $("openaiModel").value.trim() || t("asr_custom_empty") };
    }
    const service = [summary[0]];
    const distinct = summary[0].text !== summary[1].text;
    if (distinct) service.push(summary[1]);
    if (current.supportsLanguage !== false && languageValue()) {
      const names = [...$("language").selectedOptions].map(option => option.text.split(" / ")[0]);
      service.push({ text: names.length > 2 ? t("asr_language_count").replace("{count}", names.length) : names.join("、"), title: names.join("、") });
    }
    const typed = $("apiKey").value.trim();
    const invalid = keyRequired && typed && apiKeyFormatInvalid(typed);
    const unsaved = keyRequired && typed && typed !== current.apiKey;
    if (keyRequired) service.push(t(invalid ? "asr_key_invalid" : !keyReady ? "redesign_key_missing" : unsaved ? "asr_key_unsaved" : "redesign_key_ready"));
    const model = $("recognitionSummary");
    model.dataset.keyState = !keyRequired || isDeepSeekProvider() ? "none" : !keyReady || invalid ? "missing" : unsaved ? "draft" : "configured";
    fillSummary(model, isDeepSeekProvider() ? [service[0], t("asr_no_timing")] : service);
    if (isDeepSeekProvider()) model.lastElementChild.classList.add("asr-limited");
    else if (distinct) {
      const pair = controls.make("span");
      pair.className = "asr-service-pair";
      const [vendor, label] = model.children;
      pair.append(vendor, label);
      model.prepend(pair);
    }
    recognition.refresh();
    multiRecognition.refresh();
    mediaCard.refresh(media, lastResult && !resultDismissed);
    setExpanded(!$("recognitionSettingsBody").classList.contains("hidden"));
    $("openResultFolder").classList.toggle("hidden", !outputPath());
    $("reviewTranscription").classList.toggle("hidden", !lastResult?.jsonPath);
    $("start").querySelector("span").textContent = t(lastResult ? "redesign_generate_again" : "start");
    $("start").classList.toggle("primary", !lastResult);
    $("start").classList.toggle("ghost", Boolean(lastResult));
    if (lastResult) renderResult();
    taskPanel.update(phase);
  }
  function renderResult() {
    const label = $("transcriptionResultTitle").querySelector("span");
    label.textContent = t(phase === "partial" ? "background_status_partial" : "redesign_result_title");
    if (phase === "done" && lastResult.srtPath) {
      label.textContent = t("asr_result_ready");
      if (stepTotal) label.append(controls.make("span", " · "), controls.make("span",
        t("asr_result_steps").replace("{index}", artifacts.length).replace("{total}", stepTotal)));
    }
    const stats = [];
    if (Number.isInteger(lastResult.segmentCount) && lastResult.segmentCount >= 0) stats.push(t("redesign_segment_count").replace("{count}", String(lastResult.segmentCount)));
    const seconds = Math.round(elapsed / 1000);
    if (elapsed > 0) stats.push(seconds >= 60 ? t("asr_elapsed_min").replace("{min}", Math.floor(seconds / 60)).replace("{sec}", seconds % 60)
      : elapsed < 1000 ? t("redesign_elapsed_short") : t("redesign_elapsed").replace("{seconds}", seconds));
    const meta = $("transcriptionResultMeta");
    meta.textContent = stats.join(" · ");
    if (estimate && phase === "done" && !lastResult.asrReportPath) {
      const amount = estimate.yuan.toFixed(estimate.yuan < 0.01 ? 4 : 2);
      const cost = controls.make("span", t("asr_cost").replace("{amount}", amount));
      cost.className = "asr-cost";
      cost.title = t("asr_cost_note").replace("{seconds}", Number(estimate.seconds.toFixed(2)));
      if (stats.length) cost.prepend(controls.make("span", " · "));
      meta.append(cost);
    }
    const files = $("transcriptionResultFiles"); files.replaceChildren($("multiAsrDelivery"));
    const labels = multiRecognition.delivery(lastResult, phase);
    const reports = Object.keys(lastResult).filter(key => /^comparisonPath(?:[2-9])?$/.test(key)).sort();
    ["jsonPath", "srtPath", "asrSmartPath", "asrReportPath", "translatedSrtPath", "videoPath", "txtPath", "rawPath", ...reports].forEach((key) => {
      const path = lastResult[key]; if (!path) return;
      const button = document.createElement("button"); button.type = "button"; button.className = "inline-link result-file";
      // Keep the extension visible when output files share the same long stem.
      const name = baseName(path);
      const type = labels[key] || t(key === "txtPath" ? "outputs_txt" : key === "videoPath" ? "outputs_video" : key === "jsonPath" ? "asr_final_project" : key === "srtPath" ? "asr_final_srt" : "asr_result_other");
      button.setAttribute("aria-label", type + " " + name);
      button.append(controls.icon("i-check"), controls.make("small", type));
      const dot = name.lastIndexOf(".");
      const stem = document.createElement("span");
      stem.textContent = dot > 0 ? name.slice(0, dot) : name;
      button.append(stem, dot > 0 ? name.slice(dot) : "");
      button.title = path;
      button.addEventListener("click", () => openResultFolder(path)); files.append(button);
    });
    const chain = $("transcriptionResultChain"); chain.replaceChildren();
    artifacts.forEach((artifact) => {
      const item = document.createElement("span");
      item.textContent = [stepLabel(artifact.step, artifact.comboOptions), artifact.aiSummary?.(t)].filter(Boolean).join(" · ");
      chain.append(item);
      item.title = [artifact.projectName, artifact.srtName].filter(Boolean).join(" · ");
    });
    const directory = lastResult.postprocessRunDirectory;
    if (directory && lastResult.completionManifestPath) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "inline-link";
      button.textContent = t("asr_result_view");
      button.setAttribute("aria-label", t("auto_open_intermediate"));
      chain.prepend(controls.make("span", t("asr_result_source")));
      button.title = directory;
      button.addEventListener("click", async () => {
        if (!taskMatchesSelection() || directory !== lastResult?.postprocessRunDirectory) return;
        const response = await launcherRuntime.callBackend("open_postprocess_folder", { directory });
        if (!response?.ok && directory === lastResult?.postprocessRunDirectory) setStatus(t("redesign_folder_failed"));
      });
      chain.append(button);
    }
    if (chain.childElementCount) {
      chain.prepend(controls.icon("i-folder"), controls.make("small", t(chain.querySelector("button") ? "asr_result_intermediate" : "asr_result_stages")));
    }
    chain.classList.toggle("hidden", !chain.childElementCount);
    launcherRuntime.renderResegmentSummary?.($("transcriptionResegmentSummary"), resegmentSummary);
  }
  function onEvent(event) {
    if (event.type === "postprocess_pipeline" && (phase !== "running" ||
        (event.taskKind && event.taskKind !== "transcription") ||
        (event.taskId && launcherTaskIds.has("transcription") && launcherTaskIds.get("transcription") !== event.taskId))) return;
    stepProgress.onEvent(event);
    if (event.type === "transcription_stage" || event.type === "transcription_frames") {
      trackStage(event);
    } else if (event.type === "done") {
      const matches = taskMatchesSelection();
      lastResult = matches ? event.result || null : null;
      phase = matches ? (event.taskState === "partial" ? "partial" : "done") : "ready";
      elapsed = startedAt ? performance.now() - startedAt : 0;
      refresh();
    } else if (event.type === "background_task_finished") {
      // A resumed batch report has no single-media artifact to display.
      phase = "ready"; refresh();
    } else if (event.type === "error" && phase === "running") {
      const cancelled = ["transcription_cancelled", "postprocess_cancelled"].includes(event.code);
      taskErrorNode = $("status").firstChild;
      phase = cancelled ? "ready" : "failed";
      refresh();
    } else if (event.type === "postprocess_pipeline" && phase === "running") {
      if (event.stage === "done") resegmentSummary = event.resegmentSummary || null;
      if (event.step) {
        if (activeStep !== event.step || event.comboOptions) activeCombo = event.comboOptions;
        activeStep = event.step;
      }
      if (event.stage !== "detail" && Number.isInteger(event.total)) stepTotal = event.total;
      if (progress) {
        progress.postprocess = true;
        progress.current = progress.detail = "post";
      }
      refresh();
      if (event.stage === "step_done") artifacts.push({
        step: event.step, comboOptions: event.comboOptions, projectName: event.projectName, srtName: event.srtName,
        aiSummary: launcherRuntime.aiStepSummary?.(event),
      });
    }
  }
  const route = () => {
    const page = launcherRuntime.getActivePage();
    if (state.errorReport?.code === "webview_editor_exited") placeWebviewErrorNotice($("errorNotice"));
    if (page === "projects") {
      const notice = $("errorNotice");
      $("projectServerState").parentElement.after(notice);
      return;
    }
    if (!["batch", "transcribe"].includes(page)) return;
    const batch = page === "batch";
    if (page !== footerPage) {
      // 两个任务页共享控件，但不能把单文件的「已完成」误显示为批量状态。
      pageStatusNodes[footerPage] = [...$("status").childNodes];
      if (pageStatusNodes[page].length) $("status").replaceChildren(...pageStatusNodes[page]);
      else renderMessage($("status"), t("ready"));
      footerPage = page;
    }
    $(batch ? "pageBatch" : "pageTranscribe").append(footer);
    const host = batch ? $("batchFeedbackMount") : singleScroll;
    host.append($("logCard"), $("errorNotice"));
    document.body.classList.toggle("batch-page-active", batch);
    refresh();
  };
  window.addEventListener("mawpagechange", route);
  document.addEventListener("input", () => requestAnimationFrame(refresh));
  document.addEventListener("change", () => requestAnimationFrame(refresh));
  new MutationObserver(() => refresh()).observe($("autoPostprocessSummary"), { childList: true, characterData: true, subtree: true });
  // A retry changes the submitted count without changing the visible queue.
  launcherRuntime.onBatchQueueChanged = refresh;
  ["localModelStatus", "localRuntimeCheckStatus"].forEach((id) => {
    if ($(id)) new MutationObserver(refresh).observe($(id), { childList: true, characterData: true, subtree: true });
  });
  const oldLanguageChanged = launcherRuntime.onLanguageChanged;
  launcherRuntime.onLanguageChanged = () => { oldLanguageChanged?.(); recognition.renderProviders(); refresh(); void refreshLauncherTasks(); };
  launcherWorkflow = {
    refresh, onEvent, openModel: recognition.openModel, expandRecognition: () => setExpanded(true),
    revealMediaFields() { mediaCard.showPath(true); $("mediaCard").classList.add("media-fields-visible"); $("singleMediaFields").classList.remove("hidden"); },
    taskMatchesSelection,
    setRunning(running, mediaPath, payload) {
      // undefined preserves an exact retry; null detaches an unrelated history item.
      if (mediaPath !== undefined) taskMedia = mediaPath;
      if (running) {
        resultDismissed = false;
        if (mediaPath !== undefined) {
          estimate = !payload?.multiAsr && mediaPath && state.audioTrackPath === audioTrackPathKey(mediaPath)
            ? estimateTranscriptionFee(payload, state.mediaMetadata, state.config.dashscopePricePerSecond) : null;
        }
        const plan = payload?.autoPostprocess;
        const steps = plan?.enabled ? plan.steps.filter(step => step.enabled) : [];
        stepTotal = steps.length;
        stepProgress.prepare(steps);
        if (mediaPath !== undefined) $("openFolder").classList.add("hidden");
        startedAt = performance.now();
        phase = "running";
        if (mediaPath === undefined && progress) {
          if (progress.current === "align" && progress.align === "after_write") {
            setStatus(t("recovery_running_step").replace("{step}", t("recovery_alignment")));
          } else {
            progress.current = progress.detail = "post";
            progress.postprocess = true;
          }
        } else {
          progress = { current: "prepare", detail: "prepare", local: isLocalProvider(),
            frames: false, frameState: "waiting" };
        }
        lastResult = null;
        taskErrorNode = null;
        activeStep = "";
        artifacts.length = 0;
        resegmentSummary = null;
      }
      refresh();
    },
  };
  route();
  document.body.dataset.workflowReady = "true";
}
