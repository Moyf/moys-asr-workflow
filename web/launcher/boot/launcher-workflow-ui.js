// 转写页状态与摘要。结果只显示真实返回的路径 / 统计；不估算费用和百分比。
let launcherWorkflow = null;
function initializeLauncherWorkflow() {
  const $ = (id) => document.getElementById(id);
  let phase = "empty";
  let startedAt = 0;
  let elapsed = 0;
  let lastResult = null;
  let resultDismissed = false;
  let taskMedia = null;
  let taskErrorNode = null;
  let activeStep = "";
  let progress = null;
  let timer = null;
  const stageLabel = key => t("task_progress_" + key);
  const detailStage = { upload: "server", queued: "server", parse: "asr", waveform_skipped: "waveform",
    worker_starting: "prepare", tool_lookup: "prepare", media_probe: "prepare", media_prepare: "prepare",
    runtime_import: "server", device_check: "server", cache_lookup: "server", weights_loading: "server",
    asr_probe: "asr", chunk_extract: "asr", inference_wait: "asr" };
  const clockText = seconds => [Math.floor(seconds / 60), seconds % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
  function measurementText(sample) {
    const rtf = sample.processingSeconds / sample.audioSeconds;
    return stageLabel("measurement").replace("{done}", String(sample.index))
      .replace("{total}", String(sample.total)).replace("{rtf}", rtf.toFixed(2))
      .replace("{speed}", (1 / rtf).toFixed(1));
  }
  function mainStages() {
    const stages = ["prepare", "server", "asr"];
    if (progress.align === "before_cache") stages.push("align");
    stages.push("waveform", "write");
    if (progress.align === "after_write") stages.push("align");
    if (progress.postprocess) stages.push("post");
    return stages;
  }

  function updateElapsed() {
    const total = Math.floor((performance.now() - startedAt) / 1000);
    const current = Math.floor((performance.now() - (progress?.detailStartedAt ?? startedAt)) / 1000);
    $("taskProgressElapsed").textContent = stageLabel("elapsed").replace("{time}", clockText(total))
      + " · " + stageLabel("stage_elapsed").replace("{time}", clockText(current));
  }

  function renderProgress() {
    const panel = $("taskProgress");
    const running = phase === "running" && progress;
    const completed = phase === "done" && lastResult && !resultDismissed;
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
    const label = key => stageLabel(key === "server" && local ? "local" : key);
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
    const stages = mainStages();
    for (const key of stages) {
      const state = key === "waveform" && progress.waveformSkipped ? "skipped"
        : stages.indexOf(key) < stages.indexOf(current) ? "done"
        : key === current ? "active" : "waiting";
      add(key, key === "post" && activeStep ? t("auto_step_" + activeStep) : label(key), state);
    }
    // Frame caching can run concurrently with alignment or post-processing.
    if (frames) add("frames", stageLabel(exact ? "frames" : "keyframes"), frameState);
    steps.replaceChildren(fragment);
    const message = detail === "asr" ? stageLabel(local ? "local_asr" : "server_asr")
      : current === "post" && activeStep ? t("auto_step_" + activeStep)
      : label(detail);
    if ($("taskProgressDetail").textContent !== message) $("taskProgressDetail").textContent = message;
    const metrics = $("taskProgressMetrics");
    const sample = progress.measurement;
    // This measures actual completed inference calls, not model load or whole-task ETA.
    const showMetrics = Boolean(sample && current === "asr");
    metrics.classList.toggle("hidden", !showMetrics);
    if (showMetrics) {
      const rtf = sample.processingSeconds / sample.audioSeconds;
      let text = measurementText(sample);
      if (sample.index >= 2 && sample.index < sample.total) {
        const remaining = Math.ceil(rtf * (sample.totalAudioSeconds - sample.audioSeconds));
        if (Number.isSafeInteger(remaining) && remaining >= 0) {
          text += " · " + stageLabel("inference_remaining").replace("{time}", clockText(remaining));
        }
      }
      metrics.textContent = text;
    } else metrics.textContent = "";
  }

  function trackMeasurement(event) {
    if (phase !== "running" || !progress || !progress.local || progress.runId !== event.runId) return;
    const { index, total, audioSeconds, processingSeconds, totalAudioSeconds } = event;
    if (!Number.isSafeInteger(index) || !Number.isSafeInteger(total) || index < 1 || index > total
        || ![audioSeconds, processingSeconds, totalAudioSeconds].every(value => Number.isFinite(value) && value > 0)
        || audioSeconds > totalAudioSeconds) return;
    const last = progress.measurement;
    if (last && (index <= last.index || total !== last.total || totalAudioSeconds !== last.totalAudioSeconds
      || audioSeconds <= last.audioSeconds || processingSeconds < last.processingSeconds)) return;
    progress.measurement = { index, total, audioSeconds, processingSeconds, totalAudioSeconds };
    renderProgress();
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
        progress.frames = event.frames && VIDEO_EXTS.has(ext(taskMedia || ""));
        progress.exact = event.exact;
      }
      if (progress.runId !== event.runId) return;
      const next = detailStage[event.stage] || event.stage;
      const stages = mainStages();
      if (stages.indexOf(next) < stages.indexOf(progress.current)) return;
      if (event.stage === "waveform_skipped") progress.waveformSkipped = true;
      progress.current = next;
      if (progress.detail !== event.stage) progress.detailStartedAt = performance.now();
      progress.detail = event.stage;
    }
    renderProgress();
  }
  const selectedMedia = () => $("mediaPath").value.trim();
  const taskMatchesSelection = () => taskMedia === null ? undefined : taskMedia === selectedMedia();
  let footerPage = "transcribe";
  const pageStatusNodes = { transcribe: [], batch: [] };
  const artifacts = [];
  const footer = document.querySelector("#pageTranscribe > .actions");
  const singleScroll = document.querySelector("#pageTranscribe > .shell-scroll");
  const batchScroll = document.querySelector("#pageBatch > .page-scroll");
  $("batchQueueMount").append($("batchMediaFields"));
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
    $("recognitionExpand").textContent = t(expanded ? "redesign_collapse_settings" : "redesign_expand_settings");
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
    state.srtAuto = true;
    state.testSuffixAdded = false;
    $("srtPath").value = "";
    $("srtPath").placeholder = "";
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
  const outputPath = () => lastResult?.srtPath || lastResult?.jsonPath || lastResult?.translatedSrtPath || lastResult?.videoPath;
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
  $("batchDropZone").addEventListener("keydown", (event) => {
    if (["Enter", " "].includes(event.key)) { event.preventDefault(); $("batchAddFiles").click(); }
  });
  const optionsText = (id) => [...$(id).selectedOptions].map((option) => option.textContent).join(" / ");
  // 胶囊只显示主名：后端 label 的「（备注）」拆到悬浮提示，避免胶囊过长。
  function chipEntry(value) {
    const label = String(value ?? "");
    const match = label.match(/^(.*?)[（(]([^（()]*)[）)]$/u);
    return match && match[1].trim() ? { text: match[1].trim(), title: label } : { text: label };
  }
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
    if (!["running", "done", "failed"].includes(phase)) phase = media ? "ready" : "empty";
    const keyRequired = current.requiresApiKey !== false && !isLocalProvider();
    const keyReady = !keyRequired || Boolean($("apiKey").value.trim() || current.apiKey || current.maskedApiKey);
    let missing = !media ? t("redesign_need_media") : !keyReady ? t("redesign_need_key") : "";
    // 本地运行时 / 模型的瞬态（检查中、部分安装）不禁用开始：
    // validateLocal 会给出精确原因并定位设置项；这里只挡便宜的硬缺口。
    if (!missing && keyRequired && apiKeyFormatInvalid($("apiKey").value.trim())) missing = t("redesign_need_valid_key");
    if (!missing && !$("srtPath").value.trim()) missing = t("redesign_need_output");
    if (!missing && state.audioTrackCount === 0) missing = errText("audio_tracks_missing", "");
    if (isDeepSeekProvider()) missing = t("redesign_choose_asr_provider");
    $("start").disabled = state.running || Boolean(missing);
    const batchPage = launcherRuntime.getActivePage() === "batch";
    let readiness = missing || t("redesign_ready");
    let indicator = missing ? "waiting" : "ready";
    if (batchPage) {
      readiness = t("batch_queue") + " · " + $("batchQueueCount").textContent;
      indicator = "batch";
    } else if (state.running) {
      readiness = t("running");
      indicator = "running";
    } else if (phase === "failed") {
      readiness = missing || t("redesign_state_failed");
      indicator = "failed";
    } else if (lastResult) {
      readiness = t("redesign_result_ready");
    }
    footerStatus.dataset.state = indicator;
    if ($("workflowReadiness").textContent !== readiness) $("workflowReadiness").textContent = readiness;
    syncDetail();
    renderProgress();
    const stage = $("workflowStages");
    stage.classList.toggle("hidden", batchPage || !state.running || !activeStep);
    if (activeStep) stage.textContent = t("redesign_stage_recognition_done") + " › " + t("auto_step_" + activeStep);
    $("transcriptionArtwork").dataset.state = phase;
    const artworkKey = { empty: "redesign_state_empty", ready: "redesign_state_ready", running: "redesign_state_running", done: "redesign_state_done", failed: "redesign_state_failed" }[phase];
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
    fillSummary($("recognitionSummary"), summary);
    fillSummary($("batchRecognitionSummary"), summary);
    $("batchPostprocessSummary").textContent = $("autoPostprocessSummary").textContent;
    setExpanded(!$("recognitionSettingsBody").classList.contains("hidden"));
    $("openResultFolder").classList.toggle("hidden", !outputPath());
    $("reviewTranscription").classList.toggle("hidden", !lastResult?.jsonPath);
    $("start").querySelector("span").textContent = t(lastResult ? "redesign_generate_again" : "start");
    $("start").classList.toggle("primary", !lastResult);
    $("start").classList.toggle("ghost", Boolean(lastResult));
    if (lastResult) renderResult();
  }
  function renderResult() {
    const stats = [];
    if (Number.isInteger(lastResult.segmentCount) && lastResult.segmentCount >= 0) stats.push(t("redesign_segment_count").replace("{count}", String(lastResult.segmentCount)));
    if (elapsed > 0) stats.push(elapsed < 1000 ? t("redesign_elapsed_short")
      : t("redesign_elapsed").replace("{seconds}", String(Math.round(elapsed / 1000))));
    if (progress?.measurement && progress.measurement.index === progress.measurement.total) {
      stats.push(measurementText(progress.measurement));
    }
    $("transcriptionResultMeta").textContent = stats.join(" · ");
    const files = $("transcriptionResultFiles"); files.replaceChildren();
    ["jsonPath", "srtPath", "translatedSrtPath", "videoPath"].forEach((key) => {
      const path = lastResult[key]; if (!path) return;
      const button = document.createElement("button"); button.type = "button"; button.className = "inline-link result-file";
      // Keep the extension visible when output files share the same long stem.
      const name = baseName(path);
      const dot = name.lastIndexOf(".");
      const stem = document.createElement("span");
      stem.textContent = dot > 0 ? name.slice(0, dot) : name;
      button.append(stem, dot > 0 ? name.slice(dot) : "");
      button.title = path;
      button.addEventListener("click", () => openResultFolder(path)); files.append(button);
    });
    const chain = $("transcriptionResultChain"); chain.replaceChildren();
    artifacts.forEach((artifact) => {
      const item = document.createElement("span"); item.textContent = t(`auto_step_${artifact.step}`); chain.append(item);
      item.title = [artifact.projectName, artifact.srtName].filter(Boolean).join(" · ");
    });
    chain.classList.toggle("hidden", !artifacts.length);
  }
  function onEvent(event) {
    if (event.type === "transcription_stage" || event.type === "transcription_frames") {
      trackStage(event);
    } else if (event.type === "transcription_measurement") {
      trackMeasurement(event);
    } else if (event.type === "done") {
      const matches = taskMatchesSelection();
      lastResult = matches ? event.result || null : null;
      phase = matches ? "done" : "ready";
      elapsed = startedAt ? performance.now() - startedAt : 0;
      refresh();
    } else if (event.type === "error" && phase === "running") {
      const cancelled = ["transcription_cancelled", "postprocess_cancelled"].includes(event.code);
      taskErrorNode = $("status").firstChild;
      phase = cancelled ? "ready" : "failed";
      refresh();
    } else if (event.type === "postprocess_pipeline" && phase === "running") {
      const stepChanged = activeStep !== event.step;
      activeStep = event.step;
      if (progress) {
        progress.postprocess = true;
        if (progress.detail !== "post" || stepChanged) progress.detailStartedAt = performance.now();
        progress.current = progress.detail = "post";
      }
      refresh();
      if (event.stage === "step_done") artifacts.push({ step: event.step, projectName: event.projectName, srtName: event.srtName });
    }
  }
  const route = () => {
    const page = launcherRuntime.getActivePage();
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
      else renderMessage($("status"), t(batch ? "mode_batch_hint" : "ready"));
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
  new MutationObserver(refresh).observe($("batchQueueCount"), { childList: true, characterData: true, subtree: true });
  ["localModelStatus", "localRuntimeCheckStatus"].forEach((id) => {
    if ($(id)) new MutationObserver(refresh).observe($(id), { childList: true, characterData: true, subtree: true });
  });
  const oldLanguageChanged = launcherRuntime.onLanguageChanged;
  launcherRuntime.onLanguageChanged = () => { oldLanguageChanged?.(); refresh(); };
  launcherWorkflow = {
    refresh, onEvent, expandRecognition: () => setExpanded(true),
    errorStage(event) {
      if (phase !== "running" || !progress?.runId || event.runId !== progress.runId
          || event.lastStage !== progress.detail || event.code === "transcription_cancelled") return "";
      const detail = progress.detail;
      const key = detail === "server" && progress.local ? "local"
        : detail === "asr" ? (progress.local ? "local_asr" : "server_asr") : detail;
      return stageLabel("last_stage").replace("{stage}", stageLabel(key));
    },
    revealMediaFields() { $("mediaCard").classList.add("media-fields-visible"); $("singleMediaFields").classList.remove("hidden"); },
    taskMatchesSelection,
    setRunning(running, mediaPath) {
      // Retry has no new input: the backend resumes the original failed run.
      if (mediaPath !== undefined) taskMedia = mediaPath;
      if (running) {
        resultDismissed = false;
        if (mediaPath !== undefined) $("openFolder").classList.add("hidden");
        startedAt = performance.now();
        phase = "running";
        if (mediaPath === undefined && progress) {
          progress.current = progress.detail = "post";
          progress.detailStartedAt = startedAt;
          progress.postprocess = true;
        } else {
          progress = { current: "prepare", detail: "prepare", detailStartedAt: startedAt, local: isLocalProvider(),
            frames: false, frameState: "waiting" };
        }
        lastResult = null;
        taskErrorNode = null;
        activeStep = "";
        artifacts.length = 0;
      }
      refresh();
    },
  };
  route();
  document.body.dataset.workflowReady = "true";
}
