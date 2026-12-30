
// Tasks are either owned by an exact backend id or not cancellable from this page.
const launcherTaskIds = new Map();
let launcherResumeTask = "";

function taskPayload(kind) {
  return { taskId: launcherTaskIds.get(kind) || "" };
}

function rememberTask(kind, response) {
  if (response?.ok && response.taskId) launcherTaskIds.set(kind, response.taskId);
}

async function startBackgroundTask(method, payload) {
  const { link, cache, error } = method === "start_transcription" || method === "start_batch_transcription"
    ? await linkedHotwords.forTask(method === "start_batch_transcription", payload.mediaPath) : {};
  if (error) return { ok:false, field:"topicWordsOpen", code:"topic_words_invalid", detail:error, error };
  if (link) payload = payload.settings ? { ...payload, settings: { ...payload.settings, ...link } } : { ...payload, ...link };
  const plan = (payload.settings || payload).autoPostprocess;
  const providers = plan?.enabled ? (plan.steps || []).filter(step => step.enabled && step.providerId
    && !(method === "start_batch_transcription" && ["match", "cleanup"].includes(step.id))).map(step => step.providerId) : [];
  if (providers.length) {
    const check = await launcherRuntime.checkAiModels(providers);
    if (check.error) return { ok: false, field: "autoPostprocess", code: "llm_config_changed", detail: check.error, error: check.error };
    (payload.settings || payload).expectedAiModels = check.models;
    $("autoPostprocessSummary").textContent += " · " + check.label;
  }
  if (plan?.enabled && plan.manualReview && plan.reviewBold) {
    const check = await launcherRuntime.callBackend("validate_postprocess_plan", {
      plan, mediaPath: payload.mediaPath || payload.items?.[0]?.mediaPath || "",
    });
    const issue = check?.errors?.find(error => ["autoReviewBold", "manualReview"].includes(error.field));
    if (issue || (!check?.ok && !check?.errors?.length)) {
      const detail = issue?.message || check?.detail || t("review_incompatible");
      return { ok: false, field: "autoReviewBold", code: "invalid_review", detail, error: detail };
    }
  }
  if (plan?.enabled && plan.manualReview) {
    const batch = method === "start_batch_transcription";
    launcherRuntime.reviewWorkbench?.watch(batch ? "batch" : "single", true, (payload.settings || payload).outputFormats?.includes("mosp") === false || payload.settings?.batchSrtOnly ? "srt" : undefined);
  }
  let result = await launcherRuntime.callBackend(method, payload);
  if (result?.code === "background_billing_unknown") {
    if (!await confirmAction(t("background_confirm_new"))) return {
      ok: false, code: "background_billing_unknown",
    };
    result = await launcherRuntime.callBackend(method, { ...payload, confirmNewRecognition: true });
  }
  if (link && result?.ok) await linkedHotwords.admitted(link, cache);
  return result;
}

// A fast worker may finish before the bridge returns its admitted id.
let pendingTaskTerminals = null;

function deferOrIgnoreTaskTerminal(event) {
  if (!event.taskId || !["done", "error", "background_task_finished"].includes(event.type)) return false;
  if (event.taskKind && !["transcription", "batch-item", "batch", "recording"].includes(event.taskKind)) return false;
  if (pendingTaskTerminals) {
    pendingTaskTerminals.set(event.taskId, event);
    return true;
  }
  return !state.running || event.taskId !== launcherTaskIds.get("transcription");
}

async function submitLauncherTask(mediaPath, submit, payload, retry) {
  // Ignore any pending editor-status probe from the previous result.
  serverStatusRequest += 1;
  launcherTaskIds.delete("transcription");
  setRunning(true, mediaPath, payload);
  // A resumed task uses its recorded plan, independent of the current form.
  if (mediaPath == null) launcherRuntime.reviewWorkbench?.watch("single", true);
  $("stop").disabled = true;
  const pending = new Map();
  pendingTaskTerminals = pending;
  let result;
  try {
    result = await submit();
  } finally {
    pendingTaskTerminals = null;
  }
  if (!result.ok) {
    setRunning(false);
    const canRetry = retry && result.canRetry !== false;
    if (canRetry) $("retryPostprocess").classList.remove("hidden");
    applyErrorResult(result, false, canRetry ? retry : undefined);
    launcherWorkflow?.onEvent({ type: "error" });
  } else {
    rememberTask("transcription", result);
    $("stop").disabled = !state.running;
    if (pending.has(result.taskId)) handleBackendEvent(pending.get(result.taskId));
  }
  return result;
}

async function resumeLauncherTask(taskId, identity = "") {
  if (!taskId || state.running) return;
  const question = [identity, t("background_confirm_resume")].filter(Boolean).join("\n");
  if (!await confirmAction(question) || state.running) return;
  hideErrorNotice();
  $("retryPostprocess").classList.add("hidden");
  // History only exposes the basename. Never infer a match from it or from
  // the last selection; preserve the association only for this exact retry.
  const sameTask = taskId === launcherTaskIds.get("transcription");
  if (!sameTask) $("openFolder").classList.add("hidden");
  await submitLauncherTask(sameTask ? undefined : null,
    () => bridge("resume_background_task", { taskId, confirmed: true }));
  void refreshLauncherTasks();
}

let taskRefresh = 0;
async function refreshLauncherTasks() {
  if (!$("backgroundTaskHistory").open) return;
  const refresh = ++taskRefresh;
  const result = await launcherRuntime.callBackend("get_background_tasks", {});
  if (taskRefresh !== refresh) return;
  const status = $("backgroundTaskStatus"), list = $("backgroundTaskList");
  if (!result?.ok || !Array.isArray(result.tasks)) {
    list.replaceChildren();
    status.textContent = errText("background_task_unavailable");
    return;
  }
  status.textContent = result.tasks.length ? "" : t("background_empty");
  const rows = result.tasks.map(task => {
    const row = document.createElement("li"), label = document.createElement("span");
    row.className = "task-history-row";
    label.className = "task-history-copy";
    const terms = task.kind === "ocr-terms";
    const taskType = terms ? t("terms_title") : t("background_kind_" + task.kind.replaceAll("-", "_"));
    const actualState = task.billingUnknown && !["running", "queued", "cancelling"].includes(task.state)
      ? "needs_attention" : task.state;
    const time = task.updatedAt ? new Date(task.updatedAt * 1000).toLocaleString(document.documentElement.lang) : "";
    const identity = [task.mediaName || taskType, time, task.taskId.slice(0, 8)].filter(Boolean).join(" · ");
    const title = terms ? [taskType, task.mediaName].filter(Boolean).join(" · ") : task.mediaName || taskType;
    label.textContent = title + " · " + t("background_status_" + actualState);
    if (task.result?.total != null) label.textContent += " (" + (task.result.done || 0) + "/" + task.result.total + ")";
    const metadata = document.createElement("small");
    metadata.className = "task-history-meta";
    metadata.textContent = [time, task.taskId.slice(0, 8)].filter(Boolean).join(" · ");
    label.append(metadata);
    row.append(label);
    const button = (key, action) => {
      const node = document.createElement("button");
      node.type = "button"; node.className = "ghost small"; node.textContent = t(key);
      node.addEventListener("click", async () => {
        const hadFocus = document.activeElement === node;
        node.disabled = true;
        try { await action(); } finally {
          if (node.isConnected) {
            node.disabled = false;
            // A disabled opener cannot take focus while its confirmation closes.
            const active = document.activeElement;
            if (hadFocus && (active === document.body || active?.closest('#batchConfirmModal.hidden'))) {
              node.focus({ preventScroll: true });
            }
          }
        }
      });
      row.append(node);
    };
    if (terms && ocrTerms.canView(task.taskId)) {
      if (["queued", "running", "cancelling"].includes(task.state)) {
        const bar = document.createElement("progress");
        ocrTerms.syncMeter(bar);
        label.append(bar);
      }
      button("terms_view", () => ocrTerms.viewTask(task.taskId));
    }
    if (task.canResume) button("background_resume", () => resumeLauncherTask(task.taskId, identity));
    if (task.kind !== "batch-item" && ["running", "queued"].includes(task.state)) button("background_cancel", async () => {
      const outcome = await bridge("cancel_background_task", { taskId: task.taskId });
      if (!outcome.ok) status.textContent = errText("background_task_unavailable");
      else void refreshLauncherTasks();
    });
    const path = task.result?.completionManifestPath || task.result?.manifestPath;
    if (path) button("background_open", () => bridge("open_containing_folder", { path }));
    return row;
  });
  list.replaceChildren(...rows);
}

$("backgroundTaskHistory").addEventListener("toggle", () => void refreshLauncherTasks());
$("refreshBackgroundTasks").addEventListener("click", () => void refreshLauncherTasks());
