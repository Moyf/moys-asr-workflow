export function initLauncherBatch(launcherRuntime, options) {
  "use strict";

  const { mediaExtensions, videoExtensions, batchSettings, transcriptionStages, detailStage } = options;
  const $ = (id) => document.getElementById(id);
  const state = { mode: "single", running: false, cancelling: false, taskId: "", items: [], nextId: 1, reportPath: "" };

  // The submitted subset can differ from the visible queue after a retry.
  let runItems = [];
  let runNumber = 0;
  let admitting = false;

  function t(key) {
    return launcherRuntime.translate(key);
  }

  // The two pages share a footer. Relabel only the batch message, even while it is detached.
  let localizeStatus;
  function batchStatus(key, values = {}) {
    const node = document.createTextNode("");
    localizeStatus = () => { node.data = t(key).replace(/\{(\w+)\}/gu, (token, name) => values[name] ?? token); };
    localizeStatus();
    const changed = $("status").textContent !== node.data;
    $("status").replaceChildren(node);
    return changed;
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
    if (id) return runItems.find(item => item.id === id);
    if (mediaPath) return runItems.find(item => item.mediaPath === mediaPath);
    return Number.isInteger(index) ? runItems[index] : null;
  }

  function resultPaths(event) {
    const result = event.result || event.item?.result || {};
    const srtPath = event.srtPath || event.srt_path || result.srtPath || result.srt_path;
    const jsonPath = event.jsonPath || event.json_path || event.projectPath || event.project_path ||
      result.jsonPath || result.json_path || result.projectPath || result.project_path;
    const videoPath = event.videoPath || event.video_path || result.videoPath || result.video_path;
    const txtPath = event.txtPath || result.txtPath;
    return srtPath || jsonPath || videoPath || txtPath ? { srtPath, jsonPath, videoPath, txtPath } : null;
  }

  function normalizeEvent(event) {
    const type = {
      batch_started: "batchStarted",
      batch_item: "batchItem",
      batch_item_log: "batchItemLog",
      batch_item_stage: "batchItemStage",
      batch_done: "batchDone",
    }[event.type] || event.type;
    return { ...event, type };
  }

  function itemErrorText(code, detail, context) {
    const raw = String(detail || "");
    const translate = launcherRuntime?.errorText;
    if (!code || typeof translate !== "function") return raw;
    return translate(code, raw, context) || raw;
  }

  function setItemDetail(item, detail = "", code = "", context) {
    const raw = String(detail || "");
    const effectiveCode = String(code || item.errorCode || "");
    if (effectiveCode) item.errorCode = effectiveCode;
    if (!effectiveCode && !raw) return;
    const friendly = itemErrorText(effectiveCode, raw, context) || raw;
    item.detail = friendly;
    item.rawDetail = friendly !== raw && !friendly.includes(raw) ? raw : "";
  }

  function setItemStatus(item, status, detail = "", code = "", context) {
    const previousStatus = item.status;
    item.status = status || item.status;
    setItemDetail(item, detail, code, context);
    if ((previousStatus === "running" || previousStatus === "queued") && ["done", "partial", "failed", "cancelled", "skipped"].includes(item.status)) {
      const index = runItems.indexOf(item) + 1;
      const name = fileName(item.mediaPath);
      const key = item.status === "done" && !item.partial ? "batch_item_done"
        : ["partial", "done"].includes(item.status) ? "batch_item_partial"
        : item.status === "failed" ? "batch_item_failed" : "batch_item_cancelled";
      const message = t(key).replace("{index}", String(index)).replace("{name}", () => name);
      launcherRuntime.appendLog?.(message);
    }
    renderItem(item);
  }

  function statusLabel(item) {
    if (["done", "partial"].includes(item.status) && item.partial) return t("batch_status_partial");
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
    const result = item.result?.srtPath || item.result?.jsonPath || item.result?.videoPath || item.result?.txtPath;
    let detail = item.mediaPath;
    if (result) detail = "→ " + fileName(result);
    else if (item.status === "queued") detail = t("batch_waiting");
    else if (item.status === "running") {
      const progress = item.stage;
      detail = t("batch_status_running");
      if (progress) {
        const key = progress.detail === "server" && progress.local ? "local" : progress.detail;
        const label = progress.srtOnly && key === "write" ? t(progress.omitSrt ? "outputs_writing" : "batch_write_srt") : t("task_progress_" + key);
        detail = label + " · " + progress.number + "/" + progress.total;
      }
    }
    return item.duration ? durationText(item.duration) + " · " + detail : detail;
  }

  function updateStage(item, event) {
    if (item.status !== "running") return;
    const progress = item.stage || event;
    const stages = transcriptionStages(progress);
    const number = stages.indexOf(detailStage[event.stage] || event.stage) + 1;
    if (!number || number < (progress.number || 0)) return;
    item.stage = { local: progress.local, align: progress.align, srtOnly: progress.srtOnly, omitSrt: progress.omitSrt,
      postprocess: progress.postprocess, detail: event.stage, number, total: stages.length };
    const row = $("batchQueue").children[item.index];
    row.querySelector(".batch-path").textContent = itemSummary(item);
    renderProgress(row.querySelector("progress"), item);
  }

  function renderProgress(bar, item) {
    bar.setAttribute("aria-label", fileName(item.mediaPath) + " · " + t("task_progress_title"));
    if (!item.stage) return; // Legacy backends only indicate that the file is running.
    bar.max = item.stage.total;
    bar.value = item.stage.number;
    bar.setAttribute("aria-valuetext", itemSummary(item));
  }

  async function openResult(path, folder = false) {
    const result = await launcherRuntime.callBackend(folder ? "open_containing_folder" : "open_file", { path });
    if (!result.ok) showDropNotice(t("batch_open_failed"));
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

  function createRow(item, expanded) {
    const index = item.index;
    const queue = $("batchQueue");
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
    const displayStatus = item.status === "done" && item.partial ? "partial" : item.status;
    status.className = `batch-status ${displayStatus}`;
    status.textContent = statusLabel(item);
    status.classList.add("batch-chip");
    if (displayStatus === "done") status.prepend(icon("check"));

    const subtitle = item.result?.srtPath;
    const path = document.createElement(subtitle ? "button" : "span");
    path.className = "batch-path";
    path.textContent = itemSummary(item);
    path.title = subtitle || item.mediaPath;
    if (subtitle) {
      path.type = "button";
      path.setAttribute("aria-label", t("batch_open_srt") + " · " + fileName(subtitle));
      path.onclick = () => openResult(subtitle);
    }
    body.append(name, path);
    if (["done", "partial"].includes(item.status) && item.resegmentSummary) {
      const summary = document.createElement("div");
      summary.className = "resegment-summary";
      launcherRuntime.renderResegmentSummary?.(summary, item.resegmentSummary);
      body.append(summary);
    }

    if (item.detail || item.logs.length) {
      const details = document.createElement("details");
      details.className = "batch-details";
      const summary = document.createElement("summary");
      summary.textContent = item.status === "failed" ? t("batch_error_details") : t("batch_log_details");
      const log = document.createElement("pre");
      log.textContent = [item.detail, item.rawDetail ? `[detail] ${item.rawDetail}` : "", ...item.logs].filter(Boolean).join("\n");
      details.append(summary, log);
      details.open = expanded;
      body.append(details);
    }

    const actions = document.createElement("div");
    actions.className = "batch-row-actions";
    if (item.status === "running") {
      const bar = document.createElement("progress");
      renderProgress(bar, item);
      actions.append(bar);
    } else {
      actions.append(status);
    }
    if (item.result?.jsonPath) actions.append(actionButton("batch_open_project", () => {
      launcherRuntime.setJsonPath(item.result.jsonPath);
      void launcherRuntime.openServerEditor();
    }));
    if (item.result?.txtPath) actions.append(actionButton("outputs_txt", () => openResult(item.result.txtPath)));
    if (item.result?.videoPath) actions.append(actionButton("batch_open_video", () => openResult(item.result.videoPath)));
    if (item.result?.srtPath || item.result?.jsonPath || item.result?.videoPath || item.result?.txtPath) {
      const resultPath = item.result.videoPath || item.result.jsonPath || item.result.srtPath || item.result.txtPath;
      actions.append(actionButton("batch_open_folder", () => openResult(resultPath, true), "folder"));
    }
    if (!state.running) {
      actions.append(actionButton("batch_remove", () => {
        state.items = state.items.filter((candidate) => candidate.id !== item.id);
        if (!state.items.length) clearReceipt();
        renderQueue();
        const next = queue.children[Math.min(index, state.items.length - 1)];
        (next?.querySelector(".batch-row-actions button:last-child") || $("batchAddFiles")).focus();
      }, "x"));
    }
    row.append(reorderHandle(item), thumb, body, actions);

    return row;
  }

  function renderItem(item) {
    const row = $("batchQueue").children[item.index];
    row.replaceWith(createRow(item, Boolean(row.querySelector(".batch-details[open]"))));
  }

  function clearReceipt() {
    state.reportPath = "";
    batchStatus("ready");
    $("batchDropNotice").classList.add("hidden");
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
      queue.append(createRow(item, expandedDetails.has(item.id)));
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
    const retry = state.items.some(item => item.status === "failed");
    $("batchOpenReport").hidden = !state.reportPath;
    $("batchRetryFailed").hidden = !retry;
    $("batchReceipt").hidden = state.running || (!state.reportPath && !retry);
    if (state.mode === "batch") launcherRuntime.onBatchQueueChanged?.();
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

  const disabledForBatch = new Set();
  function lockControls(locked) {
    if (locked) {
      for (const id of ["mediaCard", "recognitionCard", "autoPostprocessCard"]) {
        $(id).querySelectorAll("button:enabled, input:enabled, select:enabled, textarea:enabled").forEach(control => {
          disabledForBatch.add(control);
          control.disabled = true;
        });
      }
    } else {
      launcherRuntime.reviewWorkbench?.watch("batch", false);
      disabledForBatch.forEach(control => { control.disabled = false; });
      disabledForBatch.clear();
    }
    $("batchAddFiles").disabled = locked;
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

  async function startBatch(failedOnly = false) {
    if (!state.items.length || state.running) return;
    let itemsToRun = failedOnly ? state.items.filter(item => item.status === "failed") : state.items;
    const delivered = item => item.status === "done" || (item.status === "partial" && item.result);
    if (itemsToRun.some(delivered) && await launcherRuntime.confirm(t("batch_skip_completed_confirm"))) {
      itemsToRun = itemsToRun.filter(item => !delivered(item));
    }
    if (!itemsToRun.length) {
      batchStatus("batch_complete");
      return;
    }
    const settings = batchSettings.prepare();
    if (!settings) {
      launcherRuntime.refreshBatchSettings();
      return;
    }
    // Restore the last receipt if preflight fails or the user declines a new billable run.
    const previous = itemsToRun.map(({ status, detail, rawDetail, errorCode, logs, result, stage, partial, resegmentSummary }) =>
      ({ status, detail, rawDetail, errorCode, logs, result, stage, partial, resegmentSummary }));
    runItems = itemsToRun.slice();
    for (const item of runItems) {
      Object.assign(item, { status: "queued", detail: "", rawDetail: "", errorCode: "", logs: [], result: null, stage: null, partial: false, resegmentSummary: null });
    }
    $("batchDropNotice").classList.add("hidden");
    const run = ++runNumber;
    state.running = true;
    admitting = true;
    state.taskId = "";
    state.cancelling = false;
    launcherRuntime.onBatchStart?.();
    lockControls(true);
    batchStatus("batch_starting");
    const items = runItems.map((item) => ({ id: item.id, mediaPath: item.mediaPath }));
    const payload = { items, settings };
    const result = await (launcherRuntime.startBackgroundTask || launcherRuntime.callBackend)("start_batch_transcription", payload);
    if (run !== runNumber || !state.running) return;
    admitting = false;
    if (result.ok && result.taskId) state.taskId = result.taskId;
    $("stopBatch").disabled = state.cancelling;
    if (!result.ok) {
      runItems.forEach((item, index) => Object.assign(item, previous[index]));
      runItems = [];
      state.running = false;
      lockControls(false);
      const detail = result.detail ? `${result.error || t("failed")} ${result.detail}` : (result.error || t("failed"));
      $("status").textContent = itemErrorText(result.code, detail, result);
      launcherRuntime.appendLog?.("[error] " + detail);
      launcherRuntime.onBatchError?.(result);
    }
  }

  async function stopBatch() {
    if (!state.running || state.cancelling || admitting) return;
    const run = runNumber;
    const taskId = state.taskId;
    state.cancelling = true;
    lockControls(true);
    batchStatus("batch_stopping");
    const result = await launcherRuntime.callBackend("cancel_batch_transcription", { taskId });
    if (!state.running || run !== runNumber || state.taskId !== taskId) return;
    if (!result.ok) {
      state.cancelling = false;
      lockControls(true);
      $("status").textContent = itemErrorText(result.code, result.detail || result.error, result) || t("failed");
    }
  }

  function showCurrentItem(item) {
    if (!item || state.cancelling) return;
    const changed = batchStatus("batch_progress", {
      current: runItems.indexOf(item) + 1, total: runItems.length, name: fileName(item.mediaPath),
    });
    if (changed) launcherRuntime.appendLog?.($("status").textContent);
  }

  function handleBatchEvent(event) {
    event = normalizeEvent(event);
    if (event.type === "batchStarted") {
      if (!state.running) runItems = state.items.slice();
      if (event.taskId) {
        state.taskId = event.taskId;
        admitting = false;
      }
      state.running = true;
      lockControls(true);
      showCurrentItem(runItems[0]);
      return;
    }
    if (!state.running) return;
    if (event.type === "batchItemStage") {
      const item = findItem(event);
      if (item) updateStage(item, event);
      return;
    }
    if (event.type === "batchItemLog") {
      const item = findItem(event);
      if (!item) return;
      const message = String(event.message || event.log || event.item?.message || "");
      if (message) {
        item.logs.push(message);
        launcherRuntime.appendLog?.(`[${message}]`, { inline: true });
        const log = $("batchQueue").children[item.index].querySelector(".batch-details pre");
        if (log) log.append(document.createTextNode("\n" + message));
        else renderItem(item);
      }
      return;
    }
    if (event.type === "batchItem") {
      const item = findItem(event);
      if (!item) return;
      const nested = event.item && typeof event.item === "object" ? event.item : {};
      item.result = resultPaths(event) || item.result;
      const detail = event.error || event.detail || nested.error || nested.detail || "";
      const code = event.code || nested.code || "";
      item.partial = (event.postprocessStatus || nested.postprocessStatus) === "partial";
      item.resegmentSummary = event.resegmentSummary || nested.resegmentSummary || null;
      const nextStatus = event.status || nested.status || (item.result ? "done" : item.status);
      if (["done", "partial"].includes(nextStatus) && item.result?.jsonPath) launcherRuntime.rememberRecentProject?.(item.result.jsonPath);
      if (nextStatus === "running") showCurrentItem(item);
      setItemStatus(item, nextStatus, detail, code, event.messageId ? event : nested);
      if (nextStatus === "running") {
        const queue = $("batchQueue");
        // Follow long queues inside the list without scrolling the page or interrupting a log reader.
        if (!queue.contains(document.activeElement) && !queue.querySelector("details[open]")) {
          const row = queue.children[item.index].getBoundingClientRect();
          const bounds = queue.getBoundingClientRect();
          if (row.bottom > bounds.bottom) queue.scrollTop += launcherRuntime.viewportPixelsToPage(row.bottom - bounds.bottom) + 1;
          else if (row.top < bounds.top) queue.scrollTop -= launcherRuntime.viewportPixelsToPage(bounds.top - row.top) + 1;
        }
      }
      return;
    }
    if (event.type === "batchDone") {
      const cancelled = Boolean(event.cancelled) || event.status === "cancelled";
      const outcomes = Array.isArray(event.outcomes) ? event.outcomes : [];
      outcomes.forEach((rawOutcome, index) => {
        const outcome = rawOutcome && typeof rawOutcome === "object" ? rawOutcome : {};
        const item = findItem({ ...outcome, index: outcome.index ?? index });
        if (!item) return;
        const prior = item.result?.jsonPath;
        item.result = resultPaths(outcome) || item.result;
        item.status = outcome.status || item.status;
        if (["done", "partial"].includes(item.status) && item.result?.jsonPath && prior !== item.result.jsonPath) {
          launcherRuntime.rememberRecentProject?.(item.result.jsonPath);
        }
        item.partial = (outcome.postprocessStatus || outcome.postprocess_status) === "partial";
        item.resegmentSummary = outcome.resegmentSummary || null;
        setItemDetail(item, outcome.error || outcome.detail || "", outcome.code || "", outcome);
      });
      // Only this run's rows are covered by outcomes. A retry may have skipped other rows.
      const finished = runItems;
      runItems = [];
      for (const item of finished) {
        if (item.status !== "queued" && item.status !== "running") continue;
        item.status = cancelled ? "cancelled" : "failed";
        if (!cancelled && !item.detail) setItemDetail(item, t("batch_outcome_missing"));
      }
      state.running = false;
      state.cancelling = false;
      admitting = false;
      state.taskId = "";
      state.reportPath = !event.code && !event.error && event.manifestPath || "";
      lockControls(false);
      if (event.code === "background_batch_manifest_failed") {
        $("status").textContent = launcherRuntime.errorText(event.code);
        launcherRuntime.appendLog?.($("status").textContent);
      } else if (event.code === "background_task_unavailable") {
        $("status").textContent = launcherRuntime.errorText(event.code);
      } else if (!cancelled) {
        const count = status => finished.filter(item => item.status === status).length;
        const postprocessPartial = finished.filter(item => item.status === "done" && item.partial).length;
        const partial = count("partial") + postprocessPartial;
        batchStatus(partial ? "batch_progress_partial" : "batch_progress_done", {
          done: count("done") - postprocessPartial, failed: count("failed"), partial,
        });
        launcherRuntime.appendLog?.($("status").textContent);
      } else {
        batchStatus("batch_cancelled");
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
      clearReceipt();
      renderQueue();
      $("batchAddFiles").focus();
    });
    $("startBatch").addEventListener("click", () => startBatch());
    $("batchRetryFailed").addEventListener("click", () => startBatch(true));
    $("batchOpenReport").addEventListener("click", () => openResult(state.reportPath));
    $("stopBatch").addEventListener("click", stopBatch);
    $("mediaCard").addEventListener("drop", handleDrop, true);
    $("batchQueueCard").addEventListener("drop", handleDrop, true);
    launcherRuntime.refreshBatchSettings = () => {
      const items = state.running ? runItems : state.items;
      const videos = items.filter(item => videoExtensions.has(extension(item.mediaPath))).length;
      const label = batchSettings.refresh(items.length, state.running, videos);
      $("batchRetryFailed").disabled = $("startBatch").disabled;
      return label;
    };
    launcherRuntime.acceptBatchEvent = event => {
      if (!state.taskId) return true;
      if (event.batchTaskId) return event.batchTaskId === state.taskId;
      // Older backends only supplied a child task ID on the terminal item event.
      return !event.taskId || event.taskId === state.taskId ||
        (["batch_item", "batchItem"].includes(event.type) && event.status !== "running");
    };
    window.addEventListener("mawpagechange", () => {
      if (launcherRuntime.getActivePage() === "batch" && !state.running) void batchSettings.refreshLibrary();
    });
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
      localizeStatus?.();
      batchSettings.renderSources();
      if (state.running) renderQueue();
      else setMode(state.mode);
    };
    setMode("single");
  }

  window.addEventListener("mawlauncherready", initialize, { once: true });
}
