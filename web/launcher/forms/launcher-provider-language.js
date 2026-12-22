// 语言与 provider 应用层：界面语言、provider/model 联动、测试后缀。

const localePolicy = globalThis.MawUiLocale;
function refreshLanguagePreference(preference) {
  state.langPreference = localePolicy.normalizePreference(preference) || "system";
  state.lang = localePolicy.resolvePreference(state.langPreference);
}
function languagePayload() { return { guiLang: state.langPreference, uiLocale: state.lang }; }
// Locale-only redraws must leave in-progress path edits intact, even when empty.
function renderLanguage({ syncPaths = false } = {}) { document.documentElement.lang = localePolicy.htmlLocale(state.lang); document.querySelectorAll("[data-i18n]").forEach((node) => { node.textContent = t(node.dataset.i18n); }); document.querySelectorAll("[data-i18n-placeholder]").forEach((node) => { node.placeholder = t(node.dataset.i18nPlaceholder); }); document.querySelectorAll("[data-i18n-title]").forEach((node) => { node.title = t(node.dataset.i18nTitle); }); document.querySelectorAll("[data-i18n-aria-label]").forEach((node) => { node.setAttribute("aria-label", t(node.dataset.i18nAriaLabel)); }); document.querySelectorAll("[data-ui-language]").forEach((button) => {
    const current = button.dataset.uiLanguage === state.langPreference;
    button.classList.toggle("active", current);
    button.setAttribute("aria-pressed", String(current));
  }); $("demoBadge").textContent = t("demo_mode"); renderAudioTracks(); if (state.audioTracks.length > 1) $("audioTrackHint").textContent = t("audio_track_hint"); renderKeyHint(); renderKeyStatus(); renderStickerCurrent(); renderAsrPresetRootCurrent(); renderCurrentAsrPreset(); updatePresetActionAvailability(); renderPresetOptionsPreview(presetManager.previewOptions); renderPromptCharacterCount(); renderSonioxContextCharacterCount(); renderHotwordWarnings(); renderErrorContext(); renderServerButton(); refillSelectLabels(); renderLocalRuntime({ syncPaths }); renderOcrRuntime({ syncPaths }); renderLocalModelStatus({ syncPaths }); renderKeyProbe(); launcherRuntime?.onLanguageChanged?.(); }
let languageWrite = Promise.resolve();
function setLanguage(language) {
  const preference = localePolicy.normalizePreference(language);
  if (!preference || !state.config) return;
  refreshLanguagePreference(preference);
  renderLanguage();
  // Persist the explicit choice, not today's observed OS language. Do not save unrelated form edits.
  languageWrite = languageWrite.then(async () => {
    const result = await bridge("save_prefs", { guiLang: preference });
    if (result.ok) state.config.guiLang = preference;
    else if (state.langPreference === preference) {
      refreshLanguagePreference(state.config.guiLang);
      renderLanguage();
      applyErrorResult(result);
    }
  });
  return languageWrite;
}
window.addEventListener("languagechange", () => {
  if (!state.config || state.langPreference !== "system") return;
  refreshLanguagePreference("system");
  renderLanguage();
});
function applyProvider(persistReset = false) { const current = provider(); const preferred = state.config.lastModel; const fallback = state.config.modelId || current.models[0]?.id; const openai = current.id === "openai"; const modelValue = current.models.some((item) => item.id === preferred) ? preferred : (current.models.some((item) => item.id === fallback) ? fallback : current.models[0]?.id); fillSelect("model", current.models, modelValue); fillSelect("region", current.regions, state.config.region || "beijing"); $("dashscopeRegionOptions").open = current.id === "qwen" && ($("region").value === "singapore" || Boolean(state.config.workspaceId)); const local = isLocalProvider(); $("modelField").classList.remove("hidden"); $("customAsrFields").classList.toggle("hidden", !openai); if (openai) $("openaiBaseUrl").value = state.config.openaiBaseUrl || "https://api.openai.com/v1"; $("apiKeyField").classList.toggle("hidden", local || current.requiresApiKey === false); $("localRuntimePanel").classList.remove("hidden"); $("dashscopeRegionPanel").classList.toggle("hidden", current.id !== "qwen"); $("dashscopeRegionHint").classList.toggle("hidden", current.id !== "qwen"); $("localModelPanel").classList.toggle("hidden", !local); $("localRuntimeCheckField").classList.toggle("hidden", !local); $("localDeviceField").classList.toggle("hidden", !local); $("openKeyUrl").classList.toggle("hidden", local || current.requiresApiKey === false); $("apiKey").value = current.apiKey || ""; resetKeyProbe(); renderKeyHint(); renderProviderNote(current); const startButton = $("start"); if (startButton && !state.running) startButton.disabled = current.id === "deepseek"; applySelectedModel(persistReset); renderKeyStatus(); syncAdvancedParamsGroup(); renderLocalRuntime(); void refreshLocalRuntime(); if (local) { if (!state.initializing) { void refreshLocalModels(); void refreshAlignmentModels(); } } }
function applySelectedModel(persistReset = false) { const current = provider(); const model = selectedModel(); syncOpenAiFields(); syncLocalModelPath(model); syncLocalDeviceOptions(model); renderModelNote(); applyProviderLanguages(current, model, persistReset); $("speakerColorsField").classList.toggle("hidden", !model.supportsSpeaker); syncQwenAudioOptions(model); syncSonioxContextOptions(model); syncOpenAiAdvancedOptions(model); syncMossOptions(model); syncFireRedPunc(model); renderLocalModelStatus(); if (!state.initializing) void syncDefaultOutput(); if (persistReset) savePrefsDebounced({ modelId: model.id, language: languageValue() }); }
function applyProviderLanguages(current, model, persistReset = false) { const el = $("language"); $("languageGroup").classList.toggle("hidden", current.supportsLanguage === false); const previous = el.multiple ? Array.from(el.selectedOptions).map((o) => o.value) : (el.value ? [el.value] : []); const remembered = state.config.lastLanguage; const wanted = presetLanguage !== null ? presetLanguage.split(",") : previous.length && persistReset ? previous : (remembered !== null && remembered !== undefined ? (remembered ? remembered.split(",") : []) : [state.config.language].filter(Boolean)); el.multiple = Boolean(current.multiLanguage); $("advancedOptionsGrid").classList.toggle("single-language", !current.multiLanguage); if (current.multiLanguage) el.size = 6; else el.removeAttribute("size"); const showRare = Boolean(state.config.showRareLangs); const commons = current.commonLanguages || []; const available = model.languages?.length ? model.languages : current.languages; const visible = !showRare && commons.length ? available.filter((item) => commons.includes(item.id)) : available; fillSelect("language", visible, ""); const codes = new Set(visible.map((item) => item.id)); const restored = wanted.filter((code) => code && codes.has(code)); if (current.multiLanguage) { Array.from(el.options).forEach((o) => { o.selected = restored.includes(o.value); }); } else { el.value = restored[0] || ""; } $("languageHint").classList.toggle("hidden", !current.multiLanguage); $("languageFilterHint").classList.toggle("hidden", showRare || commons.length === 0); $("languageReset").classList.toggle("hidden", !current.multiLanguage); }
function languageValue() { const el = $("language"); if (el.multiple) return Array.from(el.selectedOptions).map((o) => o.value).filter(Boolean).join(","); return el.value; }
function syncAdvancedParamsGroup() { const group = $("advancedParamsGroup"); const hasVisibleField = Array.from(group.querySelectorAll(".field")).some((field) => !field.classList.contains("hidden")); group.classList.toggle("hidden", !hasVisibleField && $("dashscopeRegionHint").classList.contains("hidden")); }
function appendTestSuffix(path) { const value = String(path || "").trim(); if (!value || /-test(?=\.[^./\\]+$)/iu.test(value)) return value; const separator = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\")); const dot = value.lastIndexOf("."); if (dot <= separator) return `${value}-test`; return `${value.slice(0, dot)}-test${value.slice(dot)}`; }
function removeTestSuffix(path) { return String(path || "").replace(/-test(?=\.[^./\\]+$)/iu, ""); }
function syncTestRun() { const on = $("testRun").checked; $("testRunHint").classList.toggle("hidden", !on); const lengthLimit = $("lengthLimit"); if (lengthLimit) lengthLimit.disabled = on; if (state.srtAuto) { if (!state.initializing) void syncDefaultOutput(); return; } const current = $("srtPath").value.trim(); if (on) { const next = appendTestSuffix(current); state.testSuffixAdded = Boolean(current && next !== current); $("srtPath").value = next; } else if (state.testSuffixAdded) { $("srtPath").value = removeTestSuffix(current); state.testSuffixAdded = false; } }
