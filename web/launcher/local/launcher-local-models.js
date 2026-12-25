// 本地模型/运行时/OCR/对齐模型的渲染与刷新。

function isLocalProvider() { return provider()?.kind === "local" || provider()?.id === "local"; }
// 云端识别下，对齐工具使用共享运行环境，不复用当前云端模型的 ID。
function localRuntimeModelId() { return isLocalProvider() ? $("model").value : ""; }
function isDeepSeekProvider() { return provider()?.id === "deepseek"; }
function isFireRedModel(model = selectedModel()) { return isLocalProvider() && String(model?.engine || "").toLowerCase() === "firered"; }
function syncLocalDeviceOptions(model = selectedModel()) {
  const select = $("localDevice");
  const mps = $("localDeviceMps") || Object.assign(new Option("MPS", "mps"), { id: "localDeviceMps" });
  const available = state.config?.platform === "darwin" && isLocalProvider() && model?.engine === "qwen-asr";
  if (available) {
    mps.hidden = false;
    mps.disabled = false;
    if (!mps.isConnected) select.add(mps);
  } else {
    if (select.value === "mps" || !select.value) select.value = "auto";
    mps.remove();
  }
}
function localStatus() { return selectedModel()?.localStatus || {}; }
function localModelListStatusKey(model) {
  if (state.localPreparing && model?.id === $("model")?.value) return "local_prepare_running";
  if (!model?.localStatus) return "local_checking";
  const status = model?.localStatus || {};
  if (String(model?.engine || "").toLowerCase() === "firered" && status.ctcReady && !status.puncReady) {
    return "local_firered_punc_optional";
  }
  return ({
    installed: "local_installed",
    partial: "local_partial",
    runtime_missing: "local_runtime_missing",
    path_invalid: "local_model_path_invalid",
    path_mismatch: "local_model_path_mismatch",
    missing: "local_missing",
    checking: "local_checking",
  }[status.status] || "local_missing");
}
function compactModelSize(value) {
  const text = String(value || "").trim().replace(/^[~约]\s*/u, "");
  if (!text) return "";
  const range = text.match(/^([\d.]+)\s*[–-]/u);
  const normalized = range ? `${range[1]} GB` : text;
  const gigabytes = normalized.match(/^(\d+(?:\.\d+)?)\s*G(?:B)?\+?$/iu);
  if (gigabytes) {
    const amount = Number(gigabytes[1]);
    if (!Number.isFinite(amount)) return "";
    if (amount < 1) return `${Math.round(amount * 10) / 10}G`;
    if (amount < 2) return `${Math.floor(amount * 10) / 10}G+`;
    return `${Math.floor(amount)}G+`;
  }
  const megabytes = normalized.match(/^(\d+(?:\.\d+)?)\s*M(?:B)?$/iu);
  if (megabytes) {
    const amount = Number(megabytes[1]) / 1024;
    return Number.isFinite(amount) ? `${Math.round(amount * 10) / 10}G` : "";
  }
  return normalized.replace(/\s+/gu, "");
}
function localModelSize(model) {
  return compactModelSize(model?.localStatus?.installedSize || model?.installedSize || model?.estimatedSize);
}
function localModelBadgeDescriptors(model) {
  const deviceKey = {
    cpu: "local_model_badge_cpu",
    cpu_gpu: "local_model_badge_cpu_gpu",
    gpu_preferred: "local_model_badge_gpu_preferred",
  }[model?.deviceSupport];
  const resourceKey = {
    low: "local_model_badge_resource_low",
    medium: "local_model_badge_resource_medium",
    high: "local_model_badge_resource_high",
  }[model?.resourceLevel];
  const badges = [];
  if (resourceKey) badges.push({ key: resourceKey, kind: "resource", resourceLevel: model?.resourceLevel });
  if (deviceKey) badges.push({ key: deviceKey, kind: "hardware" });
  if (model?.supportsSpeaker || model?.supportsDiarization) {
    badges.push({ key: "local_model_badge_speaker", kind: "feature" });
  }
  if (model?.supportsWordTimestamps) badges.push({
    key: "local_model_badge_word_timestamps",
    kind: "feature",
  });
  return badges;
}
function appendLocalModelBadges(main, model) {
  const meta = document.createElement("span");
  meta.className = "local-model-list-meta";
  const size = localModelSize(model);
  if (size) {
    const sizeElement = document.createElement("span");
    sizeElement.className = "local-model-list-size";
    sizeElement.textContent = size;
    sizeElement.title = size;
    const label = main.querySelector(".local-model-list-label");
    if (label) {
      const title = document.createElement("span");
      title.className = "local-model-list-title";
      label.replaceWith(title);
      title.append(label, sizeElement);
    } else {
      meta.append(sizeElement);
    }
  }
  const container = document.createElement("span");
  container.className = "local-model-list-badges";
  localModelBadgeDescriptors(model).forEach((descriptor) => {
    const badge = document.createElement("span");
    const resourceClass = {
      low: "resource-low",
      medium: "resource-medium",
      high: "resource-high",
    }[descriptor.resourceLevel] || "";
    badge.className = `local-model-badge ${descriptor.kind}${resourceClass ? ` ${resourceClass}` : ""}`;
    badge.textContent = t(descriptor.key).replace("{size}", descriptor.size || "");
    badge.title = badge.textContent;
    container.append(badge);
  });
  if (container.childElementCount) meta.append(container);
  if (meta.childElementCount) main.append(meta);
}
function renderLocalModelList() {
  const container = $("localModelList");
  if (!container) return;
  container.replaceChildren();
  if (!isLocalProvider()) {
    container.classList.add("hidden");
    return;
  }
  const models = (provider()?.models || []).filter((model) => !model.hidden);
  container.classList.toggle("hidden", !models.length);
  const selectedId = $("model")?.value || "";
  models.forEach((model) => {
    const item = document.createElement("div");
    item.setAttribute("role", "listitem");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "local-model-list-item";
    button.classList.toggle("active", model.id === selectedId);
    const ready = Boolean(model?.localStatus?.installed);
    button.classList.toggle("ready", ready);
    button.disabled = Boolean(state.localPreparing);
    button.setAttribute("aria-pressed", String(model.id === selectedId));
    button.dataset.modelId = model.id;

    const main = document.createElement("span");
    main.className = "local-model-list-main";
    const label = document.createElement("span");
    label.className = "local-model-list-label";
    label.textContent = localizedSelectLabel("model", model);
    main.append(label);
    appendLocalModelBadges(main, model);
    const note = modelNoteText(model);
    if (note) {
      button.title = note;
      const noteElement = document.createElement("span");
      noteElement.className = "local-model-list-note";
      noteElement.title = note;
      noteElement.textContent = note;
      main.append(noteElement);
    }
    const status = document.createElement("span");
    const statusKey = localModelListStatusKey(model);
    status.className = `local-model-list-status ${ready ? "ready" : ""}`.trim();
    status.textContent = ready ? "✓" : "";
    status.setAttribute("aria-label", t(statusKey));
    status.title = t(statusKey);
    button.append(main, status);
    item.append(button);
    container.append(item);
    button.addEventListener("click", () => {
      if (button.disabled || $("model").value === model.id) return;
      $("model").value = model.id;
      $("model").dispatchEvent(new Event("change", { bubbles: true }));
    });
  });
}
function renderLocalRuntimePaths(runtime) {
  const container = $("localRuntimePaths");
  container.textContent = "";
  const entries = [
    { label: t("local_runtime_path"), path: runtime.path || "", payload: { kind: "runtime", modelId: $("model").value } },
  ].filter((entry) => entry.path);
  for (const entry of entries) {
    const line = document.createElement("span");
    line.className = "runtime-path-line";
    line.append(document.createTextNode(entry.label));
    const link = document.createElement("a");
    link.href = "#";
    link.className = "inline-link runtime-path-link";
    link.textContent = entry.path;
    link.title = t("open_folder_hint");
    link.addEventListener("click", async (event) => {
      event.preventDefault();
      const result = await bridge("open_runtime_folder", entry.payload);
      if (!result.ok) setStatus(result.detail || result.error || t("failed"));
      else setStatus(t("saved"));
    });
    line.append(link);
    container.append(line);
  }
  container.classList.toggle("hidden", !entries.length);
}
function renderLocalRuntimeInventory() {
  const button = $("toggleLocalRuntimeInventory");
  const container = $("localRuntimeInventory");
  const open = Boolean(state.localRuntimeInventoryOpen);
  button.setAttribute("aria-expanded", String(open));
  button.textContent = t(open ? "local_runtime_inventory_hide" : "local_runtime_inventory");
  container.classList.toggle("hidden", !open);
  if (!open) return;
  const signature = JSON.stringify([state.lang, state.localRuntimeInventory, state.localRuntimeInventoryError, state.config?.localRuntime]);
  if (container.dataset.renderSignature === signature) return;
  container.dataset.renderSignature = signature;
  container.replaceChildren();
  if (state.localRuntimeInventoryError) {
    const error = document.createElement("p");
    error.className = "field-error visible";
    error.textContent = state.localRuntimeInventoryError;
    container.append(error);
  }
  const inventory = state.localRuntimeInventory;
  if (!inventory) {
    if (!state.localRuntimeInventoryError) container.textContent = t("local_runtime_inventory_loading");
    return;
  }
  const meta = document.createElement("dl");
  meta.className = "runtime-inventory-meta";
  const appendMeta = (labelKey, value) => {
    const row = document.createElement("div");
    row.className = "runtime-inventory-meta-row";
    const label = document.createElement("dt");
    label.textContent = t(labelKey);
    const content = document.createElement("dd");
    content.textContent = value || t("local_runtime_unknown");
    row.append(label, content);
    meta.append(row);
  };
  const runtimeStatus = inventory.status || state.config?.localRuntime?.status || "";
  const statusKey = ({
    ready: "local_runtime_ready",
    broken: "local_runtime_broken",
    missing: "local_runtime_missing",
    checking: "local_runtime_checking",
    installing: "local_runtime_installing",
  })[runtimeStatus] || "local_runtime_unknown";
  const upgrade = localRuntimeUpgradeInfo(state.config?.localRuntime, inventory);
  const versionValue = `${t("local_runtime_installed")}: ${inventory.runtimeVersionInstalled || t("local_runtime_unknown")} · ${t("local_runtime_expected")}: ${inventory.runtimeVersionExpected || t("local_runtime_unknown")}`;
  const pythonValue = `${t("local_runtime_installed")}: ${inventory.pythonVersionInstalled || t("local_runtime_unknown")} · ${t("local_runtime_expected")}: ${inventory.pythonVersionExpected || t("local_runtime_unknown")}`;
  const installedAt = Number(inventory.installedAt || 0);
  const statusText = upgrade
    ? `${t("local_runtime_upgrade_inventory")}${state.lang === "zh" ? "：" : ": "}${upgrade.installedVersion} → ${upgrade.expectedVersion}`
    : t(statusKey);
  appendMeta("local_runtime_inventory_status", statusText);
  appendMeta("local_runtime_inventory_version", versionValue);
  appendMeta("local_runtime_inventory_python", pythonValue);
  appendMeta("local_runtime_inventory_manifest", inventory.manifestStatus || "");
  appendMeta("local_runtime_inventory_installed_at", Number.isFinite(installedAt) && installedAt > 0 ? new Date(installedAt * 1000).toLocaleString() : "");
  container.append(meta);

  const components = Array.isArray(inventory.components) ? inventory.components : [];
  const componentGroup = document.createElement("section");
  componentGroup.className = "runtime-inventory-components";
  const heading = document.createElement("h4");
  const requiredComponents = components.filter((item) => item && item.required !== false);
  const installedCount = requiredComponents.filter((item) => item.installed).length;
  heading.textContent = `${t("local_runtime_inventory_components")} (${installedCount}/${requiredComponents.length})`;
  componentGroup.append(heading);
  for (const component of components) {
    const row = document.createElement("div");
    row.className = `runtime-inventory-item ${component.installed ? "ready" : "missing"}`;
    const marker = document.createElement("span");
    marker.className = "runtime-inventory-item-marker";
    marker.textContent = component.installed ? "✓" : "×";
    const name = document.createElement("span");
    name.className = "runtime-inventory-item-name";
    name.textContent = String(component.name || t("local_runtime_unknown"));
    const itemStatus = document.createElement("span");
    itemStatus.className = "runtime-inventory-item-state";
    itemStatus.textContent = t(component.installed ? "local_runtime_component_ready" : "local_runtime_component_missing");
    row.append(marker, name, itemStatus);
    componentGroup.append(row);
  }
  if (!components.length) {
    const empty = document.createElement("p");
    empty.className = "hint";
    empty.textContent = t("local_runtime_inventory_empty");
    componentGroup.append(empty);
  }
  container.append(componentGroup);
}

function runtimeVersionParts(value) {
  const match = String(value || "").trim().match(/^v?(\d+(?:\.\d+)*)/iu);
  return match ? match[1].split(".").map((part) => Number(part)) : null;
}

function compareRuntimeVersions(left, right) {
  const leftParts = runtimeVersionParts(left);
  const rightParts = runtimeVersionParts(right);
  if (!leftParts || !rightParts) return null;
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] || 0) - (rightParts[index] || 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

function localRuntimeUpgradeInfo(runtime = state.config?.localRuntime, inventory = state.localRuntimeInventory) {
  if (!runtime || runtime.ready || runtime.status !== "broken" || !inventory) return null;
  const installedVersion = String(inventory.runtimeVersionInstalled || runtime.runtimeVersion || "").trim();
  const expectedVersion = String(inventory.runtimeVersionExpected || "").trim();
  if (compareRuntimeVersions(installedVersion, expectedVersion) !== -1) return null;
  const components = Array.isArray(inventory.components) ? inventory.components : [];
  const required = components.filter((item) => item && item.required !== false);
  return {
    installedVersion,
    expectedVersion,
    installedCount: required.filter((item) => item.installed).length,
    requiredCount: required.length,
  };
}

function formatLocalRuntimeUpgradeHint(upgrade) {
  if (!upgrade?.requiredCount) return t("local_runtime_upgrade_hint_unknown");
  const complete = upgrade.installedCount === upgrade.requiredCount;
  const key = complete ? "local_runtime_upgrade_hint_complete" : "local_runtime_upgrade_hint_incomplete";
  return t(key)
    .replaceAll("{installedCount}", String(upgrade.installedCount))
    .replaceAll("{requiredCount}", String(upgrade.requiredCount));
}

async function refreshLocalRuntimeInventory() {
  const button = $("toggleLocalRuntimeInventory");
  const requestId = (state.localRuntimeInventoryRequest || 0) + 1;
  state.localRuntimeInventoryRequest = requestId;
  if (!state.localRuntimeInventory) {
    state.localRuntimeInventoryError = "";
    renderLocalRuntimeInventory();
  }
  button.disabled = true;
  const result = await bridge("get_local_runtime_inventory");
  if (requestId !== state.localRuntimeInventoryRequest) return result;
  if (!result.ok) state.localRuntimeInventoryError = result.detail || result.error || t("failed");
  else {
    state.localRuntimeInventoryError = "";
    state.localRuntimeInventory = result.inventory || null;
  }
  button.disabled = false;
  renderLocalRuntime();
  if (Array.isArray(state.config?.alignmentModels)) renderLocalAlignmentModel();
  return result;
}

async function toggleLocalRuntimeInventory() {
  state.localRuntimeInventoryOpen = !state.localRuntimeInventoryOpen;
  renderLocalRuntimeInventory();
  if (state.localRuntimeInventoryOpen) await refreshLocalRuntimeInventory();
}

function renderLocalModelCachePathLine(runtime) {
  // 模型缓存链接跟随主页面「模型保存目录」的说明文字，不放在设置运行时区块里。
  const container = $("localModelCachePathLine");
  container.textContent = "";
  const path = runtime.modelCachePath || "";
  container.classList.toggle("hidden", !path);
  if (!path) return;
  container.append(document.createTextNode(t("local_model_cache_path")));
  const link = document.createElement("a");
  link.href = "#";
  link.className = "inline-link runtime-path-link";
  link.textContent = path;
  link.title = t("open_folder_hint");
  link.addEventListener("click", async (event) => {
    event.preventDefault();
    const result = await bridge("open_runtime_folder", { kind: "model-cache" });
    if (!result.ok) setStatus(result.detail || result.error || t("failed"));
    else setStatus(t("saved"));
  });
  container.append(link);
}
function renderOcrRuntimeHint(runtime) {
  const container = $("ocrRuntimeHint");
  container.replaceChildren();
  const detail = runtimeHintText(runtime, "ocr_runtime_ready", "settings_ocr_hint");
  if (detail) appendMessageText(container, detail);
  if (!runtime.path) return;
  if (detail) container.append(document.createElement("br"));
  container.append(document.createTextNode(`${t("ocr_runtime_path")}: `));
  const link = document.createElement("a");
  link.href = "#";
  link.className = "inline-link runtime-path-link";
  link.textContent = runtime.path;
  link.title = t("open_folder_hint");
  link.addEventListener("click", async (event) => {
    event.preventDefault();
    const result = await bridge("open_runtime_folder", { kind: "ocr-runtime" });
    if (!result.ok) setStatus(result.detail || result.error || t("failed"));
    else setStatus(t("saved"));
  });
  container.append(link);
}
function renderLocalRuntimeHint(runtime) {
  const container = $("localRuntimeHint");
  container.replaceChildren();
  const upgrade = localRuntimeUpgradeInfo(runtime);
  if (upgrade) {
    container.textContent = formatLocalRuntimeUpgradeHint(upgrade);
    return;
  }
  if (runtime.ready || runtime.status === "ready") {
    container.append(document.createTextNode(t("local_runtime_ready_prefix")));
    const link = document.createElement("button");
    link.type = "button";
    link.className = "inline-link";
    link.textContent = t("local_runtime_ready_link");
    link.addEventListener("click", () => {
      openSettings("localAsrModelSettingsSection");
      void refreshLocalModels();
      void refreshAlignmentModels();
    });
    container.append(link, document.createTextNode(t("local_runtime_ready_suffix")));
    return;
  }
  const detail = runtimeHintText(runtime, "local_runtime_ready_hint", "local_runtime_hint");
  if (detail) appendMessageText(container, detail);
}
function renderLocalRuntime() {
  const runtime = state.config.localRuntime || {};
  const installing = state.localRuntimeInstalling || runtime.status === "installing";
  const upgrade = localRuntimeUpgradeInfo(runtime);
  const key = installing ? "local_runtime_installing" : ({ ready: "local_runtime_ready", broken: "local_runtime_broken", missing: "local_runtime_missing", checking: "local_runtime_checking", installing: "local_runtime_installing" }[runtime.status] || "local_runtime_missing");
  renderLocalRuntimePaths(runtime);
  renderLocalModelCachePathLine(runtime);
  const target = $("localRuntimeStatus");
  // 实时流水只保留在进度条下方的 ProgressMessage 行，避免上下双显同一句。
  target.replaceChildren();
  if (upgrade) {
    target.append(document.createTextNode("⚠️ "));
    const heading = document.createElement("strong");
    heading.textContent = `${t("local_runtime_upgrade_required")}${state.lang === "zh" ? "：" : ": "}${upgrade.installedVersion} → ${upgrade.expectedVersion}`;
    target.append(heading);
  } else {
    target.textContent = t(key);
  }
  target.className = `local-status ${installing ? "warn" : (runtime.ready ? "ready" : "warn")}`;
  // 高级选项里的检测结果行与 Runtime 面板状态保持一致。
  const checkStatus = $("localRuntimeCheckStatus");
  checkStatus.textContent = target.textContent;
  checkStatus.className = target.className;
  renderLocalRuntimeHint(runtime);
  $("localRuntimePath").value = runtime.path || $("localRuntimePath").value || "";
  $("localModelCachePath").value = state.config.modelCacheRoot || runtime.modelCachePath || $("localModelCachePath").value || "";
  const button = $("installLocalRuntime");
  button.disabled = false;
  button.classList.toggle("hidden", !installing && runtime.status === "ready");
  button.textContent = installing || runtime.status === "installing" ? t("local_runtime_cancel") : (upgrade ? t("local_runtime_upgrade_action") : (runtime.status === "missing" ? t("local_runtime_install") : t("local_runtime_repair")));
  renderStopping("runtime");
  $("refreshLocalRuntime").disabled = installing;
  $("localRuntimeProgress").classList.toggle("hidden", !installing);
  renderLocalRuntimeProgress();
  renderLocalRuntimeInventory();
}
function runtimeInstallMessage(event) {
  const key = { bootstrap: "runtime_phase_prepare", dependencies: "runtime_phase_dependencies",
    download: "runtime_phase_download", cached: "runtime_phase_cached",
    install: "runtime_phase_install", verify: "runtime_phase_verify" }[event.stage];
  return key ? [t(key), event.message].filter(Boolean).join(" · ") : (event.message || "");
}
function renderRuntimeProgressBar(bar, percent) {
  const measured = Number.isFinite(percent);
  bar.parentElement.classList.toggle("indeterminate", !measured);
  bar.style.width = measured ? `${Math.max(0, Math.min(100, percent))}%` : "";
}
function renderLocalRuntimeProgress() {
  renderRuntimeProgressBar($("localRuntimeProgressBar"), state.localRuntimeProgress);
  $("localRuntimeProgressMessage").textContent = state.localRuntimeProgressMessage || "";
}
function renderOcrRuntime() {
  const runtime = state.config?.ocrRuntime || {};
  const installing = state.ocrRuntimeInstalling || runtime.status === "installing";
  const key = installing ? "ocr_runtime_installing" : ({ ready: "ocr_runtime_ready", broken: "ocr_runtime_broken", missing: "ocr_runtime_missing", checking: "ocr_runtime_checking", installing: "ocr_runtime_installing" }[runtime.status] || "ocr_runtime_missing");
  const target = $("ocrRuntimeStatus");
  // 与 localRuntime 一致：状态行固定文案，实时流水只在进度条下方。
  target.textContent = t(key);
  target.className = `local-status ${installing ? "warn" : (runtime.ready ? "ready" : "warn")}`;
  $("ocrRuntimePath").value = runtime.path || $("ocrRuntimePath").value || "";
  renderOcrRuntimeHint(runtime);
  const button = $("installOcrRuntime");
  button.disabled = false;
  button.classList.toggle("hidden", !installing && runtime.status === "ready");
  button.textContent = installing || runtime.status === "installing" ? t("ocr_runtime_cancel") : (runtime.status === "missing" ? t("ocr_runtime_install") : t("ocr_runtime_repair"));
  renderStopping("ocr");
  $("refreshOcrRuntime").disabled = installing;
  const progress = $("ocrRuntimeProgress");
  progress.classList.toggle("hidden", !installing);
  renderRuntimeProgressBar($("ocrRuntimeProgressBar"), state.ocrRuntimeProgress);
  $("ocrRuntimeProgressMessage").textContent = state.ocrRuntimeProgressMessage || "";
  window.MAWLauncher?.onOcrRuntimeChanged?.();
}
async function refreshOcrRuntime() {
  const requestId = ++ocrRuntimeRequest;
  const result = await bridge("get_ocr_runtime");
  if (requestId !== ocrRuntimeRequest) return result;
  if (!result.ok) { applyErrorResult(result); return result; }
  state.config.ocrRuntime = result;
  state.config.ocrModels = result.models || state.config.ocrModels || [];
  renderOcrRuntime();
  return result;
}
async function saveOcrRuntimePath(path) {
  const requestId = ++ocrRuntimeRequest;
  const value = String(path || "").trim();
  const result = await bridge("save_ocr_settings", { runtimePath: value });
  if (requestId !== ocrRuntimeRequest) return result;
  if (!result.ok) {
    applyErrorResult(result);
    return result;
  }
  state.config.ocrRuntime = result.runtime || state.config.ocrRuntime || {};
  state.config.ocrRuntime.path = result.runtimePath || value;
  renderOcrRuntime();
  setError("ocrRuntimePath", "");
  setStatus(t("saved"));
  return result;
}
async function saveLocalRuntimePath(path) {
  const requestId = ++localRuntimeRequest;
  const value = String(path || "").trim();
  if (value && /[^\x00-\x7F]/.test(value)) {
    setError("localRuntimePath", errText("local_runtime_path_non_ascii", ""));
    return { ok: false, field: "localRuntimePath", code: "local_runtime_path_non_ascii" };
  }
  const result = await bridge("save_local_settings", { runtimePath: value });
  if (requestId !== localRuntimeRequest) return result;
  if (!result.ok) { applyErrorResult(result); return result; }
  state.config.localRuntime = result.runtime || state.config.localRuntime || {};
  renderLocalRuntime();
  if (isLocalProvider()) void refreshLocalModels();
  void refreshAlignmentModels();
  setError("localRuntimePath", "");
  setStatus(t("saved"));
  return result;
}
function renderLocalModelStatus() {
  syncCacheInventorySelection();
  const entry = $("localModelSettingsEntry");
  const settingsSection = $("localAsrModelSettingsSection");
  if (!isLocalProvider()) {
    $("model").disabled = keySavePending;
    entry?.classList.add("hidden");
    settingsSection?.classList.add("hidden");
    renderLocalModelList();
    renderLocalAlignmentModel();
    return;
  }
  entry?.classList.remove("hidden");
  settingsSection?.classList.remove("hidden");
  renderLocalModelList();
  queuePreparePlanRefresh();
  const status = localStatus();
  const preparing = state.localPreparing;
  const target = $("localModelStatus");
  const optionalFireRedPunc = isFireRedModel() && status.ctcReady && !status.puncReady;
  const key = optionalFireRedPunc ? "local_firered_punc_optional" : (status.status === "installed" && status.path ? "local_path_selected" : ({ installed: "local_installed", partial: "local_partial", runtime_missing: "local_runtime_missing", path_invalid: "local_model_path_invalid", path_mismatch: "local_model_path_mismatch", missing: "local_missing", checking: "local_checking" }[status.status] || "local_missing"));
  // 目录类失败把后端的具体原因一并展示，帮助用户识别「选了 runtime 根目录」。
  const pathProblemDetail = !preparing && (status.status === "path_invalid" || status.status === "path_mismatch") && status.detail
    ? `${state.lang === "zh" ? "：" : ": "}${status.detail}`
    : "";
  // 与 runtime 面板一致：preparing 状态行固定"正在准备"文案，实时流水只在进度条下方。
  target.textContent = "";
  if (!preparing && status.status === "runtime_missing") {
    renderLocalRuntimeMissingHint(target);
  } else {
    target.textContent = t(preparing ? "local_prepare_running" : key) + pathProblemDetail;
  }
  target.className = `local-status ${preparing ? "warn" : (status.status === "installed" ? "ready" : "warn")}`;
  $("localModelPath").value = status.path || $("localModelPath").value || "";
  const clearButton = $("clearLocalModelPath");
  if (clearButton) clearButton.disabled = !String((state.localModelPaths || {})[selectedModel()?.id] || "").trim();
  const canPrepare = Boolean(status.canPrepare) && !preparing;
  const button = $("prepareLocalModel");
  button.disabled = preparing ? false : !canPrepare;
  button.classList.toggle("hidden", !preparing && !canPrepare);
  button.textContent = preparing ? t("local_prepare_cancel") : (optionalFireRedPunc ? t("local_prepare_optional") : (status.status === "installed" ? t("local_prepare_again") : t("local_prepare")));
  renderStopping("model");
  $("model").disabled = preparing;
  $("localModelProgress").classList.toggle("hidden", !preparing);
  renderLocalModelProgress();
  renderLocalAlignmentModel();
}

// Track each independent task only for the current Launcher session. A cache heartbeat
// is not download activity; opaque SDKs do not tell us whether the network stalled.
const downloadTasks = {
  model: { button: "prepareLocalModel" }, alignment: { button: "prepareAlignmentModel" },
  runtime: { button: "installLocalRuntime" }, ocr: { button: "installOcrRuntime" },
};
const downloadFailureKinds = {
  local_prepare_failed: "model", alignment_prepare_failed: "alignment",
  local_runtime_install_failed: "runtime", ocr_runtime_install_failed: "ocr",
};
function downloadTarget(kind) {
  const cache = state.config?.modelCacheRoot || "";
  if (kind === "model") return JSON.stringify([$("provider").value, $("model").value, $("localModelPath").value.trim(), $("localDevice").value, cache]);
  if (kind === "alignment") return JSON.stringify([state.alignmentModelManagementId, state.alignmentModelPaths?.[state.alignmentModelManagementId] || "", cache]);
  if (kind === "runtime") return JSON.stringify([localRuntimeModelId(), $("localRuntimePath").value.trim(), cache]);
  return $("ocrRuntimePath").value.trim();
}
function clearDownloadWait(kind) {
  const task = downloadTasks[kind];
  clearTimeout(task.timer);
  task.activity = null;
  $(task.button + "Wait").classList.add("hidden");
}
function observeDownload(kind, event) {
  const task = downloadTasks[kind];
  if (task.cancelling || event.kind === "cache") return;
  const measured = kind === "alignment" || ["file", "files", "transfer"].includes(event.kind) || event.stage === "download";
  if (!measured) { clearDownloadWait(kind); return; }
  const activity = JSON.stringify([event.kind, event.phase, event.source, event.component, event.currentBytes, event.filesReady, event.message]);
  if (task.activity === activity) return;
  clearDownloadWait(kind);
  task.activity = activity;
  task.timer = setTimeout(() => {
    const hint = $(task.button + "Wait");
    hint.textContent = t(kind === "alignment" ? "alignment_waiting" : "download_wait_hint");
    hint.classList.remove("hidden");
  }, 30000);
}
function finishDownload(kind, settled = false) {
  if (settled && state.errorReport?.downloadKind === kind && downloadTasks[kind].target !== undefined
    && state.errorReport.downloadTarget === downloadTasks[kind].target) hideErrorNotice();
  clearDownloadWait(kind);
  clearInterval(downloadTasks[kind].elapsedTimer);
  downloadTasks[kind].started = undefined;
  downloadTasks[kind].alignmentRun = undefined;
  if (kind === "alignment") state.alignmentProgress = null;
  downloadTasks[kind].target = undefined;
  downloadTasks[kind].cancelling = false;
}
function startDownload(kind) {
  finishDownload(kind);
  downloadTasks[kind].target = downloadTarget(kind);
  if (kind === "alignment") {
    downloadTasks[kind].alignmentRun = Symbol();
    downloadTasks[kind].started = Date.now();
    downloadTasks[kind].elapsedTimer = setInterval(renderAlignmentModelProgress, 1000);
    observeDownload(kind, { kind: "phase", phase: "starting" });
  }
}
async function stopDownload(kind, method, render) {
  const task = downloadTasks[kind];
  if (task.cancelling) return;
  const alignmentRun = task.alignmentRun;
  task.cancelling = true;
  clearDownloadWait(kind);
  render();
  const result = await bridge(method);
  if (kind === "alignment" && (!alignmentRun || alignmentRun !== task.alignmentRun || !state.alignmentPreparing)) return;
  if (!result.ok || result.cancelling === false) {
    task.cancelling = false;
    if (kind === "alignment") observeDownload(kind, state.alignmentProgress || {kind: "phase", phase: "waiting"});
    if (!result.ok) applyErrorResult(result);
    render();
  }
}
function renderStopping(kind) {
  const task = downloadTasks[kind];
  if (task.cancelling) {
    const button = $(task.button);
    button.textContent = t("download_cancelling");
    button.disabled = true;
  }
}
function retryDownload(report) {
  const kind = report?.downloadKind;
  const task = downloadTasks[kind];
  if (!task) return;
  const button = $(task.button);
  const active = { model: state.localPreparing, alignment: state.alignmentPreparing,
    runtime: localRuntimeIsInstalling(), ocr: state.ocrRuntimeInstalling || state.config?.ocrRuntime?.status === "installing" };
  if (active[kind] || task.cancelling || button.disabled || button.classList.contains("hidden") || report.downloadTarget !== downloadTarget(kind)) {
    setStatus(t("download_retry_changed"));
    $("errorNoticeAction").classList.add("hidden");
    return;
  }
  hideErrorNotice();
  button.click();
}

function transferPercent(event) {
  const { currentBytes, totalBytes } = event;
  return event.kind === "transfer" && Number.isSafeInteger(currentBytes) && currentBytes >= 0
    && Number.isSafeInteger(totalBytes) && totalBytes > 0 && currentBytes <= totalBytes
    ? 100 * currentBytes / totalBytes : null;
}

function modelProgressSize(bytes) {
  const index = bytes > 0 ? Math.max(0, Math.min(3, Math.floor(Math.log2(bytes) / 10))) : 0;
  return `${Number((bytes / (1024 ** index)).toFixed(index ? 1 : 0))} ${["B", "KiB", "MiB", "GiB"][index]}`;
}

function formatModelProgress(event) {
  const prefix = [event.source, event.component].filter(Boolean).join(" · ");
  if (event.kind === "transfer" && Number.isSafeInteger(event.currentBytes) && event.currentBytes >= 0) {
    const percent = transferPercent(event);
    return `${prefix} · ${t("model_progress_downloaded")} ${modelProgressSize(event.currentBytes)}`
      + (percent === null ? "" : ` / ${modelProgressSize(event.totalBytes)} (${Math.floor(percent)}%)`)
      + (Number.isSafeInteger(event.bytesPerSecond) && event.bytesPerSecond > 0 ? ` · ${modelProgressSize(event.bytesPerSecond)}/s` : "");
  }
  if (event.kind === "phase" && ["fallback", "extract", "verify", "connect", "check_cache", "cached"].includes(event.phase)) {
    return [t("download_phase_" + event.phase), prefix].filter(Boolean).join(" · ");
  }
  if (event.kind === "file") return `${event.source} · ${t("model_progress_file")} ${event.component}`;
  if (event.kind === "files" && Number.isSafeInteger(event.filesReady)) {
    return `${prefix} · ${t("model_progress_files_ready")} ${event.filesReady}`
      + (event.totalFiles > 0 ? ` / ${event.totalFiles}` : "");
  }
  if (event.kind === "cache" && Number.isSafeInteger(event.cacheBytes)) {
    return `${t("model_progress_cache")} ${modelProgressSize(event.cacheBytes)} · ${t("model_progress_elapsed")} ${event.elapsed}`;
  }
  return event.message || "";
}

function renderLocalModelProgress() {
  const percent = transferPercent(state.localProgress || {});
  const track = $("localModelProgressTrack");
  track.classList.toggle("indeterminate", percent === null);
  if (percent === null) track.removeAttribute("aria-valuenow");
  else track.setAttribute("aria-valuenow", String(Math.floor(percent)));
  $("localModelProgressBar").style.width = percent === null ? "" : `${percent}%`;
  $("localModelProgressMessage").textContent = [state.localProgressMessage, state.localCacheProgressMessage].filter(Boolean).join(" · ");
}

function renderLocalRuntimeMissingHint(target) {
  target.textContent = "";
  target.append(document.createTextNode(t("local_runtime_missing")));
  target.append(document.createTextNode(state.lang === "zh" ? "，" : ", "));
  target.append(document.createTextNode(t("local_runtime_configure_prefix")));
  const configure = document.createElement("button");
  configure.type = "button";
  configure.className = "inline-link";
  configure.textContent = t("local_runtime_configure");
  configure.addEventListener("click", () => {
    openSettings("localRuntimePanel");
    void refreshLocalRuntime();
  });
  target.append(configure);
  target.append(document.createTextNode(t("local_runtime_configure_suffix")));
}

function alignmentModelLabel(model) {
  const id = String(model?.id || model?.modelId || "");
  if (state.lang === "en") {
    if (id === "qwen3-forced-aligner-0.6b") return "Qwen3-ForcedAligner 0.6B";
    if (id === "firered-asr2-ctc") return "FireRedASR2";
  }
  return model?.label || model?.modelRef || id;
}

function modelProvidesWordTimestamps(model = selectedModel()) {
  if (model?.supportsWordTimestamps !== undefined) return Boolean(model.supportsWordTimestamps);
  return ["qwen3-asr-local", "firered-asr2-ctc-local", "whisper-large-v3-local"].includes(model?.id);
}

function renderAlignmentModelOptions(select, models, selected) {
  select.textContent = "";
  select.add(new Option(t("alignment_model_none"), ""));
  models.forEach((model) => {
    const suffix = model.estimatedSize ? ` · ${model.estimatedSize}` : "";
    select.add(new Option(`${alignmentModelLabel(model)}${suffix}`, model.id));
  });
  select.value = selected;
}

function alignmentModelMissing(model) {
  return model?.installed === false && ["missing", "runtime_missing"].includes(model.status);
}

function alignmentModelStatus(model) {
  const preparing = state.alignmentPreparing === model.id;
  const runtimeReady = model.runtimeAvailable === undefined
    ? Boolean(state.config.localRuntime?.ready)
    : Boolean(model.runtimeAvailable);
  const packages = Array.isArray(model.runtimePackages) ? model.runtimePackages : [];
  const components = Array.isArray(state.localRuntimeInventory?.components) ? state.localRuntimeInventory.components : [];
  const componentByName = new Map(components.map((component) => [component.name, component]));
  const packageStates = packages.map((name) => componentByName.get(name));
  const inventoryCoversPackages = packages.length > 0 && packageStates.every(Boolean);
  const dependenciesMissing = inventoryCoversPackages
    ? packageStates.some((component) => !component.installed)
    : !runtimeReady;
  const statusKey = preparing
    ? "alignment_model_preparing"
    : (model.installed === true ? "alignment_model_ready" : model.status === "path_invalid" ? "alignment_model_missing" : alignmentModelMissing(model) ? "alignment_model_missing" : "alignment_model_checking");
  return { preparing, runtimeReady, dependenciesMissing, statusKey };
}

function appendAlignmentModelDependencyStatus(target) {
  target.append(document.createTextNode(` · ${t("alignment_model_dependencies_missing")} · `));
  const configure = document.createElement("button");
  configure.type = "button";
  configure.className = "inline-link";
  configure.textContent = t("local_runtime_configure");
  configure.addEventListener("click", () => {
    openSettings("localRuntimePanel");
    void refreshLocalRuntime();
  });
  target.append(configure);
}

function renderAlignmentModelStatus(target, model, status) {
  target.replaceChildren();
  const statusText = target.id !== "localAlignmentModelStatus" && status.preparing && state.alignmentProgressMessage
    ? state.alignmentProgressMessage
    : t(status.statusKey);
  target.append(document.createTextNode(statusText));
  if (!status.preparing && model.status === "path_invalid" && model.detail) target.append(document.createTextNode(` · ${model.detail}`));
  if (!status.preparing && model.status !== "checking" && status.dependenciesMissing) {
    appendAlignmentModelDependencyStatus(target);
  }
}

function renderRecognitionAlignmentModel(models) {
  const field = $("recognitionAlignmentModelField");
  const select = $("recognitionAlignmentModel");
  const statusTarget = $("recognitionAlignmentModelStatus");
  if (!field || !select || !statusTarget) return;
  const needsAlignmentModel = isLocalProvider() && !modelProvidesWordTimestamps();
  field.classList.toggle("hidden", !needsAlignmentModel);
  if (!needsAlignmentModel) {
    renderAlignmentModelOptions(select, models, "");
    select.disabled = true;
    statusTarget.textContent = "";
    statusTarget.className = "hint";
    return;
  }
  const selected = models.some((model) => model.id === state.alignmentModelSelection) ? state.alignmentModelSelection : "";
  renderAlignmentModelOptions(select, models, selected);
  select.disabled = Boolean(state.localPreparing || state.alignmentPreparing);
  const model = models.find((item) => item.id === selected);
  if (!model) {
    statusTarget.textContent = "";
    statusTarget.className = "hint";
    return;
  }
  const status = alignmentModelStatus(model);
  const { preparing, runtimeReady } = status;
  renderAlignmentModelStatus(statusTarget, model, status);
  statusTarget.className = `hint ${model.installed && runtimeReady && !preparing ? "success" : ""}`;
}

let explicitAlignmentModelId = "";
function selectAlignmentModelForManagement(id) {
  explicitAlignmentModelId = id;
  if (state.alignmentModelManagementId === id) return false;
  state.alignmentModelManagementId = id;
  return true;
}

function renderLocalAlignmentModelList(models) {
  const container = $("localAlignmentModelList");
  if (!container) return;
  container.replaceChildren();
  container.classList.toggle("hidden", !models.length);
  const selectedId = state.alignmentModelManagementId;
  models.forEach((model) => {
    const item = document.createElement("div");
    item.setAttribute("role", "listitem");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "local-model-list-item";
    button.classList.toggle("active", model.id === selectedId);
    const { preparing, runtimeReady, dependenciesMissing, statusKey } = alignmentModelStatus(model);
    const ready = Boolean(model.installed && runtimeReady && !preparing);
    button.classList.toggle("ready", ready);
    button.disabled = Boolean(state.alignmentPreparing);
    button.setAttribute("aria-pressed", String(model.id === selectedId));
    button.dataset.modelId = model.id;

    const main = document.createElement("span");
    main.className = "local-model-list-main";
    const label = document.createElement("span");
    label.className = "local-model-list-label";
    label.textContent = alignmentModelLabel(model);
    main.append(label);
    appendLocalModelBadges(main, model);
    const note = model.note || model.modelRef || "";
    if (note) {
      button.title = note;
      const noteElement = document.createElement("span");
      noteElement.className = "local-model-list-note";
      noteElement.title = note;
      noteElement.textContent = note;
      main.append(noteElement);
    }
    const status = document.createElement("span");
    status.className = `local-model-list-status ${ready ? "ready" : (dependenciesMissing && !preparing ? "dependency-missing" : "")}`.trim();
    status.textContent = t(statusKey);
    if (!preparing && model.status !== "checking" && dependenciesMissing) {
      status.append(document.createTextNode(` · ${t("alignment_model_dependencies_missing")}`));
    }
    status.setAttribute("aria-label", status.textContent);
    status.title = status.textContent;
    button.append(main, status);
    item.append(button);
    container.append(item);
    button.addEventListener("click", () => {
      if (!button.disabled && selectAlignmentModelForManagement(model.id)) renderLocalAlignmentModel();
    });
  });
}

function renderLocalAlignmentModel() {
  const button = $("prepareAlignmentModel");
  const statusTarget = $("localAlignmentModelStatus");
  if (!button || !statusTarget) return;
  const section = $("alignmentModelSettingsSection");
  const models = Array.isArray(state.config?.alignmentModels) ? state.config.alignmentModels : [];
  section?.classList.remove("hidden");
  const selected = models.some((model) => model.id === state.alignmentModelManagementId)
    ? state.alignmentModelManagementId
    : (models.find(alignmentModelMissing) || models[0])?.id || "";
  state.alignmentModelManagementId = selected;
  $("localModelCachePath").disabled = $("pickLocalModelCachePath").disabled = Boolean(state.alignmentPreparing || savingModelCache);
  renderLocalAlignmentModelList(models);
  const model = models.find((item) => item.id === selected);
  if (!model) {
    $("localAlignmentModelDetails").classList.add("hidden");
    statusTarget.textContent = "";
    statusTarget.className = "local-status warn";
    button.disabled = true;
    button.classList.add("hidden");
    renderRecognitionAlignmentModel(models);
    return;
  }
  const status = alignmentModelStatus(model);
  const { preparing, runtimeReady } = status;
  renderAlignmentModelStatus(statusTarget, model, status);
  statusTarget.className = `local-status ${model.installed && runtimeReady && !preparing ? "ready" : "warn"}`;
  $("localAlignmentModelDetails").classList.remove("hidden");
  const missing = alignmentModelMissing(model);
  button.classList.toggle("hidden", !preparing && !missing);
  button.disabled = !preparing && (!runtimeReady || !missing || savingModelCache || state.alignmentPathSaving);
  button.textContent = t(preparing ? "alignment_model_cancel" : "alignment_model_download");
  renderAlignmentModelDetails(model);
  renderAlignmentModelProgress();
  renderStopping("alignment");
  renderRecognitionAlignmentModel(models);
}
async function refreshLocalRuntime() {
  const requestId = ++localRuntimeRequest;
  const statusRequestId = ++localStatusRequest;
  const modelId = localRuntimeModelId();
  const result = await bridge("get_local_runtime", { modelId });
  if (requestId !== localRuntimeRequest || statusRequestId !== localStatusRequest || localRuntimeModelId() !== modelId) return result;
  if (!result.ok) { applyErrorResult(result); return result; }
  state.config.localRuntime = result;
  renderLocalRuntime();
  renderLocalAlignmentModel();
  if (result.status === "broken") void refreshLocalRuntimeInventory();
  else if (state.localRuntimeInventoryOpen) void refreshLocalRuntimeInventory();
  return result;
}
async function refreshLocalModels() {
  if (!isLocalProvider()) return;
  const requestId = ++localModelsRequest;
  const statusRequestId = ++localStatusRequest;
  const modelId = $("model").value;
  const modelPath = $("localModelPath").value.trim();
  const result = await bridge("get_local_models", { modelId, modelPath, modelPaths: { ...state.localModelPaths } });
  if (requestId !== localModelsRequest || statusRequestId !== localStatusRequest || !isLocalProvider() || $("model").value !== modelId || $("localModelPath").value.trim() !== modelPath) return result;
  if (!result.ok) { applyErrorResult(result); return result; }
  if (result.runtime) {
    state.config.localRuntime = result.runtime;
  }
  const models = result.models || [];
  models.forEach((item) => { const local = provider().models.find((model) => model.id === item.id); if (local && item.localStatus) local.localStatus = item.localStatus; });
  renderLocalModelStatus();
  renderLocalRuntime();
  if (result.runtime && (result.runtime.status === "broken" || state.localRuntimeInventoryOpen)) {
    void refreshLocalRuntimeInventory();
  }
  return result;
}
async function refreshAlignmentModels() {
  const requestId = ++alignmentModelsRequest;
  const result = await bridge("get_alignment_models");
  if (requestId !== alignmentModelsRequest) return result;
  if (!result.ok) {
    appendLog(`[alignment models] ${result.detail || result.error || "failed to inspect models"}`);
    return result;
  }
  if (Array.isArray(result.models) && result.models.length) {
    state.config.alignmentModels = result.models;
    const missing = result.models.filter(alignmentModelMissing);
    // 自动定位缺失项仅用于尚未手选的列表。异步回包也要尊重刚刚点击的条目。
    if (!result.models.some(model => model.id === explicitAlignmentModelId)) {
      explicitAlignmentModelId = "";
      if (!state.alignmentPreparing && missing.length === 1) state.alignmentModelManagementId = missing[0].id;
    }
  }
  if (typeof result.modelCacheRoot === "string") state.config.modelCacheRoot = result.modelCacheRoot;
  // Alignment uses the default runtime. Its per-model runtimeAvailable must not
  // replace the active recognizer's independent runtime (for example, MOSS).
  renderLocalAlignmentModel();
  window.MAWLauncher?.onAlignmentModelsChanged?.();
  return result;
}
function syncLocalModelPath(model) {
  if (!isLocalProvider()) return;
  // 条目只由输入与目录选择事件实时更新；切换时不回写输入框值——
  // 程序性填充（扫描回显）若被写回，会撤销用户「删空回到自动发现」的选择。
  $("localModelPath").value = state.localModelPaths[model.id] || "";
  state.localModelId = model.id;
  setError("localModelPath", "");
}
let savingModelCache = false;
async function saveLocalModelCache(path) {
  if (savingModelCache || state.alignmentPreparing) return;
  savingModelCache = true;
  alignmentModelsRequest++;
  localRuntimeRequest++;
  localModelsRequest++;
  renderLocalAlignmentModel();
  try {
    return await persistLocalModelCache(path);
  } finally {
    savingModelCache = false;
    renderLocalAlignmentModel();
  }
}
async function persistLocalModelCache(path) {
  const value = String(path || "").trim();
  const result = await bridge("save_settings", { providerId: "local", modelId: $("model").value, apiKey: "", guiLang: state.lang, modelCacheRoot: value });
  if (!result.ok) {
    applyErrorResult(result);
    setStatus(errText(result.code, result.detail || result.error));
    return result;
  }
  // 保存期间可能又启动了旧目录的查询，保存完成时也需使这些结果失效。
  alignmentModelsRequest++;
  state.config.modelCacheRoot = result.modelCacheRoot ?? value;
  state.config.alignmentModels = (state.config.alignmentModels || []).map(model => ({
    ...model, installed: false, status: "checking", path: "",
  }));
  renderLocalAlignmentModel();
  window.MAWLauncher?.onAlignmentModelsChanged?.();
  await refreshLocalModels();
  await refreshAlignmentModels();
  setError("localModelCachePath", "");
  setStatus(t("saved"));
  return result;
}

function renderAlignmentModelProgress() {
  const active = Boolean(state.alignmentPreparing);
  $("alignmentModelProgress").classList.toggle("hidden", !active);
  if (!active) return;
  const percent = transferPercent(state.alignmentProgress || {});
  const track = $("alignmentModelProgressTrack");
  track.classList.toggle("indeterminate", percent === null);
  if (percent === null) track.removeAttribute("aria-valuenow");
  else track.setAttribute("aria-valuenow", String(Math.floor(percent)));
  $("alignmentModelProgressBar").style.width = percent === null ? "" : `${percent}%`;
  $("alignmentModelProgressMessage").textContent = state.alignmentProgressMessage;
  const seconds = Math.max(0, Math.floor((Date.now() - (downloadTasks.alignment.started || Date.now())) / 1000));
  $("alignmentModelElapsed").textContent = `${t("model_progress_elapsed")} ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function renderAlignmentModelDetails(model) {
  const paths = state.alignmentModelPaths || {};
  const busy = Boolean(state.alignmentPreparing || state.alignmentPathSaving);
  const input = $("alignmentModelPath");
  if (document.activeElement !== input) input.value = paths[model.id] || "";
  for (const id of ["alignmentModelPath", "pickAlignmentModelPath", "refreshAlignmentModels"]) $(id).disabled = busy;
  $("clearAlignmentModelPath").disabled = busy || !paths[model.id];
  const location = model.path || paths[model.id] || state.config?.modelCacheRoot || "";
  $("alignmentModelLocation").textContent = location ? `${t(model.path || paths[model.id] ? "alignment_location" : "alignment_cache_location")}: ${location}` : "";
  const qwen = model.id === "qwen3-forced-aligner-0.6b";
  $("alignmentModelInstructions").textContent = t(qwen ? "alignment_manual_qwen" : "alignment_manual_firered");
  const links = qwen ? [
    ["Hugging Face", "https://huggingface.co/Qwen/Qwen3-ForcedAligner-0.6B/tree/main"],
    ["ModelScope", "https://www.modelscope.cn/models/qwen/Qwen3-ForcedAligner-0.6B"],
  ] : [["GitHub", "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25.tar.bz2"]];
  $("alignmentModelDownloadLinks").replaceChildren();
  for (const [label, url] of links) {
    const link = document.createElement("button");
    link.type = "button"; link.className = "inline-link"; link.textContent = label;
    link.addEventListener("click", () => bridge("open_url", { url }));
    $("alignmentModelDownloadLinks").append(link);
  }
}
