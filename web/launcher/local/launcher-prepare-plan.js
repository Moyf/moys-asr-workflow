// The checklist does not run downloads on selection, startup or reopen. Every
// plan step calls the same host entry point used by the individual controls.
let planJob = null;
let displayedPlanRoot = "";
let planRefreshId = 0;
let planRefreshTimer;
const preparePlanSteps = {
  model: ["prepare_local_model", "cancel_local_model", "modelPrepared", "localPrepareCancelled", "local_prepare_failed"],
  runtime: ["install_local_runtime", "cancel_local_runtime", "localRuntimeReady", "localRuntimeCancelled", "local_runtime_install_failed"],
  alignment: ["prepare_alignment_model", "cancel_alignment_model", "alignmentModelPrepared", "alignmentPrepareCancelled", "alignment_prepare_failed"],
};
function preparePlanSelection() {
  const modelId = managedLocalModel()?.id;
  return { modelId, modelPath: state.localModelPaths?.[modelId] || "", alignmentModel: $("recognitionAlignmentModel").value,
    fireredPunc: $("fireRedPunc").value, device: $("localDevice").value };
}
function planSameSelection(job) {
  return job.root === displayedPlanRoot && managedLocalModel() && JSON.stringify(job.selection) === JSON.stringify(preparePlanSelection());
}
function invalidatePreparePlanCache() {
  // A pending reply (including the first one after Run) belongs to the old preview.
  displayedPlanRoot = "";
  $("localPlanRows").replaceChildren();
  $("localPlanStatus").textContent = t("plan_changed");
  if (!planJob?.stage) $("localPlanRun").disabled = true;
  queuePreparePlanRefresh();
}
function drawPreparePlan(result) {
  displayedPlanRoot = result.cacheRoot || "";
  const selection = { ...preparePlanSelection(), expectedCacheRoot: displayedPlanRoot };
  $("localPlanRows").replaceChildren(...(result.rows || []).map((row, resourceIndex) => {
    const li = document.createElement("li");
    const source = ["current", "custom"].includes(row.source) ? t("plan_" + row.source) : row.source;
    const badge = document.createElement("span");
    badge.className = `plan-badge ${row.ready ? "ready" : "missing"}`;
    badge.textContent = t(row.ready ? "plan_present" : "plan_missing");
    const item = document.createElement("span");
    const name = document.createElement("code");
    name.textContent = row.label || "";
    item.append(t("plan_" + row.kind) + "： ", name);
    li.append(badge, item);
    if (source) {
      const sourceItem = document.createElement("span");
      const code = document.createElement("code");
      code.textContent = source;
      sourceItem.append(t("plan_source") + ": ", code);
      li.append(sourceItem);
    }
    if (row.ready && row.path) {
      const link = document.createElement("button");
      link.type = "button";
      link.className = "inline-link plan-path";
      link.textContent = t("plan_local_path");
      const wrap = document.createElement("span");
      wrap.className = "plan-path-wrap";
      const hint = document.createElement("span");
      hint.className = "plan-path-tooltip";
      hint.id = `plan-path-tooltip-${resourceIndex}`;
      hint.setAttribute("role", "tooltip");
      hint.textContent = row.path;
      link.setAttribute("aria-describedby", hint.id);
      link.addEventListener("click", async () => {
        link.disabled = true;
        const opened = await bridge("open_local_prepare_resource", { ...selection, resourceIndex, kind: row.kind, label: row.label });
        if (!opened.ok) $("localPlanStatus").textContent = t("plan_open_failed");
        link.disabled = false;
      });
      wrap.append(link, hint);
      li.append(wrap);
    } else if (row.path) {
      // Pending rows still show which directory the user is about to prepare.
      const path = document.createElement("span");
      path.textContent = t("plan_local_path") + ": " + row.path;
      li.append(path);
    }
    if (row.estimate) {
      const estimate = document.createElement("span");
      estimate.textContent = row.estimate + " (" + t("plan_estimate") + ")";
      li.append(estimate);
    }
    return li;
  }));
  const button = $("localPlanRun");
  button.disabled = Boolean(planJob?.cancelled || (!planJob && (!displayedPlanRoot || !result.ok || result.blocked || result.busy)));
  button.textContent = t(planJob ? (planJob.cancelled ? "plan_stop" : "plan_cancel") : (result.ready ? "plan_verify" : "plan_run"));
  $("localPlanStatus").textContent = result.blocked || (!result.ok ? (result.detail || result.error || t("plan_unavailable")) :
    (result.ready ? t("plan_ready") : result.busy && !planJob ? t("plan_busy") : (result.recovery?.mode ? t("plan_recovery_" + result.recovery.mode) : "")));
}
function queuePreparePlanRefresh() {
  ++planRefreshId;
  clearTimeout(planRefreshTimer);
  if (planJob || !$("localPreparePlan")?.open || !managedLocalModel()) return;
  const request = planRefreshId;
  planRefreshTimer = setTimeout(async () => {
    const selection = preparePlanSelection();
    const result = await bridge("get_local_prepare_plan", selection);
    if (request === planRefreshId && !planJob && managedLocalModel() && JSON.stringify(selection) === JSON.stringify(preparePlanSelection())) drawPreparePlan(result);
  }, 100);
}
function onPreparePlanEvent(event) {
  const stage = planJob?.stage;
  if (!stage) return;
  function finish(result) {
    if (!stage.outcome) stage.outcome = result;
    if (stage.wake) stage.wake();
  }
  const [, , done, cancelled, failed] = preparePlanSteps[stage.action];
  if (event.taskId && stage.taskId && event.taskId !== stage.taskId) return;
  if (event.modelId && event.modelId !== stage.target) return;
  if (event.type === done) finish("done");
  if (event.type === cancelled || (event.type === "error" && event.code === "local_runtime_cancelled" && stage.action === "runtime")) finish("cancel");
  if (event.type === "error" && event.code === failed) finish("failed");
}
function planActivity(action, target, active) {
  if (action === "model") { state.localPreparing = active; renderLocalModelStatus(); }
  if (action === "alignment") { state.alignmentPreparing = active ? target : ""; renderLocalAlignmentModel(); }
  if (action === "runtime") { state.localRuntimeInstalling = active; renderLocalRuntime(); }
}
// A cancelled runtime shortcut can finish without an event. Use the lightweight
// liveness probe as a fallback only; never infer a successful probe/transfer.
async function awaitPreparePlanStep(stage, job) {
  while (!stage.outcome) {
    await new Promise(resolve => { stage.wake = resolve; stage.timer = setTimeout(resolve, 1500); });
    clearTimeout(stage.timer);
    if (stage.outcome) break;
    const probe = await bridge("get_prepare_plan_busy");
    if (stage.outcome) break; // A terminal event can arrive during the probe.
    if (!probe.ok || !probe.busy) return job.cancelled ? "cancel" : "unconfirmed";
  }
  return stage.outcome;
}
async function cancelPreparePlan(job) {
  job.cancelled = true;
  $("localPlanRun").disabled = true;
  $("localPlanRun").textContent = t("plan_stop");
  if (!job.stage?.accepted) return;
  await bridge(preparePlanSteps[job.stage.action][1], { taskId: job.stage.taskId });
}
async function runPreparePlan() {
  if (planJob) return cancelPreparePlan(planJob);
  if (!managedLocalModel() || !displayedPlanRoot) return;
  ++planRefreshId;
  const job = { selection: preparePlanSelection(), root: displayedPlanRoot, cancelled: false, stage: null };
  planJob = job;
  const attempted = new Set();
  let final = "", last;
  try {
    while (!job.cancelled && planSameSelection(job)) {
      last = await bridge("get_local_prepare_plan", job.selection);
      if (job.cancelled || !planSameSelection(job)) break;
      // Plan replies use the resolved cache root; UI refreshes may carry its configured spelling.
      if (!last.ok) break;
      if (last.cacheRoot !== job.root) { final = t("plan_changed"); break; }
      drawPreparePlan(last);
      if (last.blocked || last.ready) break;
      if (last.busy) { final = t("plan_busy"); break; }
      const {action, target} = last.nextStep || {};
      const key = JSON.stringify([action, target, last.nextStep?.modelPath || ""]);
      if (!preparePlanSteps[action] || attempted.has(key)) { final = t("plan_incomplete"); break; }
      attempted.add(key);
      job.stage = {action, target, outcome: "", wake: null, timer: null, accepted: false};
      $("localPlanStatus").textContent = t("plan_working") + ": " + (target || t("plan_runtime"));
      planActivity(action, target, true);
      const args = action === "model" ? {...job.selection, prepareVad: true, verifyComponents: true} : {modelId: target};
      args.expectedCacheRoot = job.root;
      if (action === "runtime" && last.nextStep.repair) args.repair = true;
      if (action === "alignment" && last.nextStep.modelPath) args.modelPath = last.nextStep.modelPath;
      const reply = await bridge(preparePlanSteps[action][0], args);
      if (reply.code === "plan_changed") { invalidatePreparePlanCache(); break; }
      if (!reply.ok) { final = reply.detail || reply.error || t("plan_incomplete"); break; }
      job.stage.taskId = reply.taskId || "";
      job.stage.accepted = true;
      if (job.cancelled && !reply.alreadyInstalled) await cancelPreparePlan(job);
      if (!reply.alreadyInstalled) {
        const outcome = await awaitPreparePlanStep(job.stage, job);
        if (outcome === "cancel") job.cancelled = true;
        if (outcome === "failed" || outcome === "unconfirmed") { final = t("plan_incomplete"); break; }
      }
      planActivity(action, target, false);
      job.stage = null;
      // A worker emits its terminal event just before leaving its thread.
      if (!job.cancelled && planSameSelection(job)) {
        for (let n = 0; n < 10; n++) {
          const busy = await bridge("get_prepare_plan_busy");
          if (!busy.busy || job.cancelled) break;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
    }
  } catch (error) {
    final = t("plan_incomplete");
    appendLog(String(error));
  } finally {
    if (job.stage) planActivity(job.stage.action, job.stage.target, false);
    planJob = null;
    if (!planSameSelection(job)) {
      $("localPlanRun").disabled = true;
      queuePreparePlanRefresh();
      return;
    }
    drawPreparePlan(last || {ok: false});
    if (job.cancelled || final) {
      $("localPlanStatus").textContent = job.cancelled ? t("plan_stopped") : final;
      if (last?.cacheRoot === job.root) $("localPlanRun").disabled = false;
    }
  }
}
$("localPlanRun").disabled = true;
$("localPlanRun").addEventListener("click", () => void runPreparePlan());
$("localPreparePlan").addEventListener("toggle", queuePreparePlanRefresh);
["fireRedPunc", "recognitionAlignmentModel", "localDevice", "provider", "model"].forEach(id => $(id).addEventListener("change", queuePreparePlanRefresh));
