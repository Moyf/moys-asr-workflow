// 识别预设管理：字段收集/应用、预设库 CRUD 与管理面板。

const ASR_PRESET_TEXT_FIELDS = [
  "localDevice", "fireRedPunc", "recognitionAlignmentModel", "language", "promptContext",
  "qwenAudioHotwordsMode", "qwenAudioHotwords", "qwenAudioHotwordsFile",
  "qwenAudioHotwordWeight", "sonioxContextGeneral", "sonioxContextTerms",
  "sonioxContextTranslationTerms", "openaiKeywords", "mossKeyterms",
  "maxLen", "minLen", "maxWords", "minWords", "gapSplit",
];
const ASR_PRESET_BOOL_FIELDS = ["speakerColors", "generateSpectral", "generateKeyframes", "generateThumbnails", "debugRaw", "testRun", "qwenAudioKeepDialect"];
const ASR_SHARED_PROMPT_INPUTS = ["openaiPrompt", "qwenAudioContext", "sonioxContextText"];
let presetLanguage = null;
let currentAsrPreset = { name: "", snapshot: null };
const presetManager = { items: [], selectedName: "", previousFocus: null, previewOptions: null, previewRequest: 0 };
function presetMessage(key, values = {}) {
  return Object.entries(values).reduce((message, [name, value]) => message.replaceAll(`{${name}}`, String(value)), t(key));
}
function localizedPresetError(detail, result) {
  if (result?.messageId?.startsWith("system.")) return errText(result.code, detail, result);
  const message = String(detail || "");
  if (state.lang !== "zh") return message;
  if (/unsupported preset format/iu.test(message)) return "预设格式不受支持。";
  if (/invalid preset field/iu.test(message)) return "预设内容字段无效。";
  if (/not a regular file|symbolic links are not supported/iu.test(message)) return "预设不是普通文件，或使用了不支持的符号链接。";
  if (/too large/iu.test(message)) return "预设文件过大。";
  if (/preset name.*(empty|long|characters|valid)/iu.test(message)) return "预设名称为空、过长或包含不支持的文件名字符。";
  if (/preset not found/iu.test(message)) return "找不到所选预设。";
  if (/already exists|name conflicts/iu.test(message)) return "预设名称已存在，请使用其他名称。";
  if (/not a directory|folder does not exist|both preset paths must be directories/iu.test(message)) return "预设库文件夹不存在或不是文件夹。";
  if (/permission|access is denied|read-only/iu.test(message)) return "没有权限访问预设库文件夹。";
  if (/json|decode|expecting value/iu.test(message)) return "JSON 文件损坏或无法读取。";
  return message;
}
function copyPresetOptions(options) { return JSON.parse(JSON.stringify(options)); }
function stablePresetString(options) { return JSON.stringify(options, Object.keys(options).sort()); }
function currentModelBinding() {
  return {
    providerId: $("provider").value,
    modelId: $("model").value,
    custom: isCustomOpenAiModel() ? $("openaiModel").value.trim() : "",
  };
}
function bindingLabel(binding) {
  const service = state.config.providers.find(item => item.id === binding.providerId);
  const model = service?.models.find(item => item.id === binding.modelId);
  const label = service ? localizedSelectLabel("provider", service) : binding.providerId;
  return [...new Set([label, binding.custom || model?.label || binding.modelId])].join(" · ");
}
function matchesCurrentModel(binding) {
  const current = currentModelBinding();
  return current.providerId === binding.providerId && current.modelId === binding.modelId &&
    current.custom === (binding.custom || "");
}
function activatePresetModel(binding) {
  if (!binding || matchesCurrentModel(binding)) return;
  const service = state.config.providers.find(item => item.id === binding.providerId);
  const option = [...$("provider").options].find(item => item.value === binding.providerId);
  if ($("provider").disabled || !option || option.disabled || !service?.models.some(item => item.id === binding.modelId)) {
    throw new Error(t("asr_missing_model"));
  }
  if ($("provider").value !== binding.providerId) {
    $("provider").value = binding.providerId;
    $("provider").dispatchEvent(new Event("change", { bubbles: true }));
  }
  if ($("model").value !== binding.modelId) {
    $("model").value = binding.modelId;
    $("model").dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (isCustomOpenAiModel()) {
    $("openaiModel").value = binding.custom || "";
    $("openaiModel").dispatchEvent(new Event("input", { bubbles: true }));
  }
}
function presetModified() {
  return Boolean(currentAsrPreset.snapshot && (
    (currentAsrPreset.binding && !matchesCurrentModel(currentAsrPreset.binding)) ||
    stablePresetString(collectAsrPreset()) !== stablePresetString(currentAsrPreset.snapshot)
  ));
}
function renderCurrentAsrPreset() {
  const name = currentAsrPreset.name || t("asr_preset_menu");
  const modified = presetModified();
  const choice = $("asrPresetChoice");
  const label = $("currentAsrPresetName");
  if (label.textContent !== name) label.textContent = name;
  $("currentAsrPresetModified").classList.toggle("hidden", !modified);
  const description = modified ? presetMessage("asr_changed", { name }) : name;
  choice.setAttribute("aria-label", t("preset_manage_title") + " · " + description);
  if (modified) choice.dataset.title = description;
  else delete choice.dataset.title;
  $("saveAsrPresetAs").textContent = t(currentAsrPreset.name ? "asr_save_as" : "asr_save");
  $("updateCurrentAsrPreset").classList.toggle("hidden", !modified);
}
function setCurrentAsrPreset(name, options, binding = null) {
  currentAsrPreset = { name: String(name || ""), snapshot: options ? copyPresetOptions(options) : null, binding };
  renderCurrentAsrPreset();
  renderAsrPresetList();
  updatePresetActionAvailability();
  launcherWorkflow?.refresh();
}
function clearCurrentAsrPreset() { setCurrentAsrPreset("", null); }
function showAsrPresetStatus(message = "") {
  const status = $("asrPresetStatus");
  status.textContent = message;
  status.classList.toggle("hidden", !message);
}
function collectAsrPreset() {
  const options = Object.fromEntries(ASR_PRESET_TEXT_FIELDS.filter((id) => id !== "promptContext").map((id) => [id, $(id).value]));
  options.promptContext = activePromptContext();
  options.language = presetLanguage ?? languageValue();
  options.recognitionAlignmentModel = state.alignmentModelSelection || "";
  ASR_PRESET_BOOL_FIELDS.forEach((id) => { options[id] = $(id).checked; });
  return options;
}
function validAsrPresetOptions(options) {
  return options && ASR_PRESET_TEXT_FIELDS.every(id => typeof options[id] === "string") &&
    ASR_PRESET_BOOL_FIELDS.every(id => typeof options[id] === "boolean");
}
function applyAsrPreset(options) {
  if (!validAsrPresetOptions(options)) throw new Error(t("preset_failed"));
  ASR_PRESET_TEXT_FIELDS.forEach((id) => { if (id !== "language" && id !== "recognitionAlignmentModel" && id !== "promptContext") $(id).value = options[id]; });
  syncLocalDeviceOptions();
  setSharedPromptContext(options.promptContext);
  ASR_PRESET_BOOL_FIELDS.forEach((id) => { $(id).checked = options[id]; });
  presetLanguage = options.language;
  state.alignmentModelSelection = options.recognitionAlignmentModel;
  applyProviderLanguages(provider(), selectedModel());
  renderLocalAlignmentModel();
  setHotwordsMode(options.qwenAudioHotwordsMode);
  renderPromptCharacterCount(); renderSonioxContextCharacterCount(); syncTestRun(); syncThumbnailFields();
  // 预设覆盖断句与标点字段后同样持久化（value 赋值不触发 input 事件，需显式保存），并同步 state.config 供 openSettings 回填。
  const segmentationSnapshot = segmentationPrefsPayload();
  savePrefsDebounced(segmentationSnapshot);
  Object.assign(state.config, segmentationSnapshot);
  launcherRuntime?.onSegmentationSettingsChanged?.();
}
function activePromptContext() {
  return $("openaiPrompt").value;
}
function setSharedPromptContext(value) {
  const prompt = String(value || "");
  ASR_SHARED_PROMPT_INPUTS.forEach((id) => { $(id).value = prompt; });
  renderPromptCharacterCount();
  renderSonioxContextCharacterCount();
}
function syncSharedPromptContext(sourceId) {
  const value = $(sourceId).value;
  ASR_SHARED_PROMPT_INPUTS.forEach((id) => { if (id !== sourceId && $(id).value !== value) $(id).value = value; });
  renderPromptCharacterCount();
  renderSonioxContextCharacterCount();
  renderCurrentAsrPreset();
}
$("language").addEventListener("change", () => { presetLanguage = null; renderCurrentAsrPreset(); });
$("languageReset").addEventListener("click", () => { presetLanguage = null; renderCurrentAsrPreset(); });

function presetDate(seconds) {
  if (!seconds) return "";
  try { return new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(seconds * 1000)); }
  catch { return ""; }
}
const PRESET_PREVIEW_FIELDS = [
  ["qwenAudioHotwordsFile", "preset_field_hotword_file"], ["sonioxContextGeneral", "preset_field_soniox_general"],
  ["sonioxContextTranslationTerms", "preset_field_translation_terms"], ["language", "preset_field_language"],
  ["fireRedPunc", "preset_field_punctuation"],
  ["recognitionAlignmentModel", "preset_field_alignment"], ["qwenAudioHotwordWeight", "preset_field_hotword_weight"],
  ["maxLen", "preset_field_max_len"], ["minLen", "preset_field_min_len"], ["maxWords", "preset_field_max_words"],
  ["minWords", "preset_field_min_words"], ["gapSplit", "preset_field_gap_split"],
];
const PRESET_PREVIEW_FLAGS = [
  ["speakerColors", "preset_field_speaker_colors"], ["generateSpectral", "preset_field_spectral"],
  ["generateKeyframes", "preset_field_keyframes"], ["generateThumbnails", "preset_field_thumbnails"],
  ["debugRaw", "preset_field_debug"], ["testRun", "preset_field_test_run"], ["qwenAudioKeepDialect", "preset_field_keep_dialect"],
];
function renderPresetOptionsPreview(options) {
  const section = $("asrPresetOptionsPreview");
  const list = $("asrPresetPreviewList");
  list.replaceChildren();
  if (!options || typeof options !== "object") { section.classList.add("hidden"); return; }
  const values = [];
  const prompt = String(options.promptContext || "").trim();
  if (prompt) values.push(["preset_field_prompt_context", prompt]);
  const terms = [options.qwenAudioHotwords, options.openaiKeywords, options.mossKeyterms, options.sonioxContextTerms]
    .flatMap((value) => String(value || "").split(/[\n,，;；]+/u).map((part) => part.trim()).filter(Boolean));
  if (terms.length) values.push(["preset_field_hotwords_keywords", [...new Set(terms)].join("、")]);
  PRESET_PREVIEW_FIELDS.forEach(([id, label]) => {
    let raw = String(options[id] || "").trim();
    if (!raw || (id === "qwenAudioHotwordWeight" && !String(options.qwenAudioHotwords || options.qwenAudioHotwordsFile || "").trim())) return;
    values.push([label, raw]);
  });
  PRESET_PREVIEW_FLAGS.forEach(([id, label]) => { if (options[id] === true) values.push([label, t("preset_field_enabled")]); });
  values.forEach(([label, raw]) => {
    const item = document.createElement("li");
    const title = document.createElement("span");
    title.className = "asr-preset-preview-label";
    title.textContent = t(label);
    const value = document.createElement("span");
    value.className = "asr-preset-preview-value";
    const compact = String(raw).replace(/\s+/gu, " ").trim();
    value.textContent = compact.length > 140 ? `${compact.slice(0, 139)}…` : compact;
    value.title = String(raw);
    item.append(title, value);
    list.append(item);
  });
  section.classList.toggle("hidden", values.length === 0);
}
function clearSelectedAsrPreset() {
  presetManager.selectedName = "";
  presetManager.previewOptions = null;
  presetManager.previewRequest += 1;
  $("asrPresetName").value = "";
  $("asrPresetDescription").value = "";
  $("asrPresetModifiedDate").textContent = "";
  renderPresetOptionsPreview(null);
  updatePresetActionAvailability();
}
async function loadAsrPresetPreview(name) {
  const request = ++presetManager.previewRequest;
  const result = await bridge("recognition_presets", { action: "preview", name });
  if (request !== presetManager.previewRequest || presetManager.selectedName !== name) return;
  if (!result.ok) {
    setPresetManagerStatus(`${t("preset_failed")}: ${localizedPresetError(result.detail, result)}`);
    return;
  }
  presetManager.previewOptions = result.options;
  renderPresetOptionsPreview(result.options);
}
function selectedAsrPreset() { return presetManager.items.find((item) => item.name === presetManager.selectedName && item.valid); }
function updatePresetActionAvailability() {
  const item = selectedAsrPreset();
  const selected = Boolean(item);
  renderPresetBinding(item);
  ["loadAsrPreset", "updateAsrPreset", "copyAsrPreset", "deleteAsrPreset"].forEach((id) => { $(id).disabled = !selected; });
  if (!selected) return;
  const active = item.name === currentAsrPreset.name;
  const updateButton = $("updateAsrPreset");
  updateButton.textContent = t(active ? "preset_update_active" : "preset_update_selected");
  updateButton.title = t(active ? "preset_update_active_title" : "preset_update_title");
}
function focusAsrPresetItem(name) {
  Array.from($("asrPresetList").querySelectorAll("[data-preset-name]")).find((button) => button.dataset.presetName === name)?.focus();
}
function selectAsrPreset(name, { focus = false } = {}) {
  const item = presetManager.items.find((candidate) => candidate.name === name && candidate.valid);
  if (!item) return;
  const modifiedText = item.modified ? presetMessage("preset_modified", { time: presetDate(item.modified) }) : "";
  if (presetManager.selectedName === item.name
    && $("asrPresetDescription").value === (item.description || "")
    && $("asrPresetModifiedDate").textContent === modifiedText) {
    if (focus) focusAsrPresetItem(item.name);
    return;
  }
  presetManager.selectedName = item.name;
  presetManager.previewOptions = null;
  $("asrPresetName").value = item.name;
  $("asrPresetDescription").value = item.description || "";
  $("asrPresetModifiedDate").textContent = modifiedText;
  renderPresetOptionsPreview(null);
  renderAsrPresetList();
  updatePresetActionAvailability();
  void loadAsrPresetPreview(item.name);
  if (focus) focusAsrPresetItem(item.name);
}
function renderAsrPresetList() {
  const list = $("asrPresetList");
  const query = $("asrPresetSearch").value.trim().toLocaleLowerCase();
  list.replaceChildren();
  const matches = presetManager.items.filter((item) => `${item.name}\n${item.description}\n${item.detail}`.toLocaleLowerCase().includes(query));
  if (!matches.length) {
    const empty = document.createElement("p");
    empty.className = "hint asr-preset-empty";
    empty.textContent = t("preset_empty");
    list.append(empty);
    return;
  }
  matches.forEach((item) => {
    if (!item.valid) {
      const unavailable = document.createElement("div");
      unavailable.className = "asr-preset-item unavailable";
      unavailable.setAttribute("role", "option");
      unavailable.setAttribute("aria-disabled", "true");
      unavailable.title = localizedPresetError(item.detail, item) || t("preset_invalid");
      const title = document.createElement("span");
      title.className = "asr-preset-item-name";
      title.textContent = item.name;
      const reason = document.createElement("span");
      reason.className = "asr-preset-item-description";
      reason.textContent = `${t("preset_invalid")}：${localizedPresetError(item.detail, item) || ""}`;
      unavailable.append(title, reason);
      list.append(unavailable);
      return;
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "asr-preset-item";
    const active = item.name === currentAsrPreset.name;
    button.classList.toggle("active", active);
    button.setAttribute("role", "option");
    button.setAttribute("aria-selected", String(item.name === presetManager.selectedName));
    if (active) button.setAttribute("aria-current", "true");
    button.dataset.presetName = item.name;
    const title = document.createElement("span");
    title.className = "asr-preset-item-name";
    title.textContent = item.name;
    if (active) {
      const badge = document.createElement("span");
      badge.className = "asr-preset-item-badge";
      badge.textContent = t("preset_active_badge");
      title.append(badge);
    }
    const description = document.createElement("span");
    description.className = "asr-preset-item-description";
    description.textContent = item.description || "";
    const modified = document.createElement("span");
    modified.className = "asr-preset-item-modified";
    modified.textContent = presetDate(item.modified);
    button.append(title, description, modified);
    list.append(button);
  });
}
function setPresetManagerStatus(message = "") { $("asrPresetManagerStatus").textContent = message; }
async function refreshAsrPresetLibrary({ keepSelection = true } = {}) {
  const previousName = keepSelection ? presetManager.selectedName : "";
  const result = await bridge("asr_preset_library");
  if (!result.ok) {
    setPresetManagerStatus(`${t("preset_failed")}: ${localizedPresetError(result.detail || result.error, result)}`);
    return false;
  }
  presetManager.items = Array.isArray(result.items) ? result.items : [];
  if (previousName && presetManager.items.some((item) => item.name === previousName && item.valid)) selectAsrPreset(previousName);
  else {
    clearSelectedAsrPreset();
  }
  renderAsrPresetList();
  return true;
}
function renderAsrPresetRootCurrent() {
  const root = String(state.config?.asrPresetRoot || "");
  ["asrPresetRootCurrent", "asrPresetRootInModal"].forEach((id) => {
    $(id).textContent = root;
    $(id).title = root ? `${t("open_folder_hint")}: ${root}` : t("preset_folder_open_failed");
  });
  if (document.activeElement !== $("asrPresetRoot")) $("asrPresetRoot").value = root;
}
async function bootstrapAsrPresetLibrary() {
  if (state.config.asrPresetRootConfigured) return;
  const preview = await bridge("asr_preset_migration_preview", { path: "" });
  if (!preview.ok) { setPresetManagerStatus(`${t("preset_migration_failed")}: ${localizedPresetError(preview.detail, preview)}`); return; }
  let migrate = false;
  if (preview.conflicts?.length) {
    const proceed = await confirmAction(presetMessage("preset_root_switch_no_migrate", { names: preview.conflicts.join(", ") }));
    if (!proceed) return;
  } else if (preview.files?.length || preview.invalid?.length) {
    const message = preview.invalid?.length
      ? presetMessage("preset_root_migrate_with_invalid", { count: preview.invalid.length, names: preview.invalid.map((item) => item.name).join(", "), safeCount: preview.files?.length || 0 })
      : presetMessage("preset_root_migrate_confirm", { count: preview.files.length });
    migrate = await confirmAction(message);
  }
  const result = await bridge("set_asr_preset_root", { path: "", migrate });
  if (!result.ok) { setPresetManagerStatus(`${t("preset_root_failed")}: ${localizedPresetError(result.detail, result)}`); return; }
  state.config.asrPresetRoot = result.root;
  state.config.asrPresetRootConfigured = true;
  renderAsrPresetRootCurrent();
  if (result.sourceRemaining?.length) setPresetManagerStatus(presetMessage("preset_root_source_remaining", { names: result.sourceRemaining.join(", ") }));
  else if (result.migrated?.length) setPresetManagerStatus(presetMessage("preset_root_migrated", { count: result.migrated.length }));
}
async function openAsrPresetManager() {
  presetManager.previousFocus = document.activeElement;
  $("asrPresetModal").classList.remove("hidden");
  $("asrPresetSearch").value = "";
  setPresetManagerStatus("");
  await bootstrapAsrPresetLibrary();
  await refreshAsrPresetLibrary({ keepSelection: false });
  if (currentAsrPreset.name && presetManager.items.some((item) => item.name === currentAsrPreset.name && item.valid)) {
    selectAsrPreset(currentAsrPreset.name, { focus: true });
  } else {
    if (currentAsrPreset.name) clearCurrentAsrPreset();
    $("asrPresetSearch").focus();
  }
}
function closeAsrPresetManager() {
  ++presetLoadId;
  $("asrPresetModal").classList.add("hidden");
  const previous = presetManager.previousFocus;
  presetManager.previousFocus = null;
  if (previous?.isConnected) previous.focus();
}
function openAsrSaveDialog() {
  const dialog = $("asrSaveDialog");
  // Keep typed text after a backdrop click or Escape. Binding always
  // refers to the current model, which can change between opens.
  $("asrBind").checked = $("asrBind").defaultChecked;
  $("asrNewName").setCustomValidity("");
  $("asrBindingPreview").textContent = bindingLabel(currentModelBinding());
  dialog.showModal();
  $("asrNewName").focus();
}
function closeAsrSaveDialog() {
  $("asrSaveForm").reset();
  $("asrSaveDialog").close();
}
$("asrSaveCancel").onclick = closeAsrSaveDialog;
$("asrSaveDialog").addEventListener("cancel", event => {
  if ($("asrSaveApply").disabled) event.preventDefault();
});
$("asrNewName").oninput = () => $("asrNewName").setCustomValidity("");
$("asrSaveForm").addEventListener("submit", async event => {
  event.preventDefault();
  const name = $("asrNewName"), save = $("asrSaveApply");
  if (save.disabled || !name.reportValidity()) return;
  const options = collectAsrPreset();
  const binding = $("asrBind").checked ? currentModelBinding() : null;
  save.disabled = $("asrSaveCancel").disabled = true;
  try {
    const result = await bridge("recognition_presets", {
      action: "create", name: name.value.trim(), description: $("asrNewDescription").value, options, binding,
    });
    if (!result.ok) {
      name.setCustomValidity(localizedPresetError(result.detail, result) || t("preset_failed"));
      name.reportValidity();
      return;
    }
    closeAsrSaveDialog();
    setCurrentAsrPreset(result.name, options, binding);
    const message = t("preset_saved") + " · " + result.name;
    if (!$("asrPresetModal").classList.contains("hidden")) {
      $("asrPresetSearch").value = "";
      await refreshAsrPresetLibrary({ keepSelection: false });
      selectAsrPreset(result.name);
      setPresetManagerStatus(message);
    } else showAsrPresetStatus(message);
  } finally { save.disabled = $("asrSaveCancel").disabled = false; }
});
let presetLoadId = 0;
async function loadAsrPresetByName(name, manager = false) {
  const message = manager ? setPresetManagerStatus : showAsrPresetStatus;
  if (presetModified() && !await confirmAction(presetMessage("asr_discard", { name: currentAsrPreset.name }))) return;
  const request = ++presetLoadId;
  const result = await bridge("recognition_presets", { action: "load", name });
  if (request !== presetLoadId || (manager && selectedAsrPreset()?.name !== name)) return;
  if (!result.ok) { message(t("preset_failed") + " · " + localizedPresetError(result.detail, result)); return; }
  try {
    activatePresetModel(result.binding);
    applyAsrPreset(result.options);
  } catch (error) { message(t("preset_failed") + " · " + error.message); return; }
  setCurrentAsrPreset(result.name, result.options, result.binding);
  showAsrPresetStatus(result.missingHotwords ? t("preset_missing") : "");
  if (manager) closeAsrPresetManager();
}
function loadSelectedAsrPreset() {
  const item = selectedAsrPreset();
  if (item) return loadAsrPresetByName(item.name, true);
  setPresetManagerStatus(t("preset_select_required"));
}
function renderPresetBinding(item) {
  $("asrBindingRow").hidden = !item;
  if (!item) return;
  const binding = item.binding;
  $("asrBindingName").textContent = binding ? presetMessage("asr_bound", { model: bindingLabel(binding) }) : t("asr_follow");
  const bind = $("asrBindCurrent");
  bind.hidden = Boolean(binding && matchesCurrentModel(binding));
  bind.textContent = t(binding ? "asr_rebind" : "asr_bind_current");
  bind.title = bindingLabel(currentModelBinding());
  $("asrUnbind").hidden = !binding;
}
async function changePresetBinding(binding) {
  const item = selectedAsrPreset();
  if (!item) return;
  const result = await bridge("recognition_presets", { action: "bind", name: item.name, binding });
  if (!result.ok) { setPresetManagerStatus(localizedPresetError(result.detail, result)); return; }
  if (currentAsrPreset.name === item.name) currentAsrPreset.binding = binding;
  item.binding = binding;
  renderCurrentAsrPreset();
  updatePresetActionAvailability();
  setPresetManagerStatus(binding ? presetMessage("asr_bound", { model: bindingLabel(binding) }) : t("asr_follow"));
}
$("asrBindCurrent").onclick = () => changePresetBinding(currentModelBinding());
$("asrUnbind").onclick = () => changePresetBinding(null);

function setupAsrPresetMenu() {
  const menu = $("asrPresetMenu"), trigger = $("asrPresetChoice"), list = $("asrPresetChoices");
  let revision = 0;
  function position() {
    const rect = trigger.getBoundingClientRect();
    const above = innerHeight - rect.bottom < 240 && rect.top > innerHeight - rect.bottom;
    menu.style.right = Math.max(8, innerWidth - rect.right) + "px";
    menu.style.top = above ? "auto" : rect.bottom + 8 + "px";
    menu.style.bottom = above ? innerHeight - rect.top + 8 + "px" : "auto";
    menu.style.maxHeight = (above ? rect.top : innerHeight - rect.bottom) - 16 + "px";
  }
  menu.addEventListener("beforetoggle", async event => {
    const generation = ++revision;
    if (event.newState !== "open") return;
    position();
    list.replaceChildren();
    const result = await bridge("asr_preset_library");
    if (revision !== generation) return;
    if (!result.ok) showAsrPresetStatus(localizedPresetError(result.detail, result) || t("preset_failed"));
    const names = (result.items || []).filter(item => item.valid).map(item => item.name);
    for (const name of [...names, ""]) {
      const entry = document.createElement("button");
      entry.type = "button";
      entry.textContent = name || t("asr_preset_off");
      entry.setAttribute("aria-pressed", String(name === currentAsrPreset.name));
      entry.onclick = () => {
        if (!name) { ++presetLoadId; clearCurrentAsrPreset(); }
        else if (name !== currentAsrPreset.name || presetModified()) void loadAsrPresetByName(name);
      };
      list.append(entry);
    }
    if (menu.matches(":popover-open")) list.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
  });
  menu.addEventListener("click", event => {
    if (event.target.closest("button")) { menu.hidePopover(); trigger.focus(); }
  }, true);
  menu.addEventListener("keydown", event => {
    if (!["ArrowDown", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const items = [...menu.querySelectorAll("button")].filter(item => item.offsetHeight);
    const index = items.indexOf(document.activeElement);
    items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
  });
  window.addEventListener("resize", () => { if (menu.matches(":popover-open")) position(); });
  $("saveAsrPresetAs").onclick = openAsrSaveDialog;
}
setupAsrPresetMenu();
let presetInfoSaving = false;
async function saveSelectedPresetInfoOnBlur() {
  if (presetInfoSaving) return;
  const item = selectedAsrPreset();
  if (!item) return;
  const newName = $("asrPresetName").value.trim();
  const description = $("asrPresetDescription").value;
  if (!newName) { $("asrPresetName").value = item.name; return; }
  if (newName === item.name && description === (item.description || "")) return;
  presetInfoSaving = true;
  try {
    const result = await bridge("recognition_presets", { action: "save_info", name: item.name, newName, description });
    if (!result.ok) {
      setPresetManagerStatus(`${t("preset_failed")}: ${localizedPresetError(result.detail, result)}`);
      await refreshAsrPresetLibrary();
      return;
    }
    await refreshAsrPresetLibrary();
    if (!presetManager.selectedName || presetManager.selectedName === item.name) selectAsrPreset(result.name);
    if (currentAsrPreset.name === item.name) currentAsrPreset.name = result.name;
    renderCurrentAsrPreset();
    setPresetManagerStatus(`${t("preset_info_saved")}：${result.name}`);
  } finally { presetInfoSaving = false; }
}
async function updateSelectedAsrPreset() {
  const item = selectedAsrPreset();
  if (!item) { setPresetManagerStatus(t("preset_select_required")); return; }
  if (item.name !== currentAsrPreset.name && !await confirmAction(presetMessage("preset_confirm_update", { name: item.name }))) return;
  const options = collectAsrPreset();
  const binding = item.binding ? currentModelBinding() : null;
  const result = await bridge("recognition_presets", { action: "update", name: item.name, options, binding });
  if (!result.ok) { setPresetManagerStatus(`${t("preset_failed")}: ${localizedPresetError(result.detail, result)}`); return; }
  await refreshAsrPresetLibrary();
  setSharedPromptContext(options.promptContext);
  setCurrentAsrPreset(item.name, options, binding);
  setPresetManagerStatus(`${t("preset_updated")}：${item.name}`);
}
async function updateCurrentAsrPresetFromForm() {
  const name = currentAsrPreset.name;
  if (!name || !currentAsrPreset.snapshot) return;
  const options = collectAsrPreset();
  const binding = currentAsrPreset.binding ? currentModelBinding() : null;
  const result = await bridge("recognition_presets", { action: "update", name, options, binding });
  if (!result.ok) {
    if (/preset not found/iu.test(String(result.detail || ""))) clearCurrentAsrPreset();
    showAsrPresetStatus(`${t("preset_failed")}: ${localizedPresetError(result.detail, result)}`);
    return;
  }
  setSharedPromptContext(options.promptContext);
  setCurrentAsrPreset(name, options, binding);
  showAsrPresetStatus(`${t("preset_updated")}：${name}`);
}
async function copySelectedAsrPreset() {
  const item = selectedAsrPreset();
  if (!item) { setPresetManagerStatus(t("preset_select_required")); return; }
  const result = await bridge("recognition_presets", { action: "copy", name: item.name, suffix: t("preset_copy_suffix") });
  if (!result.ok) { setPresetManagerStatus(`${t("preset_failed")}: ${localizedPresetError(result.detail, result)}`); return; }
  await refreshAsrPresetLibrary({ keepSelection: false });
  selectAsrPreset(result.name);
  $("asrPresetName").focus();
  $("asrPresetName").select();
  setPresetManagerStatus(`${t("preset_copied")}：${result.name}`);
}
async function deleteSelectedAsrPreset() {
  const item = selectedAsrPreset();
  if (!item) { setPresetManagerStatus(t("preset_select_required")); return; }
  if (!await confirmAction(presetMessage("preset_confirm_delete", { name: item.name }))) return;
  const result = await bridge("recognition_presets", { action: "delete", name: item.name });
  if (!result.ok) { setPresetManagerStatus(`${t("preset_failed")}: ${localizedPresetError(result.detail, result)}`); return; }
  if (currentAsrPreset.name === item.name) clearCurrentAsrPreset();
  await refreshAsrPresetLibrary({ keepSelection: false });
  $("asrPresetName").focus();
  setPresetManagerStatus(`${t("preset_deleted")}：${item.name}`);
}
async function changeAsrPresetRoot(path) {
  $("asrPresetRootError").textContent = "";
  $("asrPresetRootStatus").textContent = "";
  const preview = await bridge("asr_preset_migration_preview", { path });
  if (!preview.ok) {
    const message = `${t("preset_root_choose")} ${localizedPresetError(preview.detail, preview)}`;
    $("asrPresetRootError").textContent = message;
    return;
  }
  let migrate = false;
  if (preview.conflicts?.length) {
    const proceed = await confirmAction(presetMessage("preset_root_switch_no_migrate", { names: preview.conflicts.join(", ") }));
    if (!proceed) return;
  } else if (preview.files?.length || preview.invalid?.length) {
    const message = preview.invalid?.length
      ? presetMessage("preset_root_migrate_with_invalid", { count: preview.invalid.length, names: preview.invalid.map((item) => item.name).join(", "), safeCount: preview.files?.length || 0 })
      : presetMessage("preset_root_migrate_confirm", { count: preview.files.length });
    migrate = await confirmAction(message);
  }
  const result = await bridge("set_asr_preset_root", { path, migrate });
  if (!result.ok) {
    $("asrPresetRootError").textContent = `${t("preset_root_failed")}: ${localizedPresetError(result.detail, result)}`;
    return;
  }
  state.config.asrPresetRoot = result.root;
  state.config.asrPresetRootConfigured = true;
  $("asrPresetRoot").value = result.root;
  renderAsrPresetRootCurrent();
  await refreshAsrPresetLibrary({ keepSelection: false });
  if (currentAsrPreset.name) {
    const current = await bridge("recognition_presets", { action: "load", name: currentAsrPreset.name });
    if (!current.ok || stablePresetString(current.options) !== stablePresetString(currentAsrPreset.snapshot)) clearCurrentAsrPreset();
  }
  if (result.sourceRemaining?.length) {
    $("asrPresetRootStatus").textContent = presetMessage("preset_root_source_remaining", { names: result.sourceRemaining.join(", ") });
  } else if (result.migrated?.length) {
    $("asrPresetRootStatus").textContent = presetMessage("preset_root_migrated", { count: result.migrated.length });
  } else {
    $("asrPresetRootStatus").textContent = t("preset_root_saved");
  }
}
$("manageAsrPresets").addEventListener("click", () => { void openAsrPresetManager(); });
$("updateCurrentAsrPreset").addEventListener("click", () => { void updateCurrentAsrPresetFromForm(); });
$("asrPresetClose").addEventListener("click", closeAsrPresetManager);
$("asrPresetBackdrop").addEventListener("click", closeAsrPresetManager);
$("asrPresetRootInModal").addEventListener("click", async () => {
  const result = await bridge("open_asr_preset_folder");
  if (!result.ok) setPresetManagerStatus(`${t("preset_folder_open_failed")}: ${localizedPresetError(result.error || result.detail, result)}`);
});
$("asrPresetSettingsLink").addEventListener("click", () => {
  closeAsrPresetManager();
  openSettings("asrPresetRootSection", "asrPresetRoot");
});
$("refreshAsrPresets").addEventListener("click", () => { void refreshAsrPresetLibrary(); });
$("asrPresetSearch").addEventListener("input", renderAsrPresetList);
let lastPresetListClick = { name: "", at: 0 };
$("asrPresetList").addEventListener("click", (event) => {
  const button = event.target.closest("[data-preset-name]");
  if (!button) return;
  const name = button.dataset.presetName;
  const now = Date.now();
  const isDoubleClick = event.detail > 0 && lastPresetListClick.name === name && now - lastPresetListClick.at <= 500;
  lastPresetListClick = isDoubleClick ? { name: "", at: 0 } : { name, at: now };
  if (isDoubleClick) { void loadSelectedAsrPreset(); return; }
  selectAsrPreset(name);
});
$("saveAsrPreset").addEventListener("click", () => { openAsrSaveDialog(); });
$("loadAsrPreset").addEventListener("click", () => { void loadSelectedAsrPreset(); });
$("asrPresetName").addEventListener("blur", () => { void saveSelectedPresetInfoOnBlur(); });
$("asrPresetDescription").addEventListener("blur", () => { void saveSelectedPresetInfoOnBlur(); });
$("updateAsrPreset").addEventListener("click", () => { void updateSelectedAsrPreset(); });
$("copyAsrPreset").addEventListener("click", () => { void copySelectedAsrPreset(); });
$("deleteAsrPreset").addEventListener("click", () => { void deleteSelectedAsrPreset(); });
$("asrPresetModal").addEventListener("keydown", (event) => {
  if (event.key === "Escape") { event.preventDefault(); closeAsrPresetManager(); return; }
  if (event.key !== "Tab") return;
  const focusable = Array.from($("asrPresetModal").querySelectorAll("button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex='-1'])")).filter((element) => !element.closest(".hidden,[hidden]"));
  if (!focusable.length) return;
  const first = focusable[0]; const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
$("asrPresetModal").addEventListener("wheel", (event) => {
  event.stopPropagation();
  if (!event.target.closest(".asr-preset-list, .asr-preset-details, textarea")) event.preventDefault();
}, { passive: false });
["advancedOptionsGrid", "asrModelSheet"].forEach((id) => {
  $(id)?.addEventListener("input", renderCurrentAsrPreset);
  $(id)?.addEventListener("change", renderCurrentAsrPreset);
});
ASR_SHARED_PROMPT_INPUTS.forEach((id) => {
  $(id).addEventListener("input", () => syncSharedPromptContext(id));
  $(id).addEventListener("change", () => syncSharedPromptContext(id));
});
$("pickAsrPresetRoot").addEventListener("click", async () => {
  const result = await bridge("choose_folder");
  if (result.ok) await changeAsrPresetRoot(result.path);
});
$("asrPresetRoot").addEventListener("change", () => { void changeAsrPresetRoot($("asrPresetRoot").value.trim()); });
$("resetAsrPresetRoot").addEventListener("click", () => { void changeAsrPresetRoot(""); });
$("asrPresetRootCurrent").addEventListener("click", async () => {
  const result = await bridge("open_asr_preset_folder");
  if (!result.ok) $("asrPresetRootStatus").textContent = `${t("preset_folder_open_failed")}: ${localizedPresetError(result.error || result.detail, result)}`;
});
