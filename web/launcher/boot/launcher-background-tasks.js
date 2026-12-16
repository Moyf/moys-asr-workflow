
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
  const result = await bridge(method, payload);
  if (result?.code !== "background_billing_unknown") return result;
  if (!await confirmAction(t("background_confirm_new"))) return {
    ok: false, code: "background_billing_unknown",
  };
  return bridge(method, { ...payload, confirmNewRecognition: true });
}

async function resumeLauncherTask(taskId) {
  if (!taskId || state.running || !await confirmAction(t("background_confirm_resume"))) return;
  hideErrorNotice();
  $("retryPostprocess").classList.add("hidden");
  setRunning(true);
  $("stop").disabled = true;
  const result = await bridge("resume_background_task", { taskId, confirmed: true });
  if (!result.ok) {
    setRunning(false);
    applyErrorResult(result, false);
    launcherWorkflow?.onEvent({ type: "error" });
  } else {
    rememberTask("transcription", result);
    $("stop").disabled = !state.running;
  }
  void refreshLauncherTasks();
}

let taskRefresh = 0;
async function refreshLauncherTasks() {
  if (!$("backgroundTaskHistory").open) return;
  const refresh = ++taskRefresh;
  const result = await bridge("get_background_tasks", {});
  if (taskRefresh !== refresh) return;
  const status = $("backgroundTaskStatus"), list = $("backgroundTaskList");
  if (!result?.ok) {
    status.textContent = errText("background_task_unavailable");
    return;
  }
  status.textContent = result.tasks.length ? "" : t("background_empty");
  const rows = result.tasks.map(task => {
    const row = document.createElement("li"), label = document.createElement("span");
    row.className = "task-history-row";
    label.className = "task-history-copy";
    const taskType = t("background_kind_" + task.kind.replaceAll("-", "_"));
    const actualState = task.billingUnknown && !["running", "queued", "cancelling"].includes(task.state)
      ? "needs_attention" : task.state;
    label.textContent = (task.mediaName || taskType) + " · " + t("background_status_" + actualState);
    if (task.result?.total != null) label.textContent += " (" + (task.result.done || 0) + "/" + task.result.total + ")";
    row.append(label);
    const button = (key, action) => {
      const node = document.createElement("button");
      node.type = "button"; node.className = "ghost small"; node.textContent = t(key);
      node.addEventListener("click", async () => {
        node.disabled = true;
        try { await action(); } finally { if (node.isConnected) node.disabled = false; }
      });
      row.append(node);
    };
    if (task.canResume) button("background_resume", () => resumeLauncherTask(task.taskId));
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
