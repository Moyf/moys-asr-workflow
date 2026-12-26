export function initLauncherBatch(launcherRuntime, extensions) {
  "use strict";

  const { mediaExtensions, videoExtensions } = extensions;
  const $ = (id) => document.getElementById(id);
  const state = { mode: "single", running: false, cancelling: false, taskId: "", items: [], nextId: 1, progress: { total: 0, finished: 0, done: 0, failed: 0 } };

  let runNumber = 0;
  let admitting = false;

  function t(key) {
    return launcherRuntime.translate(key);
  }

  function extension(path) {
    return (String(path || "").match(/\.[^.\\/]+$/u)?.[0] || "").toLowerCase();
  }

  function fileName(path) {
    const value = String(path || "");
    return value.split(/[\\/]/u).pop() || value;
  }

  function findItem(event) {
    const nested = event.item && typeof event.item === "object" ? event.item : {};
    const id = String(event.itemId ?? event.id ?? nested.itemId ?? nested.id ?? "");
    const index = Number(event.index ?? nested.index);
    const mediaPath = String(event.mediaPath || event.path || nested.mediaPath || nested.path || "");
    return state.items.find((item) => id && item.id === id)
      || state.items.find((item) => Number.isInteger(index) && item.index === index)
      || state.items.find((item) => mediaPath && item.mediaPath === mediaPath)
      || null;
  }

  function normalizeEvent(event) {
    const type = {
      batch_started: "batchStarted",
      batch_item: "batchItem",
      batch_item_log: "batchItemLog",
      batch_done: "batchDone",
    }[event.type] || event.type;
    return { ...event, type };
  }

  function itemErrorText(code, detail) {
    const raw = String(detail || "");
    const translate = launcherRuntime?.errorText;
    if (!code || typeof translate !== "function") return raw;
    return translate(code, raw) || raw;
  }

  function setItemDetail(item, detail = "", code = "") {
    const raw = String(detail || "");
    const effectiveCode = String(code || item.errorCode || "");
    if (effectiveCode) item.errorCode = effectiveCode;
    if (!effectiveCode && !raw) return;
    const friendly = itemErrorText(effectiveCode, raw) || raw;
    item.detail = friendly;
    item.rawDetail = friendly !== raw && !friendly.includes(raw) ? raw : "";
  }

  function setItemStatus(item, status, detail = "", code = "") {
    const previousStatus = item.status;
    item.status = status || item.status;
    setItemDetail(item, detail, code);
    if ((previousStatus === "running" || previousStatus === "queued") && ["done", "partial", "failed", "cancelled", "skipped"].includes(item.status)) {
      state.progress.finished += 1;
      if (item.status === "done") state.progress.done += 1;
      if (item.status === "failed") state.progress.failed += 1;
      const index = item.index + 1;
      const name = fileName(item.mediaPath);
      const key = item.status === "done" ? "batch_item_done" : item.status === "partial" ? "batch_item_partial" : item.status === "failed" ? "batch_item_failed" : "batch_item_cancelled";
      const message = t(key).replace("{index}", String(index)).replace("{name}", name);
      launcherRuntime.appendLog?.(message);
    }
    renderQueue();
  }

  function statusLabel(item) {
    const key = {
      queued: "batch_status_queued",
      running: "batch_status_running",
      done: "batch_status_done",
      partial: "background_status_partial",
      failed: "batch_status_failed",
      cancelled: "batch_status_cancelled",
      skipped: "batch_status_skipped",
    }[item.status] || "batch_status_queued";
    return t(key);
  }

  function icon(id) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "i");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#i-" + id);
    svg.append(use);
    return svg;
  }

  function actionButton(labelKey, action, symbol) {
    const button = document.createElement("button");
    button.type = "button";
    const label = t(labelKey);
    if (symbol) {
      button.className = "batch-icon-button";
      button.title = label;
      button.setAttribute("aria-label", label);
      button.append(icon(symbol));
    } else {
      button.className = "inline-link";
      button.textContent = label;
    }
    button.addEventListener("click", action);
    return button;
  }

  function moveItem(item, to) {
    const from = item.index;
    if (state.running || state.items[from] !== item || !state.items[to] || to === from) return;
    state.items.splice(to, 0, state.items.splice(from, 1)[0]);
    renderQueue();
    const grip = $("batchQueue").children[to].querySelector(".batch-grip");
    grip.focus({ preventScroll: true });
    grip.closest(".batch-row").scrollIntoView({ block: "nearest" });
  }

  function reorderHandle(item) {
    const grip = document.createElement("button");
    grip.className = "batch-grip";
    grip.type = "button";
    grip.disabled = state.running || state.items.length < 2;
    grip.setAttribute("aria-label", t("batch_reorder").replace("{name}", () => fileName(item.mediaPath)));
    grip.setAttribute("aria-keyshortcuts", "ArrowUp ArrowDown");
    grip.append(icon("grip"));
    if (grip.disabled) return grip;
    grip.title = t("batch_move_help");
    grip.onkeydown = event => {
      if (!["ArrowUp", "ArrowDown"].includes(event.key)) return;
      event.preventDefault();
      moveItem(item, item.index + (event.key === "ArrowDown" ? 1 : -1));
    };
    // Pointer capture keeps in-app sorting separate from the native file drop bridge.
    grip.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return;
      const queue = $("batchQueue");
      grip.setPointerCapture(event.pointerId);
      let target;
      const mark = e => {
        target?.classList.remove("batch-drag-over");
        const bounds = queue.getBoundingClientRect();
        if (e.clientY < bounds.top + 12) queue.scrollTop -= 10;
        if (e.clientY > bounds.bottom - 12) queue.scrollTop += 10;
        target = document.elementFromPoint(e.clientX, e.clientY)?.closest("#batchQueue .batch-row");
        if (target && !target.contains(grip)) target.classList.add("batch-drag-over");
      };
      grip.onpointermove = mark;
      grip.onlostpointercapture = () => {
        target?.classList.remove("batch-drag-over");
        grip.onpointermove = grip.onpointerup = grip.onlostpointercapture = null;
      };
      grip.onpointerup = e => {
        mark(e);
        if (target) moveItem(item, [...queue.children].indexOf(target));
      };
    };
    return grip;
  }

  function durationText(seconds) {
    const total = Math.round(seconds);
    const parts = [Math.floor(total / 60) % 60, total % 60].map(n => String(n).padStart(2, "0"));
    if (total >= 3600) parts.unshift(String(Math.floor(total / 3600)));
    return parts.join(":");
  }

  function updateCount() {
    const count = state.items.length;
    const chip = $("batchQueueCount");
    chip.hidden = !count;
    let text = t(count === 1 ? "batch_one_file" : "batch_file_count").replace("{count}", String(count));
    if (count && state.items.every(item => item.duration)) {
      const total = state.items.reduce((sum, item) => sum + item.duration, 0);
      text += " · " + t("batch_total_duration").replace("{duration}", durationText(total));
    }
    if (chip.textContent !== text) chip.textContent = text;
  }

  function itemSummary(item) {
    const result = item.result?.srtPath || item.result?.jsonPath || item.result?.videoPath;
    const detail = result ? "→ " + fileName(result)
      : item.status === "queued" ? t("batch_waiting") : item.mediaPath;
    return item.duration ? durationText(item.duration) + " · " + detail : detail;
  }

  // Probe serially so large drops never start a process per file at once.
  // Duration is optional and cannot delay Start or disturb a grip being dragged.
  let probing = false;
  async function readDurations() {
    if (probing) return;
    probing = true;
    try {
      let item;
      while ((item = state.items.find(entry => entry.duration === undefined))) {
        const result = await launcherRuntime.callBackend("get_audio_tracks", { mediaPath: item.mediaPath, includeMetadata: true });
        if (state.items[item.index] !== item) continue;
        const seconds = result?.ok && result.metadata?.durationSeconds;
        item.duration = Number.isFinite(seconds) && seconds > 0 ? seconds : null;
        const row = $("batchQueue").children[item.index];
        if (row) row.querySelector(".batch-path").textContent = itemSummary(item);
      }
      updateCount();
    } finally {
      probing = false;
    }
  }

  function renderQueue() {
    const queue = $("batchQueue");
    const expandedDetails = new Set(
      [...queue.querySelectorAll(".batch-details[open]")]
        .map((details) => details.closest(".batch-row")?.dataset.itemId)
        .filter(Boolean),
    );
    queue.replaceChildren();
    state.items.forEach((item, index) => {
      item.index = index;
      const row = document.createElement("article");
      row.className = `batch-row ${item.status}`;
      row.dataset.itemId = item.id;
      row.setAttribute("role", "listitem");

      const thumb = document.createElement("span");
      thumb.className = "batch-thumb";
      thumb.append(icon(videoExtensions.has(extension(item.mediaPath)) ? "film" : "music"));

      const body = document.createElement("div");
      body.className = "batch-row-body";
      const name = document.createElement("strong");
      name.className = "batch-file-name";
      name.textContent = fileName(item.mediaPath);
      name.title = item.mediaPath;
      const status = document.createElement("span");
      status.className = `batch-status ${item.status}`;
      status.textContent = statusLabel(item);
      status.classList.add("batch-chip");
      if (item.status === "done") status.prepend(icon("check"));

      const path = document.createElement("span");
      path.className = "batch-path";
      path.textContent = itemSummary(item);
      path.title = item.mediaPath;
      body.append(name, path);

      if (item.detail || item.logs.length) {
        const details = document.createElement("details");
        details.className = "batch-details";
        const summary = document.createElement("summary");
        summary.textContent = item.status === "failed" ? t("batch_error_details") : t("batch_log_details");
        const log = document.createElement("pre");
        log.textContent = [item.detail, item.rawDetail ? `[detail] ${item.rawDetail}` : "", ...item.logs].filter(Boolean).join("\n");
        details.append(summary, log);
        details.open = expandedDetails.has(item.id);
        body.append(details);
      }

      const actions = document.createElement("div");
      actions.className = "batch-row-actions";
      actions.append(status);
      if (item.result?.jsonPath) actions.append(actionButton("batch_open_project", () => {
        launcherRuntime.setJsonPath(item.result.jsonPath);
        void launcherRuntime.openServerEditor();
      }));
      if (item.result?.videoPath) actions.append(actionButton("batch_open_video", () => launcherRuntime.callBackend("open_file", { path: item.result.videoPath })));
      if (item.result?.srtPath || item.result?.jsonPath || item.result?.videoPath) {
        const resultPath = item.result.videoPath || item.result.jsonPath || item.result.srtPath;
        actions.append(actionButton("batch_open_folder", () => launcherRuntime.callBackend("open_containing_folder", { path: resultPath }), "folder"));
      }
      if (!state.running) {
        actions.append(actionButton("batch_remove", () => {
          state.items = state.items.filter((candidate) => candidate.id !== item.id);
          renderQueue();
          const next = queue.children[Math.min(index, state.items.length - 1)];
          (next?.querySelector(".batch-row-actions button:last-child") || $("batchAddFiles")).focus();
        }, "x"));
      }
      row.append(reorderHandle(item), thumb, body, actions);
      queue.append(row);
    });
    updateCount();
    const label = $("batchDropLabel");
    label.dataset.i18n = state.items.length ? "batch_append" : "batch_drop_zone";
    label.textContent = t(label.dataset.i18n);
    const badge = $("navBatchCount");
    badge.textContent = String(state.items.length);
    badge.classList.toggle("hidden", !state.running || !state.items.length);
    $("batchDropZone").hidden = state.running;
    $("batchClear").disabled = state.running || state.items.length === 0;
    $("startBatch").disabled = state.running || state.items.length === 0;
  }

  function addPaths(paths) {
    if (state.running) return;
    const existing = new Set(state.items.map((item) => item.mediaPath.toLocaleLowerCase()));
    let rejected = 0;
    let duplicate = 0;
    paths.forEach((rawPath) => {
      const mediaPath = String(rawPath || "").trim();
      const key = mediaPath.toLocaleLowerCase();
      if (!mediaPath || !mediaExtensions.has(extension(mediaPath))) {
        rejected += 1;
        return;
      }
      if (existing.has(key)) {
        duplicate += 1;
        return;
      }
      existing.add(key);
      state.items.push({ id: `batch-${state.nextId}`, index: state.items.length, mediaPath, status: "queued", detail: "", rawDetail: "", errorCode: "", logs: [], result: null });
      state.nextId += 1;
    });
    renderQueue();
    void readDurations();
    const notices = [];
    if (rejected) notices.push(t("batch_rejected").replace("{count}", String(rejected)));
    if (duplicate) notices.push(`${t("batch_duplicate")}${duplicate > 1 ? ` ×${duplicate}` : ""}`);
    const notice = $("batchDropNotice");
    notice.textContent = notices.join(" ");
    notice.classList.toggle("hidden", notices.length === 0);
  }

  function showDropNotice(message) {
    const notice = $("batchDropNotice");
    notice.textContent = message;
    notice.classList.remove("hidden");
  }

  function lockControls(locked) {
    if (!locked) launcherRuntime.reviewWorkbench?.watch("batch", false);
    ["mediaCard", "recognitionCard", "autoPostprocessCard", "batchQueueCard"].forEach((id) => {
      $(id).querySelectorAll("button, input, select, textarea").forEach((control) => {
        control.disabled = locked;
      });
    });
    $("batchSrtOnly").disabled = locked;
    $("batchEditSettings").disabled = locked;
    $("startBatch").classList.toggle("hidden", state.mode !== "batch" || locked);
    $("stopBatch").classList.toggle("hidden", state.mode !== "batch" || !locked);
    $("stopBatch").disabled = state.cancelling || admitting;
    $("progress").classList.toggle("hidden", !locked);
    renderQueue();
    // 解锁后恢复模式相关禁用态（如批量模式下的文稿匹配），上面的批量解锁不能覆盖它们。
    if (!locked) launcherRuntime.onBatchModeChanged?.(state.mode === "batch");
  }

  function setMode(mode) {
    if (state.running) return;
    state.mode = mode;
    const batch = mode === "batch";
    $("singleMode").classList.toggle("active", !batch);
    $("singleMode").setAttribute("aria-pressed", String(!batch));
    $("batchMode").classList.toggle("active", batch);
    $("batchMode").setAttribute("aria-pressed", String(batch));
    $("start").classList.toggle("hidden", batch);
    $("startBatch").classList.toggle("hidden", !batch);
    $("modeHint").textContent = t(batch ? "mode_batch_hint" : "mode_single_hint");
    // 批量有独立拖放区；不能覆写单文件拖放按钮的图标与多行文案。
    $("batchManuscriptNotice").classList.toggle("hidden", !batch);
    launcherRuntime.onBatchModeChanged?.(batch);
    launcherRuntime.onTranscribeModeChanged?.(mode);
    renderQueue();
  }

  async function chooseFiles() {
    const result = await launcherRuntime.callBackend("choose_file", { kind: "media", multiple: true });
    if (!result.ok) return;
    addPaths(Array.isArray(result.paths) ? result.paths : [result.path]);
  }

  async function startBatch() {
    if (!state.items.length || state.running) return;
    if (launcherRuntime.validateApiKey?.() === false) return;
    const completed = state.items.filter((item) => item.status === "done");
    let itemsToRun = state.items;
    if (completed.length && await launcherRuntime.confirm(t("batch_skip_completed_confirm"))) {
      itemsToRun = state.items.filter((item) => item.status !== "done");
    }
    if (!itemsToRun.length) {
      $("status").textContent = t("batch_complete");
      return;
    }
    itemsToRun.forEach((item) => { item.status = "queued"; item.detail = ""; item.rawDetail = ""; item.errorCode = ""; item.logs = []; item.result = null; });
    state.progress = { total: itemsToRun.length, finished: 0, done: 0, failed: 0 };
    const run = ++runNumber;
    state.running = true;
    admitting = true;
    state.taskId = "";
    state.cancelling = false;
    launcherRuntime.onBatchStart?.();
    lockControls(true);
    $("status").textContent = t("batch_starting");
    // 单文件的媒体/输出路径不进批量载荷：每个条目的输出由后端按媒体权威分配。
    const { mediaPath: _singleMediaPath, srtPath: _singleSrtPath, audioTrack: _singleAudioTrack, defaultAudioTrack: _singleDefaultAudioTrack, audioTrackCount: _singleAudioTrackCount, ...settings } = launcherRuntime.getTranscriptionPayload();
    settings.generateHtml = false;
    settings.batchSrtOnly = Boolean($("batchSrtOnly")?.checked);
    const items = itemsToRun.map((item) => ({ id: item.id, mediaPath: item.mediaPath }));
    const payload = { items, settings };
    const result = await (launcherRuntime.startBackgroundTask || launcherRuntime.callBackend)("start_batch_transcription", payload);
    if (run !== runNumber || !state.running) return;
    admitting = false;
    if (result.ok && result.taskId) state.taskId = result.taskId;
    $("stopBatch").disabled = state.cancelling;
    if (!result.ok) {
      state.running = false;
      lockControls(false);
      const detail = result.detail ? `${result.error || t("failed")} ${result.detail}` : (result.error || t("failed"));
      $("status").textContent = detail;
      appendBatchError(detail);
      launcherRuntime.onBatchError?.(result);
    }
  }

  function appendBatchError(message) {
    const log = $("log");
    if (log) log.textContent += `[error] ${message}\n`;
  }

  async function stopBatch() {
    if (!state.running || state.cancelling || admitting) return;
    const run = runNumber;
    const taskId = state.taskId;
    state.cancelling = true;
    lockControls(true);
    $("status").textContent = t("batch_stopping");
    const result = await launcherRuntime.callBackend("cancel_batch_transcription", { taskId });
    if (!state.running || run !== runNumber || state.taskId !== taskId) return;
    if (!result.ok) {
      state.cancelling = false;
      lockControls(true);
      $("status").textContent = result.detail || result.error || t("failed");
    }
  }

  function handleBatchEvent(event) {
    event = normalizeEvent(event);
    if (event.type === "batchStarted") {
      if (event.taskId) {
        state.taskId = event.taskId;
        admitting = false;
      }
      state.running = true;
      state.progress.total = Number(event.total) || state.progress.total || state.items.length;
      lockControls(true);
      $("status").textContent = t("batch_progress").replace("{current}", "1").replace("{total}", String(state.progress.total)).replace("{name}", fileName(state.items[0]?.mediaPath));
      launcherRuntime.appendLog?.($("status").textContent);
      return;
    }
    if (event.type === "batchItemLog") {
      if (!state.running) return;
      const item = findItem(event);
      if (!item) return;
      const message = String(event.message || event.log || event.item?.message || "");
      if (message) {
        item.logs.push(message);
        launcherRuntime.appendLog?.(`[${message}]`, { inline: true });
      }
      renderQueue();
      return;
    }
    if (event.type === "batchItem") {
      if (!state.running) return;
      const item = findItem(event);
      if (!item) return;
      const nested = event.item && typeof event.item === "object" ? event.item : {};
      item.result = event.result || nested.result || ((event.srtPath || event.jsonPath || event.htmlPath || event.videoPath) ? { srtPath: event.srtPath || "", jsonPath: event.jsonPath || "", htmlPath: event.htmlPath || "", videoPath: event.videoPath || "" } : item.result);
      const detail = event.error || event.detail || nested.error || nested.detail || "";
      const code = event.code || nested.code || "";
      const nextStatus = event.status || nested.status || (item.result ? "done" : item.status);
      if (["done", "partial"].includes(nextStatus) && item.result?.jsonPath) launcherRuntime.rememberRecentProject?.(item.result.jsonPath);
      if (nextStatus === "running") {
        $("status").textContent = t("batch_progress").replace("{current}", String(item.index + 1)).replace("{total}", String(state.progress.total)).replace("{name}", fileName(item.mediaPath));
        launcherRuntime.appendLog?.($("status").textContent);
      }
      setItemStatus(item, nextStatus, detail, code);
      return;
    }
    if (event.type === "batchDone") {
      if (!state.running) return;
      const cancelled = Boolean(event.cancelled) || event.status === "cancelled";
      const outcomes = Array.isArray(event.outcomes) ? event.outcomes : [];
      outcomes.forEach((rawOutcome, index) => {
        const outcome = rawOutcome && typeof rawOutcome === "object" ? rawOutcome : {};
        const item = findItem({ ...outcome, index: outcome.index ?? index });
        if (!item) return;
        const result = outcome.result && typeof outcome.result === "object" ? outcome.result : {};
        const srtPath = outcome.srtPath || outcome.srt_path || result.srtPath || result.srt_path || "";
        const jsonPath = outcome.jsonPath || outcome.json_path || outcome.projectPath || outcome.project_path || result.jsonPath || result.json_path || result.projectPath || result.project_path || "";
        const htmlPath = outcome.htmlPath || outcome.html_path || result.htmlPath || result.html_path || "";
        const videoPath = outcome.videoPath || outcome.video_path || result.videoPath || result.video_path || "";
        if (srtPath || jsonPath || htmlPath || videoPath) item.result = { srtPath, jsonPath, htmlPath, videoPath };
        if (outcome.status === "done" && jsonPath) launcherRuntime.rememberRecentProject?.(jsonPath);
        item.status = outcome.status || item.status;
        setItemDetail(item, outcome.error || outcome.detail || "", outcome.code || "");
      });
      // batchDone 是终态真源：未被 outcomes 覆盖、仍停在 queued/running 的行必须落到终态。
      state.items.forEach((item) => {
        if (item.status !== "queued" && item.status !== "running") return;
        item.status = cancelled ? "cancelled" : "failed";
        if (!cancelled && !item.detail) setItemDetail(item, t("batch_outcome_missing"));
      });
      state.running = false;
      state.cancelling = false;
      admitting = false;
      state.taskId = "";
      lockControls(false);
      if (event.code === "background_batch_manifest_failed") {
        $("status").textContent = launcherRuntime.errorText(event.code);
        launcherRuntime.appendLog?.($("status").textContent);
      } else if (event.code === "background_task_unavailable") {
        $("status").textContent = launcherRuntime.errorText(event.code);
      } else if (!cancelled) {
        state.progress.done = state.items.filter((item) => item.status === "done").length;
        state.progress.failed = state.items.filter((item) => item.status === "failed").length;
        const partial = state.items.filter((item) => item.status === "partial").length;
        $("status").textContent = t(partial ? "batch_progress_partial" : "batch_progress_done")
          .replace("{done}", String(state.progress.done)).replace("{failed}", String(state.progress.failed))
          .replace("{partial}", String(partial));
        launcherRuntime.appendLog?.($("status").textContent);
      } else {
        $("status").textContent = t("batch_cancelled");
      }
    }
  }

  function handleDrop(event) {
    if (state.mode !== "batch" || state.running) return;
    // pywebview sends the authoritative absolute paths asynchronously through
    // the Python bridge. Do not enqueue browser-only file.name values first,
    // or the later full-path event will be treated as a duplicate.
    if (launcherRuntime.backend === "real") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const files = Array.from(event.dataTransfer?.files || []);
    if (!files.length) return;
    addPaths(files.map((file) => file.path || file.name));
  }

  function initialize() {
    $("singleMode").addEventListener("click", () => setMode("single"));
    $("batchMode").addEventListener("click", () => setMode("batch"));
    $("batchAddFiles").addEventListener("click", chooseFiles);
    $("batchClear").addEventListener("click", () => {
      state.items = [];
      $("batchDropNotice").classList.add("hidden");
      renderQueue();
      $("batchAddFiles").focus();
    });
    $("startBatch").addEventListener("click", startBatch);
    $("stopBatch").addEventListener("click", stopBatch);
    $("mediaCard").addEventListener("drop", handleDrop, true);
    $("batchQueueCard").addEventListener("drop", handleDrop, true);
    launcherRuntime.onBatchEvent = handleBatchEvent;
    launcherRuntime.setTranscribeMode = setMode;
    launcherRuntime.getTranscribeMode = () => state.mode;
    launcherRuntime.addBatchPaths = (paths) => {
      if (state.running) return false;
      setMode("batch");
      launcherRuntime.showPage("batch");
      addPaths(paths);
      return true;
    };
    launcherRuntime.onBatchDrop = (path) => {
      if (state.mode !== "batch" || state.running || !path) return false;
      if (launcherRuntime.getActivePage?.() === "workbench") {
        // The static drop listener sees project files too; leave them to the project router.
        if (!mediaExtensions.has(extension(path))) return false;
        launcherRuntime.showPage("batch");
      }
      addPaths([path]);
      return true;
    };
    launcherRuntime.onBatchDropReject = (path) => {
      if (state.mode !== "batch" || state.running) return false;
      showDropNotice(t("batch_rejected").replace("{count}", "1"));
      return true;
    };
    const previousLanguageChanged = launcherRuntime.onLanguageChanged;
    launcherRuntime.onLanguageChanged = () => {
      previousLanguageChanged?.();
      setMode(state.mode);
      renderQueue();
    };
    setMode("single");
  }

  window.addEventListener("mawlauncherready", initialize, { once: true });
}
