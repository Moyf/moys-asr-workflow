import { fillBatchSettings, readBatchSettings } from "../shared/llm-batches.js";
import { createOcrPreview } from "./forms/launcher-ocr-preview.js";
import { reasoningChoices, syncReasoningSelect } from "../shared/llm-reasoning.js";
import { createReviewWorkbench } from "./workbench.js";
import { createComboPresets } from "./combo-presets.js";
import { wireJevSettings } from "../shared/jev-settings.js";

export function initLauncherPostprocess(launcherRuntime) {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const refreshJev = wireJevSettings(payload => launcherRuntime.backend === "real"
    ? bridge("save_jev_settings", payload) : null);
  $("jev-settings")?.addEventListener("toggle", () => {
    if (launcherRuntime.backend === "real" && $("jev-settings").open) {
      void refreshPostprocessProviderStatus().catch(() => setSettingsSaveStatus(t("llm_refresh_failed"), "error"));
    }
  });
  $("jev-obtain")?.addEventListener("click", () => bridge("open_url", { url: "https://console.typesafe.ai/" }));
  const panels = { ocrTerms: "toolboxOcrTermsPanel", waveform: "toolboxWaveformPanel", match: "toolboxMatchPanel", timestamps: "toolboxTimestampsPanel", scriptAlignment: "toolboxScriptAlignmentPanel", ocr: "toolboxOcrPanel", llm: "toolboxLlmPanel", replace: "toolboxReplacePanel", ffconcat: "toolboxFfconcatPanel", alignment: "toolboxAlignmentPanel", burnSubtitle: "toolboxBurnSubtitlePanel", extractAudio: "toolboxExtractAudioPanel" };
  const TASK_PROMPT_KEYS = { ai_cleanup: "toolbox_task_cleanup", proofread: "toolbox_task_proofread", resegment: "toolbox_task_resegment", combo: "combo_prompt", translate_en: "toolbox_task_translate_en", translate_zh: "toolbox_task_translate_zh" };
  const SUBTITLE_EXTS = new Set([".mosp", ".json", ".srt"]);
  const SUBTITLE_BURN_EXTS = new Set([".srt", ".ass", ".ssa", ".mosp", ".json"]);
  const ALIGNMENT_PROJECT_EXTS = new Set([".mosp", ".json"]);
  const MEDIA_EXTS = new Set([".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".ts", ".m4v", ".mp3", ".wav", ".m4a", ".flac", ".aac", ".ogg"]);
  const VIDEO_EXTS = new Set([".mp4", ".mkv", ".avi", ".mov", ".wmv", ".flv", ".webm", ".ts", ".m4v"]);
  const SCRIPT_EXTS = new Set([".txt", ".md", ".markdown"]);
  const LLM_PROMPTS_KEY = "maw.launcher.llm.prompts";
  const LLM_PROVIDER_BY_TASK_KEY = "maw.launcher.llm.provider_by_task";
  // 各任务独立记忆供应商：两种翻译共用一个槽位，其余任务各自一个。
  const LLM_PROVIDER_TASK_GROUPS = Object.freeze({
    translate_zh: "translate",
    translate_en: "translate",
    proofread: "proofread",
    resegment: "resegment",
    custom: "custom",
    ai_cleanup: "cleanup",
    combo: "combo",
  });
  const ALIGNMENT_GAP_REMOVE_KEY = "maw.launcher.alignment.gap_remove";
  const ALIGNMENT_GAP_REMOVE_DEFAULTS = Object.freeze({
    minimum_ms: 400,
    threshold_db: -28,
    hysteresis_db: 2,
    lead_in_ms: 120,
    lead_out_ms: 80,
  });
  const AUTO_STEP_ORDER = ["match", "cleanup", "replace", "proofread", "resegment", "ocr", "translate", "burn"];
  const AUTO_STEP_CHECKBOXES = {
    match: "autoStepMatch",
    cleanup: "autoStepCleanup",
    replace: "autoStepReplace",
    proofread: "autoStepProofread",
    resegment: "autoStepResegment",
    ocr: "autoStepOcr",
    translate: "autoStepTranslate",
    burn: "autoStepBurn",
  };
  const AUTO_STEP_TOOLS = { match: "match", cleanup: "llm", replace: "replace", proofread: "llm", resegment: "llm", ocr: "ocr", translate: "llm", burn: "burnSubtitle" };
  const AUTO_LLM_OPERATIONS = { cleanup: "ai_cleanup", proofread: "proofread", resegment: "resegment" };
  let autoPlanSaveTimer = 0;
  let pendingAutoStep = "";
  let pendingAutoStepRequest = null;
  const autoStepCheckRequests = new Map();
  let llmSettingsRequest = 0;
  let llmActionPending = false;
  const providerSettingsRequests = new Map();
  let providerStatusRequest = 0;
  let providerStatusApplied = 0;
  let toolboxOpenMode = "manual";
  let busy = false;
  let activePostprocessOperationId = "";
  let displayedPostprocessOperationId = "";
  let postprocessOperationReady = false;
  let postprocessOperationSequence = 0;
  let postprocessCancelling = false;
  let postprocessSettingsActionVisible = false;
  let inputManual = false;
  // 只记本次窗口选过的字幕和处理产物，不写到最近工程或偏好。
  const subtitleSources = new Set();
  let editingSubtitlePath = null;
  const comparisonByInput = new Map();
  let utilityMediaSource = "launcher";
  let timestampMediaManual = false;
  let subtitleBurnManual = false;
  let alignmentProjectManual = false;
  let alignmentRunning = false;
  let activeToolboxSection = "postprocess";
  let ocrVideoManual = false;
  const ocrPreview = createOcrPreview($, t);
  let saveStatusTimer = 0;
  let modelChoices = [];
  let modelChoicesOpen = false;
  let llmPrompts = {};
  let activeLlmOperation = "";
  let recordingTaskId = "";
  let llmProviderByTask = {};
  let activeToolId = "";
  let runningToolId = "";
  let toolboxResultTool = "";
  let lastResegmentSummary = null;
  let toolboxStreamTool = "";
  let streamBatch = 0;
  let artifactMenuTarget = null;
  let batchMode = false;
  let postprocessApiKeyRequest = 0;
  let alignmentGapRemove = null;
  let mediaToolRunning = false;
  let mediaToolCancelling = false;
  let mediaToolLogLines = [];
  let audioTracks = [];
  let audioProbeRequest = 0;
  let scriptPreviewRequest = 0;
  let splitPreviewRequest = 0;
  let redesignUI = null;
  let comboPresets = null;
  let comboComparison = false;
  let comboRetry = null;
  let previewTimer, previewVersion = 0;
  let otherComparison = false;
  let otherProvider = "";
  let comboPrompt = "";

  function t(key) {
    return launcherRuntime.translate(key);
  }

  function comboParameters() {
    const raw = $("comboMaxChars").value.trim();
    const maximum = !$("comboResegment").checked || !raw ? 0 : /^\d+$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 500 ? Number(raw) : NaN;
    return { proofread: $("comboProofread").checked, resegment: $("comboResegment").checked,
      bold: $("comboBold").checked, maxChars: maximum,
      customPrompt: $("postprocessPrompt").value, generateComparison: $("postprocessGenerateComparison").checked };
  }

  function syncComboAvailability() {
    const p = comboParameters();
    const selected = p.proofread || p.resegment || p.bold;
    $("comboMaxChars").disabled = busy || !p.resegment;
    $("comboBoldHint").hidden = !p.bold;
    ["comboProofread", "comboResegment", "comboBold"].forEach((id) => { $(id).disabled = busy; });
    $("runLlmPostprocess").disabled = busy || (activeLlmOperation === "combo" && !selected);
  }

  function applyComboParameters(p) {
    if (!p || ["proofread", "resegment", "bold", "generateComparison"].some((key) => typeof p[key] !== "boolean") ||
        !(p.proofread || p.resegment || p.bold) || !Number.isInteger(p.maxChars) || p.maxChars < 0 || p.maxChars > 500 ||
        typeof p.customPrompt !== "string" || Array.from(p.customPrompt).length > 2000) throw new Error("Invalid workflow");
    $("comboProofread").checked = p.proofread;
    $("comboResegment").checked = p.resegment;
    $("comboBold").checked = p.bold;
    $("comboMaxChars").value = p.maxChars ? String(p.maxChars) : "";
    $("postprocessPrompt").value = p.customPrompt;
    $("postprocessGenerateComparison").checked = p.generateComparison;
    comboComparison = p.generateComparison;
    persistLlmPrompt("combo");
    syncComboAvailability();
  }

  function autoComparison() {
    return activeLlmOperation === "combo" ? otherComparison : Boolean($("postprocessGenerateComparison")?.checked);
  }

  function comboStatsText(stats) {
    return ["batches", "successful", "failed", "unattempted", "requests"].reduce((text, key) => text.replace(`{${key}}`, String(stats[key] ?? 0)), t("combo_stats"));
  }

  function resegmentLimitPayload(combo = false) {
    const maximum = $(combo ? "comboMaxChars" : "postprocessResegmentMaxChars").value.trim();
    const limitMode = combo ? (maximum ? "custom" : "inherit") : $("postprocessResegmentLimitMode").value;
    const limit = (field, fallback) => {
      const raw = $(field).value.trim();
      return /^\d{1,9}$/.test(raw) && Number(raw) > 0 ? String(Number(raw)) : fallback;
    };
    return {
      limitMode,
      maxChars: limitMode === "custom" ? maximum : 0,
      asrMaxLen: limit("maxLen", 18),
      asrMaxWords: limit("maxWords", 13),
    };
  }

  function renderResegmentLimit() {
    const mode = $("postprocessResegmentLimitMode").value;
    $("postprocessResegmentCustom").classList.toggle("hidden", mode !== "custom");
    const { asrMaxLen, asrMaxWords } = resegmentLimitPayload();
    const settings = $("openResegmentSettings");
    settings.classList.toggle("hidden", mode !== "inherit");
    settings.textContent = t("resegment_settings").replace("{chars}", asrMaxLen).replace("{words}", asrMaxWords);
    const hint = $("postprocessResegmentLimitHint");
    hint.dataset.i18n = `toolbox_resegment_${mode}_hint`;
    hint.textContent = t(hint.dataset.i18n);
  }

  function resegmentMaxCharsValid() {
    if ($("postprocessResegmentLimitMode").value !== "custom") return true;
    const raw = $("postprocessResegmentMaxChars").value.trim();
    return /^\d+$/.test(raw) && Number(raw) >= 1 && Number(raw) <= 500;
  }

  function taskPromptText(operation = $("postprocessOperation").value, forModel = false) {
    const key = TASK_PROMPT_KEYS[operation];
    return key ? (forModel ? launcherRuntime.taskPrompt(key) : t(key)) : "";
  }

  function renderTaskPrompt(operation = $("postprocessOperation").value) {
    const prompt = taskPromptText(operation);
    const display = $("postprocessTaskPrompt");
    display.textContent = prompt || t("toolbox_task_none");
    display.classList.toggle("empty", !prompt);
    const promptLabel = document.querySelector('label[for="postprocessPrompt"]');
    if (promptLabel) promptLabel.textContent = t(operation === "custom" ? "redesign_custom_prompt" : "toolbox_prompt");
    $("postprocessCleanupOptions")?.classList.toggle("hidden", operation !== "ai_cleanup");
    $("postprocessResegmentOptions")?.classList.toggle("hidden", operation !== "resegment");
    $("postprocessComboOptions")?.classList.toggle("hidden", operation !== "combo");
    if (operation === "resegment") renderResegmentLimit();
    const translateOperation = ["translate_zh", "translate_en"].includes(operation);
    $("postprocessTranslationOptions")?.classList.toggle("hidden", !translateOperation);
    $("postprocessBilingualOrder")?.classList.toggle("hidden", !(translateOperation && $("postprocessMergeBilingual")?.checked));
    updateBackfillLabels();
  }

  function updateBackfillLabels() {
    // 回填选项文案跟随翻译目标：非中文 / 非英文。
    const autoTarget = $("autoTranslateTarget")?.value || "zh";
    const autoKey = autoTarget === "en" ? "auto_backfill_subtitles_en_target" : "auto_backfill_subtitles";
    const autoLabel = document.querySelector('[data-i18n="auto_backfill_subtitles"]');
    if (autoLabel) autoLabel.textContent = t(autoKey);
    const toolboxTarget = $("postprocessOperation")?.value === "translate_en" ? "en" : "zh";
    const toolboxKey = toolboxTarget === "en" ? "toolbox_backfill_subtitles_en_target" : "toolbox_backfill_subtitles";
    const toolboxLabel = document.querySelector('[data-i18n="toolbox_backfill_subtitles"]');
    if (toolboxLabel) toolboxLabel.textContent = t(toolboxKey);
  }

  function loadLlmPrompts() {
    try {
      const raw = window.localStorage?.getItem(LLM_PROMPTS_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (error) {
      return {};
    }
  }

  function saveLlmPrompts() {
    try {
      window.localStorage?.setItem(LLM_PROMPTS_KEY, JSON.stringify(llmPrompts));
    } catch (error) {
      // 某些嵌入式浏览器会禁用 localStorage；内存中的提示词仍可在本次运行中使用。
    }
  }

  function llmTaskGroup(operation) {
    const key = String(operation || "");
    return LLM_PROVIDER_TASK_GROUPS[key] || key;
  }

  function loadLlmProviderByTask() {
    try {
      const raw = window.localStorage?.getItem(LLM_PROVIDER_BY_TASK_KEY);
      const parsed = raw ? JSON.parse(raw) : {};
      llmProviderByTask = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      // Older versions used the operation name; current plans use the step name.
      // A newer valid choice always wins over the old key and saved plans.
      if (Object.hasOwn(llmProviderByTask, "ai_cleanup")) {
        if (!knownProviderId(llmProviderByTask.cleanup) && knownProviderId(llmProviderByTask.ai_cleanup)) {
          llmProviderByTask.cleanup = llmProviderByTask.ai_cleanup;
        }
        delete llmProviderByTask.ai_cleanup;
        saveLlmProviderByTask();
      }
    } catch (error) {
      llmProviderByTask = {};
    }
  }

  function saveLlmProviderByTask() {
    try {
      window.localStorage?.setItem(LLM_PROVIDER_BY_TASK_KEY, JSON.stringify(llmProviderByTask));
    } catch (error) {
      // localStorage 不可用时只影响记忆，不影响本次运行。
    }
  }

  function knownProviderId(providerId) {
    const id = String(providerId || "");
    if (!id) return "";
    const providers = launcherRuntime.config?.postprocessProviders || [];
    return providers.some((item) => item.id === id) ? id : "";
  }

  /** 取某任务记住的供应商；没有记录时回落到当前选中项。 */
  function providerIdForTask(operation) {
    return knownProviderId(llmProviderByTask[llmTaskGroup(operation)]);
  }

  function rememberProviderForTask(operation, providerId) {
    const group = llmTaskGroup(operation);
    const id = knownProviderId(providerId);
    if (!group || !id) return;
    llmProviderByTask[group] = id;
    saveLlmProviderByTask();
  }

  /** 某个 LLM 步骤实际使用的供应商：优先该任务记住的，否则用当前选中项。 */
  function stepProviderId(stepId) {
    const fallback = (activeLlmOperation === "combo" ? otherProvider : $("postprocessProvider").value) || "deepseek";
    if (stepId === "cleanup") {
      const saved = providerIdForTask("ai_cleanup");
      return saved && customSlotVisibleInToolbox(provider(saved)) ? saved : fallback;
    }
    if (stepId === "translate") return providerIdForTask("translate_zh") || fallback;
    if (stepId === "proofread" || stepId === "resegment") return providerIdForTask(stepId) || fallback;
    return fallback;
  }

  /** 切到某任务时恢复它记住的供应商；没有记录或与当前一致就不动。 */
  function restoreProviderForTask(operation) {
    const saved = providerIdForTask(operation);
    const select = $("postprocessProvider");
    if (!saved || !select || select.value === saved) return false;
    if (!Array.from(select.options).some((option) => option.value === saved)) return false;
    select.value = saved;
    renderProvider(saved);
    if ($("llmProvider")) $("llmProvider").value = saved;
    return true;
  }

  function normalizeAlignmentGapNumber(value, fallback, lower, upper, integer = false) {
    if (value === null || value === undefined || (typeof value === "string" && !value.trim())) return fallback;
    const number = Number(value);
    if (!Number.isFinite(number)) return fallback;
    const normalized = integer ? Math.round(number) : number;
    return Math.min(upper, Math.max(lower, normalized));
  }

  function normalizeAlignmentGapRemove(value) {
    const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
    return {
      minimum_ms: normalizeAlignmentGapNumber(source.minimum_ms, ALIGNMENT_GAP_REMOVE_DEFAULTS.minimum_ms, 100, 60000, true),
      threshold_db: normalizeAlignmentGapNumber(source.threshold_db, ALIGNMENT_GAP_REMOVE_DEFAULTS.threshold_db, -96, 0),
      hysteresis_db: normalizeAlignmentGapNumber(source.hysteresis_db, ALIGNMENT_GAP_REMOVE_DEFAULTS.hysteresis_db, 0, 30),
      lead_in_ms: normalizeAlignmentGapNumber(source.lead_in_ms, ALIGNMENT_GAP_REMOVE_DEFAULTS.lead_in_ms, 0, 2000, true),
      lead_out_ms: normalizeAlignmentGapNumber(source.lead_out_ms, ALIGNMENT_GAP_REMOVE_DEFAULTS.lead_out_ms, 0, 2000, true),
    };
  }

  function loadAlignmentGapRemove() {
    try {
      const raw = window.localStorage?.getItem(ALIGNMENT_GAP_REMOVE_KEY);
      return normalizeAlignmentGapRemove(raw ? JSON.parse(raw) : null);
    } catch (error) {
      return normalizeAlignmentGapRemove(null);
    }
  }

  function saveAlignmentGapRemove(value) {
    try {
      window.localStorage?.setItem(ALIGNMENT_GAP_REMOVE_KEY, JSON.stringify(value));
    } catch (error) {
      // 某些嵌入式浏览器会禁用 localStorage；内存中的参数仍可在本次运行中使用。
    }
  }

  function renderAlignmentGapRemove() {
    const fields = {
      minimum_ms: "toolboxAlignmentGapMinimum",
      threshold_db: "toolboxAlignmentGapThreshold",
      lead_in_ms: "toolboxAlignmentGapLeadIn",
      lead_out_ms: "toolboxAlignmentGapLeadOut",
    };
    const settings = alignmentGapRemove || normalizeAlignmentGapRemove(null);
    Object.entries(fields).forEach(([name, id]) => {
      const field = $(id);
      if (field) field.value = String(settings[name]);
    });
  }

  function initializeAlignmentGapRemove() {
    alignmentGapRemove = loadAlignmentGapRemove();
    renderAlignmentGapRemove();
  }

  function alignmentGapRemoveFromControls({ normalizeFields = false } = {}) {
    alignmentGapRemove = normalizeAlignmentGapRemove({
      minimum_ms: $("toolboxAlignmentGapMinimum")?.value,
      threshold_db: $("toolboxAlignmentGapThreshold")?.value,
      hysteresis_db: alignmentGapRemove?.hysteresis_db,
      lead_in_ms: $("toolboxAlignmentGapLeadIn")?.value,
      lead_out_ms: $("toolboxAlignmentGapLeadOut")?.value,
    });
    saveAlignmentGapRemove(alignmentGapRemove);
    if (normalizeFields) renderAlignmentGapRemove();
    return { ...alignmentGapRemove };
  }

  function getLlmPrompt(operation = $("postprocessOperation").value) {
    if (operation === "combo") return comboPrompt;
    return String(llmPrompts[operation] || "");
  }

  function persistLlmPrompt(operation = activeLlmOperation || $("postprocessOperation").value) {
    const field = $("postprocessPrompt");
    if (!operation || !field) return;
    if (operation === "combo") { comboPrompt = field.value; return; }
    llmPrompts[operation] = field.value;
    saveLlmPrompts();
  }

  function loadLlmPrompt(operation = $("postprocessOperation").value) {
    $("postprocessPrompt").value = getLlmPrompt(operation);
  }

  function switchLlmOperation(operation = $("postprocessOperation").value) {
    const next = String(operation || "");
    if (!next) return;
    rememberProviderForTask(activeLlmOperation || $("postprocessOperation").value, $("postprocessProvider").value);
    persistLlmPrompt(activeLlmOperation || $("postprocessOperation").value);
    if (activeLlmOperation !== "combo" && next === "combo") {
      otherComparison = $("postprocessGenerateComparison").checked;
      otherProvider = $("postprocessProvider").value;
      $("postprocessGenerateComparison").checked = comboComparison;
    } else if (activeLlmOperation === "combo" && next !== "combo") {
      comboComparison = $("postprocessGenerateComparison").checked;
      $("postprocessGenerateComparison").checked = otherComparison;
      if ([...$("postprocessProvider").options].some((option) => option.value === otherProvider)) {
        $("postprocessProvider").value = otherProvider;
        renderProvider(otherProvider);
      }
    }
    $("postprocessOperation").value = next;
    activeLlmOperation = next;
    loadLlmPrompt(next);
    renderTaskPrompt(next);
    setFieldError("postprocessPrompt", "");
    restoreProviderForTask(next);
    comboPresets?.activate(next === "combo");
    syncComboAvailability();
    redesignUI?.select(activeToolId, next);
    syncSharedOutputVisibility();
    if (next !== "combo") { renderAutoPostprocessState(); persistAutoPlanSoon(); }
  }

  function initializeLlmPrompts() {
    llmPrompts = loadLlmPrompts();
    if (Object.hasOwn(llmPrompts, "combo")) {
      comboPrompt = typeof llmPrompts.combo === "string" ? llmPrompts.combo : "";
      delete llmPrompts.combo;
      saveLlmPrompts();
    }
    activeLlmOperation = $("postprocessOperation").value;
    loadLlmPrompt(activeLlmOperation);
  }

  function bridge(method, payload = {}) {
    return launcherRuntime.callBackend(method, payload);
  }

  function extension(path) {
    return (String(path || "").match(/\.[^.\\/]+$/u)?.[0] || "").toLowerCase();
  }

  function punctuationLines(id) {
    return String($(id)?.value || "").split(/\r?\n/u).map((value) => value.trim()).filter(Boolean);
  }

  function validateMatchPunctuation() {
    if ($("postprocessMatchMode")?.value === "text") {
      setFieldError("postprocessPreservePunctuation", "");
      return true;
    }
    const split = new Set(punctuationLines("postprocessExtraSplitPunctuation"));
    const missing = punctuationLines("postprocessPreservePunctuation").filter((value) => !split.has(value));
    const message = missing.length ? `${t("toolbox_preserve_punctuation_invalid")} ${missing.join("、")}` : "";
    setFieldError("postprocessPreservePunctuation", message);
    return !message;
  }

  function hideSplitPreview() {
    $("postprocessSplitPreview").classList.add("hidden");
    $("postprocessSplitPreviewPending").classList.add("hidden");
    $("postprocessSplitPreviewText").textContent = "";
    $("postprocessSplitPreviewLabel").textContent = t("toolbox_split_preview");
    $("postprocessScriptPreview")?.classList.add("full-width-preview");
    $("scriptMatchReviewError").textContent = "";
    $("scriptMatchReviewError").classList.remove("visible");
  }

  function setMatchStats(message, kind = "") {
    const stats = $("postprocessMatchStats");
    stats.textContent = message;
    stats.className = `match-stats${kind ? ` ${kind}` : ""}${message ? "" : " hidden"}`;
  }

  function manuscriptInput(prefix = "postprocessScript") {
    if ($(`${prefix}Mode`).value === "text") {
      const field = `${prefix}Text`;
      const scriptText = $(field).value;
      return { field, source: { scriptText }, valid: Boolean(scriptText.trim()) };
    }
    const field = `${prefix}Path`;
    const scriptPath = $(field).value.trim();
    return { field, source: { scriptPath }, valid: SCRIPT_EXTS.has(extension(scriptPath)) };
  }

  function setManuscriptMode(prefix, mode) {
    launcherRuntime.setInputSourceMode(prefix, mode);
    $(`${prefix}Label`).htmlFor = manuscriptInput(prefix).field;
  }

  function bindManuscriptSource(prefix, onChange) {
    const changed = (debounce = false) => {
      setFieldError(`${prefix}Text`, "");
      setFieldError(`${prefix}Path`, "");
      onChange({ debounce });
    };
    $(`${prefix}Path`).addEventListener("input", () => changed());
    $(`${prefix}Text`).addEventListener("input", () => changed(true));
    for (const [suffix, mode] of [["Text", "text"], ["File", "file"]]) {
      $(`${prefix}Mode${suffix}`).addEventListener("click", () => {
        if ($(`${prefix}Mode`).value === mode) return;
        setManuscriptMode(prefix, mode);
        changed();
      });
    }
  }

  function validateManuscript(input) {
    if (input.valid) return input;
    const message = t(input.source.scriptText !== undefined ? "toolbox_need_script_text" : "toolbox_alignment_script_missing");
    setFieldError(input.field, message);
    setResult(message, "error");
    return null;
  }

  async function refreshScriptPreview({ debounce = false } = {}) {
    const requestId = ++scriptPreviewRequest;
    splitPreviewRequest += 1;
    hideSplitPreview();
    setMatchStats("");
    const { source, valid } = manuscriptInput();
    const preview = $("postprocessScriptPreview");
    preview.classList.add("hidden");
    $("postprocessScriptPreviewText").textContent = "";
    if (!valid) return;
    if (debounce) {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      if (requestId !== scriptPreviewRequest) return;
    }
    const result = await bridge("read_script_preview", {
      ...source,
      matchMode: $("postprocessMatchMode").value,
      extraSplitPunctuation: punctuationLines("postprocessExtraSplitPunctuation"),
      preservePunctuation: punctuationLines("postprocessPreservePunctuation"),
      cleanMarkdownSymbols: $("postprocessCleanMarkdownSymbols").checked,
    });
    if (requestId !== scriptPreviewRequest || !result.ok) return;
    $("postprocessScriptPreviewText").textContent = `${result.preview}${result.truncated ? "\n…" : ""}`;
    preview.classList.remove("hidden");
    await refreshSplitPreview();
  }

  async function refreshSplitPreview() {
    const requestId = ++splitPreviewRequest;
    const preview = $("postprocessSplitPreview");
    const { source, valid } = manuscriptInput();
    const mode = $("postprocessMatchMode").value;
    const paths = inputPaths();
    if (!valid || !paths || (!paths.projectPath && !paths.srtPath) || !validateMatchPunctuation()) {
      hideSplitPreview();
      setMatchStats("");
      return;
    }
    const button = $("openScriptMatchReview");
    const previewText = $("postprocessSplitPreviewText");
    const pending = $("postprocessSplitPreviewPending");
    const previewTitle = t(mode === "script" ? "toolbox_split_preview" : "toolbox_text_match_preview");
    button.disabled = true;
    button.classList.add("hidden");
    previewText.classList.add("hidden");
    previewText.textContent = "";
    $("postprocessSplitPreviewLabel").textContent = previewTitle;
    pending.classList.remove("hidden");
    preview.classList.remove("hidden");
    $("postprocessScriptPreview")?.classList.remove("full-width-preview");
    const payload = {
      ...paths,
      ...source,
      matchMode: mode,
      extraSplitPunctuation: punctuationLines("postprocessExtraSplitPunctuation"),
      preservePunctuation: punctuationLines("postprocessPreservePunctuation"),
      cleanMarkdownSymbols: $("postprocessCleanMarkdownSymbols").checked,
    };
    const result = await bridge("preview_script_match", payload);
    if (requestId !== splitPreviewRequest) return;
    if (!result.ok) {
      hideSplitPreview();
      const code = result.code ?? result.errorCode;
      const localizedError = ["match_too_low", "subtitle_invalid", "script_invalid", "match_invalid"].includes(code)
        ? postprocessErrorText(result)
        : "";
      setMatchStats(
        localizedError || (code === "match_too_low" ? t("toolbox_match_preview_too_low") : t("toolbox_match_preview_failed")),
        "error",
      );
      return;
    }
    pending.classList.add("hidden");
    previewText.textContent = result.preview;
    previewText.classList.remove("hidden");
    button.classList.remove("hidden");
    const matchRate = Number.isFinite(Number(result.matchRate)) ? Math.round(Number(result.matchRate)) : null;
    $("postprocessSplitPreviewLabel").textContent = matchRate === null
      ? previewTitle
      : `${previewTitle}（${t("toolbox_match_rate")}：${matchRate}%）`;
    button.onclick = async () => {
      if (requestId !== splitPreviewRequest) return;
      button.disabled = true;
      const status = $("scriptMatchReviewError");
      status.textContent = "";
      status.classList.remove("visible");
      try {
        const review = await bridge("open_script_match_review", { ...payload, lang: document.documentElement.lang });
        if (requestId !== splitPreviewRequest) return;
        if (!review.ok) throw new Error(review.detail || t("toolbox_match_preview_failed"));
      } catch (error) {
        if (requestId === splitPreviewRequest) {
          status.textContent = error.message || t("toolbox_match_preview_failed");
          status.classList.add("visible");
        }
      } finally {
        if (requestId === splitPreviewRequest) button.disabled = false;
      }
    };
    button.disabled = false;
    const originalCount = Number(result.originalSegmentCount);
    const matchedCount = Number(result.matchedSegmentCount);
    if (Number.isInteger(originalCount) && Number.isInteger(matchedCount) && originalCount > 0) {
      const changeRate = Math.round(((matchedCount - originalCount) / originalCount) * 100);
      setMatchStats(
        t("toolbox_match_preview_stats")
          .replace("{from}", String(originalCount))
          .replace("{to}", String(matchedCount))
          .replace("{change}", `${changeRate >= 0 ? "+" : ""}${changeRate}%`),
        "success",
      );
    }
  }

  function defaultAutoPlan() {
    return {
      version: 2,
      enabled: false,
      manualReview: false,
      reviewBold: false,
      retainIntermediate: true,
      steps: [
        { id: "match", enabled: false, scriptPath: "", scriptSourceMode: "file", scriptText: "", matchMode: "script", extraSplitPunctuation: ["，", "。", "？", "！", "；", ",", ".", ";", "?", "!"], preservePunctuation: ["？", "！", "?", "!"], cleanMarkdownSymbols: false },
        { id: "cleanup", enabled: false, scriptPath: "", providerId: "deepseek", customPrompt: "", generateComparison: false },
        { id: "replace", enabled: false, replacements: [], conversion: "off" },
        { id: "proofread", enabled: false, providerId: "deepseek", customPrompt: "" },
        { id: "resegment", enabled: false, providerId: "deepseek", customPrompt: "" },
        { id: "ocr", enabled: false, videoPath: "", videoPathMode: "", regionMode: "full", regionX1: 0, regionY1: 0, regionX2: 100, regionY2: 100, threshold: 0.5, report: false },
        { id: "translate", enabled: false, providerId: "deepseek", target: "zh", mergeBilingual: false, embedTranslations: false, bilingualLineOrder: "", customPrompt: "", skipTargetLanguage: true },
        { id: "burn", enabled: false, videoEncoder: "auto" },
      ],
    };
  }

  function provider(providerId = $("postprocessProvider").value) {
    const providers = launcherRuntime.config.postprocessProviders;
    return providers.find((item) => item.id === providerId) || providers[0];
  }

  // custom / custom2 / custom3 是三个并列的「自定义接口」槽位，共用同一套显示与存储行为。
  function isCustomSlot(item) { return ["custom", "custom2", "custom3"].includes(String(item?.id || "")); }
  function customSlotLabelKey(item) {
    const suffix = String(item?.id || "").replace("custom", "");
    return suffix ? `llm_custom_provider_${suffix}` : "llm_custom_provider";
  }

  // 工具箱下拉只显示已填 URL 的 #2/#3 槽位；首个自定义槽位与设置页（补填入口）始终全量。
  function customSlotVisibleInToolbox(item) {
    if (!isCustomSlot(item) || item.id === "custom") return true;
    return Boolean(item.hasBaseUrl);
  }

  /** 重建两个供应商下拉：设置页显示全部槽位（未配置的也能选中补填），工具箱隐藏未填 URL 的 #2/#3。 */
  function fillProviderSelects(preferredProviderId = "") {
    const providers = launcherRuntime.config?.postprocessProviders || [];
    [$("postprocessProvider"), $("llmProvider")].forEach((select) => {
      if (!select) return;
      const previous = select.value || preferredProviderId;
      select.innerHTML = "";
      providers.forEach((item) => {
        if (select.id !== "llmProvider" && !customSlotVisibleInToolbox(item)) return;
        select.add(new Option(providerLabel(item), item.id));
      });
      const target = [previous, preferredProviderId].find((id) =>
        id && Array.from(select.options).some((option) => option.value === id));
      if (target) select.value = target;
    });
    syncProviderOptionLabels();
  }

  function providerLabel(item) {
    if (isCustomSlot(item)) return item.displayName || t(customSlotLabelKey(item)) || item.defaultLabel || item.label || t("llm_custom_provider");
    return item.label || item.defaultLabel || item.id;
  }

  function postprocessErrorText(result) {
    const detail = result?.detail || result?.error || "";
    return launcherRuntime.errorText
      ? launcherRuntime.errorText(result?.code || "", detail, result)
      : (detail || t("failed"));
  }

  function postprocessFieldId(field) {
    return ({
      postprocessApiKey: "llmApiKey",
      postprocessBaseUrl: "llmBaseUrl",
      postprocessModel: "llmModel",
      postprocessReasoningMode: "llmReasoningMode",
      postprocessDisplayName: "llmCustomDisplayName",
      postprocessPrompt: "postprocessPrompt",
      postprocessResegmentMaxChars: "postprocessResegmentMaxChars",
    })[field] || "";
  }

  function renderSettingsError(result) {
    const field = postprocessFieldId(result?.field);
    const message = postprocessErrorText(result);
    if (field) {
      setSettingsSaveStatus("");
      setFieldError(field, message);
    } else {
      setSettingsSaveStatus(message, "error", 0);
    }
    const status = `HTTP ${result.httpStatus}`;
    if (Number.isInteger(result.httpStatus) && message.startsWith(status)) {
      const summary = $(field ? `${field}Error` : "llmSettingsSaveStatus");
      const code = document.createElement("strong");
      code.textContent = status;
      summary.replaceChildren(code, message.slice(status.length));
    }
    renderProviderResponse(result);
    return message;
  }

  function renderProviderResponse({ connectionService, providerResponse, providerResponseTruncated, requestId } = {}) {
    const docs = {
      deepseek: "https://api-docs.deepseek.com/quick_start/error_codes/",
      qwen: "https://help.aliyun.com/zh/model-studio/error-code",
      zhipu: "https://docs.bigmodel.cn/cn/api/api-code",
      openai: "https://developers.openai.com/api/docs/guides/error-codes",
      openrouter: "https://learn.openrouter.ai/courses/first-request/when-a-request-fails",
    };
    const button = $("llmTestDocs");
    const known = Object.hasOwn(docs, connectionService);
    const custom = connectionService === "" && isCustomSlot(provider($("llmProvider").value));
    button.classList.toggle("hidden", !known && !custom);
    if (known || custom) {
      const label = button.querySelector("span");
      label.dataset.i18n = known ? "llm_test_docs" : "key_probe_protocol_docs";
      label.textContent = t(label.dataset.i18n);
      const url = known ? docs[connectionService] : docs.openai;
      button.onclick = () => void bridge("open_url", { url });
    }

    // Only the bridge's redacted probe fields are eligible. Never render an
    // exception, request payload, or HTML from the provider as diagnostic UI.
    const toggle = $("llmResponseToggle");
    const panel = $("llmResponse");
    const body = $("llmResponseBody");
    const id = $("llmRequestId");
    const note = $("llmResponseNote");
    toggle.hidden = !providerResponse && !requestId;
    const show = (open) => {
      const label = toggle.querySelector("span");
      label.dataset.i18n = open ? "llm_response_hide" : "llm_response_view";
      label.textContent = t(label.dataset.i18n);
      toggle.setAttribute("aria-expanded", String(open));
      panel.hidden = !open;
      body.hidden = !providerResponse;
      body.textContent = open && providerResponse ? providerResponse : "";
      id.hidden = !requestId;
      id.textContent = open && requestId ? `Request ID · ${requestId}` : "";
      note.hidden = !providerResponse;
      note.dataset.i18n = providerResponseTruncated ? "llm_response_truncated" : "llm_response_redacted";
      note.textContent = t(note.dataset.i18n);
      if (open) panel.scrollIntoView({ block: "nearest" });
    };
    show(false);
    toggle.onclick = toggle.hidden ? null : () => show(panel.hidden);
  }

  function syncProviderOptionLabels() {
    const providers = launcherRuntime.config?.postprocessProviders || [];
    [$("postprocessProvider"), $("llmProvider")].forEach((select) => {
      providers.forEach((item) => {
        const option = Array.from(select.options).find((candidate) => candidate.value === item.id);
        if (!option) return;
        const label = providerLabel(item);
        const model = String(item.model || "").trim();
        option.textContent = select.id === "postprocessProvider" && model && model !== label
          ? `${label} · ${model}` : label;
      });
    });
  }

  /** 供应商的密钥状态文案：本地回环服务不需要密钥，用专门文案而不是「未保存」。 */
  function providerKeyStatusText(item) {
    return item.maskedApiKey
      ? t("redesign_key_ready")
      : item.apiKeyRequired === false
        ? t("toolbox_key_not_required")
        : t("redesign_key_missing");
  }

  // The badge describes the current form. A saved key alone cannot establish verification.
  function renderLlmVerification(action) {
    if (action === "edited") setSettingsSaveStatus("");
    const badge = $("llmVerification");
    const selected = $("llmProvider").value;
    badge.hidden = !selected;
    if (!selected) return;
    if (action) badge.dataset.form = action;
    const draft = badge.dataset.form;
    const status = draft === "edited" || draft === "failed"
      ? draft : autoLlmReady(selected) ? "verified" : "unverified";
    badge.dataset.state = status;
    badge.textContent = t("llm_badge_" + status);
  }

  function renderProviderKeyStatus(item, action) {
    renderLlmVerification(action);
    const keyStatus = providerKeyStatusText(item);
    $("llmKeyStatus").textContent = keyStatus;
    $("llmKeyStatus").hidden = item.apiKeyRequired !== false || Boolean(item.maskedApiKey);
    const toolboxProvider = provider();
    $("postprocessProviderStatus").textContent = `${providerLabel(toolboxProvider)} · ${providerKeyStatusText(toolboxProvider)}`;
    const pill = $("postprocessKeyStatus");
    pill.dataset.state = toolboxProvider.maskedApiKey ? "ready" : toolboxProvider.apiKeyRequired === false ? "none" : "missing";
    pill.textContent = pill.dataset.state === "none" ? t("toolbox_key_none") : providerKeyStatusText(toolboxProvider);
    $("postprocessProvider").dataset.title = $("postprocessProvider").selectedOptions?.[0]?.text || "";
  }

  async function loadPostprocessApiKey(providerId, fallbackMask = "") {
    const requestId = ++postprocessApiKeyRequest;
    try {
      const result = await bridge("get_postprocess_settings", { providerId });
      if (requestId !== postprocessApiKeyRequest || $("llmProvider").value !== providerId) return;
      const field = $("llmApiKey");
      if (!result?.ok) {
        if (!field.value.trim()) field.placeholder = fallbackMask;
        return;
      }
      if (hasLlmDraft()) return;
      const item = provider(providerId);
      if (result.baseUrl && result.baseUrl !== $("llmBaseUrl").value.trim()) return;
      item.maskedApiKey = result.maskedApiKey || item.maskedApiKey;
      item.hasApiKey = Boolean(result.apiKey || item.hasApiKey);
      renderProviderKeyStatus(item);
      if (field.value.trim()) return;
      field.value = result.apiKey || "";
      field.placeholder = "";
    } catch (error) {
      if (requestId === postprocessApiKeyRequest && $("llmProvider").value === providerId && !$("llmApiKey").value.trim()) {
        $("llmApiKey").placeholder = fallbackMask;
      }
    }
  }

  function syncReasoning(saved, modelChanged = false) {
    const id = $("llmProvider").value;
    const url = $("llmBaseUrl").value.trim();
    const item = provider(id);
    const catalog = item.modelsUrl === url ? item.reasoningEfforts : null;
    const choices = reasoningChoices(id, url, $("llmModel").value, catalog);
    syncReasoningSelect($("llmReasoningMode"), choices, saved, modelChanged);
    const hint = $("llmReasoningHint");
    hint.dataset.i18n = "llm_reasoning_" + choices.source;
    hint.textContent = t(hint.dataset.i18n);
  }

  function renderModelChoiceList(query = "") {
    const list = $("llmModelOptions");
    const normalizedQuery = String(query || "").trim().toLocaleLowerCase();
    const visibleModels = normalizedQuery
      ? modelChoices.filter((model) => model.toLocaleLowerCase().includes(normalizedQuery))
      : modelChoices;
    list.textContent = "";
    visibleModels.forEach((model) => {
      const option = document.createElement("button");
      option.type = "button";
      option.className = "llm-model-option";
      option.setAttribute("role", "option");
      option.setAttribute("aria-selected", String(model === $("llmModel").value.trim()));
      option.textContent = model;
      option.addEventListener("mousedown", (event) => event.preventDefault());
      option.addEventListener("click", () => {
        const changed = $("llmModel").value.trim() !== model;
        $("llmModel").value = model;
        syncReasoning(undefined, changed);
        if (changed) renderLlmVerification("edited");
        setFieldError("llmModel", "");
        setModelChoicesOpen(false);
        $("llmModel").focus();
      });
      list.append(option);
    });
    list.classList.toggle("hidden", !modelChoicesOpen || visibleModels.length === 0);
  }

  function setModelChoicesOpen(open, query = "") {
    modelChoicesOpen = Boolean(open && modelChoices.length);
    $("llmModelChoicesToggle").setAttribute("aria-expanded", String(modelChoicesOpen));
    $("llmModel").setAttribute("aria-expanded", String(modelChoicesOpen));
    renderModelChoiceList(query);
  }

  function renderModelChoices(models = []) {
    const status = $("llmModelStatus");
    modelChoices = Array.from(new Set(
      (Array.isArray(models) ? models : [])
        .map((value) => String(value || "").trim())
        .filter(Boolean),
    ));
    $("llmModelChoicesToggle").classList.toggle("hidden", modelChoices.length === 0);
    setModelChoicesOpen(false);
    status.classList.toggle("hidden", modelChoices.length === 0);
    status.textContent = modelChoices.length
      ? t("llm_models_loaded").replace("{count}", String(modelChoices.length))
      : "";
  }

  function updateCustomDisplayName(value) {
    const item = provider($("llmProvider").value);
    if (!isCustomSlot(item)) return;
    item.displayName = String(value || "").trim();
    item.label = providerLabel(item);
    syncProviderOptionLabels();
    fillProviderSelects();
    renderProviderKeyStatus(item);
  }

  function autoSourcePath() {
    return $("jsonPath").value.trim() || $("srtPath").value.trim();
  }

  function fileName(path) {
    const value = String(path || "").trim();
    return value.split(/[\\/]/u).pop() || value;
  }

  function clearChainSelection() {
    document.querySelectorAll(".toolbox-chain-file.selected, .toolbox-chain-source.selected").forEach((button) => button.classList.remove("selected"));
  }

  function rememberSubtitleSource(path) {
    if (path && SUBTITLE_EXTS.has(extension(path))) subtitleSources.add(path);
  }

  function renderSubtitlePathRow(path) {
    const open = editingSubtitlePath ?? !path;
    const toggle = $("toolboxPathToggle");
    toggle.setAttribute("aria-expanded", String(open));
    toggle.dataset.i18n = open ? "toolbox_hide_path" : "toolbox_edit_path";
    toggle.textContent = t(toggle.dataset.i18n);
    $("toolboxPathRow").classList.toggle("hidden", !open);
  }

  function syncInputName() {
    const path = $("toolboxInputPath").value.trim() || autoSourcePath();
    const select = $("toolboxInputName");
    const paths = new Set(subtitleSources);
    if (autoSourcePath()) paths.add(autoSourcePath());
    if (path) paths.add(path);
    const counts = new Map();
    for (const source of paths) {
      const name = fileName(source);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    select.replaceChildren();
    if (!path) {
      const empty = new Option(t("toolbox_input_empty"), "");
      empty.disabled = true;
      select.add(empty);
    }
    for (const source of paths) {
      const name = fileName(source);
      select.add(new Option(counts.get(name) > 1 ? source : name, source));
    }
    const browse = new Option(t(path ? "toolbox_browse_subtitle" : "ocr_select_file"), "");
    browse.dataset.browse = "true";
    select.add(browse);
    select.value = path;
    select.dataset.title = path;
    renderSubtitlePathRow(path);
    renderChainSource(comparisonByInput.get(path)?.sourcePath);
  }

  function syncUtilityMediaName() {
    const path = $("toolboxUtilityMediaPath").value.trim();
    const name = $("toolboxUtilityMediaName");
    if (name.title !== path) clearScriptAlignmentCheck();
    const hasPath = Boolean(path);
    name.textContent = hasPath ? fileName(path) : t("toolbox_input_empty");
    name.title = path;
    name.classList.toggle("empty", !hasPath);
  }

  function syncTimestampMediaName() {
    const path = $("toolboxTimestampMediaPath").value.trim();
    const name = $("toolboxTimestampMediaName");
    if (!name) return;
    const hasPath = Boolean(path);
    name.textContent = hasPath ? fileName(path) : t("toolbox_input_empty");
    name.title = path;
    name.classList.toggle("empty", !hasPath);
  }

  function syncBurnSubtitleName() {
    const path = $("toolboxBurnSubtitlePath").value.trim();
    const name = $("toolboxBurnSubtitleName");
    const hasPath = Boolean(path);
    name.textContent = hasPath ? fileName(path) : t("toolbox_input_empty");
    name.title = path;
    name.classList.toggle("empty", !hasPath);
  }

  function syncAlignmentName(pathId, nameId) {
    const path = $(pathId).value.trim();
    const name = $(nameId);
    const hasPath = Boolean(path);
    name.textContent = hasPath ? fileName(path) : t("toolbox_input_empty");
    name.title = path;
    name.classList.toggle("empty", !hasPath);
  }

  function syncAlignmentNames() {
    syncAlignmentName("toolboxAlignmentProjectPath", "toolboxAlignmentProjectName");
    if ($("toolboxAlignmentScriptMode").value === "text") {
      $("toolboxAlignmentScriptName").textContent = "";
      $("toolboxAlignmentScriptName").classList.add("hidden");
    } else {
      syncAlignmentName("toolboxAlignmentScriptPath", "toolboxAlignmentScriptName");
    }
  }

  function syncPaths() {
    if (!inputManual) {
      const next = autoSourcePath();
      if ($("toolboxInputPath").value !== next) {
        $("toolboxInputPath").value = next;
        $("toolboxInputDropNotice").classList.add("hidden");
        clearChainSelection();
        setFieldError("toolboxInputPath", "");
      }
    }
    if (utilityMediaSource === "launcher") $("toolboxUtilityMediaPath").value = $("mediaPath").value.trim();
    if (!timestampMediaManual && $("toolboxTimestampMediaPath").value !== $("mediaPath").value.trim()) {
      $("toolboxTimestampMediaPath").value = $("mediaPath").value.trim();
    }
    if (!subtitleBurnManual) {
      const source = $("srtPath").value.trim();
      $("toolboxBurnSubtitlePath").value = SUBTITLE_BURN_EXTS.has(extension(source)) ? source : "";
    }
    if (!alignmentProjectManual) $("toolboxAlignmentProjectPath").value = $("jsonPath").value.trim();
    syncOcrVideo();
    syncInputName();
    syncUtilityMediaName();
    syncTimestampMediaName();
    syncBurnSubtitleName();
    syncAlignmentNames();
  }

  function autoOcrVideoPath() {
    const mediaPath = $("mediaPath").value.trim();
    return VIDEO_EXTS.has(extension(mediaPath)) ? mediaPath : "";
  }



  function syncOcrVideo() {
    // A newly selected video is the most concrete OCR source. Do not let a stale project path from the previous transcription suppress it.
    if (!ocrVideoManual) $("ocrVideoPath").value = autoOcrVideoPath();
  }

  function renderOcrRegion() {
    ocrPreview.render();
    renderOcrSource();
  }

  function renderOcrSource() {
    $("ocrVideoSource").textContent = t(ocrVideoManual ? "ocr_selected_video" : "ocr_project_video");
    $("pickOcrVideo").dataset.title = t("ocr_select_video");
    $("pickToolboxInput").dataset.title = t("ocr_select_file");
  }

  function renderOcrModel() {
    const config = launcherRuntime.config || {};
    const models = Array.isArray(config.ocrModels) && config.ocrModels.length
      ? config.ocrModels
      : [
        { id: "pp-ocrv6-tiny", label: "PP-OCRv6 tiny（CPU）", installed: false, status: "missing" },
        { id: "pp-ocrv6-small", label: "PP-OCRv6 small（CPU）", installed: false, status: "missing" }
      ];
    const select = $("ocrModel");
    const selected = select.value || config.ocrModelId || models[0].id;
    select.textContent = "";
    models.forEach((model) => select.add(new Option(
      model.id === "pp-ocrv6-tiny" ? t("toolbox_ocr_model_tiny") : (model.id === "pp-ocrv6-small" ? t("toolbox_ocr_model_small") : (model.label || model.id)),
      model.id,
    )));
    select.value = models.some((model) => model.id === selected) ? selected : models[0].id;
    const model = models.find((item) => item.id === select.value) || models[0];
    const runtime = config.ocrRuntime || {};
    const ready = Boolean(runtime.ready && model.installed);
    $("ocrModelStatus").textContent = ready ? t("toolbox_ocr_model_ready") : t("toolbox_ocr_model_missing");
    $("ocrModelStatus").classList.toggle("error", !ready);
    $("ocrModelHint").textContent = t(model.id === "pp-ocrv6-small" ? "ocr_small_info" : "ocr_tiny_info");
    $("ocrModelStatus").classList.toggle("ocr-sr-only", ready);
    $("openOcrSettings").dataset.title = t(ready ? "toolbox_ocr_view_settings" : "toolbox_ocr_open_settings");
    $("runOcrDedup").disabled = busy || !ready;
  }

  function alignmentModelLabel(model) {
    const id = String(model?.id || model?.modelId || "");
    if (document.documentElement.lang !== "zh-CN") {
      if (id === "qwen3-forced-aligner-0.6b") return "Qwen3-ForcedAligner 0.6B";
      if (id === "firered-asr2-ctc") return "FireRedASR2-CTC (CPU)";
    }
    return model?.label || model?.modelRef || id;
  }

  function renderAlignmentModelControls(selectId, statusId, runId, { scriptMode = false } = {}) {
    const config = launcherRuntime.config || {};
    let models = Array.isArray(config.alignmentModels) && config.alignmentModels.length
      ? config.alignmentModels
      : [
        { id: "qwen3-forced-aligner-0.6b", label: "Qwen3-ForcedAligner 0.6B", installed: false, runtimeAvailable: false, status: "missing" },
        { id: "firered-asr2-ctc", label: "FireRedASR2-CTC（CPU）", installed: false, runtimeAvailable: false, status: "missing" },
      ];
    if (scriptMode) models = models.filter((model) => model.id === "qwen3-forced-aligner-0.6b");
    if (!models.length) models = [{ id: "qwen3-forced-aligner-0.6b", installed: false, runtimeAvailable: false }];
    const select = $(selectId);
    if (!select) return;
    const selected = select.value || config.alignmentModelId || models.find((model) => model.installed)?.id || models[0].id;
    select.textContent = "";
    models.forEach((model) => select.add(new Option(alignmentModelLabel(model), model.id)));
    select.value = models.some((model) => model.id === selected) ? selected : models[0].id;
    const model = models.find((item) => item.id === select.value) || models[0];
    const runtimeReady = model.runtimeAvailable === undefined
      ? Boolean(config.localRuntime?.ready)
      : Boolean(model.runtimeAvailable);
    const ready = Boolean(model.installed && runtimeReady);
    let statusKey = "alignment_model_missing";
    if (model.status === "checking") statusKey = "alignment_model_checking";
    else if (model.status === "runtime_missing" || !runtimeReady) statusKey = "alignment_model_runtime_missing";
    else if (ready) statusKey = "alignment_model_ready";
    $(statusId).textContent = t(statusKey);
    $(statusId).classList.toggle("error", !ready);
    $(runId).disabled = busy || !ready;
  }

  function renderTimestampModel() {
    renderAlignmentModelControls("toolboxTimestampModel", "toolboxTimestampModelStatus", "runTimestampAlignment");
    renderAlignmentModelControls("toolboxScriptAlignmentModel", "toolboxScriptAlignmentModelStatus", "runScriptAlignment", { scriptMode: true });
    $("checkScriptAlignment").disabled = busy;
  }

  function renderProvider(providerId = $("postprocessProvider").value, { syncToolbox = true } = {}) {
    const item = provider(providerId);
    syncProviderOptionLabels();
    if (syncToolbox && Array.from($("postprocessProvider").options).some((option) => option.value === item.id)) {
      $("postprocessProvider").value = item.id;
    }
    $("llmProvider").value = item.id;
    $("llmBaseUrl").value = item.baseUrl || "";
    $("llmModel").value = item.model || "";
    renderModelChoices(item.modelsUrl === $("llmBaseUrl").value.trim() ? item.availableModels : []);
    syncReasoning(item.reasoningMode || "off");
    fillBatchSettings(item, t, !$("aiBatchDefault").value || !$("aiBatchDefault").dataset.edited);
    $("llmApiKey").value = "";
    $("llmApiKey").placeholder = "";
    $("llmCustomDisplayNameField").classList.toggle("hidden", !isCustomSlot(item));
    $("llmEndpointHint").hidden = !isCustomSlot(item);
    $("llmCustomDisplayName").value = isCustomSlot(item) ? item.displayName || "" : "";
    clearSettingsErrors();
    setSettingsSaveStatus("");
    renderProviderKeyStatus(item, "loaded");
    void loadPostprocessApiKey(item.id, item.maskedApiKey || "");
  }

  // 工具箱是独立页面：打开即切到工具箱页，关闭回到转写页。
  // 「仅配置」模式（自动后处理的「配置」按钮）显示「返回转写」入口。
  function setOpen(open, tool = activeToolId) {
    if (!open) {
      toolboxOpenMode = "manual";
      cancelPendingAutoStep();
    }
    $("toolboxBackToTranscribe").classList.toggle("hidden", toolboxOpenMode !== "auto-config");
    syncPaths();
    if (open) {
      launcherRuntime.showPage("toolbox");
      selectTool(tool || redesignUI.lastTool());
    } else if (launcherRuntime.getActivePage() === "toolbox") {
      launcherRuntime.navigateTo("transcribe");
    }
  }

  function setTestConnectionAttention(attention) {
    $("testLlmConnection")?.classList.toggle("attention", Boolean(attention));
  }

  function toolboxSectionForTool(tool) {
    return ["ocrTerms", "scriptAlignment", "alignment", "waveform", "ffconcat", "burnSubtitle", "extractAudio"].includes(tool) ? "utilities" : "postprocess";
  }

  function activeToolboxView() {
    return $("toolboxToolNav");
  }

  // 「处理结果」与「模型实时输出」是各工具标签共享的区域：只随产出它的工具
  // 标签显示，切到其他标签时隐藏、切回时恢复，避免旧结果被误读成当前工具的。
  function syncSharedOutputVisibility() {
    const visible = Boolean(toolboxResultTool) && toolboxResultTool === toolIdentity();
    $("toolboxResult").classList.toggle("hidden", !visible);
    $("toolboxStreamOutput").classList.toggle("hidden", !toolboxStreamTool || toolboxStreamTool !== toolIdentity());
  }

  function toolIdentity(tool = activeToolId) {
    return tool === "llm" ? `llm:${$("postprocessOperation").value}` : tool;
  }

  function resultOwningTool() {
    return busy && runningToolId ? runningToolId : toolIdentity();
  }

  // 实时输出区在工具箱顶部；运行按钮在面板下方，滚动回顶让用户看到 AI 输出。
  function scrollToolboxContentToTop() {
    document.querySelector("#toolboxPanel .toolbox-content")?.scrollTo({ top: 0, behavior: "smooth" });
  }

  function placeUtilityMediaField(tool) {
    const field = $("toolboxUtilityMediaDropZone");
    const alignment = tool === "alignment";
    const override = alignment && $("toolboxRecordingInputMode").value === "project";
    if (alignment) $("toolboxAlignmentProjectDropZone").after(field);
    else if (field.parentElement === $("toolboxAlignmentInputs")) $("toolboxUtilitiesView").prepend(field);
    const label = field.querySelector("label");
    label.dataset.i18n = override ? "toolbox_alignment_input_media" : "toolbox_utility_media";
    label.textContent = t(label.dataset.i18n);
    const input = $("toolboxUtilityMediaPath");
    input.dataset.i18nPlaceholder = override ? "toolbox_alignment_media_placeholder" : "toolbox_utility_media_placeholder";
    input.placeholder = t(input.dataset.i18nPlaceholder);
  }

  function syncUtilityMediaFieldState() {
    const disabled = busy || (!$("toolboxBurnSubtitlePanel").classList.contains("hidden")
      && $("toolboxGreenScreen").checked && !$("toolboxGreenScreenIncludeAudio").checked);
    const field = $("toolboxUtilityMediaDropZone");
    field.classList.toggle("is-disabled", disabled);
    field.setAttribute("aria-disabled", String(disabled));
    field.classList.remove("drag-over");
    $("toolboxUtilityMediaPath").disabled = disabled;
    $("pickToolboxUtilityMedia").disabled = disabled;
  }

  // 绿幕尺寸下拉只在勾选「生成绿幕视频」时显示；默认 4K。
  function syncGreenScreenSizeFieldState() {
    $("toolboxGreenScreenSizeField").classList.toggle("hidden", !$("toolboxGreenScreen").checked);
    $("toolboxGreenScreenAudioField").classList.toggle("hidden", !$("toolboxGreenScreen").checked);
  }

  function selectToolboxSection(section) {
    activeToolboxSection = section;
    document.querySelectorAll("[data-toolbox-section]").forEach((tab) => {
      const active = tab.dataset.toolboxSection === section;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    $("toolboxPostprocessView").classList.toggle("hidden", section !== "postprocess");
    $("toolboxUtilitiesContent").classList.toggle("hidden", section !== "utilities");
    $("toolboxUtilitiesView").classList.toggle("hidden", section !== "utilities");
    $("toolboxPanel").classList.toggle("toolbox-utilities-active", section === "utilities");
    const activeTab = [...activeToolboxView().querySelectorAll(".toolbox-tab:not(.hidden)")].find((tab) => toolboxSectionForTool(tab.dataset.tool) === section && tab.classList.contains("active"))
      || [...activeToolboxView().querySelectorAll(".toolbox-tab:not(.hidden)")].find((tab) => toolboxSectionForTool(tab.dataset.tool) === section);
    if (activeTab) selectTool(activeTab.dataset.tool);
  }

  function selectTool(tool) {
    const targetTab = [...document.querySelectorAll(".toolbox-tab")].find((tab) => tab.dataset.tool === tool);
    if (targetTab?.classList.contains("hidden")) return;
    const section = toolboxSectionForTool(tool);
    activeToolId = tool;
    comboPresets?.activate(tool === "llm" && activeLlmOperation === "combo");
    activeToolboxSection = section;
    $("toolboxPostprocessView").classList.toggle("hidden", section !== "postprocess");
    $("toolboxUtilitiesContent").classList.toggle("hidden", section !== "utilities");
    $("toolboxUtilitiesView").classList.toggle("hidden", section !== "utilities");
    document.querySelectorAll(".toolbox-tab").forEach((tab) => {
      const active = tab.dataset.tool === tool;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
      tab.tabIndex = active ? 0 : -1;
    });
    Object.entries(panels).forEach(([name, id]) => $(id).classList.toggle("hidden", name !== tool));
    syncSharedOutputVisibility();
    syncUtilityMediaFieldState();
    document.querySelectorAll("[data-tool-action]").forEach((action) => {
      action.classList.toggle("hidden", action.dataset.toolAction !== tool || toolboxOpenMode === "auto-config");
    });
    const configOnly = toolboxOpenMode === "auto-config";
    // Upstream split script alignment into a standalone tool; move only existing-project input.
    if (tool === "timestamps") $("toolboxTimestampsPanel").prepend($("toolboxInputDropZone"));
    else $("toolboxPostprocessView").prepend($("toolboxInputDropZone"));
    $("toolboxInputDropZone").classList.toggle("hidden", section !== "postprocess" || configOnly);
    placeUtilityMediaField(tool);
    $("toolboxUtilityMediaDropZone").classList.toggle("hidden", !["ocrTerms", "scriptAlignment", "alignment", "burnSubtitle", "extractAudio", "waveform"].includes(tool) || configOnly);
    $("toolboxAudioTrackField").classList.toggle("hidden", !(section === "utilities" && ["waveform", "extractAudio"].includes(tool)));
    $("toolboxChain").classList.toggle("hidden", section !== "postprocess" || !$("toolboxChainList").children.length);
    $("toolboxOutputField").classList.toggle("hidden", section !== "postprocess" || configOnly);
    $("toolboxConfigOnlyHint")?.classList.toggle("hidden", !configOnly);
    renderMediaToolAction();
    redesignUI?.select(tool, $("postprocessOperation").value);
  }

  function moveToolFocus(event) {
    const tools = [...event.currentTarget.closest('[role="tablist"]').querySelectorAll(".toolbox-tab:not(.hidden,.off-workspace,:disabled)")];
    const currentIndex = tools.indexOf(event.currentTarget);
    if (currentIndex < 0) return;
    const offset = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
    const target = event.key === "Home"
      ? tools[0]
      : event.key === "End"
        ? tools.at(-1)
        : tools[(currentIndex + offset + tools.length) % tools.length];
    if (!target) return;
    event.preventDefault();
    selectTool(target.dataset.tool);
    if (target.dataset.operation) switchLlmOperation(target.dataset.operation === "translate" ? autoLlmOperation("translate") : target.dataset.operation);
    target.focus();
  }


  function renderPostprocessResultActions() {
    $("retryCombo").classList.toggle("hidden", busy || !comboRetry || comboRetry.input !== $("toolboxInputPath").value);
    const stop = $("stopToolboxPostprocess");
    const settings = $("toolboxPostprocessSettings");
    if (stop) {
      const canStop = busy && activePostprocessOperationId && postprocessOperationReady;
      stop.textContent = t(postprocessCancelling ? "toolbox_status_cancelling_ai" : "toolbox_stop_ai");
      stop.classList.toggle("hidden", !canStop);
      stop.disabled = !canStop || postprocessCancelling;
    }
    if (settings) settings.classList.toggle("hidden", !postprocessSettingsActionVisible);
  }

  function setResult(message, kind = "", options = {}) {
    const result = $("toolboxResult");
    toolboxResultTool = resultOwningTool();
    syncSharedOutputVisibility();
    $("toolboxResultText").textContent = message;
    lastResegmentSummary = options.resegment || null;
    $("toolboxResultText").classList.toggle("hidden", Boolean(lastResegmentSummary));
    $("toolboxResultActions").classList.toggle("hidden", Boolean(lastResegmentSummary));
    renderResegmentSummary($("toolboxResegmentSummary"), lastResegmentSummary);
    postprocessSettingsActionVisible = Boolean(options.showAiSettings);
    result.classList.toggle("success", kind === "success");
    result.classList.toggle("partial", kind === "partial");
    result.classList.toggle("error", kind === "error");
    renderPostprocessResultActions();
    if (kind === "error" || options.revealWarning === true) {
      launcherRuntime.revealFeedback?.(result, message);
    }
  }

  function newPostprocessOperationId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    postprocessOperationSequence += 1;
    return `maw-postprocess-${Date.now()}-${postprocessOperationSequence}`;
  }

  function beginAiPostprocessOperation() {
    toolboxStreamTool = "";
    activePostprocessOperationId = newPostprocessOperationId();
    displayedPostprocessOperationId = activePostprocessOperationId;
    postprocessOperationReady = false;
    postprocessCancelling = false;
    postprocessSettingsActionVisible = false;
    renderPostprocessResultActions();
    return activePostprocessOperationId;
  }

  function finishAiPostprocessOperation(operationId, cancelled = false) {
    if (!operationId || activePostprocessOperationId !== operationId) return false;
    // The event pump can deliver the last stream batch after the bridge result.
    // Keep that display identity until the next run, unless cancellation won.
    if (cancelled) displayedPostprocessOperationId = "";
    activePostprocessOperationId = "";
    postprocessOperationReady = false;
    postprocessCancelling = false;
    renderPostprocessResultActions();
    return true;
  }

  async function cancelAiPostprocess() {
    const operationId = activePostprocessOperationId;
    if (!operationId || !busy || !postprocessOperationReady || postprocessCancelling) return;
    postprocessCancelling = true;
    setResult(t("toolbox_status_cancelling_ai"));
    try {
      const result = await bridge("cancel_postprocess", { operationId });
      if (activePostprocessOperationId !== operationId) return;
      if (!result?.ok) throw new Error(postprocessErrorText(result));
      if (result?.cancelled === true) displayedPostprocessOperationId = "";
      if (result?.cancelled === false) {
        postprocessCancelling = false;
        renderPostprocessResultActions();
        setResult(t("toolbox_ai_cancel_too_late"));
      }
    } catch (error) {
      if (activePostprocessOperationId !== operationId) return;
      postprocessCancelling = false;
      setResult(`${t("toolbox_ai_cancel_failed")}: ${String(error?.message || error || t("failed"))}`, "error");
    }
  }

  function resetMediaToolLog() {
    mediaToolLogLines = [];
    const box = $("toolboxMediaLog");
    const text = $("toolboxMediaLogText");
    if (!box || !text) return;
    text.textContent = "";
    box.classList.add("hidden");
  }

  function beginMediaToolLog() {
    resetMediaToolLog();
    const waiting = t("toolbox_ffmpeg_waiting");
    if (waiting) renderMediaToolLog({ message: waiting });
  }

  function renderMediaToolLog(event) {
    const message = String(event?.message || "").trim();
    const box = $("toolboxMediaLog");
    const text = $("toolboxMediaLogText");
    if (!message || !box || !text) return;
    mediaToolLogLines.push(message);
    if (mediaToolLogLines.length > 3) mediaToolLogLines = mediaToolLogLines.slice(-3);
    text.textContent = mediaToolLogLines.join("\n");
    box.classList.remove("hidden");
    text.scrollTop = text.scrollHeight;
  }

  function renderPostprocessStatus(event) {
    if (!busy || postprocessCancelling) return;
    if (activePostprocessOperationId && event.operationId !== activePostprocessOperationId) return;
    if (!activePostprocessOperationId && event.operationId) return;
    if (activePostprocessOperationId && event.stage === "admitted") postprocessOperationReady = true;
    let message = t(event.key || "toolbox_running");
    Object.entries(event).forEach(([key, value]) => {
      message = message.replaceAll(`{${key}}`, String(value));
    });
    setResult(message);
  }

  function resetStreamOutput() {
    streamBatch = 0;
    toolboxStreamTool = "";
    $("toolboxStreamOutput").classList.add("hidden");
    $("toolboxThinkingPanel").classList.add("hidden");
    $("toolboxThinkingOutput").textContent = "";
    $("toolboxModelOutput").textContent = "";
    $("toolboxStreamMeta").textContent = "";
    $("toolboxThinkingCount").textContent = "";
    $("toolboxModelCount").textContent = "";
  }

  function beginStreamOutput() {
    toolboxResultTool = toolboxStreamTool || resultOwningTool();
    resetStreamOutput();
    toolboxStreamTool = toolboxResultTool;
    $("toolboxModelPanel").open = true;
    syncSharedOutputVisibility();
  }

  function appendStreamText(element, text) {
    element.textContent += String(text || "");
    element.scrollTop = element.scrollHeight;
  }

  function renderPostprocessStream(event) {
    if (!displayedPostprocessOperationId || event.operationId !== displayedPostprocessOperationId) return;
    // Follow newer batches even when the provider sends no reset between requests.
    const batch = Number(event.batch || 0);
    if (batch < streamBatch) return;
    if (event.kind === "reset" || batch > streamBatch) {
      beginStreamOutput();
      streamBatch = batch;
    }
    if (event.kind === "reset" || (batch && batch !== streamBatch)) return;
    const text = String(event.text || "");
    if (!text) return;
    if (batch > 0) {
      $("toolboxStreamMeta").textContent = t("toolbox_stream_batch").replace("{batch}", String(batch));
      if (Number(event.attempt || 1) > 1) {
        $("toolboxStreamMeta").textContent += t("toolbox_stream_retry").replace("{retry}", String(Number(event.attempt) - 1));
      }
    }
    if (event.kind === "reasoning") {
      $("toolboxThinkingPanel").classList.remove("hidden");
      $("toolboxThinkingPanel").open = true;
      appendStreamText($("toolboxThinkingOutput"), text);
      $("toolboxThinkingCount").textContent = t("toolbox_stream_chars").replace("{count}", String($("toolboxThinkingOutput").textContent.length));
      return;
    }
    appendStreamText($("toolboxModelOutput"), text);
    $("toolboxModelCount").textContent = t("toolbox_stream_chars").replace("{count}", String($("toolboxModelOutput").textContent.length));
  }

  function setSettingsSaveStatus(message, kind = "", timeoutMs = 2400) {
    const status = $("llmSettingsSaveStatus");
    if (!status) return;
    if (!$("llmResponseToggle").hidden || !$("llmTestDocs").classList.contains("hidden")) renderProviderResponse();
    if ($("llmModelError").textContent) setFieldError("llmModel", "");
    window.clearTimeout(saveStatusTimer);
    status.textContent = message;
    status.classList.toggle("success", kind === "success");
    status.classList.toggle("error", kind === "error");
    if (kind === "error") launcherRuntime.revealFeedback?.(status, message);
    else if (!message) launcherRuntime.revealFeedback?.(status, "");
    if (message && timeoutMs > 0) {
      saveStatusTimer = window.setTimeout(() => setSettingsSaveStatus(""), timeoutMs);
    }
  }

  function setBusy(nextBusy, statusKey = "toolbox_running") {
    busy = nextBusy;
    if (nextBusy) {
      if (!runningToolId) runningToolId = toolIdentity();
      if (!activePostprocessOperationId) {
        displayedPostprocessOperationId = "";
        resetStreamOutput();
      }
    } else {
      runningToolId = "";
    }
    $("toolboxProgress").classList.toggle("hidden", !busy);
    $("toolboxInputName").disabled = busy;
    $("toolboxPathToggle").disabled = busy;
    recordingChoices.forEach(button => { button.disabled = busy; });
    ["toolboxScriptAlignmentModel", "runScriptAlignment"].forEach((id) => { $(id).disabled = busy; });
    ["toolboxTimestampScriptPath", "toolboxTimestampScriptText", "toolboxTimestampScriptModeText", "toolboxTimestampScriptModeFile", "pickToolboxTimestampScript", "toolboxTimestampLanguage", "toolboxTimestampSilenceMs", "toolboxTimestampSilenceDb", "toolboxTimestampAnchorsPath", "pickToolboxTimestampAnchors", "toolboxTimestampAudioTrack", "toolboxTimestampOutputDirectory", "pickToolboxTimestampOutput", "checkScriptAlignment"].forEach((id) => { $(id).disabled = busy; });
    ["toolboxTermsOpen", "generateWaveform", "runWaveform", "toolboxGenerateSpectral", "runScriptMatch", "runTimestampAlignment", "runOcrDedup", "runLlmPostprocess", "runFixedProcess", "runFfconcatRebuild", "runBurnSubtitle", "runExtractAudio", "runToolboxAlignment", "stopToolboxAlignment", "saveLlmSettings", "testLlmConnection", "getLlmModels", "toolboxInputPath", "pickToolboxInput", "toolboxUtilityMediaPath", "pickToolboxUtilityMedia", "toolboxTimestampModel", "toolboxTimestampMode", "toolboxTimestampMediaPath", "pickToolboxTimestampMedia", "toolboxBurnSubtitlePath", "pickToolboxBurnSubtitle", "toolboxGreenScreen", "toolboxGreenScreenIncludeAudio", "toolboxGreenScreenSize", "toolboxAudioTrack", "toolboxAlignmentProjectPath", "pickToolboxAlignmentProject", "toolboxAlignmentScriptPath", "toolboxAlignmentScriptText", "toolboxAlignmentScriptModeText", "toolboxAlignmentScriptModeFile", "pickToolboxAlignmentScript", "toolboxAlignmentGapMinimum", "toolboxAlignmentGapThreshold", "toolboxAlignmentGapLeadIn", "toolboxAlignmentGapLeadOut", "postprocessProvider", "postprocessCleanupScriptPath", "pickPostprocessCleanupScript", "postprocessResegmentLimitMode", "postprocessResegmentMaxChars", "postprocessGenerateComparison", "postprocessManualReview", "llmProvider", "llmApiKey", "llmBaseUrl", "llmModel", "llmModelChoicesToggle", "aiBatchDefault", "aiBatchProvider", "aiBatchReduce", "llmReasoningMode", "llmCustomDisplayName", "ocrModel", "openOcrSettings", "ocrVideoPath", "pickOcrVideo", "ocrRegionMode", "ocrRegionX1", "ocrRegionY1", "ocrRegionX2", "ocrRegionY2", "ocrThreshold", "ocrThresholdRange", "ocrThresholdReset", "ocrReport", "postprocessConversion"].forEach((id) => {
      $(id).disabled = busy;
    });
    syncLlmActionButtons();
    comboPresets?.setBusy(busy);
    $("postprocessPrompt").disabled = busy && activeLlmOperation === "combo";
    syncComboAvailability();
    syncUtilityMediaFieldState();
    renderOcrModel();
    renderTimestampModel();
    applyBatchModeLocks();
    renderAlignmentAction();
    renderMediaToolAction();
    if (busy) setModelChoicesOpen(false);
    if (busy) setResult(t(statusKey));
    renderPostprocessResultActions();
  }

  function renderAlignmentAction() {
    const run = $("runToolboxAlignment");
    const stop = $("stopToolboxAlignment");
    if (!run || !stop) return;
    run.textContent = t(alignmentRunning ? "toolbox_reopen_alignment" : "toolbox_run_alignment");
    run.disabled = busy;
    stop.classList.toggle("hidden", !alignmentRunning);
    stop.disabled = busy;
  }

  function renderMediaToolAction() {
    const burn = $("runBurnSubtitle");
    const extract = $("runExtractAudio");
    const stop = $("stopToolboxMedia");
    if (!burn || !extract || !stop) return;
    burn.disabled = busy;
    burn.textContent = t($("toolboxGreenScreen").checked ? "toolbox_green_screen" : "toolbox_burn_subtitle");
    extract.disabled = busy;
    stop.textContent = t(mediaToolCancelling ? "toolbox_status_cancelling" : "toolbox_stop_media");
    stop.classList.toggle("hidden", !mediaToolRunning);
    stop.disabled = !mediaToolRunning || mediaToolCancelling;
  }

  function audioTrackLabel(track) {
    const details = [track.title, track.language, track.codec]
      .map((value) => String(value || "").trim())
      .filter(Boolean);
    if (track.channels) details.push(`${track.channels}ch`);
    if (track.sampleRate) details.push(`${Math.round(Number(track.sampleRate) / 1000)} kHz`);
    if (track.default) details.push(t("toolbox_audio_track_default"));
    const suffix = details.length ? ` · ${details.join(" · ")}` : "";
    return `${t("toolbox_audio_track_item")} ${Number(track.audioIndex) + 1}${suffix}`;
  }

  function renderAudioTracks() {
    const select = $("toolboxAudioTrack");
    const status = $("toolboxAudioTrackStatus");
    if (!select || !status) return;
    select.textContent = "";
    if (!audioTracks.length) {
      select.add(new Option(t("toolbox_audio_tracks_none"), ""));
      select.disabled = true;
      status.textContent = t("toolbox_audio_tracks_none");
      return;
    }
    audioTracks.forEach((track) => select.add(new Option(audioTrackLabel(track), String(track.audioIndex))));
    const defaultTrack = audioTracks.find((track) => track.default) || audioTracks[0];
    select.value = String(defaultTrack.audioIndex);
    select.disabled = busy;
    status.textContent = t("toolbox_audio_tracks_found").replace("{count}", String(audioTracks.length));
  }

  function selectedToolboxAudioTrack() {
    const value = Number($("toolboxAudioTrack").value);
    return Number.isInteger(value) && value >= 0 ? value : 0;
  }

  function defaultToolboxAudioTrack() {
    const track = audioTracks.find((item) => item.default) || audioTracks[0];
    const value = Number(track?.audioIndex);
    return Number.isInteger(value) && value >= 0 ? value : 0;
  }

  async function refreshAudioTracks() {
    const requestId = ++audioProbeRequest;
    const mediaPath = $("toolboxUtilityMediaPath").value.trim();
    const status = $("toolboxAudioTrackStatus");
    const select = $("toolboxAudioTrack");
    audioTracks = [];
    if (!mediaPath) {
      status.textContent = t("toolbox_audio_track_choose");
      renderAudioTracks();
      return;
    }
    status.textContent = t("toolbox_audio_tracks_reading");
    select.disabled = true;
    const result = await bridge("probe_audio_tracks", { mediaPath });
    if (requestId !== audioProbeRequest || mediaPath !== $("toolboxUtilityMediaPath").value.trim()) return;
    if (!result.ok) {
      status.textContent = postprocessErrorText(result);
      setFieldError("toolboxUtilityMediaPath", postprocessErrorText(result));
      renderAudioTracks();
      return;
    }
    setFieldError("toolboxUtilityMediaPath", "");
    audioTracks = Array.isArray(result.tracks) ? result.tracks : [];
    renderAudioTracks();
  }

  function alignmentInputs() {
    return {
      projectPath: $("toolboxAlignmentProjectPath").value.trim(),
      ...manuscriptInput("toolboxAlignmentScript").source,
      mediaPathAuto: utilityMediaSource !== "chosen",
      mediaPath: $("toolboxUtilityMediaPath").value.trim(),
    };
  }

  function alignmentAutoMarkSilence() {
    const toggle = $("toolboxAlignmentAutoSilence");
    const enabled = toggle?.checked === true;
    $("toolboxAlignmentGapParameters")?.classList.toggle("hidden", !enabled);
    return enabled;
  }

  function validateAlignmentInputs() {
    const manuscript = manuscriptInput("toolboxAlignmentScript");
    const paths = alignmentInputs();
    if ($("toolboxRecordingInputMode").value !== "recording" && (!paths.projectPath || !ALIGNMENT_PROJECT_EXTS.has(extension(paths.projectPath)))) {
      const message = t("toolbox_alignment_project_invalid");
      setFieldError("toolboxAlignmentProjectPath", message);
      setResult(message, "error");
      return null;
    }
    if (!validateManuscript(manuscript)) return null;
    if (paths.mediaPath && !MEDIA_EXTS.has(extension(paths.mediaPath))) {
      const message = t("toolbox_alignment_media_invalid");
      setFieldError("toolboxUtilityMediaPath", message);
      setResult(message, "error");
      return null;
    }
    setFieldError("toolboxAlignmentProjectPath", "");
    setFieldError(manuscript.field, "");
    setFieldError("toolboxUtilityMediaPath", "");
    return paths;
  }

  async function runToolboxAlignment() {
    if (busy) return;
    const paths = validateAlignmentInputs();
    if (!paths) return;
    const autoMarkSilence = alignmentAutoMarkSilence();
    const gapRemove = autoMarkSilence ? alignmentGapRemoveFromControls({ normalizeFields: true }) : undefined;
    setBusy(true, "toolbox_status_alignment_starting");
    try {
      let inputs = paths;
      if ($("toolboxRecordingInputMode").value === "recording") {
        const transcription = launcherRuntime.getTranscriptionPayload();
        if (paths.mediaPath) {
          transcription.mediaPath = paths.mediaPath;
          transcription.audioTrack = launcherRuntime.getAudioTrackForMedia(paths.mediaPath);
        }
        const scriptSource = paths.scriptText === undefined ? { scriptPath: paths.scriptPath } : { scriptText: paths.scriptText };
        const started = await (launcherRuntime.startBackgroundTask || bridge)("start_recording_review", { ...scriptSource, transcription });
        if (!started.ok) { setResult(started.error || postprocessErrorText(started), "error"); return; }
        recordingTaskId = started.taskId || "";
        $("cancelRecordingPreparation").classList.remove("hidden");
        let prepared;
        try {
          do {
            await new Promise(resolve => setTimeout(resolve, 400));
            prepared = await bridge("recording_review_status", recordingTaskId ? { taskId: recordingTaskId } : {});
            if (!prepared?.ok || (recordingTaskId && prepared.taskId !== recordingTaskId)) {
              setResult(postprocessErrorText(prepared?.ok ? { code: "background_task_unavailable" } : prepared), "error");
              return;
            }
            setResult(prepared.message || "", "info");
          } while (prepared.status === "running");
        } finally { $("cancelRecordingPreparation").classList.add("hidden"); recordingTaskId = ""; }
        if (prepared.status !== "ready") { setResult(prepared.message || "ASR 准备失败", "error"); return; }
        inputs = {projectPath:prepared.projectPath, ...(scriptSource.scriptText !== undefined ? scriptSource : { scriptPath:prepared.scriptPath }), mediaPath:prepared.mediaPath};
        $("toolboxAlignmentProjectPath").value = prepared.projectPath;
        launcherRuntime.setJsonPath(prepared.projectPath);
      }
      const result = await bridge("start_alignment_server", {
        ...inputs, autoMarkSilence, ...(gapRemove ? { gapRemove } : {}),
        ...launcherRuntime.languagePayload(),
      });
      if (!result.ok) {
        if (result.code?.startsWith("alignment_server_")) {
          alignmentRunning = false;
        }
        const message = postprocessErrorText(result);
        if (result.field) setFieldError(result.field, message);
        setResult(message, "error");
        return;
      }
      alignmentRunning = true;
      const opened = result.url ? await bridge("open_url", { url: result.url }) : { ok: false };
      const message = opened.ok === false
        ? `${t("toolbox_alignment_started")}\n${result.url || ""}\n${t("toolbox_alignment_open_failed")}`
        : `${t("toolbox_alignment_started")}\n${result.url || ""}`;
      setResult(message, opened.ok === false ? "error" : "success");
    } finally {
      setBusy(false);
      renderAlignmentAction();
    }
  }

  async function stopToolboxAlignment() {
    if (busy || !alignmentRunning) return;
    setBusy(true, "toolbox_status_alignment_stopping");
    try {
      const result = await bridge("stop_alignment_server");
      if (!result.ok) {
        setResult(postprocessErrorText(result), "error");
        return;
      }
      alignmentRunning = false;
      setResult(t("toolbox_alignment_stopped"), "success");
    } finally {
      setBusy(false);
      renderAlignmentAction();
    }
  }

  async function generateWaveformProject(openEditor) {
    const mediaPath = $("toolboxUtilityMediaPath").value.trim();
    if (!mediaPath) {
      setResult(t("toolbox_need_media"), "error");
      return;
    }
    setBusy(true, "toolbox_status_starting");
    try {
      const result = await bridge("generate_waveform_project", {
        mediaPath,
        audioTrack: selectedToolboxAudioTrack(),
        defaultAudioTrack: defaultToolboxAudioTrack(),
        generateSpectral: $("toolboxGenerateSpectral").checked,
      });
      if (!result.ok) {
        setResult(postprocessErrorText(result), "error");
        return;
      }
      launcherRuntime.rememberRecentProject?.(result.projectPath);
      if (openEditor) {
        launcherRuntime.setJsonPath(result.projectPath);
        await launcherRuntime.openServerEditor();
      }
      const warnings = Array.isArray(result.warnings) ? result.warnings : [];
      setResult(`${t("toolbox_done")}\n${result.projectPath}${warnings.length ? `\n${warnings.join("\n")}` : ""}`, "success", { revealWarning: warnings.length > 0 });
    } finally {
      setBusy(false);
    }
  }

  function resolveInputPaths() {
    const paths = inputPaths();
    if (paths === null) {
      setFieldError("toolboxInputPath", t("toolbox_drop_reject"));
      setResult(t("toolbox_drop_reject"), "error");
      return null;
    }
    setFieldError("toolboxInputPath", "");
    if (!paths.projectPath && !paths.srtPath) {
      setResult(t("toolbox_need_source"), "error");
      return null;
    }
    return paths;
  }

  function inputPaths() {
    const source = $("toolboxInputPath").value.trim() || autoSourcePath();
    if (source && !SUBTITLE_EXTS.has(extension(source))) return null;
    return {
      projectPath: extension(source) === ".srt" ? "" : source,
      srtPath: extension(source) === ".srt" ? source : "",
      outputMode: $("postprocessOutputMode").value,
      mediaPath: $("mediaPath").value.trim(),
    };
  }

  function setFieldError(field, message) {
    const input = $(field);
    const hint = $(`${field}Error`);
    input?.classList.toggle("invalid", Boolean(message));
    if (hint) {
      hint.textContent = message;
      hint.classList.toggle("visible", Boolean(message));
    }
    launcherRuntime.revealFeedback?.(hint, message);
  }

  function clearSettingsErrors() {
    ["llmApiKey", "llmBaseUrl", "llmModel", "llmReasoningMode", "llmCustomDisplayName"].forEach((field) => setFieldError(field, ""));
  }

  function chainLabel(kind, operation = "") {
    if (kind === "match") return t("toolbox_chain_match");
    if (kind === "ai_cleanup") return t("toolbox_chain_ai_cleanup");
    if (kind === "timestamps") return t("toolbox_chain_timestamps");
    if (kind === "scriptAlignment") return t("toolbox_script_alignment");
    if (kind === "ocr") return t("toolbox_chain_ocr");
    if (kind === "fixed" || kind === "replace") return t("toolbox_chain_replace");
    const operationKeys = {
      combo: "toolbox_combo",
      proofread: "toolbox_chain_llm_proofread",
      resegment: "toolbox_chain_llm_resegment",
      translate_en: "toolbox_chain_llm_translate",
      translate_zh: "toolbox_chain_llm_translate",
    };
    return t(operationKeys[operation] || "toolbox_chain_llm_custom");
  }

  function selectChainPath(path, button) {
    if (!SUBTITLE_EXTS.has(extension(path))) return;
    inputManual = true;
    $("toolboxInputPath").value = path;
    $("toolboxInputPath").dispatchEvent(new Event("input", { bubbles: true }));
    setFieldError("toolboxInputPath", "");
    clearChainSelection();
    button.classList.add("selected");
  }

  function artifactLabel(kind) {
    if (kind === "resegment-record") return t("artifact_type_resegment_record");
    if (kind === "record") return t("artifact_type_cleanup_record");
    return t(kind === "comparison" ? "artifact_type_comparison" : kind === "project" ? "artifact_type_project" : "artifact_type_srt");
  }

  function renderArtifactButton(button) {
    const label = artifactLabel(button.dataset.artifactKind);
    const name = button.dataset.artifactName;
    const path = button.dataset.artifactPath;
    button.textContent = label;
    button.title = `${name}\n${path}`;
    button.setAttribute("aria-label", `${label}: ${name}; ${path}`);
  }

  function closeArtifactMenu({ restoreFocus = false } = {}) {
    const target = artifactMenuTarget;
    artifactMenuTarget = null;
    $("artifactContextMenu").classList.add("hidden");
    if (restoreFocus) target?.button.focus();
  }

  function openArtifactMenu(event, path, button) {
    event.preventDefault();
    event.stopPropagation();
    closeArtifactMenu();
    artifactMenuTarget = { path, button };
    const menu = $("artifactContextMenu");
    $("artifactSetTarget").classList.toggle("hidden", !SUBTITLE_EXTS.has(extension(path)));
    menu.classList.remove("hidden");
    menu.style.left = "0";
    menu.style.top = "0";
    const rect = menu.getBoundingClientRect();
    const inset = 8;
    const left = Math.min(Math.max(event.clientX, inset), window.innerWidth - rect.width - inset);
    const top = Math.min(Math.max(event.clientY, inset), window.innerHeight - rect.height - inset);
    menu.style.left = `${launcherRuntime.viewportPixelsToPage(Math.max(inset, left))}px`;
    menu.style.top = `${launcherRuntime.viewportPixelsToPage(Math.max(inset, top))}px`;
    menu.querySelector('[role="menuitem"]:not(.hidden)')?.focus({ preventScroll: true });
  }

  async function runArtifactAction(action) {
    const target = artifactMenuTarget;
    if (!target) return;
    closeArtifactMenu({ restoreFocus: true });
    if (action === "select") {
      selectChainPath(target.path, target.button);
      return;
    }
    const result = await bridge(action, { path: target.path });
    if (!result.ok) setResult(postprocessErrorText(result), "error");
  }

  function addChainResult(chain, result) {
    launcherRuntime.rememberRecentProject?.(result.projectPath);
    const artifacts = [
      { kind: "project", path: result.projectPath },
      { kind: "srt", path: result.srtPath },
      { kind: "comparison", path: result.comparisonPath },
      { kind: chain?.operation === "resegment" ? "resegment-record" : "record", path: result.diagnosticPath },
    ].filter((artifact, index, all) => artifact.path && all.findIndex((candidate) => candidate.path === artifact.path) === index);
    if (!artifacts.length) return;
    const container = $("toolboxChain");
    const list = $("toolboxChainList");
    const item = document.createElement("div");
    item.className = "toolbox-chain-item";
    const label = document.createElement("span");
    label.className = "toolbox-chain-label";
    label.textContent = chainLabel(chain.kind, chain.operation);
    const files = document.createElement("div");
    files.className = "toolbox-chain-files";
    const activePath = result.projectPath || result.srtPath || "";
    if (activePath) clearChainSelection();
    artifacts.forEach(({ kind, path }) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "toolbox-chain-file";
      button.classList.toggle("selected", path === activePath);
      button.dataset.artifactKind = kind;
      button.dataset.artifactName = fileName(path);
      button.dataset.artifactPath = path;
      renderArtifactButton(button);
      button.addEventListener("click", () => { if (SUBTITLE_EXTS.has(extension(path))) selectChainPath(path, button); else void bridge("open_file", { path }); });
      button.addEventListener("contextmenu", (event) => openArtifactMenu(event, path, button));
      button.addEventListener("dblclick", async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const result = await bridge("open_file", { path });
        if (!result.ok) setResult(postprocessErrorText(result), "error");
      });
      files.append(button);
    });
    item.append(label, files);
    list.append(item);
    container.classList.remove("hidden");
    list.scrollTop = list.scrollHeight;
  }

  function comparisonPreloadPaths() {
    const input = inputPaths();
    const path = input?.projectPath || input?.srtPath;
    if (!path) return [];
    const comparison = comparisonByInput.get(path);
    if (!comparison) return [path];
    const { sourcePath, resultPath } = comparison;
    return sourcePath === resultPath ? [sourcePath] : [sourcePath, resultPath];
  }

  async function openCompareTool(tool, button) {
    if (button.disabled) return;
    if (activeToolboxSection !== "postprocess") selectTool("match");
    const paths = comparisonPreloadPaths();
    if (!paths.length) {
      setFieldError("toolboxInputPath", t("toolbox_need_source"));
      $("toolboxInputName").focus();
      return;
    }
    button.disabled = true;
    try {
      const result = await bridge("open_compare_tool", { tool, paths, lang: document.documentElement.lang });
      if (!result.ok) throw new Error(postprocessErrorText(result));
    } catch (error) {
      setResult(error.message || t("failed"), "error");
    } finally {
      button.disabled = false;
    }
  }

  function renderChainSource(path) {
    const original = $("toolboxChainOriginal");
    if (original?.querySelector("button").dataset.artifactPath === path) return;
    original?.remove();
    if (!path) return;

    const item = document.createElement("div");
    item.id = "toolboxChainOriginal";
    item.className = "toolbox-chain-original";
    const label = document.createElement("span");
    label.className = "toolbox-chain-label";
    label.dataset.i18n = "toolbox_chain_original";
    label.textContent = t("toolbox_chain_original");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toolbox-chain-source";
    button.dataset.artifactKind = extension(path) === ".srt" ? "srt" : "project";
    button.dataset.artifactName = fileName(path);
    button.dataset.artifactPath = path;
    renderArtifactButton(button);
    button.addEventListener("click", () => selectChainPath(path, button));
    button.addEventListener("contextmenu", event => openArtifactMenu(event, path, button));
    item.append(label, button);
    $("toolboxChainList").prepend(item);
  }

  function rememberComparison(input, result) {
    const inputPath = [input.projectPath, input.srtPath, result.sourceProjectPath, result.sourceSrtPath]
      .find(path => SUBTITLE_EXTS.has(extension(path)));
    const resultPath = result.projectPath || result.srtPath;
    if (!inputPath || !resultPath) return;

    // The source opens the latest result; each historical result opens its own pair.
    const sourcePath = comparisonByInput.get(inputPath)?.sourcePath || inputPath;
    const comparison = { sourcePath, resultPath };
    comparisonByInput.set(sourcePath, comparison);
    if (result.projectPath) comparisonByInput.set(result.projectPath, comparison);
    if (result.srtPath) comparisonByInput.set(result.srtPath, comparison);
  }

  // Keep only validated counts and fixed labels for the live workflow's language refresh.
  // Never forward receipt IDs, per-cue results, or arbitrary provider text to the UI.
  function formatAiSummary({ translation, applied, kept, mode, action, before, after, main }, t) {
    const lines = [t(translation ? "ai_result_translation" : "ai_result_edits")
      .replace("{applied}", String(applied)).replace("{kept}", String(kept))];
    if (mode === "srt_only") lines.push(t("ai_result_srt"));
    if (main) lines.push(t("ai_result_backfill").replace("{count}", String(main)));
    if (action && action !== "unchanged") {
      lines.push(t("ai_result_" + action).replace("{before}", String(before)).replace("{after}", String(after)));
    }
    return lines.join(" · ");
  }

  function aiReceiptSummary(receipt, operation, trigger, hasProject) {
    const translation = trigger === "pipeline" ? operation === "translate" : ["translate_en", "translate_zh"].includes(operation);
    if (!translation && operation !== "proofread" && !(trigger === "direct" && operation === "combo")) return;
    const count = n => Number.isSafeInteger(n) && n >= 0;
    const read = (obj, key) => obj && typeof obj === "object" && !Array.isArray(obj)
      ? Object.getOwnPropertyDescriptor(obj, key)?.value : undefined;
    const applied = read(receipt, "appliedCount"), kept = read(receipt, "skippedCount");
    const total = read(receipt, "total"), status = read(receipt, "status");
    if (read(receipt, "host") !== "launcher" || read(receipt, "source") !== "internal"
      || read(receipt, "trigger") !== trigger || read(receipt, "policy") !== (translation ? "atomic" : "partial")
      || !count(total) || !count(applied) || !count(kept) || applied + kept !== total) return;
    const output = read(receipt, "output");
    const mode = read(output, "mode"), action = read(output, "secondaryAction");
    const before = read(output, "secondaryBefore"), after = read(output, "secondaryAfter"), main = read(output, "mainChanged");
    if (!translation || !hasProject) {
      if (translation ? mode !== "srt_only" : output !== undefined) return;
      if (action !== undefined || before !== undefined || after !== undefined || main !== undefined) return;
    } else {
      if (!count(before) || !count(after) || !count(main) || main > total) return;
      if (mode === "secondary") {
        if (main || after > total || !["created", "replaced", "cleared", "unchanged"].includes(action)
          || (action === "created" && before) || (action === "cleared" && (!before || after))
          || (action === "replaced" && before && !after)
          || (action === "unchanged" && before !== after)) return;
      } else if (mode !== "backfill" || after || !["removed", "unchanged"].includes(action)
        || (action === "unchanged" && before)) return;
    }
    const changed = applied || main || (action && action !== "unchanged");
    if (status !== (changed ? "applied" : "skipped")) return;
    return formatAiSummary.bind(null, { translation, applied, kept, mode, action, before, after, main });
  }

  function renderResegmentSummary(container, summary) {
    const stats = summary?.stats;
    container.replaceChildren();
    // A resumed older pipeline may only have request and retry counts.
    const present = stats && [stats.sourceCues, stats.outputCues, stats.localChanges, stats.aiChanges].every(Number.isInteger);
    container.classList.toggle("hidden", !present);
    if (!present) return;
    const add = (parent, tag, text, className = "") => {
      const node = document.createElement(tag);
      node.textContent = text;
      node.className = className;
      parent.append(node);
      return node;
    };
    const heading = add(container, "div", "", "resegment-summary-row");
    add(heading, "strong", t(stats.fallbackBatches ? "resegment_partial" : "resegment_done"));
    add(heading, "span", t("resegment_counts").replace("{before}", stats.sourceCues).replace("{after}", stats.outputCues));
    const { comparisonPath, paths } = summary;
    if (comparisonPath || (paths?.length === 2 && paths.every(Boolean) && paths[0] !== paths[1])) {
      const compare = add(heading, "button", t("resegment_compare"), "inline-link");
      compare.type = "button";
      compare.addEventListener("click", async () => {
        compare.disabled = true;
        container.querySelector('[role="alert"]')?.remove();
        try {
          const result = comparisonPath
            ? await bridge("open_file", { path: comparisonPath })
            : await bridge("open_compare_tool", { tool: "transcript", paths, lang: document.documentElement.lang });
          if (!result.ok) throw new Error(postprocessErrorText(result));
        } catch (error) {
          add(container, "div", error.message || t("failed"), "review").setAttribute("role", "alert");
        } finally {
          compare.disabled = false;
        }
      });
    }
    const counts = add(container, "div", "", "resegment-summary-row");
    add(counts, "span", t("resegment_local").replace("{count}", stats.localChanges));
    add(counts, "span", t("resegment_ai").replace("{count}", stats.aiChanges));
    const review = stats.reviewBatches && t("resegment_review").replace("{count}", stats.reviewBatches);
    if (summary.notes?.length) {
      const details = add(counts, "details", "");
      add(details, "summary", review || t("resegment_details"), review ? "review" : "");
      add(details, "div", summary.notes.join("\n"), "notes");
      details.addEventListener("toggle", () => {
        if (details.open) details.scrollIntoView({ block: "nearest" });
      });
    } else if (review) {
      add(counts, "span", review, "review");
    }
  }

  function applySubtitleResult(result, chain, input) {
    rememberSubtitleSource(input?.projectPath || input?.srtPath);
    rememberSubtitleSource(result.projectPath);
    rememberSubtitleSource(result.srtPath);
    rememberComparison(input, result);
    if (result.projectPath) {
      $("jsonPath").value = result.projectPath;
      $("jsonPath").dispatchEvent(new Event("change", { bubbles: true }));
    } else if (result.srtPath) {
      $("jsonPath").value = "";
      $("jsonPath").dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (result.srtPath) {
      $("srtPath").value = result.srtPath;
      $("srtPath").dispatchEvent(new Event("input", { bubbles: true }));
    } else if (result.projectPath) {
      $("srtPath").value = "";
      $("srtPath").dispatchEvent(new Event("input", { bubbles: true }));
    }
    inputManual = false;
    syncPaths();
    addChainResult(chain, result);
    setMatchStats(chain?.kind === "ai_cleanup" && result.stats ? aiCleanupStatsText(result.stats) : "");
    void refreshScriptPreview();
    const warnings = Array.isArray(result.warnings) ? [...result.warnings] : [];
    if (chain?.kind === "match" && (result.projectPath || result.srtPath)) {
      for (const warning of warnings) launcherRuntime.appendLog?.(warning);
      const overlaps = warnings.filter(warning => warning.includes("与匹配结果重叠") || warning.includes("与匹配结果完全重叠"));
      setResult([t("toolbox_done"), t("toolbox_match_source").replace("{path}", () => chain.scriptPath || t("input_source_text")),
        t("toolbox_match_compare_hint"), ...overlaps].join("\n"), "success", { revealWarning: warnings.length > 0 });
      return;
    }
    if (chain?.operation === "resegment" && Number.isInteger(result.stats?.sourceCues)) {
      if (result.diagnosticPath) warnings.push(`${t("toolbox_resegment_record_path")} ${result.diagnosticPath}`);
      const partial = Boolean(result.stats.fallbackBatches);
      setResult(t(partial ? "resegment_partial" : "resegment_done"), partial ? "" : "success", {
        resegment: {
          stats: result.stats, comparisonPath: result.comparisonPath, notes: warnings,
          paths: [result.sourceProjectPath || result.sourceSrtPath || input.projectPath || input.srtPath,
            result.projectPath || result.srtPath],
        },
      });
      if (!$("toolboxResult").classList.contains("hidden")) $("toolboxResult").scrollIntoView({ block: "nearest" });
      return;
    }
    if (result.comparisonPath) warnings.push(`${t("toolbox_comparison_path")} ${result.comparisonPath}`);
    if (result.diagnosticPath) warnings.push(`${t(chain?.operation === "resegment" ? "toolbox_resegment_record_path" : "toolbox_cleanup_record_path")} ${result.diagnosticPath}`);
    if (result.reportPath) warnings.push(`${t("toolbox_ocr_report_path")} ${result.reportPath}`);
    const stats = chain?.operation === "combo" && result.stats ? `\n${comboStatsText(result.stats)}` : "";
    const summary = chain?.kind === "llm" && (result.projectPath || result.srtPath)
      ? aiReceiptSummary(result.aiReceipt, chain.operation, "direct", Boolean(result.projectPath)) : null;
    const partial = chain?.operation === "combo" && result.comboPartial;
    const headline = partial ? t("combo_partial").replace("{completed}", partial.completed)
      .replace("{total}", partial.total).replace("{pending}", partial.pending) : t("toolbox_done");
    setResult([`${headline}${stats}`, ...(summary ? [summary(t)] : []), ...warnings].join("\n"),
      partial ? "partial" : "success", { revealWarning: Boolean(partial) || warnings.length > 0 });
  }

  // AI 整理统计：五个分项计数；有待复核时只陈述事实并提示确认，不宣称已完成人工校对。
  function aiCleanupStatsText(stats) {
    const summary = t("ai_cleanup_stats_summary")
      .replace("{matched}", String(stats.matchedLines ?? 0))
      .replace("{rephrased}", String(stats.rephrased ?? 0))
      .replace("{extras}", String(stats.extrasKept ?? 0))
      .replace("{removed}", String(stats.removed ?? 0))
      .replace("{review}", String(stats.pendingReview ?? 0))
      .replace("{edited}", String(stats.editedSegments ?? 0))
      .replace("{items}", String(stats.removedItems ?? 0));
    const pending = Number(stats.pendingReview ?? 0) > 0
      ? t("ai_cleanup_stats_review_pending")
      : t("ai_cleanup_stats_review_clear");
    return `${summary}\n${pending}`;
  }

  function replacementSeparator() {
    const mode = $("postprocessReplacementSeparator")?.value || "arrow";
    if (mode === "comma") return /[,，]/u;
    if (mode === "tab") return /\t/u;
    if (mode === "custom") {
      const value = $("postprocessReplacementCustomSeparator")?.value || "";
      return value ? value : null;
    }
    return "=>";
  }

  function syncReplacementSeparator() {
    const custom = $("postprocessReplacementSeparator").value === "custom";
    $("postprocessReplacementCustomSeparatorField").classList.toggle("hidden", !custom);
    $("postprocessReplacementCustomSeparator").disabled = !custom;
    const customSeparator = $("postprocessReplacementCustomSeparator").value || " | ";
    const examples = {
      arrow: "错别字 => 正确文字",
      comma: "错别字,正确文字",
      tab: "错别字\t正确文字",
      custom: `错别字${customSeparator}正确文字`,
    };
    $("postprocessReplacements").placeholder = examples[$("postprocessReplacementSeparator").value] || examples.arrow;
  }

  function parseReplacements() {
    const separator = replacementSeparator();
    const trim = $("postprocessReplacementTrim")?.checked !== false;
    if (!separator) return [];
    return $("postprocessReplacements").value.split(/\r?\n/u).map((line) => {
      const index = typeof separator === "string" ? line.indexOf(separator) : line.search(separator);
      const length = typeof separator === "string" ? separator.length : 1;
      if (index < 0) return null;
      const source = line.slice(0, index);
      const target = line.slice(index + length);
      return { source: trim ? source.trim() : source, target: trim ? target.trim() : target };
    }).filter((item) => item?.source);
  }

  function replacementRuleText(item) {
    const separator = $("postprocessReplacementSeparator")?.value || "arrow";
    const value = separator === "comma" ? "," : separator === "tab" ? "\t" : separator === "custom" ? ($("postprocessReplacementCustomSeparator")?.value || "") : "=>";
    return `${item.source || ""}${value}${item.target || ""}`;
  }

  function renderReplacementPreview() {
    const preview = $("postprocessReplacementPreview");
    if (!preview) return;
    const hasInput = $("postprocessReplacements").value.length > 0;
    const rules = parseReplacements();
    preview.textContent = rules.length
      ? rules.map(replacementRuleText).join("\n")
      : t(hasInput ? "toolbox_replace_preview_empty" : "toolbox_replace_preview_hint");
  }

  function autoLlmOperation(stepId) {
    if (stepId === "translate") return $("autoTranslateTarget").value === "en" ? "translate_en" : "translate_zh";
    return AUTO_LLM_OPERATIONS[stepId] || stepId;
  }

  function selectAutoLlmOperation(stepId) {
    if (!["cleanup", "proofread", "resegment", "translate"].includes(stepId)) return;
    switchLlmOperation(autoLlmOperation(stepId));
  }

  function truncateHint(value, maxLength = 42) {
    const text = String(value || "").replace(/\s+/gu, " ").trim();
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
  }

  function autoStepHint(stepId) {
    if (stepId === "match") {
      if (batchMode) return t("batch_manuscript_disabled");
      const { source } = manuscriptInput();
      if (source.scriptText !== undefined) return source.scriptText.trim() ? t("input_source_text") : t("toolbox_need_script_text");
      return source.scriptPath ? fileName(source.scriptPath) : t("auto_step_hint_no_file");
    }
    if (stepId === "replace") {
      const count = parseReplacements().length;
      const rules = count ? t("auto_step_hint_rules").replace("{count}", String(count)) : t("auto_step_hint_no_rules");
      const conversion = $("postprocessConversion").value;
      return conversion === "off" ? rules : `${rules} · ${t(`toolbox_conversion_${conversion}`)}`;
    }
    if (["cleanup", "proofread", "resegment", "translate"].includes(stepId)) {
      const item = provider(stepProviderId(stepId));
      const parts = [providerLabel(item), item?.model || ""];
      if (stepId === "resegment") {
        const { limitMode, maxChars, asrMaxLen, asrMaxWords } = resegmentLimitPayload();
        if (limitMode === "custom" && maxChars) parts.push(t("redesign_max_chars").replace("{count}", maxChars));
        else if (limitMode === "inherit") parts.push(t("resegment_settings").replace("{chars}", asrMaxLen).replace("{words}", asrMaxWords));
        else if (limitMode === "unlimited") parts.push(t("toolbox_resegment_unlimited"));
      }
      if (stepId === "translate") {
        const target = $("autoTranslateTarget");
        parts.push(t(target.selectedOptions[0]?.disabled ? "auto_target_unavailable"
          : target.value === "en" ? "auto_translate_en" : "auto_translate_zh"));
        if ($("autoTranslateMergeBilingual").checked) parts.push(t("auto_merge_bilingual"));
      }
      if (stepId === "cleanup" && $("postprocessCleanupScriptPath").value.trim()) parts.push(fileName($("postprocessCleanupScriptPath").value));
      return truncateHint(parts.filter(Boolean).join(" · "));
    }
    if (stepId === "ocr") {
      const video = $("ocrVideoPath").value.trim() || autoOcrVideoPath();
      return video ? fileName(video) : t("auto_step_hint_no_video");
    }
    if (stepId === "burn") {
      const video = $("mediaPath").value.trim();
      if (!video) return t("auto_step_hint_burn_original");
      if (!VIDEO_EXTS.has(extension(video))) return t("auto_step_hint_burn_original");
      return fileName(video);
    }
    return "";
  }

  function autoPlanFromControls() {
    // 各 LLM 步骤用自己任务记住的供应商（见 stepProviderId）；没有记录时沿用当前选中项。
    const ocr = ocrRegionPayload();
    const plan = {
      version: 2,
      enabled: Boolean($("autoPostprocessEnabled")?.checked),
      retainIntermediate: Boolean($("autoPostprocessRetain")?.checked),
      steps: [
        // 始终上报用户的单文件勾选；批量运行由后端统一跳过文稿匹配，前端不改写、不持久化批量态。
        { id: "match", enabled: Boolean($("autoStepMatch")?.checked), scriptPath: $("postprocessScriptPath").value.trim(), scriptSourceMode: $("postprocessScriptMode").value, scriptText: $("postprocessScriptText").value, matchMode: $("postprocessMatchMode").value, extraSplitPunctuation: punctuationLines("postprocessExtraSplitPunctuation"), preservePunctuation: punctuationLines("postprocessPreservePunctuation"), cleanMarkdownSymbols: Boolean($("postprocessCleanMarkdownSymbols")?.checked) },
        { id: "cleanup", enabled: Boolean($("autoStepCleanup")?.checked), scriptPath: $("postprocessCleanupScriptPath").value.trim(), providerId: stepProviderId("cleanup"), customPrompt: getLlmPrompt("ai_cleanup"), generateComparison: autoComparison(), reviewEnabled: Boolean($("postprocessCleanupReviewEnabled")?.checked) },
        { id: "replace", enabled: Boolean($("autoStepReplace")?.checked), replacements: parseReplacements(), replacementSeparator: $("postprocessReplacementSeparator").value, replacementTrim: $("postprocessReplacementTrim").checked, replacementCustomSeparator: $("postprocessReplacementCustomSeparator").value, conversion: $("postprocessConversion").value },
        { id: "proofread", enabled: Boolean($("autoStepProofread")?.checked), providerId: stepProviderId("proofread"), customPrompt: getLlmPrompt("proofread"), generateComparison: autoComparison() },
        { id: "resegment", ...resegmentLimitPayload(), enabled: Boolean($("autoStepResegment")?.checked), providerId: stepProviderId("resegment"), customPrompt: getLlmPrompt("resegment"), generateComparison: autoComparison() },
        { id: "ocr", enabled: Boolean($("autoStepOcr")?.checked), videoPath: ocrVideoManual ? $("ocrVideoPath").value.trim() : "", videoPathMode: ocrVideoManual ? "manual" : "auto", ...ocr, threshold: Number($("ocrThreshold").value), report: Boolean($("ocrReport").checked) },
        { id: "translate", enabled: Boolean($("autoStepTranslate")?.checked), providerId: stepProviderId("translate"), target: $("autoTranslateTarget").value || "zh", mergeBilingual: Boolean($("autoTranslateMergeBilingual")?.checked), embedTranslations: Boolean($("autoTranslateBackfill")?.checked), bilingualLineOrder: $("autoTranslateBilingualOrder")?.value || "", customPrompt: getLlmPrompt(autoLlmOperation("translate")), generateComparison: autoComparison(), skipTargetLanguage: $("autoTranslateSkipTarget").checked },
        { id: "burn", enabled: Boolean($("autoStepBurn")?.checked), videoEncoder: "auto" },
      ],
    };
    plan.steps.forEach((step) => { if (redesignUI && !redesignUI.isVisible(step.id)) step.enabled = false; });
    plan.manualReview = Boolean($("autoManualReview")?.checked);
    plan.reviewBold = plan.manualReview && Boolean($("autoReviewBold")?.checked)
      && plan.steps.some(step => step.enabled && ["proofread", "resegment"].includes(step.id));
    return plan;
  }

  function autoLlmReady(providerId) {
    const item = provider(providerId);
    return Boolean(item?.verified && (item?.apiKeyRequired === false || item?.hasApiKey !== false) && item?.hasBaseUrl !== false && item?.hasModel !== false);
  }

  function hasLlmDraft() {
    return ["edited", "failed"].includes($("llmVerification").dataset.form);
  }

  async function refreshPostprocessProviderStatus(isCurrent = () => true, refreshForm = false) {
    const request = ++providerStatusRequest;
    const result = await bridge("get_config", { postprocessOnly: true });
    if (!isCurrent() || request < providerStatusApplied) return false;
    const fresh = new Map(
      Array.isArray(result?.postprocessProviders)
        ? result.postprocessProviders.map((item) => [String(item?.id || ""), item])
        : []
    );
    const providers = launcherRuntime.config?.postprocessProviders || [];
    if (!fresh.size || providers.some(item => !fresh.has(item.id))) return false;
    providerStatusApplied = request;
    refreshJev(result.jev, false, result.postprocessProviders);
    const previous = providers.find(item => item.selected)?.id;
    providers.forEach((item) => {
      const next = fresh.get(String(item?.id || ""));
      item.selected = Boolean(next.selected);
      for (const field of ["baseUrl", "model", "reasoningMode", "displayName", "label"]) {
        if (typeof next[field] === "string") item[field] = next[field];
      }
      for (const key of ["defaultParallelism", "providerParallelism", "reduceOnLimit"]) {
        if (next[key] !== undefined) item[key] = next[key];
      }
      item.verified = Boolean(next.verified);
      item.hasApiKey = Boolean(next.hasApiKey);
      item.apiKeyRequired = next.apiKeyRequired !== false;
      item.hasBaseUrl = Boolean(next.hasBaseUrl);
      item.hasModel = Boolean(next.hasModel);
      if (typeof next.maskedApiKey === "string") item.maskedApiKey = next.maskedApiKey;
    });
    const selected = providers.find(item => item.selected);
    // Opening the provider docs and returning should not dismiss the list error.
    const reloadForm = refreshForm && !llmActionPending && !hasLlmDraft() && !$("llmModelError").textContent;
    const followDefault = reloadForm && selected && selected.id !== previous;
    const current = $("postprocessProvider").value;
    fillProviderSelects(current);
    if (followDefault && current === previous && !providerIdForTask(activeLlmOperation || $("postprocessOperation").value)
        && customSlotVisibleInToolbox(selected)) $("postprocessProvider").value = selected.id;
    if (reloadForm) {
      const formId = $("llmProvider").value;
      renderProvider(followDefault && formId === previous ? selected.id : formId, { syncToolbox: false });
    } else {
      renderProviderKeyStatus(provider($("llmProvider").value));
    }
    launcherRuntime.refreshMultiRecognition?.();
    renderAutoPostprocessState();
    return true;
  }

  // Keep task-specific choices. Refresh their saved models, never submit the settings draft.
  async function checkAiModels(ids) {
    const before = new Map(ids.map(id => {
      const { model, baseUrl } = provider(id);
      return [id, { model, baseUrl }];
    }));
    try {
      if (!await refreshPostprocessProviderStatus()) return { error: t("llm_refresh_failed") };
    } catch {
      return { error: t("llm_refresh_failed") };
    }
    const models = {};
    const labels = [];
    let changed = false;
    for (const [id, old] of before) {
      const item = provider(id);
      if (item.id !== id) return { error: t("llm_refresh_failed") };
      changed ||= old.model !== item.model || old.baseUrl !== item.baseUrl;
      models[id] = item.model;
      labels.push([providerLabel(item), item.model].filter(Boolean).join(" · "));
    }
    const label = labels.join(" / ");
    return changed ? { error: t("llm_config_changed") + " " + label } : { models, label };
  }

  async function checkToolboxModel(id) {
    const result = await checkAiModels([id]);
    if (result.error) { setResult(result.error, "error"); return null; }
    setResult(t("toolbox_status_starting") + " " + result.label);
    return { expectedModel: result.models[id], expectedBaseUrl: provider(id).baseUrl };
  }

  /** 弹窗里验证/保存成功的供应商立即绑定到被拦截的步骤：门槛检查与弹窗验证不再是两个供应商。 */
  function cancelPendingAutoStep() {
    pendingAutoStep = "";
    pendingAutoStepRequest = null;
    let changed = false;
    for (const stepId of autoStepCheckRequests.keys()) {
      const checkbox = $(AUTO_STEP_CHECKBOXES[stepId]);
      if (checkbox?.checked) {
        checkbox.checked = false;
        changed = true;
      }
    }
    autoStepCheckRequests.clear();
    if (changed) {
      renderAutoPostprocessState();
      persistAutoPlanSoon();
    }
  }

  function bindPendingStepProvider(providerId, request = pendingAutoStepRequest) {
    const stepId = pendingAutoStep;
    const id = knownProviderId(providerId);
    if (!request || request !== pendingAutoStepRequest) return false;
    if (!stepId || !id || !["cleanup", "proofread", "resegment", "translate"].includes(stepId)) return false;
    rememberProviderForTask(autoLlmOperation(stepId), id);
    const toolboxSelect = $("postprocessProvider");
    if (Array.from(toolboxSelect.options).some((option) => option.value === id)) toolboxSelect.value = id;
    renderProviderKeyStatus(provider(id));
    return true;
  }

  /** 勾选被拦时先以后端权威状态刷新缓存：缓存过期就静默放行，确实未验证才弹配置。 */
  async function confirmAutoStepCheck(stepId, checkbox) {
    const request = {};
    autoStepCheckRequests.set(stepId, request);
    const isCurrent = () => checkbox.checked && autoStepCheckRequests.get(stepId) === request;
    await refreshPostprocessProviderStatus(isCurrent);
    if (!isCurrent()) return;
    autoStepCheckRequests.delete(stepId);
    if (!autoStepReady(stepId)) {
      checkbox.checked = false;
      renderAutoPostprocessState();
      openAutoStep(stepId, "", { highlightConnection: true });
      return;
    }
    // 后端确认已就绪：保留勾选，不重复弹配置弹窗。
    renderAutoPostprocessState();
    persistAutoPlanSoon();
  }

  function autoStepReady(stepId) {
    if (stepId === "resegment" && !resegmentMaxCharsValid()) return false;
    if (stepId === "match") return manuscriptInput().valid;
    if (stepId === "cleanup") {
      const path = $("postprocessCleanupScriptPath").value.trim();
      return (!path || SCRIPT_EXTS.has(extension(path))) && autoLlmReady(stepProviderId(stepId));
    }
    if (stepId === "replace") return parseReplacements().length > 0 || $("postprocessConversion").value !== "off";
    if (["cleanup", "proofread", "resegment", "translate"].includes(stepId)) return autoLlmReady(stepProviderId(stepId));
    if (stepId === "ocr") {
      const config = launcherRuntime.config || {};
      const ocrModel = (Array.isArray(config.ocrModels) ? config.ocrModels : [])
        .find((item) => item.id === $("ocrModel").value);
      if (!config.ocrRuntime?.ready || !ocrModel?.installed) return false;
      const threshold = $("ocrThreshold").valueAsNumber;
      const video = $("ocrVideoPath").value.trim() || autoOcrVideoPath();
      return Boolean(video && VIDEO_EXTS.has(extension(video)) && threshold >= 0 && threshold <= 1 && !ocrPreview.invalidRegion());
    }
    if (stepId === "burn") {
      // 媒体文件不必预先填写：自动流程执行时直接使用转写的原始媒体；
      // 仅对视频文件生效，音频可通过工具箱生成绿幕。
      return true;
    }
    return false;
  }

  function autoStepLabel(stepId, options) {
    if (stepId === "combo") {
      const parts = ["proofread", "resegment", "bold"].filter(key => options?.[key]).map(key => t("combo_" + key));
      return [t("toolbox_combo"), parts.join(" + ")].filter(Boolean).join(" · ");
    }
    return t({ match: "auto_step_match", cleanup: "auto_step_cleanup", replace: "auto_step_replace", proofread: "auto_step_proofread", resegment: "auto_step_resegment", ocr: "auto_step_ocr", translate: "auto_step_translate", burn: "auto_step_burn" }[stepId] || stepId);
  }

  function renderBatchReviewHint() {
    const reviewSrt = batchMode && $("autoPostprocessEnabled").checked && $("autoManualReview").checked && !$("batchMosp").checked && $("batchSrt").checked;
    $("batchReviewSrtHint")?.classList.toggle("hidden", !reviewSrt);
  }

  function previewExecution(enabled) {
    const node = $("autoExecutionPreview");
    const version = ++previewVersion;
    clearTimeout(previewTimer);
    node.hidden = true;
    if (!enabled) return;
    previewTimer = setTimeout(async () => {
      const plan = autoPlanFromControls();
      // The compiler needs only merge criteria. Do not send script text or paths.
      plan.steps = plan.steps.filter(step => step.enabled && !(batchMode && ["match", "cleanup"].includes(step.id)))
        .map(({ id, providerId, customPrompt }) => ({ id, enabled: true, providerId, customPrompt }));
      if (!plan.steps.some(s => ["cleanup", "proofread", "resegment", "translate"].includes(s.id))) return;
      const result = await bridge("preview_postprocess_plan", { plan });
      if (version !== previewVersion) return;
      if (!result?.ok && result?.code !== "incompatible_plan") return;
      const flow = result.steps?.flatMap(({ id, comboOptions, review }) => {
        const name = id === "combo" ? ["proofread", "resegment", "bold"].filter(k => comboOptions[k])
          .map(k => t("combo_" + k)).join(" + ") : autoStepLabel(id);
        return review ? [name, t("review_manual")] : [name];
      });
      node.textContent = result.ok ? t("review_flow").replace("{steps}", flow.join(" → ")) : t("review_incompatible");
      node.hidden = false;
    }, 120);
  }

  function renderAutoPostprocessState() {
    const selected = [];
    const invalid = [];
    AUTO_STEP_ORDER.forEach((stepId) => {
      const checkbox = $(AUTO_STEP_CHECKBOXES[stepId]);
      const status = $(`autoStep${stepId[0].toUpperCase()}${stepId.slice(1)}Status`);
      const row = document.querySelector(`[data-auto-step-row="${stepId}"]`);
      const enabled = Boolean(checkbox?.checked);
      const audioOnly = stepId === "burn" && !batchMode && $("mediaPath").value.trim()
        && !VIDEO_EXTS.has(extension($("mediaPath").value.trim()));
      const available = !audioOnly && (!["match", "cleanup"].includes(stepId) || !batchMode);
      if (stepId === "burn") checkbox.disabled = Boolean(audioOnly);
      if (["match", "cleanup"].includes(stepId) && batchMode && checkbox) {
        checkbox.disabled = true;
      } else if (["match", "cleanup"].includes(stepId) && checkbox) {
        checkbox.disabled = false;
      }
      const invalidTarget = stepId === "translate" && $("autoTranslateTarget").selectedOptions[0]?.disabled;
      const ready = !invalidTarget && autoStepReady(stepId);
      if (enabled && available) selected.push(stepId);
      if (enabled && available && !ready) invalid.push(stepId);
      if (status) {
        status.textContent = available && enabled ? t(ready ? "auto_status_ready" : "auto_status_config") : t("auto_status_disabled");
        status.classList.toggle("ready", available && enabled && ready);
        status.classList.toggle("invalid", available && enabled && !ready);
      }
      const hint = $(`autoStep${stepId[0].toUpperCase()}${stepId.slice(1)}Hint`);
      if (hint) {
        hint.textContent = invalidTarget ? t("auto_target_unavailable") : autoStepHint(stepId);
        hint.title = hint.textContent;
      }
      row?.classList.toggle("needs-config", available && enabled && !ready);
      row?.classList.toggle("batch-unavailable", !available);
      row?.classList.toggle("on", enabled && available);
    });
    redesignUI?.refresh();
    const enabled = Boolean($("autoPostprocessEnabled")?.checked);
    $("autoPostprocessOptions")?.classList.toggle("hidden", !enabled);
    const canBold = selected.some(id => ["proofread", "resegment"].includes(id) && (!redesignUI || redesignUI.isVisible(id)));
    $("autoReviewBoldField").classList.toggle("hidden", !canBold || !$("autoManualReview").checked);
    previewExecution(enabled && selected.length > 0);
    renderBatchReviewHint();
    const translateEnabled = Boolean($("autoStepTranslate")?.checked);
    const mergeBilingual = Boolean($("autoTranslateMergeBilingual")?.checked);
    $("autoTranslateTargetField")?.classList.toggle("hidden", !translateEnabled);
    $("autoTranslateMergeField")?.classList.toggle("hidden", !translateEnabled);
    $("autoTranslateMergeHint")?.classList.toggle("hidden", !(translateEnabled && !mergeBilingual));
    $("autoTranslateBilingualOrder")?.classList.toggle("hidden", !(translateEnabled && mergeBilingual));
    $("autoTranslateBackfillField")?.classList.toggle("hidden", !translateEnabled);
    $("autoTranslateBackfillHint")?.classList.toggle("hidden", !translateEnabled);
    $("autoTranslateSkipTargetField")?.classList.toggle("hidden", !translateEnabled);
    const summary = $("autoPostprocessSummary");
    if (!summary) return;
    summary.classList.toggle("needs-config", enabled && invalid.length > 0);
    if (!enabled) {
      summary.textContent = t(batchMode ? "auto_summary_disabled" : "asr_summary_disabled");
    } else if (!selected.length) {
      summary.textContent = t(batchMode ? "auto_summary_empty" : "asr_summary_empty");
    } else if (invalid.length) {
      summary.textContent = t("auto_summary_invalid").replace("{steps}", invalid.map(autoStepLabel).join(stateLangSeparator()));
    } else {
      summary.textContent = t(batchMode ? "auto_summary_steps" : "asr_summary_steps").replace("{count}", String(selected.length)).replace("{steps}", selected.map(autoStepLabel).join(stateLangSeparator()));
    }
  }

  function stateLangSeparator() {
    return launcherRuntime?.translate("auto_postprocess_title")?.includes("Post-") ? ", " : "、";
  }

  function persistAutoPlanSoon() {
    window.clearTimeout(autoPlanSaveTimer);
    autoPlanSaveTimer = window.setTimeout(async () => {
      const result = await bridge("save_postprocess_plan", { plan: autoPlanFromControls() });
      if (result.ok && launcherRuntime.config) launcherRuntime.config.postprocessAutoPlan = result.plan;
    }, 180);
  }

  function focusAutoField(fieldId) {
    requestAnimationFrame(() => {
      const field = $(fieldId);
      field?.scrollIntoView({ behavior: "smooth", block: "center" });
      field?.focus();
    });
  }

  function setAutoStepsExpanded(expanded) {
    const card = $("autoPostprocessStepsCard");
    const toggle = $("autoPostprocessStepsToggle");
    if (!card || !toggle) return;
    card.classList.toggle("collapsed", !expanded);
    toggle.setAttribute("aria-expanded", String(Boolean(expanded)));
    const chevron = toggle.querySelector(".chevron");
    if (chevron) chevron.textContent = expanded ? "▾" : "▸";
  }

  function autoStepFocusField(stepId) {
    if (stepId === "resegment" && !resegmentMaxCharsValid()) return "postprocessResegmentMaxChars";
    if (stepId === "cleanup" && $("postprocessCleanupScriptPath").value.trim() && !SCRIPT_EXTS.has(extension($("postprocessCleanupScriptPath").value))) return "postprocessCleanupScriptPath";
    if (stepId === "match") return manuscriptInput().field;
    if (stepId === "replace") return parseReplacements().length ? "postprocessConversion" : "postprocessReplacements";
    if (["cleanup", "proofread", "resegment", "translate"].includes(stepId)) return "postprocessPrompt";
    if (stepId === "burn") {
      return "toolboxUtilityMediaPath";
    }
    if (stepId !== "ocr") return "";
    const video = $("ocrVideoPath").value.trim() || autoOcrVideoPath();
    if (!video || !VIDEO_EXTS.has(extension(video))) return "ocrVideoPath";
    return ocrPreview.invalidRegion() || "ocrThreshold";
  }

  function openAutoStep(stepId, invalidField = "", { highlightConnection = false } = {}) {
    if (!AUTO_STEP_ORDER.includes(stepId)) return;
    pendingAutoStep = stepId;
    pendingAutoStepRequest = {};
    const llmStep = ["cleanup", "proofread", "resegment", "translate"].includes(stepId);
    // 先在对应开关旁说明缺少的配置，验证通过后再回到这一步。
    if (llmStep && !autoLlmReady(stepProviderId(stepId))) {
      // 弹窗展示并验证的就是门槛检查的供应商，避免「验证了 A、拦截的仍是 B」。
      const checkedProviderId = stepProviderId(stepId);
      if ($("llmProvider").value !== checkedProviderId) renderProvider(checkedProviderId, { syncToolbox: false });
      const item = provider(checkedProviderId);
      const focusId = ["llmApiKey", "llmBaseUrl", "llmModel"].includes(invalidField)
        ? invalidField
        : (item?.hasApiKey === false && item?.apiKeyRequired !== false ? "llmApiKey" : (item?.hasBaseUrl === false ? "llmBaseUrl" : "llmModel"));
      if (highlightConnection) {
        const hasApiKey = item?.apiKeyRequired === false || item?.hasApiKey || item?.maskedApiKey || $("llmApiKey")?.value.trim();
        const hasBaseUrl = item?.hasBaseUrl || item?.baseUrl || $("llmBaseUrl")?.value.trim();
        const hasModel = item?.hasModel || item?.model || $("llmModel")?.value.trim();
        setTestConnectionAttention(Boolean(hasApiKey && hasBaseUrl && hasModel && !item?.verified));
      }
      autoApi.offer(stepId, focusId);
      return;
    }
    toolboxOpenMode = "auto-config";
    setAutoStepsExpanded(true);
    redesignUI.open(stepId);
    const fieldId = invalidField || autoStepFocusField(stepId);
    focusAutoField(fieldId);
  }

  function maybeEnablePendingAutoStep(request = pendingAutoStepRequest) {
    if (request !== pendingAutoStepRequest) return false;
    const stepId = pendingAutoStep;
    if (!stepId || !autoStepReady(stepId)) return false;
    const checkbox = $(AUTO_STEP_CHECKBOXES[stepId]);
    if (!checkbox) return false;
    checkbox.checked = true;
    pendingAutoStep = "";
    pendingAutoStepRequest = null;
    renderAutoPostprocessState();
    persistAutoPlanSoon();
    return true;
  }

  function applyAutoPostprocessPlan(rawPlan) {
    const plan = rawPlan && typeof rawPlan === "object" ? rawPlan : defaultAutoPlan();
    $("autoPostprocessEnabled").checked = Boolean(plan.enabled);
    $("autoManualReview").checked = plan.manualReview === true;
    $("autoReviewBold").checked = plan.reviewBold === true;
    $("autoPostprocessRetain").checked = plan.retainIntermediate === undefined ? true : Boolean(plan.retainIntermediate);
    const byId = new Map(Array.isArray(plan.steps) ? plan.steps.map((step) => [step.id, step]) : []);
    const legacyMatch = byId.get("match");
    if (legacyMatch?.aiCleanup) {
      if (!byId.has("cleanup")) byId.set("cleanup", { ...legacyMatch, id: "cleanup", customPrompt: legacyMatch.aiCleanupNotes || "" });
      byId.set("match", { ...legacyMatch, enabled: false, aiCleanup: false });
    }
    AUTO_STEP_ORDER.forEach((stepId) => { $(AUTO_STEP_CHECKBOXES[stepId]).checked = Boolean(byId.get(stepId)?.enabled); });
    const match = byId.get("match") || {};
    $("postprocessMatchMode").value = match.matchMode === "text" ? "text" : "script";
    $("postprocessScriptPath").value = String(match.scriptPath || "");
    $("postprocessScriptText").value = String(match.scriptText || "");
    setManuscriptMode("postprocessScript", match.scriptSourceMode === "text" ? "text" : "file");
    $("postprocessExtraSplitPunctuation").value = Array.isArray(match.extraSplitPunctuation) ? match.extraSplitPunctuation.join("\n") : "";
    $("postprocessPreservePunctuation").value = Array.isArray(match.preservePunctuation) ? match.preservePunctuation.join("\n") : "";
    $("postprocessCleanMarkdownSymbols").checked = match.cleanMarkdownSymbols === true;
    const resegment = byId.get("resegment") || {};
    $("postprocessResegmentLimitMode").value = resegment.limitMode || (Number(resegment.maxChars) > 0 ? "custom" : "inherit");
    $("postprocessResegmentMaxChars").value = String(resegment.maxChars || "");
    renderResegmentLimit();
    const cleanup = byId.get("cleanup") || {};
    $("postprocessCleanupScriptPath").value = String(cleanup.scriptPath || "");
    $("postprocessCleanupReviewEnabled").checked = Boolean(cleanup.reviewEnabled);
    $("postprocessGenerateComparison").checked = ["cleanup", "proofread", "resegment", "translate"]
      .some((stepId) => Boolean(byId.get(stepId)?.generateComparison));
    if (cleanup.providerId && !llmProviderByTask[llmTaskGroup("ai_cleanup")]
        && customSlotVisibleInToolbox(provider(cleanup.providerId))) {
      rememberProviderForTask("ai_cleanup", cleanup.providerId);
    }
    if (typeof cleanup.customPrompt === "string") llmPrompts.ai_cleanup = cleanup.customPrompt;
    validateMatchPunctuation();
    void refreshScriptPreview();
    const replace = byId.get("replace") || {};
    $("postprocessReplacementSeparator").value = ["arrow", "comma", "tab", "custom"].includes(replace.replacementSeparator) ? replace.replacementSeparator : "arrow";
    $("postprocessReplacementTrim").checked = replace.replacementTrim !== false;
    $("postprocessReplacementCustomSeparator").value = String(replace.replacementCustomSeparator || "");
    $("postprocessReplacements").value = (Array.isArray(replace.replacements) ? replace.replacements : []).map(replacementRuleText).join("\n");
    syncReplacementSeparator();
    renderReplacementPreview();
    $("postprocessConversion").value = ["to_simplified", "to_traditional", "to_traditional_tw", "to_traditional_twp", "to_traditional_hk"].includes(replace.conversion) ? replace.conversion : "off";
    ["proofread", "resegment"].forEach((stepId) => {
      const prompt = byId.get(stepId)?.customPrompt;
      if (typeof prompt === "string") llmPrompts[autoLlmOperation(stepId)] = prompt;
    });
    const ocr = byId.get("ocr") || {};
    const configuredVideoPath = String(ocr.videoPath || "").trim();
    const videoPathMode = String(ocr.videoPathMode || "").trim();
    // Older plans persisted the auto-filled path as if it were a manual override.
    // Treat an unspecified mode as automatic so that a later media drop can recover
    // from stale paths; choosing a video now writes the explicit manual mode.
    ocrVideoManual = videoPathMode === "manual" && Boolean(configuredVideoPath);
    $("ocrVideoPath").value = ocrVideoManual ? configuredVideoPath : autoOcrVideoPath();
    $("ocrRegionMode").value = ocr.regionMode === "custom" ? "custom_region" : String(ocr.regionMode || "full");
    $("ocrRegionX1").value = String(ocr.regionX1 ?? 0);
    $("ocrRegionY1").value = String(ocr.regionY1 ?? 0);
    $("ocrRegionX2").value = String(ocr.regionX2 ?? 100);
    $("ocrRegionY2").value = String(ocr.regionY2 ?? 100);
    $("ocrThreshold").value = String(ocr.threshold ?? 0.5);
    $("ocrReport").checked = Boolean(ocr.report);
    const translate = byId.get("translate") || {};
    const target = $("autoTranslateTarget");
    const savedTarget = String(translate.target || "zh");
    target.querySelector("[data-unsupported]")?.remove();
    if (!Array.from(target.options).some(option => option.value === savedTarget)) {
      const unavailable = new Option(t("auto_target_unavailable"), savedTarget);
      unavailable.disabled = true;
      unavailable.dataset.unsupported = "true";
      unavailable.dataset.i18n = "auto_target_unavailable";
      target.add(unavailable);
    }
    target.value = savedTarget;
    $("autoTranslateMergeBilingual").checked = Boolean(translate.mergeBilingual);
    const savedOrder = String(translate.bilingualLineOrder || "");
    $("autoTranslateBilingualOrder").value = ["translation_first", "original_first"].includes(savedOrder)
      ? savedOrder
      : (String(translate.target || "zh") === "en" ? "original_first" : "translation_first");
    $("autoTranslateBackfill").checked = Boolean(translate.embedTranslations) && !Boolean(translate.mergeBilingual);
    $("autoTranslateSkipTarget").checked = translate.skipTargetLanguage !== false;
    $("postprocessSkipTarget").checked = translate.skipTargetLanguage !== false;
    const translatePrompt = byId.get("translate")?.customPrompt;
    if (typeof translatePrompt === "string") llmPrompts[autoLlmOperation("translate")] = translatePrompt;
    $("toolboxBurnVideoEncoder").value = "auto";
    saveLlmPrompts();
    loadLlmPrompt(activeLlmOperation || $("postprocessOperation").value);
    renderOcrRegion();
    if (plan.enabled && !AUTO_STEP_ORDER.some((stepId) => $(AUTO_STEP_CHECKBOXES[stepId]).checked)) setAutoStepsExpanded(true);
    renderAutoPostprocessState();
    updateBackfillLabels();
  }

  function initializeAutoPostprocess() {
    const plan = launcherRuntime.config?.postprocessAutoPlan || defaultAutoPlan();
    applyAutoPostprocessPlan(plan);
    const providerId = providerIdForTask(activeLlmOperation || $("postprocessOperation").value)
      || (plan.steps || []).find((step) => step.enabled && step.providerId)?.providerId;
    // 记住的供应商若已不在工具箱下拉（如未填 URL 的 #2/#3），保持默认选中，避免工具箱与表单不一致。
    if (providerId && Array.from($("postprocessProvider").options).some((option) => option.value === providerId)) {
      $("postprocessProvider").value = providerId;
      renderProvider(providerId);
    }
    renderAutoPostprocessState();
  }

  async function runScriptMatch() {
    const paths = resolveInputPaths();
    if (!paths) return;
    const manuscript = manuscriptInput();
    if (!manuscript.valid) {
      const inline = manuscript.source.scriptText !== undefined;
      const message = t(inline ? "toolbox_need_script_text" : "toolbox_need_script");
      setFieldError(manuscript.field, inline ? message : t("toolbox_script_reject"));
      setResult(message, "error");
      return;
    }
    if (!validateMatchPunctuation()) {
      setResult(t("toolbox_preserve_punctuation_invalid"), "error");
      return;
    }
    setFieldError(manuscript.field, "");
    const operationId = beginAiPostprocessOperation();
    resetStreamOutput();
    setBusy(true, "toolbox_status_starting");
    let cancelled = false;
    try {
      const result = await bridge("run_script_match", {
        ...paths,
        operationId,
        ...manuscript.source,
        matchMode: $("postprocessMatchMode").value,
        extraSplitPunctuation: punctuationLines("postprocessExtraSplitPunctuation"),
        preservePunctuation: punctuationLines("postprocessPreservePunctuation"),
        cleanMarkdownSymbols: $("postprocessCleanMarkdownSymbols").checked,
      });
      cancelled = result.code === "postprocess_cancelled";
      if (result.ok) applySubtitleResult(result, { kind: "match", scriptPath: manuscript.source.scriptPath || "" }, paths);
      else if (cancelled) setResult(t("toolbox_ai_cancelled"));
      else setResult(postprocessErrorText(result), "error");
    } finally {
      finishAiPostprocessOperation(operationId, cancelled);
      setBusy(false);
    }
  }

  async function runAiCleanup(paths, scriptPath) {
    const providerId = stepProviderId("cleanup");
    setFieldError("postprocessCleanupScriptPath", "");
    const operationId = beginAiPostprocessOperation();
    beginStreamOutput();
    setBusy(true, "toolbox_status_ai_cleanup");
    scrollToolboxContentToTop();
    let cancelled = false;
    try {
      const expected = await checkToolboxModel(providerId);
      if (!expected) return;
      if (!autoLlmReady(providerId)) {
        setResult(t("toolbox_ai_cleanup_need_provider"), "error", { showAiSettings: true });
        return;
      }
      const manualReview = $("postprocessManualReview").checked;
      if (manualReview) launcherRuntime.reviewWorkbench.watch("toolbox", true, paths.outputMode);
      const result = await bridge("run_ai_cleanup", {
        ...expected,
        manualReview,
        ...paths,
        operationId,
        scriptPath,
        providerId,
        cleanMarkdownSymbols: $("postprocessCleanMarkdownSymbols").checked,
        notes: $("postprocessPrompt").value.trim(),
        generateComparison: Boolean($("postprocessGenerateComparison")?.checked),
        reviewEnabled: Boolean($("postprocessCleanupReviewEnabled")?.checked),
      });
      cancelled = result.code === "postprocess_cancelled";
      if (result.ok) applySubtitleResult(result, { kind: "ai_cleanup" }, paths);
      else if (result.code === "postprocess_cancelled") setResult(t("toolbox_ai_cancelled"));
      else setResult(postprocessErrorText(result), "error");
    } finally {
      launcherRuntime.reviewWorkbench.watch("toolbox", false);
      finishAiPostprocessOperation(operationId, cancelled);
      setBusy(false);
    }
  }

  function scriptAlignmentPayload(source = manuscriptInput("toolboxTimestampScript").source) {
    return {
      mediaPath: $("toolboxUtilityMediaPath").value.trim(),
      ...source,
      language: $("toolboxTimestampLanguage").value,
      silenceDb: $("toolboxTimestampSilenceDb").value,
      silenceMs: $("toolboxTimestampSilenceMs").value,
      anchorsPath: $("toolboxTimestampAnchorsPath").value.trim(),
      audioTrack: $("toolboxTimestampAudioTrack").value,
      outputDirectory: $("toolboxTimestampOutputDirectory").value.trim(),
    };
  }

  function scriptAlignmentSummary(report) {
    if (!report || !["single", "manual_anchors", "silence_anchors"].includes(report.strategy)) return "";
    return t("toolbox_script_alignment_summary")
      .replace("{strategy}", t(`toolbox_script_alignment_${report.strategy}`))
      .replace("{lines}", String(report.scriptLines ?? 0))
      .replace("{chunks}", String(report.chunks ?? 0))
      .replace("{seconds}", String(Math.round(Number(report.durationMs || 0) / 100) / 10))
      .replace("{track}", String(report.audioTrack ?? 0));
  }

  function clearScriptAlignmentCheck() {
    if (!$("toolboxTimestampCheckResult").classList.contains("hidden")) setResult("");
    $("toolboxTimestampCheckResult").textContent = "";
    $("toolboxTimestampCheckResult").classList.add("hidden");
  }

  async function checkScriptAlignment() {
    if (busy) return;
    const manuscript = validateManuscript(manuscriptInput("toolboxTimestampScript"));
    if (!manuscript) return;
    const payload = scriptAlignmentPayload(manuscript.source);
    if (!payload.mediaPath || !MEDIA_EXTS.has(extension(payload.mediaPath))) {
      setResult(t("toolbox_timestamp_script_hint"), "error");
      return;
    }
    clearScriptAlignmentCheck();
    setBusy(true, "toolbox_script_alignment_check_pending");
    try {
      const result = await bridge("check_script_alignment", payload);
      if (result.ok) {
        const text = `${scriptAlignmentSummary(result.report)}\n${t("toolbox_script_alignment_check_done")}`;
        $("toolboxTimestampCheckResult").textContent = text;
        $("toolboxTimestampCheckResult").classList.remove("hidden");
        setResult(text, "success");
      } else setResult(postprocessErrorText(result), "error");
    } finally {
      setBusy(false);
    }
  }

  async function runTimestampAlignment() {
    if (busy) return;
    const scriptMode = activeToolId === "scriptAlignment";
    if (scriptMode) clearScriptAlignmentCheck();
    const paths = scriptMode ? {} : resolveInputPaths();
    if (!paths) return;
    const mediaFieldId = scriptMode ? "toolboxUtilityMediaPath" : "toolboxTimestampMediaPath";
    const mediaPath = $(mediaFieldId).value.trim();
    if ((scriptMode && !mediaPath) || (mediaPath && !MEDIA_EXTS.has(extension(mediaPath)))) {
      const message = t("toolbox_timestamp_media_reject");
      setFieldError(mediaFieldId, message);
      setResult(message, "error");
      return;
    }
    const manuscript = scriptMode ? validateManuscript(manuscriptInput("toolboxTimestampScript")) : null;
    if (scriptMode && !manuscript) return;
    if (manuscript) setFieldError(manuscript.field, "");
    const modelId = $(scriptMode ? "toolboxScriptAlignmentModel" : "toolboxTimestampModel").value;
    const model = (launcherRuntime.config?.alignmentModels || []).find((item) => item.id === modelId);
    const runtimeReady = model?.runtimeAvailable === undefined
      ? Boolean(launcherRuntime.config?.localRuntime?.ready)
      : Boolean(model?.runtimeAvailable);
    if (!model?.installed || !runtimeReady) {
      const message = t("toolbox_timestamp_model_not_ready");
      setResult(message, "error");
      return;
    }
    setFieldError(mediaFieldId, "");
    setBusy(true, "toolbox_status_aligning");
    try {
      const result = await bridge("run_timestamp_alignment", {
        ...paths,
        mediaPath,
        mediaPathAuto: !scriptMode && !timestampMediaManual,
        modelId,
        alignmentMode: scriptMode ? "script" : $("toolboxTimestampMode").value,
        device: $("localDevice")?.value || "auto",
        ...(manuscript ? scriptAlignmentPayload(manuscript.source) : {}),
      });
      if (result.ok) {
        applySubtitleResult(result, { kind: scriptMode ? "scriptAlignment" : "timestamps" }, paths);
        if (scriptMode) setResult([t("toolbox_done"), scriptAlignmentSummary(result.report), ...(result.warnings || [])].filter(Boolean).join("\n"), "success", { revealWarning: Boolean(result.warnings?.length) });
      }
      else {
        const message = postprocessErrorText(result);
        if (result.field) setFieldError(result.field, message);
        setResult(message, "error");
      }
    } finally {
      setBusy(false);
    }
  }

  function ocrRegionPayload() {
    return {
      regionMode: $("ocrRegionMode").value === "custom_region" ? "custom" : $("ocrRegionMode").value,
      regionX1: $("ocrRegionX1").value,
      regionY1: $("ocrRegionY1").value,
      regionX2: $("ocrRegionX2").value,
      regionY2: $("ocrRegionY2").value,
    };
  }

  async function runOcrDedup() {
    const paths = resolveInputPaths();
    if (!paths) return;
    const invalid = ocrPreview.invalidRegion();
    if (invalid) {
      $(invalid).focus();
      setResult(t("ocr_region_invalid"), "error");
      return;
    }
    const threshold = $("ocrThreshold").valueAsNumber;
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
      const message = t("toolbox_ocr_threshold_invalid");
      setFieldError("ocrThreshold", message);
      setResult(message, "error");
      return;
    }
    const videoPath = ocrVideoManual ? $("ocrVideoPath").value.trim() : "";
    const fallbackVideoPath = !ocrVideoManual ? autoOcrVideoPath() : "";
    if (videoPath && !VIDEO_EXTS.has(extension(videoPath))) {
      const message = t("toolbox_ocr_video_reject");
      setFieldError("ocrVideoPath", message);
      setResult(message, "error");
      return;
    }
    setFieldError("ocrVideoPath", "");
    setFieldError("ocrThreshold", "");
    setBusy(true, "toolbox_status_starting");
    try {
      const result = await bridge("run_ocr_dedup", {
        ...paths,
        modelId: $("ocrModel").value,
        videoPath,
        fallbackVideoPath,
        threshold,
        report: $("ocrReport").checked,
        ...ocrRegionPayload(),
      });
      if (result.ok) applySubtitleResult(result, { kind: "ocr" }, paths);
      else setResult(postprocessErrorText(result), "error");
    } finally {
      setBusy(false);
    }
  }

  function llmSettingsState() {
    // The saved key may finish loading while a request already using that
    // same key is in flight. User edits leave the loaded state on input.
    const storedKey = $("llmVerification").dataset?.form === "loaded";
    return JSON.stringify(readBatchSettings()) + JSON.stringify(["llmProvider", "llmApiKey", "llmBaseUrl", "llmModel", "llmReasoningMode", "llmCustomDisplayName"]
      .map((id) => id === "llmApiKey" && storedKey ? null : $(id).value));
  }

  function cacheLlmSettings(item, result, submitted) {
    item.baseUrl = String(result.baseUrl ?? submitted.baseUrl).trim();
    item.model = String(result.model ?? submitted.model).trim();
    item.hasApiKey = Boolean(result.maskedApiKey || item.maskedApiKey || submitted.apiKey || item.hasApiKey);
    item.apiKeyRequired = result.apiKeyRequired !== false;
    item.hasBaseUrl = Boolean(item.baseUrl);
    item.hasModel = Boolean(item.model);
    item.reasoningMode = result.reasoningMode || submitted.reasoningMode || "off";
    if (submitted.defaultParallelism) {
      for (const entry of launcherRuntime.config.postprocessProviders) {
        entry.defaultParallelism = submitted.defaultParallelism;
        entry.reduceOnLimit = submitted.reduceOnLimit;
      }
      item.providerParallelism = submitted.providerParallelism;
      delete $("aiBatchDefault").dataset.edited;
    }
    item.displayName = isCustomSlot(item) ? submitted.displayName : "";
    item.label = result.label || providerLabel(item);
    item.maskedApiKey = result.maskedApiKey || item.maskedApiKey;
    item.verified = Boolean(result.verified);
  }

  function acceptLlmSettingsResponse(item, request, settingsState, result, submitted) {
    if (request === llmSettingsRequest && settingsState === llmSettingsState()) return true;
    // 后端可能已写入新配置；失效该供应商缓存，下一次门槛检查重新读取权威状态。
    // 更晚的同供应商操作已接管时，旧回包不能使其重新失效。
    if (result.ok && providerSettingsRequests.get(item.id) === request) {
      cacheLlmSettings(item, result, submitted);
      item.verified = false;
      providerStatusApplied = ++providerStatusRequest;
      renderProviderKeyStatus(provider());
      renderAutoPostprocessState();
    }
    return false;
  }

  function syncLlmActionButtons() {
    for (const id of ["saveLlmSettings", "testLlmConnection", "getLlmModels"]) {
      $(id).disabled = busy || llmActionPending;
    }
  }

  async function runLlmAction(action) {
    if (llmActionPending || busy) return;
    llmActionPending = true;
    syncLlmActionButtons();
    clearSettingsErrors();
    try {
      await action();
    } finally {
      llmActionPending = false;
      syncLlmActionButtons();
    }
  }

  async function saveSettings() {
    const pendingRequest = pendingAutoStepRequest;
    const settingsRequest = ++llmSettingsRequest;
    const settingsState = llmSettingsState();
    // 设置页操作以设置页下拉为准：工具箱与设置页解耦后两者可以不同（如补填未配置的 #2/#3）。
    const item = provider($("llmProvider").value);
    providerSettingsRequests.set(item.id, settingsRequest);
    const submitted = {
      providerId: item.id,
      apiKey: $("llmApiKey").value.trim(),
      baseUrl: $("llmBaseUrl").value.trim(),
      model: $("llmModel").value.trim(),
      ...readBatchSettings(),
      reasoningMode: $("llmReasoningMode").value,
      displayName: isCustomSlot(item) ? $("llmCustomDisplayName").value.trim() : "",
    };
    const result = await bridge("save_postprocess_settings", submitted);
    if (!acceptLlmSettingsResponse(item, settingsRequest, settingsState, result, submitted)) return result;
    if (!result.ok) {
      const message = renderSettingsError(result);
      setResult(message, "error");
      return result;
    }
    clearSettingsErrors();
    providerStatusApplied = ++providerStatusRequest;
    cacheLlmSettings(item, result, submitted);
    $("llmBaseUrl").value = item.baseUrl;
    $("llmModel").value = item.model;
    fillProviderSelects(item.id);
    if (result.verified) bindPendingStepProvider(item.id, pendingRequest);
    if (!pendingRequest && activeToolId === "llm") {
      $("postprocessProvider").value = item.id;
      rememberProviderForTask(activeLlmOperation, item.id);
      persistAutoPlanSoon();
    }
    renderProviderKeyStatus(item, "loaded");
    renderAutoPostprocessState();
    if (!$("asrApiSheet").open) maybeEnablePendingAutoStep(pendingRequest);
    setSettingsSaveStatus(t("toolbox_saved"), "success");
    return result;
  }

  async function testConnection() {
    const pendingRequest = pendingAutoStepRequest;
    const settingsRequest = ++llmSettingsRequest;
    const settingsState = llmSettingsState();
    setTestConnectionAttention(false);
    setSettingsSaveStatus(t("llm_connection_testing"), "", 0);
    $("testLlmConnection").disabled = true;
    $("getLlmModels").disabled = true;
    try {
      const item = provider($("llmProvider").value);
      providerSettingsRequests.set(item.id, settingsRequest);
      const submitted = {
        providerId: item.id,
        apiKey: $("llmApiKey").value.trim(),
        baseUrl: $("llmBaseUrl").value.trim(),
        model: $("llmModel").value.trim(),
        ...readBatchSettings(),
        reasoningMode: $("llmReasoningMode").value,
        displayName: isCustomSlot(item) ? $("llmCustomDisplayName").value.trim() : "",
        save: true,
      };
      const result = await bridge("test_postprocess_connection", submitted);
      if (!acceptLlmSettingsResponse(item, settingsRequest, settingsState, result, submitted)) return result;
      if (result.ok) {
        clearSettingsErrors();
        providerStatusApplied = ++providerStatusRequest;
        cacheLlmSettings(item, result, submitted);
        $("llmBaseUrl").value = item.baseUrl;
        $("llmModel").value = item.model;
        fillProviderSelects(item.id);
        bindPendingStepProvider(item.id, pendingRequest);
        if (!pendingRequest && activeToolId === "llm") {
          $("postprocessProvider").value = item.id;
          rememberProviderForTask(activeLlmOperation, item.id);
          persistAutoPlanSoon();
        }
        renderProviderKeyStatus(item, "loaded");
        setSettingsSaveStatus(result.saved ? t("llm_connection_saved") : t("llm_connection_success"), "success");
        renderAutoPostprocessState();
        maybeEnablePendingAutoStep(pendingRequest);
        autoApi.verified(pendingRequest);
      }
      else {
        renderLlmVerification("failed");
        renderSettingsError(result);
      }
      return result;
    } catch {
      if (settingsRequest === llmSettingsRequest && settingsState === llmSettingsState()) {
        renderLlmVerification("failed");
        setSettingsSaveStatus(t("llm_test_hint_bridge"), "error", 0);
      }
    } finally {
      $("testLlmConnection").disabled = busy;
      $("getLlmModels").disabled = busy;
    }
  }

  async function getModels() {
    setSettingsSaveStatus(t("llm_models_loading"), "", 0);
    $("testLlmConnection").disabled = true;
    $("getLlmModels").disabled = true;
    const item = provider($("llmProvider").value);
    const url = $("llmBaseUrl").value.trim();
    const request = ++llmSettingsRequest;
    const settingsState = llmSettingsState();
    const current = () => request === llmSettingsRequest && settingsState === llmSettingsState();
    try {
      const result = await bridge("get_postprocess_models", {
        providerId: item.id,
        apiKey: $("llmApiKey").value.trim(),
        baseUrl: url,
        model: $("llmModel").value.trim(),
      });
      if (!current()) return;
      if (!result.ok) {
        renderSettingsError(result);
        return;
      }
      clearSettingsErrors();
      const models = Array.isArray(result.models)
        ? result.models.map((value) => String(value || "").trim()).filter(Boolean)
        : [];
      item.modelsUrl = url;
      item.reasoningEfforts = result.reasoningEfforts || {};
      syncReasoning();
      if (!models.length) {
        item.availableModels = [];
        renderModelChoices([]);
        setSettingsSaveStatus(t("llm_models_empty"), "error", 0);
        return;
      }
      item.availableModels = models;
      renderModelChoices(models);
      setSettingsSaveStatus("");
    } catch {
      if (current()) setSettingsSaveStatus(t("llm_test_hint_models_bridge"), "error", 0);
    } finally {
      $("testLlmConnection").disabled = busy;
      $("getLlmModels").disabled = busy;
    }
  }

  async function runLlm(retry = null) {
    if (busy || (retry && (retry !== comboRetry || retry.input !== $("toolboxInputPath").value
      || $("postprocessOperation").value !== "combo"))) return;
    const paths = retry?.paths || resolveInputPaths();
    if (!paths) return;
    const item = provider();
    const operation = $("postprocessOperation").value;
    if (operation === "ai_cleanup") {
      await runAiCleanup(paths, $("postprocessCleanupScriptPath").value.trim());
      return;
    }
    if (operation === "combo") {
      const p = comboParameters();
      const raw = $("comboMaxChars").value.trim();
      if (!(p.proofread || p.resegment || p.bold)) { setResult(t("combo_empty"), "error"); return; }
      if (p.resegment && raw && (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 500)) {
        setFieldError("comboMaxChars", t("toolbox_resegment_max_invalid"));
        setResult(t("toolbox_resegment_max_invalid"), "error");
        return;
      }
      setFieldError("comboMaxChars", "");
    }
    if (operation.startsWith("translate_") && $("autoTranslateTarget").selectedOptions[0]?.disabled) {
      setResult(t("auto_target_unavailable"), "error");
      return;
    }
    if (operation === "resegment" && !resegmentMaxCharsValid()) {
      setFieldError("postprocessResegmentMaxChars", t("toolbox_resegment_max_invalid"));
      setResult(t("toolbox_resegment_max_invalid"), "error");
      return;
    }
    setFieldError("postprocessResegmentMaxChars", "");
    const customPrompt = $("postprocessPrompt").value.trim();
    setFieldError("postprocessPrompt", "");
    if (operation === "custom" && !customPrompt) {
      const message = t("toolbox_custom_prompt_required");
      setFieldError("postprocessPrompt", message);
      setResult(message, "error");
      return;
    }
    if (!retry) comboRetry = null;
    const operationId = beginAiPostprocessOperation();
    beginStreamOutput();
    setBusy(true, "toolbox_status_starting");
    scrollToolboxContentToTop();
    let cancelled = false;
    try {
      const expected = await checkToolboxModel(item.id);
      if (!expected) return;
      const manualReview = $("postprocessManualReview").checked;
      if (manualReview) launcherRuntime.reviewWorkbench.watch("toolbox", true, paths.outputMode);
      const payload = {
        ...expected,
        ...(retry ? { retryId: retry.retryId } : {}),
        manualReview,
        ...paths,
        operationId,
        operation,
        taskPrompt: taskPromptText(operation, true),
        ...(operation === "resegment" || (operation === "combo" && $("comboResegment").checked)
          ? resegmentLimitPayload(operation === "combo") : { maxChars: 0 }),
        ...(operation === "combo" ? { comboOptions: { proofread: $("comboProofread").checked, resegment: $("comboResegment").checked, bold: $("comboBold").checked } } : {}),
        generateComparison: Boolean($("postprocessGenerateComparison")?.checked),
        customPrompt,
        // Read the saved effort alongside this provider's model on the backend.
        providerId: item.id,
        mergeBilingual: Boolean($("postprocessMergeBilingual")?.checked),
        embedTranslations: Boolean($("postprocessBackfill")?.checked),
        bilingualLineOrder: $("postprocessBilingualOrder")?.value || "",
        skipTargetLanguage: $("postprocessSkipTarget").checked,
      };
      let result = await bridge("run_llm_postprocess", payload);
      if (result.code === "review_draft_available") {
        if (!await launcherRuntime.confirm(t("review_draft_resume"))) {
          setResult(t("review_draft_kept"));
          return;
        }
        const restore = { ...payload, restoreDraft: true };
        result = await bridge("run_llm_postprocess", restore);
        if (result.code === "review_draft_incompatible") {
          if (!await launcherRuntime.confirm(t("review_draft_discard"), { cancelFirst: true })) {
            setResult(t("review_draft_kept"));
            return;
          }
          result = await bridge("run_llm_postprocess", { ...restore, discardDraft: result.draftRevision });
          if (result.ok) {
            setResult(t("review_draft_removed"));
            return;
          }
        }
      }
      cancelled = result.code === "postprocess_cancelled";
      if (result.ok) {
        applySubtitleResult(result, { kind: "llm", operation }, paths);
        comboRetry = result.comboPartial?.retryId
          ? { paths, input: $("toolboxInputPath").value, retryId: result.comboPartial.retryId } : null;
      }
      else if (result.code === "postprocess_cancelled") setResult(t("toolbox_ai_cancelled"));
      else {
        const message = result.code === "custom_prompt_required"
          ? t("toolbox_custom_prompt_required")
          : postprocessErrorText(result);
        const field = postprocessFieldId(result.field);
        if (field) setFieldError(field, message);
        setResult(operation === "combo" && result.stats ? `${message}\n${comboStatsText(result.stats)}` : message, "error");
      }
    } finally {
      launcherRuntime.reviewWorkbench.watch("toolbox", false);
      finishAiPostprocessOperation(operationId, cancelled);
      setBusy(false);
    }
  }

  async function runFixedProcess() {
    const paths = resolveInputPaths();
    if (!paths) return;
    const replacements = parseReplacements();
    const conversion = $("postprocessConversion").value;
    if (!replacements.length && conversion === "off") {
      setFieldError("postprocessReplacements", t("toolbox_need_rules"));
      setResult(t("toolbox_need_rules"), "error");
      return;
    }
    setFieldError("postprocessReplacements", "");
    setBusy(true, "toolbox_status_starting");
    try {
      const result = await bridge("run_fixed_process", { ...paths, replacements, conversion });
      if (result.ok) applySubtitleResult(result, { kind: "fixed" }, paths);
      else setResult(postprocessErrorText(result), "error");
    } finally {
      setBusy(false);
    }
  }

  async function runFfconcat() {
    const mediaPath = $("toolboxUtilityMediaPath").value.trim();
    const ffconcatPath = $("postprocessFfconcatPath").value.trim();
    if (!mediaPath) {
      setResult(t("toolbox_need_media"), "error");
      return;
    }
    if (extension(ffconcatPath) !== ".ffconcat") {
      setFieldError("postprocessFfconcatPath", t("toolbox_need_ffconcat"));
      setResult(t("toolbox_need_ffconcat"), "error");
      return;
    }
    setFieldError("postprocessFfconcatPath", "");
    setBusy(true, "toolbox_status_starting");
    try {
      const result = await bridge("run_ffconcat_rebuild", { mediaPath, ffconcatPath });
      if (result.ok) {
        utilityMediaSource = "generated";
        $("toolboxUtilityMediaPath").value = result.mediaPath;
        syncPaths();
        setResult(`${t("toolbox_media_done")}\n${result.mediaPath}`, "success");
      } else setResult(postprocessErrorText(result), "error");
    } finally {
      setBusy(false);
    }
  }

  function mediaToolErrorMessage(result) {
    return postprocessErrorText(result);
  }

  function burnCrfValue() {
    const crf = Number($("toolboxBurnCrf").value.trim());
    return Number.isInteger(crf) && crf >= 0 && crf <= 51 ? crf : null;
  }

  function burnEncodingPayload() {
    return { crf: burnCrfValue(), preset: $("toolboxBurnPreset").value, audioBitrate: $("toolboxBurnAudioBitrate").value };
  }

  function validateBurnEncoding() {
    if (burnCrfValue() !== null) {
      setFieldError("toolboxBurnCrf", "");
      return true;
    }
    const message = t("toolbox_burn_crf_invalid");
    setFieldError("toolboxBurnCrf", message);
    setResult(message, "error");
    return false;
  }

  async function restoreBurnSubtitleSettings() {
    let result = null;
    try {
      result = await bridge("get_burn_subtitle_settings");
    } catch (_) {
      result = null;
    }
    if (!result?.ok) return;
    // CRF 为空串时不能 Number("") 成 0，必须跳过、保留界面默认值 21。
    const crfText = String(result.crf ?? "").trim();
    if (crfText) {
      const crf = Number(crfText);
      if (Number.isInteger(crf) && crf >= 0 && crf <= 51) $("toolboxBurnCrf").value = String(crf);
    }
    if (result.preset) $("toolboxBurnPreset").value = String(result.preset);
    if (result.audioBitrate) $("toolboxBurnAudioBitrate").value = String(result.audioBitrate);
  }

  async function saveBurnSubtitleSettings() {
    if (busy) return;
    if (!validateBurnEncoding()) return;
    const button = $("saveBurnSubtitleSettings");
    button.disabled = true;
    try {
      const result = await bridge("save_burn_subtitle_settings", burnEncodingPayload());
      const status = $("toolboxBurnSettingsStatus");
      if (status) status.textContent = result.ok ? t("toolbox_burn_settings_saved") : postprocessErrorText(result);
    } finally {
      button.disabled = false;
    }
  }

  async function runBurnSubtitle() {
    if (busy) return;
    const greenScreen = $("toolboxGreenScreen").checked;
    const includeAudio = greenScreen && $("toolboxGreenScreenIncludeAudio").checked;
    const mediaPath = $("toolboxUtilityMediaPath").value.trim();
    const subtitlePath = $("toolboxBurnSubtitlePath").value.trim();
    if (!greenScreen && !mediaPath) {
      setResult(t("toolbox_need_media"), "error");
      return;
    }
    if (!greenScreen && !VIDEO_EXTS.has(extension(mediaPath))) {
      const message = t("toolbox_utility_video_required");
      setFieldError("toolboxUtilityMediaPath", message);
      setResult(message, "error");
      return;
    }
    if (includeAudio && (!mediaPath || !MEDIA_EXTS.has(extension(mediaPath)))) {
      const message = t("toolbox_green_screen_audio_required");
      setFieldError("toolboxUtilityMediaPath", message);
      setResult(message, "error");
      return;
    }
    if (!SUBTITLE_BURN_EXTS.has(extension(subtitlePath))) {
      const message = t("toolbox_burn_subtitle_invalid");
      setFieldError("toolboxBurnSubtitlePath", message);
      setResult(message, "error");
      return;
    }
    if (!validateBurnEncoding()) return;
    setFieldError("toolboxUtilityMediaPath", "");
    setFieldError("toolboxBurnSubtitlePath", "");
    beginMediaToolLog();
    mediaToolRunning = true;
    mediaToolCancelling = false;
    setBusy(true, "toolbox_status_burning");
    try {
      const result = await bridge("run_burn_subtitles", {
        mediaPath: greenScreen && !includeAudio ? "" : mediaPath,
        subtitlePath,
        greenScreen,
        greenScreenIncludeAudio: includeAudio,
        greenScreenSize: $("toolboxGreenScreenSize")?.value || "4k",
        videoEncoder: $("toolboxBurnVideoEncoder")?.value || "auto",
        ...burnEncodingPayload(),
      });
      if (result.ok) {
        utilityMediaSource = "generated";
        $("toolboxUtilityMediaPath").value = result.mediaPath;
        syncPaths();
        void refreshAudioTracks();
        // 字体名归一化告警（替换说明 + 未找到）随结果带回：非阻塞地追加在
        // 完成消息之后，不改变成功状态。
        const fontWarnings = Array.isArray(result.warnings)
          ? result.warnings.map((item) => String(item || "").trim()).filter(Boolean)
          : [];
        const doneMessage = `${t(greenScreen ? "toolbox_green_screen_done" : "toolbox_burn_done")}\n${result.mediaPath}`;
        setResult(fontWarnings.length ? `${doneMessage}\n${fontWarnings.join("\n")}` : doneMessage, "success");
      } else {
        const message = mediaToolErrorMessage(result);
        if (result.field) setFieldError(result.field, message);
        setResult(message, result.code === "media_tool_cancelled" ? "" : "error");
      }
    } finally {
      mediaToolRunning = false;
      mediaToolCancelling = false;
      setBusy(false);
      renderMediaToolAction();
    }
  }

  async function runExtractAudio() {
    if (busy) return;
    const mediaPath = $("toolboxUtilityMediaPath").value.trim();
    const audioIndex = Number($("toolboxAudioTrack").value);
    if (!mediaPath) {
      setResult(t("toolbox_need_media"), "error");
      return;
    }
    if (!MEDIA_EXTS.has(extension(mediaPath))) {
      const message = t("toolbox_utility_media_reject");
      setFieldError("toolboxUtilityMediaPath", message);
      setResult(message, "error");
      return;
    }
    if (!Number.isInteger(audioIndex) || audioIndex < 0 || !audioTracks.some((track) => Number(track.audioIndex) === audioIndex)) {
      const message = t("toolbox_audio_track_invalid");
      setFieldError("toolboxAudioTrack", message);
      setResult(message, "error");
      return;
    }
    setFieldError("toolboxUtilityMediaPath", "");
    setFieldError("toolboxAudioTrack", "");
    beginMediaToolLog();
    mediaToolRunning = true;
    mediaToolCancelling = false;
    setBusy(true, "toolbox_status_extracting");
    try {
      const result = await bridge("run_extract_audio", { mediaPath, audioIndex });
      if (result.ok) {
        utilityMediaSource = "generated";
        $("toolboxUtilityMediaPath").value = result.mediaPath;
        syncPaths();
        void refreshAudioTracks();
        setResult(`${t("toolbox_extract_audio_done")}\n${result.mediaPath}`, "success");
      } else {
        const message = mediaToolErrorMessage(result);
        if (result.field) setFieldError(result.field, message);
        setResult(message, result.code === "media_tool_cancelled" ? "" : "error");
      }
    } finally {
      mediaToolRunning = false;
      mediaToolCancelling = false;
      setBusy(false);
      renderMediaToolAction();
    }
  }

  async function stopMediaTool() {
    if (!mediaToolRunning || mediaToolCancelling) return;
    mediaToolCancelling = true;
    renderMediaToolAction();
    setResult(t("toolbox_status_cancelling"));
    const result = await bridge("cancel_media_tool");
    if (!result.ok) {
      mediaToolCancelling = false;
      renderMediaToolAction();
      setResult(postprocessErrorText(result), "error");
    }
  }

  function initialize() {
    const config = launcherRuntime.config;
    refreshJev(config?.jev, launcherRuntime.backend !== "real", config?.postprocessProviders);
    if (!config?.postprocessProviders?.length) return;
    const selectedProvider = config.postprocessProviders.find((item) => item.selected)?.id || config.postprocessProviders[0].id;
    fillProviderSelects(selectedProvider);
    renderProvider();
    initializeLlmPrompts();
    initializeAlignmentGapRemove();
    renderTaskPrompt();
    renderOcrRegion();
    renderOcrModel();
    renderTimestampModel();
    loadLlmProviderByTask();
    restoreProviderForTask(activeLlmOperation || $("postprocessOperation").value);
    selectToolboxSection("postprocess");
    syncPaths();
    renderAudioTracks();
    void refreshAudioTracks();
    renderAlignmentAction();
    renderMediaToolAction();
    initializeAutoPostprocess();
    redesignUI.initialize(config.postprocessAutoPlan || defaultAutoPlan());
    syncTranslationControls("auto", { persist: false });
    void restoreBurnSubtitleSettings();
    syncGreenScreenSizeFieldState();
  }

  // AI 工具与自动后处理共用设置表单。只有从步骤验证进入时才接续自动处理。
  const autoApi = (() => {
    const prompt = document.createElement("div");
    prompt.id = "asrApiPrompt";
    prompt.popover = "auto";
    prompt.setAttribute("role","group");
    prompt.innerHTML = '<span data-i18n="asr_ai_before"></span> <button type="button" class="inline-link" data-i18n="asr_ai_verify"></button>';
    const sheet = document.createElement("dialog");
    sheet.id = "asrApiSheet";
    sheet.className = "config-sheet";
    sheet.setAttribute("aria-labelledby","asrApiTitle");
    sheet.innerHTML = '<header class="postprocess-sheet-head"><div><p class="hint"></p><h2 id="asrApiTitle" data-i18n="asr_ai_title"></h2></div>'+
      '<button type="button" class="ghost small" data-i18n-aria-label="close">×</button></header>'+
      '<div class="postprocess-sheet-body"></div>'+
      '<footer class="postprocess-sheet-foot"><span class="hint"></span><button class="ghost" type="button" data-i18n="cancel"></button></footer>';
    document.body.append(prompt,sheet);
    const content = sheet.querySelector(".postprocess-sheet-body");
    const form = $("llmSettingsSection");
    const home = document.createComment("AI 模型设置");
    form.before(home);
    let request, step, anchor, focusId;
    function position(){
      if (!prompt.matches(":popover-open")) return;
      const r=anchor.getBoundingClientRect(), w=prompt.offsetWidth, h=prompt.offsetHeight;
      const clip=anchor.closest(".shell-scroll")?.getBoundingClientRect();
      if(!r.width || r.bottom<(clip?.top??0) || r.top>(clip?.bottom??innerHeight))return prompt.hidePopover();
      const center=r.left+r.width/2;
      const left=Math.max(8,Math.min(center-w/2,innerWidth-w-8));
      const below=r.top<h+20;
      prompt.classList.toggle("below",below);
      prompt.style.left=left+"px";
      prompt.style.top=(below?r.bottom+12:r.top-h-12)+"px";
      prompt.style.setProperty("--tip",Math.max(14,Math.min(w-14,center-left))+"px");
    }
    function abandon(){
      if(request===pendingAutoStepRequest) cancelPendingAutoStep();
      request=null;
    }
    prompt.addEventListener("beforetoggle",event=>{
      if(event.newState!=="closed") return;
      anchor.removeAttribute("aria-expanded");
      anchor.removeAttribute("aria-controls");
      if(!sheet.open)abandon();
    });
    window.addEventListener("resize",position);
    document.addEventListener("scroll",position,true);
    window.addEventListener("mawpagechange",()=>{
      if(prompt.matches(":popover-open"))prompt.hidePopover();
      if(sheet.open)sheet.close();
    });
    prompt.addEventListener("keydown",event=>{
      if(event.key==="Escape"){
        event.preventDefault(); event.stopPropagation();
        prompt.hidePopover(); anchor.focus({preventScroll:true});
      }
    });
    function offer(id,field){
      if(prompt.matches(":popover-open"))prompt.hidePopover();
      step=id;
      request=pendingAutoStepRequest;
      focusId=field;
      anchor=$("postprocessSheet").classList.contains("open")?$("postprocessSheetEnabled"):$(AUTO_STEP_CHECKBOXES[id]);
      const box=anchor.closest(".shell-scroll")?.getBoundingClientRect(), rect=anchor.getBoundingClientRect();
      if(box && (rect.bottom>box.bottom || rect.top<box.top+60))anchor.scrollIntoView({block:"center",behavior:"instant"});
      anchor.setAttribute("aria-controls",prompt.id);
      anchor.setAttribute("aria-expanded","true");
      prompt.setAttribute("aria-label",autoStepLabel(id));
      prompt.showPopover();
      position();
      prompt.querySelector("button").focus({preventScroll:true});
    }
    function showSheet(){
      const title = $("asrApiTitle"), dismiss = sheet.querySelector("footer button");
      title.dataset.i18n = step ? "asr_ai_title" : "settings_tab_llm";
      title.textContent = t(title.dataset.i18n);
      dismiss.dataset.i18n = step ? "cancel" : "close";
      dismiss.textContent = t(dismiss.dataset.i18n);
      sheet.querySelector("header p").textContent = step
        ? t("auto_postprocess_title")+" · "+autoStepLabel(step) : $("toolHeading").textContent;
      sheet.querySelector("footer span").textContent = step ? t("asr_ai_next").replace("{step}", autoStepLabel(step)) : "";
      clearSettingsErrors();
      setSettingsSaveStatus("");
      content.append(form);
      sheet.returnValue = "";
      sheet.showModal();
      if(prompt.matches(":popover-open"))prompt.hidePopover();
      content.scrollTop=0;
      $(focusId).focus({preventScroll:true});
      $(focusId).scrollIntoView({block:"nearest"});
    }
    function openForTool(event){
      if(prompt.matches(":popover-open"))prompt.hidePopover();
      cancelPendingAutoStep();
      request=null;
      step="";
      anchor=event.currentTarget;
      focusId=anchor.id==="toolboxPostprocessSettings" ? "llmApiKey" : "llmProvider";
      renderProvider($("postprocessProvider").value, { syncToolbox: false });
      showSheet();
    }
    prompt.querySelector("button").onclick=()=>{
      if(request!==pendingAutoStepRequest)return prompt.hidePopover();
      showSheet();
    };
    sheet.querySelector("header button").onclick=sheet.querySelector("footer button").onclick=()=>sheet.close();
    sheet.addEventListener("keydown",event=>{
      if(event.key==="Escape" || event.key==="Tab")event.stopPropagation();
    });
    sheet.addEventListener("beforetoggle",event=>{
      if(event.newState!=="closed")return;
      // A delayed validation response must not validate a cancelled or reopened drawer.
      llmSettingsRequest++;
      setSettingsSaveStatus("");
      if(step && sheet.returnValue!=="verified")abandon();
    });
    sheet.addEventListener("close",async ()=>{
      const completed=sheet.returnValue==="verified";
      sheet.returnValue="";
      const id=step, trigger=anchor;
      await Promise.allSettled(sheet.getAnimations().map(a=>a.finished));
      if(sheet.open)return;
      home.after(form);
      if(step!==id || trigger!==anchor)return;
      if(!id){
        if(trigger?.isConnected && trigger.getClientRects().length)trigger.focus({preventScroll:true});
        return;
      }
      if(launcherRuntime.getActivePage()!=="transcribe")return;
      if (trigger?.isConnected) trigger.focus({preventScroll:true});
      if(completed && !$("postprocessSheet").classList.contains("open"))openAutoStep(id);
    });
    function verified(token){
      if(!sheet.open || !token || token!==request || !autoLlmReady(stepProviderId(step)))return;
      request=null;
      sheet.close("verified");
    }
    return {offer,verified,openForTool};
  })();

  redesignUI = launcherRuntime.createPostprocessUI({
    steps: AUTO_STEP_ORDER, checkboxes: AUTO_STEP_CHECKBOXES, tools: AUTO_STEP_TOOLS, panels,
    label: autoStepLabel, ready: autoStepReady, isChecking: (id) => autoStepCheckRequests.has(id),
    selectTool, switchOperation: switchLlmOperation,
    render: renderAutoPostprocessState, persist: persistAutoPlanSoon,
    onClose: () => { toolboxOpenMode = "manual"; pendingAutoStep = ""; },
  });
  comboPresets = createComboPresets({ $, t, bridge, confirm: (message) => launcherRuntime.confirm(message),
    parameters: comboParameters, apply: applyComboParameters, changed: syncComboAvailability });
  ["comboProofread", "comboResegment", "comboBold", "comboMaxChars"].forEach((id) => $(id).addEventListener("input", () => {
    setFieldError("comboMaxChars", "");
    comboPresets.edited();
    syncComboAvailability();
  }));
  function syncTranslationControls(source, { persist = true } = {}) {
    const pairs = [["autoTranslateMergeBilingual", "postprocessMergeBilingual"], ["autoTranslateBackfill", "postprocessBackfill"], ["autoTranslateBilingualOrder", "postprocessBilingualOrder"]];
    pairs.forEach(([autoId, toolId]) => {
      const from = $(source === "auto" ? autoId : toolId);
      const to = $(source === "auto" ? toolId : autoId);
      if (from.type === "checkbox") to.checked = from.checked;
      else to.value = from.value;
    });
    renderTaskPrompt();
    renderAutoPostprocessState();
    if (persist) persistAutoPlanSoon();
  }
  ["postprocessMergeBilingual", "postprocessBackfill", "postprocessBilingualOrder"].forEach((id) => $(id).addEventListener("change", () => {
    // 互斥处理先于同步，避免回填与合并同时进入计划。
    if (id === "postprocessMergeBilingual" && $(id).checked) $("postprocessBackfill").checked = false;
    if (id === "postprocessBackfill" && $(id).checked) $("postprocessMergeBilingual").checked = false;
    syncTranslationControls("tool");
  }));
  $("toolboxBackToTranscribe").addEventListener("click", () => setOpen(false));
  document.querySelectorAll("[data-toolbox-section]").forEach((tab) => {
    tab.addEventListener("click", () => selectToolboxSection(tab.dataset.toolboxSection));
    tab.addEventListener("keydown", (event) => {
      if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
      const tabs = [...$("toolboxPrimaryTabList").querySelectorAll("[data-toolbox-section]")];
      const currentIndex = tabs.indexOf(tab);
      const offset = event.key === "ArrowRight" ? 1 : -1;
      const target = event.key === "Home" ? tabs[0] : event.key === "End" ? tabs.at(-1) : tabs[(currentIndex + offset + tabs.length) % tabs.length];
      if (!target) return;
      event.preventDefault();
      selectToolboxSection(target.dataset.toolboxSection);
      target.focus();
    });
  });
  document.querySelectorAll(".toolbox-tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      selectTool(tab.dataset.tool);
      if (tab.dataset.operation) switchLlmOperation(tab.dataset.operation === "translate" ? autoLlmOperation("translate") : tab.dataset.operation);
    });
    tab.addEventListener("keydown", (event) => {
      if (["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(event.key)) moveToolFocus(event);
    });
  });
  $("postprocessProvider").addEventListener("change", () => { renderProvider(); rememberProviderForTask($("postprocessOperation").value, $("postprocessProvider").value); if (activeLlmOperation !== "combo") { renderAutoPostprocessState(); persistAutoPlanSoon(); } });
  $("postprocessOperation").addEventListener("change", () => switchLlmOperation($("postprocessOperation").value));
  $("llmProvider").addEventListener("change", () => { renderProvider($("llmProvider").value, { syncToolbox: false }); });
  $("saveLlmSettings").addEventListener("click", () => { void runLlmAction(saveSettings); });
  $("testLlmConnection").addEventListener("click", () => void runLlmAction(testConnection));
  $("getLlmModels").addEventListener("click", () => void runLlmAction(getModels));
  $("llmModelChoicesToggle").addEventListener("mousedown", (event) => event.preventDefault());
  $("llmModelChoicesToggle").addEventListener("click", () => setModelChoicesOpen(!modelChoicesOpen));
  $("generateWaveform").addEventListener("click", () => { void generateWaveformProject(false); });
  $("runWaveform").addEventListener("click", () => { void generateWaveformProject(true); });
  const recordingMode = $("toolboxRecordingInputMode");
  const recordingChoices = document.querySelectorAll("[data-recording-mode]");
  recordingChoices.forEach(button => button.addEventListener("click", () => {
    recordingMode.value = button.dataset.recordingMode;
    recordingMode.dispatchEvent(new Event("change", { bubbles: true }));
  }));
  recordingMode.addEventListener("change", () => {
    recordingChoices.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.recordingMode === recordingMode.value)));
    $("toolboxAlignmentProjectDropZone").classList.toggle("hidden", recordingMode.value === "recording");
    placeUtilityMediaField(activeToolId);
  });
  $("cancelRecordingPreparation").addEventListener("click", () => { void bridge("cancel_recording_review", { taskId: recordingTaskId }); });
  $("runToolboxAlignment").addEventListener("click", () => { void runToolboxAlignment(); });
  $("stopToolboxAlignment").addEventListener("click", () => { void stopToolboxAlignment(); });
  $("runTimestampAlignment").addEventListener("click", () => { void runTimestampAlignment(); });
  $("runScriptMatch").addEventListener("click", runScriptMatch);
  bindManuscriptSource("postprocessScript", ({ debounce }) => {
    void refreshScriptPreview({ debounce });
    renderAutoPostprocessState();
    maybeEnablePendingAutoStep();
    persistAutoPlanSoon();
  });
  $("postprocessCleanMarkdownSymbols").addEventListener("input", () => { void refreshScriptPreview(); persistAutoPlanSoon(); });
  $("postprocessExtraSplitPunctuation").addEventListener("input", () => { validateMatchPunctuation(); void refreshScriptPreview(); persistAutoPlanSoon(); });
  $("postprocessPreservePunctuation").addEventListener("input", () => { validateMatchPunctuation(); void refreshScriptPreview(); persistAutoPlanSoon(); });
  $("postprocessMatchMode").addEventListener("change", () => { validateMatchPunctuation(); void refreshScriptPreview(); persistAutoPlanSoon(); });
  $("postprocessCleanupScriptPath").addEventListener("input", () => { renderAutoPostprocessState(); persistAutoPlanSoon(); });
  $("postprocessGenerateComparison").addEventListener("change", () => {
    if (activeLlmOperation === "combo") { comboComparison = $("postprocessGenerateComparison").checked; comboPresets.edited(); }
    else persistAutoPlanSoon();
  });
  $("openResegmentSettings").addEventListener("click", () => launcherRuntime.openSettings("segmentationSettingsSection", "maxLen"));
  launcherRuntime.onSegmentationSettingsChanged = () => {
    renderResegmentLimit();
    renderAutoPostprocessState();
  };
  for (const field of ["maxLen", "maxWords"]) {
    $(field).addEventListener("input", launcherRuntime.onSegmentationSettingsChanged);
  }
  $("postprocessCleanupReviewEnabled").addEventListener("change", persistAutoPlanSoon);
  $("postprocessResegmentLimitMode").addEventListener("change", () => {
    setFieldError("postprocessResegmentMaxChars", "");
    renderResegmentLimit();
    renderAutoPostprocessState();
    persistAutoPlanSoon();
  });
  $("postprocessResegmentMaxChars").addEventListener("input", () => { setFieldError("postprocessResegmentMaxChars", ""); renderAutoPostprocessState(); persistAutoPlanSoon(); });
  $("pickPostprocessCleanupScript").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "script" });
    if (result.ok) { $("postprocessCleanupScriptPath").value = result.path; $("postprocessCleanupScriptPath").dispatchEvent(new Event("input", { bubbles: true })); }
  });
  $("runOcrDedup").addEventListener("click", runOcrDedup);
  $("ocrModel").addEventListener("change", renderOcrModel);
  $("openOcrSettings").addEventListener("click", () => launcherRuntime.openSettings("ocrSettingsSection"));
  $("openPunctSettings").addEventListener("click", () => launcherRuntime.openSettings("punctuationSettingsSection"));
  $("runLlmPostprocess").addEventListener("click", () => runLlm());
  $("retryCombo").addEventListener("click", () => { if (comboRetry) void runLlm(comboRetry); });
  $("stopToolboxPostprocess").addEventListener("click", () => { void cancelAiPostprocess(); });
  $("toolboxPostprocessSettings").addEventListener("click", autoApi.openForTool);
  $("runFixedProcess").addEventListener("click", runFixedProcess);
  $("runFfconcatRebuild").addEventListener("click", runFfconcat);
  $("runBurnSubtitle").addEventListener("click", runBurnSubtitle);
  $("toolboxGreenScreen").addEventListener("change", () => {
    syncUtilityMediaFieldState();
    syncGreenScreenSizeFieldState();
    setFieldError("toolboxUtilityMediaPath", "");
    renderMediaToolAction();
  });
  $("toolboxGreenScreenIncludeAudio").addEventListener("change", syncUtilityMediaFieldState);
  $("saveBurnSubtitleSettings").addEventListener("click", saveBurnSubtitleSettings);
  $("runExtractAudio").addEventListener("click", runExtractAudio);
  $("stopToolboxMedia").addEventListener("click", () => { void stopMediaTool(); });
  $("pickPostprocessFfconcat").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "ffconcat" });
    if (result.ok) $("postprocessFfconcatPath").value = result.path;
  });
  $("pickPostprocessScript").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "script" });
    if (result.ok) {
      $("postprocessScriptPath").value = result.path;
      $("postprocessScriptPath").dispatchEvent(new Event("input", { bubbles: true }));
      setFieldError("postprocessScriptPath", "");
      void refreshScriptPreview();
    }
  });
  $("toolboxPathToggle").addEventListener("click", () => {
    editingSubtitlePath = $("toolboxPathToggle").getAttribute("aria-expanded") !== "true";
    syncInputName();
    if (editingSubtitlePath) $("toolboxInputPath").focus();
  });
  $("toolboxInputName").addEventListener("change", (event) => {
    const select = event.currentTarget;
    if (select.selectedOptions[0]?.dataset.browse) {
      syncInputName();
      $("pickToolboxInput").click();
      return;
    }
    $("toolboxInputPath").value = select.value;
    $("toolboxInputPath").dispatchEvent(new Event("input", { bubbles: true }));
  });
  $("pickToolboxInput").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "subtitle" });
    if (result.ok && result.path && !busy) {
      $("toolboxInputPath").value = result.path;
      $("toolboxInputPath").dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  $("pickToolboxUtilityMedia").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "media" });
    if (result.ok) {
      utilityMediaSource = "chosen";
      $("toolboxUtilityMediaPath").value = result.path;
      setFieldError("toolboxUtilityMediaPath", "");
      syncUtilityMediaName();
      void refreshAudioTracks();
    }
  });
  $("pickToolboxTimestampMedia").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "media" });
    if (result.ok) {
      timestampMediaManual = true;
      $("toolboxTimestampMediaPath").value = result.path;
      clearScriptAlignmentCheck();
      setFieldError("toolboxTimestampMediaPath", "");
      syncTimestampMediaName();
    }
  });
  $("pickToolboxBurnSubtitle").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "subtitle-burn" });
    if (result.ok) {
      subtitleBurnManual = true;
      $("toolboxBurnSubtitlePath").value = result.path;
      setFieldError("toolboxBurnSubtitlePath", "");
      syncBurnSubtitleName();
    }
  });
  $("pickToolboxAlignmentProject").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "json" });
    if (result.ok) {
      alignmentProjectManual = true;
      $("toolboxAlignmentProjectPath").value = result.path;
      $("toolboxAlignmentProjectPath").dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  $("pickToolboxAlignmentScript").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "script" });
    if (result.ok) {
      $("toolboxAlignmentScriptPath").value = result.path;
      $("toolboxAlignmentScriptPath").dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  $("pickOcrVideo").addEventListener("click", async () => {
    const result = await bridge("choose_file", { kind: "video" });
    if (result.ok) {
      if (!VIDEO_EXTS.has(extension(result.path))) {
        setFieldError("ocrVideoPath", t("toolbox_ocr_video_reject"));
        return;
      }
      ocrVideoManual = true;
      $("ocrVideoPath").value = result.path;
      $("ocrVideoPath").dispatchEvent(new Event("input", { bubbles: true }));
      setFieldError("ocrVideoPath", "");
    }
  });
  $("toolboxInputPath").addEventListener("change", () => {
    rememberSubtitleSource($("toolboxInputPath").value.trim());
    syncInputName();
  });
  $("toolboxInputPath").addEventListener("input", () => {
    $("toolboxInputDropNotice").classList.add("hidden");
    if (comboRetry && comboRetry.input !== $("toolboxInputPath").value) {
      comboRetry = null;
      renderPostprocessResultActions();
    }
    clearChainSelection();
    inputManual = Boolean($("toolboxInputPath").value.trim());
    if (document.activeElement === $("toolboxInputPath")) editingSubtitlePath = true;
    else rememberSubtitleSource($("toolboxInputPath").value.trim());
    setFieldError("toolboxInputPath", "");
    syncOcrVideo();
    syncInputName();
    void refreshScriptPreview();
  });
  $("openTranscriptCompare").addEventListener("click", (event) => { void openCompareTool("transcript", event.currentTarget); });
  $("openTimestampCompare").addEventListener("click", (event) => { void openCompareTool("timestamp", event.currentTarget); });
  $("toolboxUtilityMediaPath").addEventListener("input", () => {
    utilityMediaSource = $("toolboxUtilityMediaPath").value.trim() ? "chosen" : "launcher";
    setFieldError("toolboxUtilityMediaPath", "");
    syncPaths();
    void refreshAudioTracks();
  });
  $("toolboxBurnSubtitlePath").addEventListener("input", () => {
    subtitleBurnManual = Boolean($("toolboxBurnSubtitlePath").value.trim());
    setFieldError("toolboxBurnSubtitlePath", "");
    syncBurnSubtitleName();
  });
  $("toolboxAlignmentProjectPath").addEventListener("input", () => {
    alignmentProjectManual = Boolean($("toolboxAlignmentProjectPath").value.trim());
    if (!alignmentProjectManual) $("toolboxAlignmentProjectPath").value = $("jsonPath").value.trim();
    setFieldError("toolboxAlignmentProjectPath", "");
    syncAlignmentNames();
  });
  bindManuscriptSource("toolboxAlignmentScript", syncAlignmentNames);
  ["toolboxAlignmentGapMinimum", "toolboxAlignmentGapThreshold", "toolboxAlignmentGapLeadIn", "toolboxAlignmentGapLeadOut"].forEach((id) => {
    $(id).addEventListener("change", () => alignmentGapRemoveFromControls({ normalizeFields: true }));
  });
  $("toolboxAlignmentAutoSilence")?.addEventListener("change", alignmentAutoMarkSilence);
  alignmentAutoMarkSilence();
  $("ocrVideoPath").addEventListener("input", () => {
    ocrVideoManual = Boolean($("ocrVideoPath").value.trim());
    renderOcrSource();
    setFieldError("ocrVideoPath", "");
  });
  $("ocrRegionMode").addEventListener("change", renderOcrRegion);
  $("openLlmSettings").addEventListener("click", autoApi.openForTool);
  $("postprocessPrompt").addEventListener("input", () => {
    persistLlmPrompt();
    setFieldError("postprocessPrompt", "");
    if (activeLlmOperation === "combo") { comboPresets.edited(); return; }
    renderAutoPostprocessState();
    persistAutoPlanSoon();
  });
  $("llmSettingsSection").addEventListener("input", (event) => {
    if (event.target.id !== "llmProvider") renderLlmVerification("edited");
  });
  for (const id of ["aiBatchDefault", "aiBatchReduce"]) {
    $(id).addEventListener("change", () => { $("aiBatchDefault").dataset.edited = "true"; });
  }
  $("llmReasoningMode").addEventListener("change", () => renderLlmVerification("edited"));
  $("llmCustomDisplayName").addEventListener("input", () => {
    updateCustomDisplayName($("llmCustomDisplayName").value);
    setFieldError("llmCustomDisplayName", "");
  });
  $("llmModel").addEventListener("focus", () => setModelChoicesOpen(true));
  $("llmBaseUrl").addEventListener("input", () => {
    const item = provider($("llmProvider").value);
    renderModelChoices(item.modelsUrl === $("llmBaseUrl").value.trim() ? item.availableModels : []);
    syncReasoning(undefined, true);
  });
  $("llmModel").addEventListener("input", () => {
    syncReasoning(undefined, true);
    setFieldError("llmModel", "");
    if (modelChoices.length) setModelChoicesOpen(true, $("llmModel").value);
  });
  document.addEventListener("click", (event) => {
    if (!event.target?.closest?.(".llm-model-picker")) setModelChoicesOpen(false);
  });
  document.addEventListener("pointerdown", (event) => {
    if (artifactMenuTarget && !event.target?.closest?.("#artifactContextMenu")) closeArtifactMenu();
  });
  $("artifactSetTarget").addEventListener("click", () => { void runArtifactAction("select"); });
  $("artifactOpenFolder").addEventListener("click", () => { void runArtifactAction("open_containing_folder"); });
  $("artifactOpenFile").addEventListener("click", () => { void runArtifactAction("open_file"); });
  ["llmApiKey", "llmBaseUrl", "llmModel", "llmReasoningMode"].forEach((id) => {
    $(id).addEventListener("input", () => setFieldError(id, ""));
    $(id).addEventListener("change", () => setFieldError(id, ""));
  });
  $("postprocessReplacements").addEventListener("input", () => { setFieldError("postprocessReplacements", ""); renderReplacementPreview(); renderAutoPostprocessState(); maybeEnablePendingAutoStep(); persistAutoPlanSoon(); });
  $("postprocessReplacementSeparator").addEventListener("change", () => { syncReplacementSeparator(); renderReplacementPreview(); renderAutoPostprocessState(); persistAutoPlanSoon(); });
  $("postprocessReplacementCustomSeparator").addEventListener("input", () => { syncReplacementSeparator(); renderReplacementPreview(); renderAutoPostprocessState(); persistAutoPlanSoon(); });
  $("postprocessReplacementTrim").addEventListener("change", () => { renderReplacementPreview(); renderAutoPostprocessState(); persistAutoPlanSoon(); });
  $("postprocessConversion").addEventListener("change", () => { setFieldError("postprocessReplacements", ""); renderAutoPostprocessState(); maybeEnablePendingAutoStep(); persistAutoPlanSoon(); });
  $("ocrVideoPath").addEventListener("input", () => { ocrVideoManual = Boolean($("ocrVideoPath").value.trim()); setFieldError("ocrVideoPath", ""); renderAutoPostprocessState(); maybeEnablePendingAutoStep(); persistAutoPlanSoon(); });
  ["ocrRegionMode", "ocrRegionX1", "ocrRegionY1", "ocrRegionX2", "ocrRegionY2", "ocrThreshold", "ocrReport", "autoTranslateTarget"].forEach((id) => {
    $(id).addEventListener("input", () => { renderAutoPostprocessState(); maybeEnablePendingAutoStep(); persistAutoPlanSoon(); });
    $(id).addEventListener("change", () => { renderAutoPostprocessState(); maybeEnablePendingAutoStep(); persistAutoPlanSoon(); });
  });
  $("batchFormats")?.addEventListener("change", renderBatchReviewHint);
  $("autoPostprocessEnabled").addEventListener("change", () => {
    if ($("autoPostprocessEnabled").checked) setAutoStepsExpanded(true);
    renderAutoPostprocessState();
    persistAutoPlanSoon();
  });
  for (const id of ["autoPostprocessRetain", "autoManualReview", "autoReviewBold"]) {
    $(id).addEventListener("change", () => { renderAutoPostprocessState(); persistAutoPlanSoon(); });
  }
  $("autoTranslateTarget").addEventListener("change", () => {
    if (["translate_zh", "translate_en"].includes(activeLlmOperation)) switchLlmOperation(autoLlmOperation("translate"));
    // 切换翻译目标时行序回到该目标的默认，回填文案跟随目标语言。
    $("autoTranslateBilingualOrder").value = $("autoTranslateTarget").value === "en" ? "original_first" : "translation_first";
    updateBackfillLabels();
    syncTranslationControls("auto");
  });
  $("autoTranslateMergeBilingual").addEventListener("change", () => {
    if ($("autoTranslateMergeBilingual").checked) $("autoTranslateBackfill").checked = false;
    renderAutoPostprocessState();
    persistAutoPlanSoon();
    syncTranslationControls("auto");
  });
  $("autoTranslateBackfill").addEventListener("change", () => {
    if ($("autoTranslateBackfill").checked) $("autoTranslateMergeBilingual").checked = false;
    renderAutoPostprocessState();
    persistAutoPlanSoon();
    syncTranslationControls("auto");
  });
  $("postprocessMergeBilingual").addEventListener("change", () => {
    if ($("postprocessMergeBilingual").checked) $("postprocessBackfill").checked = false;
    renderTaskPrompt();
  });
  $("postprocessBackfill").addEventListener("change", () => {
    if ($("postprocessBackfill").checked) $("postprocessMergeBilingual").checked = false;
    renderTaskPrompt();
  });
  ["autoTranslateSkipTarget", "postprocessSkipTarget"].forEach((id) => {
    $(id).addEventListener("change", () => {
      const checked = $(id).checked;
      $("autoTranslateSkipTarget").checked = checked;
      $("postprocessSkipTarget").checked = checked;
      persistAutoPlanSoon();
    });
  });
  AUTO_STEP_ORDER.forEach((stepId) => {
    const checkbox = $(AUTO_STEP_CHECKBOXES[stepId]);
    checkbox.addEventListener("change", event => {
      autoStepCheckRequests.delete(stepId);
      if (!checkbox.checked && pendingAutoStep === stepId) cancelPendingAutoStep();
      if (event.isTrusted && checkbox.checked && autoStepReady(stepId) && !$("postprocessSheet").classList.contains("open")) {
        openAutoStep(stepId);
      }
      if (checkbox.checked && !autoStepReady(stepId)) {
        void confirmAutoStepCheck(stepId, checkbox);
        return;
      }
      renderAutoPostprocessState();
      persistAutoPlanSoon();
    });
    $(`configureAuto${stepId[0].toUpperCase()}${stepId.slice(1)}`)?.addEventListener("click", () => openAutoStep(stepId, "", { highlightConnection: true }));
  });
  $("toolboxTimestampModel").addEventListener("change", renderTimestampModel);
  $("toolboxScriptAlignmentModel").addEventListener("change", renderTimestampModel);
  $("runScriptAlignment").addEventListener("click", runTimestampAlignment);
  $("openScriptAlignmentTool").addEventListener("click", () => {
    selectTool("scriptAlignment");
    $("toolboxScriptAlignmentTab").focus();
    scrollToolboxContentToTop();
  });
  $("toolboxTimestampMode").addEventListener("change", () => {
    renderTimestampModel();
    selectTool("timestamps");
  });
  ["toolboxTimestampScript", "toolboxTimestampAnchors"].forEach((name) => {
    $(name.replace("toolbox", "pickToolbox")).addEventListener("click", async () => {
      const result = await bridge("choose_file", { kind: name.endsWith("Script") ? "script" : "json" });
      if (result.ok) {
        $(name + "Path").value = result.path;
        clearScriptAlignmentCheck();
      }
    });
  });
  $("checkScriptAlignment").addEventListener("click", checkScriptAlignment);
  $("pickToolboxTimestampOutput").addEventListener("click", async () => {
    const result = await bridge("choose_folder", { kind: "output" });
    if (result.ok) $("toolboxTimestampOutputDirectory").value = result.path;
  });
  bindManuscriptSource("toolboxTimestampScript", clearScriptAlignmentCheck);
  ["toolboxUtilityMediaPath", "toolboxTimestampLanguage", "toolboxTimestampAudioTrack", "toolboxTimestampSilenceMs", "toolboxTimestampSilenceDb", "toolboxTimestampAnchorsPath"].forEach((id) => {
    $(id).addEventListener("input", clearScriptAlignmentCheck);
    $(id).addEventListener("change", clearScriptAlignmentCheck);
  });
  $("toolboxTimestampMediaPath").addEventListener("input", () => {
    timestampMediaManual = true;
    setFieldError("toolboxTimestampMediaPath", "");
    syncTimestampMediaName();
  });
  ["jsonPath", "srtPath", "mediaPath"].forEach((id) => $(id).addEventListener("input", () => {
    syncPaths();
    if (id === "mediaPath") {
      renderAutoPostprocessState();
      maybeEnablePendingAutoStep();
      void refreshAudioTracks();
    }
  }));
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented || event.key !== "Escape" || document.querySelector("dialog[open]")) return;
    if (artifactMenuTarget) {
      event.preventDefault();
      closeArtifactMenu({ restoreFocus: true });
      return;
    }
    if (launcherRuntime.getActivePage() === "transcribe" && autoStepCheckRequests.size) {
      cancelPendingAutoStep();
      return;
    }
    if (busy) return;
    if (modelChoicesOpen) {
      setModelChoicesOpen(false);
      return;
    }
    if (toolboxOpenMode === "auto-config" && launcherRuntime.getActivePage() === "toolbox") setOpen(false);
  });
  window.addEventListener("mawpagechange", (event) => {
    if (["toolbox", "transcribe"].includes(launcherRuntime.getActivePage())) launcherRuntime.onSegmentationSettingsChanged();
    // 离开工具箱页即退出「仅配置」模式，下次从导航进入是普通工具箱。
    if (event.detail.previous === "toolbox" && toolboxOpenMode === "auto-config") {
      toolboxOpenMode = "manual";
      $("toolboxBackToTranscribe").classList.add("hidden");
      if (activeToolId) selectTool(activeToolId);
    }
  });
  window.addEventListener("focus", () => {
    if (!launcherRuntime.config?.postprocessProviders?.length || busy || llmActionPending) return;
    void refreshPostprocessProviderStatus(() => !busy && !llmActionPending, true)
      .catch(() => setSettingsSaveStatus(t("llm_refresh_failed"), "error"));
  });
  window.addEventListener("mawlauncherready", initialize, { once: true });
  launcherRuntime.renderResegmentSummary = renderResegmentSummary;
  launcherRuntime.onPostprocessStatus = renderPostprocessStatus;
  launcherRuntime.onMediaToolLog = renderMediaToolLog;
  launcherRuntime.onPostprocessStream = renderPostprocessStream;
  launcherRuntime.aiStepSummary = event => aiReceiptSummary(event.aiReceipt, event.step, "pipeline", true);
  launcherRuntime.autoStepLabel = autoStepLabel;
  launcherRuntime.onPostprocessPipeline = (event) => {
    if (postprocessCancelling) return;
    if (event.stage === "step_start") setResult(`${autoStepLabel(event.step, event.comboOptions)}：${t("toolbox_running")}`);
    if (event.stage === "step_done") {
      const summary = launcherRuntime.aiStepSummary(event);
      setResult(`${autoStepLabel(event.step, event.comboOptions)}：${t("toolbox_done")}${summary ? "\n" + summary(t) : ""}`, "success");
    }
    if (event.stage === "done") {
      const partial = Boolean(event.fallbackBatches || event.skippedSteps?.length);
      if (partial || event.warnings?.length) {
        const title = t(partial ? "batch_status_partial" : "toolbox_done");
        setResult([title, ...(event.warnings || [])].join("\n"), partial ? "" : "success", { revealWarning: true });
      }
    }
  };
  launcherRuntime.reviewWorkbench = createReviewWorkbench({ bridge, t, ready: () => launcherRuntime.backend !== "pending" });
  launcherRuntime.getAutoPostprocessPayload = autoPlanFromControls;
  launcherRuntime.checkAiModels = checkAiModels;
  launcherRuntime.openDroppedMosp = (path) => {
    if (busy || mediaToolRunning) return false;
    toolboxOpenMode = "manual";
    selectToolboxSection("postprocess");
    setOpen(true);
    const input = $("toolboxInputPath");
    input.value = path;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    $("toolboxInputDropNotice").classList.remove("hidden");
    return true;
  };
  launcherRuntime.openToolboxAiProcessing = () => {
    // DeepSeek 彩蛋提示里的「AI处理」入口：打开工具箱并切到 AI 处理标签页。
    toolboxOpenMode = "manual";
    setOpen(true);
    selectTool("llm");
  };
  launcherRuntime.openWorkbenchTool = (intent) => {
    if (intent !== "script" && intent !== "retakes") return;
    launcherRuntime.openToolbox();
    if (intent === "script") {
      selectTool("scriptAlignment");
      $("toolboxScriptAlignmentTab").focus();
    } else {
      selectTool("alignment");
      // Do not mutate the inputs of work already running.
      const mode = $("toolboxRecordingInputMode");
      if (!busy && !alignmentRunning && mode.value !== "recording") {
        mode.value = "recording";
        mode.dispatchEvent(new Event("change", { bubbles: true }));
      }
      $("toolboxAlignmentTab").focus();
    }
  };
  launcherRuntime.openToolbox = (projectPath, workspace = "toolbox") => {
    redesignUI.close({ focus: false });
    toolboxOpenMode = "manual";
    if (workspace === "ai") {
      const operation = redesignUI.lastAI();
      setOpen(true, "llm");
      if (activeLlmOperation !== operation) switchLlmOperation(operation);
      return;
    }
    setOpen(true, redesignUI.lastTool());
    if (typeof projectPath === "string" && projectPath) {
      if (activeToolboxSection !== "postprocess") selectTool("match");
      $("toolboxInputPath").value = projectPath;
      $("toolboxInputPath").dispatchEvent(new Event("input", { bubbles: true }));
      $("toolboxInputName").focus();
    }
  };
  launcherRuntime.onLanguageChanged = () => {
    launcherRuntime.reviewWorkbench.translate();
    comboPresets?.translate();
    renderTaskPrompt();
    renderResegmentLimit();
    renderResegmentSummary($("toolboxResegmentSummary"), lastResegmentSummary);
    syncInputName();
    syncUtilityMediaName();
    clearScriptAlignmentCheck();
    syncProviderOptionLabels();
    if (launcherRuntime.config?.postprocessProviders?.length) renderProviderKeyStatus(provider());
    renderOcrModel();
    renderOcrRegion();
    renderTimestampModel();
    document.querySelectorAll(".toolbox-chain-file, .toolbox-chain-source").forEach(renderArtifactButton);
    syncBurnSubtitleName();
    syncTimestampMediaName();
    renderAudioTracks();
    syncAlignmentNames();
    renderAlignmentAction();
    renderMediaToolAction();
    renderAutoPostprocessState();
    updateBackfillLabels();
  };
  launcherRuntime.onProjectPathChanged = () => {
    syncPaths();
  };
  launcherRuntime.onAlignmentModelsChanged = () => {
    renderTimestampModel();
  };
  launcherRuntime.onMediaPathChanged = ({ refreshOcrVideo = false } = {}) => {
    if (refreshOcrVideo) {
      ocrVideoManual = false;
      renderOcrSource();
      $("ocrVideoPath").value = autoOcrVideoPath();
    }
    syncPaths();
    renderAutoPostprocessState();
    if (refreshOcrVideo) {
      persistAutoPlanSoon();
    }
    void refreshAudioTracks();
  };
  function applyBatchModeLocks() {
    $("toolboxMatchTab").disabled = batchMode;
    $("runScriptMatch").disabled = batchMode || busy;
    $("configureAutoMatch").disabled = batchMode;
  }
  launcherRuntime.onBatchModeChanged = (active) => {
    batchMode = Boolean(active);
    applyBatchModeLocks();
    if (batchMode && $("toolboxMatchTab").classList.contains("active")) selectTool("replace");
    renderAutoPostprocessState();
  };
  launcherRuntime.openAutoPostprocessStep = openAutoStep;
  launcherRuntime.onSettingsClosed = cancelPendingAutoStep;
  launcherRuntime.onOcrRuntimeChanged = () => {
    renderOcrModel();
    renderAutoPostprocessState();
    maybeEnablePendingAutoStep();
  };
  if (launcherRuntime.config) initialize();
}
