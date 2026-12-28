// 表单同步：下拉填充、provider 高级选项、热词与音轨设备选项。

function fillSelect(id, items, value) { const el = $(id); el.innerHTML = ""; items.forEach((item) => { if (item.dividerBefore) { const divider = new Option("——————", "__divider"); divider.disabled = true; el.add(divider); } el.add(new Option(localizedSelectLabel(id, item), item.id)); }); el.value = value ?? ""; }
function refillSelectLabels() {
  // 语言切换后，后端下发的下拉选项（供应商/模型/地域/语言）与说明行需要按新语言重建。
  if (!state.config) return;
  const current = provider();
  fillSelect("provider", state.config.providers, $("provider").value);
  fillSelect("model", current.models, $("model").value);
  fillSelect("region", current.regions, $("region").value || state.config.region || "beijing");
  const el = $("language");
  const showRare = Boolean(state.config.showRareLangs);
  const commons = current.commonLanguages || [];
  const available = selectedModel().languages?.length ? selectedModel().languages : current.languages;
  const visible = !showRare && commons.length ? available.filter((item) => commons.includes(item.id)) : available;
  const selected = el.multiple ? Array.from(el.selectedOptions).map((option) => option.value) : (el.value ? [el.value] : []);
  fillSelect("language", visible, "");
  if (el.multiple) Array.from(el.options).forEach((option) => { option.selected = selected.includes(option.value); });
  else el.value = selected[0] || "";
  renderProviderNote(current);
  renderModelNote();
}
function setError(field, message) { const input = $(field); const hint = $(`${field}Error`); if (input) input.classList.toggle("invalid", Boolean(message)); if (hint) { renderMessage(hint, message); hint.classList.toggle("visible", Boolean(message)); launcherRuntime?.revealFeedback?.(hint, message); } }
function setOutputNotice(message) { const notice = $("srtPathNotice"); if (!notice) return; renderMessage(notice, message); notice.classList.toggle("hidden", !message); }
function mediaDropError() { const separator = state.lang !== "en" ? "、" : ", "; return t("drop_reject_media").replace("{extensions}", Array.from(MEDIA_EXTS).join(separator)); }
 function clearErrors() { ["mediaPath", "srtPath", "apiKey", "openaiBaseUrl", "openaiModel", "openaiPrompt", "openaiKeywords", "mossKeyterms", "workspaceId", "localModelPath", "localModelCachePath", "recognitionAlignmentModel", "maxLen", "minLen", "maxWords", "minWords", "gapSplit", "qwenAudioContext", "qwenAudioHotwords", "qwenAudioHotwordsFile", "sonioxContextGeneral", "sonioxContextText", "sonioxContextTerms", "sonioxContextTranslationTerms", "jsonPath", "serverMediaPath", "port", "ffmpegPath", "stickerDir", "toolboxUtilityMediaPath", "toolboxBurnSubtitlePath", "toolboxBurnCrf", "toolboxAudioTrack", "toolboxAlignmentProjectPath", "toolboxAlignmentScriptPath"].forEach((field) => setError(field, "")); hideErrorNotice(); }
 function formPayload() { const modelId = $("model").value; const openaiModel = isOpenAiProvider() ? (isCustomOpenAiModel() ? $("openaiModel").value.trim() : modelId) : ""; const mediaPath = $("mediaPath").value.trim(); return { providerId: $("provider").value, modelId, mediaPath, audioTrack: getAudioTrackForMedia(mediaPath), audioTrackCount: getAudioTrackCountForMedia(mediaPath), defaultAudioTrack: getDefaultAudioTrackForMedia(mediaPath), srtPath: $("srtPath").value.trim(), apiKey: $("apiKey").value.trim(), openaiBaseUrl: $("openaiBaseUrl").value.trim(), openaiModel, openaiPrompt: $("openaiPrompt").value.trim(), openaiKeywords: $("openaiKeywords").value.trim(), mossKeyterms: $("mossKeyterms").value.trim(), region: $("region").value, workspaceId: $("workspaceId").value.trim(), localModelPath: isLocalProvider() ? state.localModelPaths[modelId] || "" : "", alignmentModel: isLocalProvider() ? $("recognitionAlignmentModel").value : "", alignmentModelPath: "", device: $("localDevice").value, fireredPunc: isFireRedModel() ? $("fireRedPunc").value : "ct-punc", language: languageValue(), lengthLimit: $("lengthLimit")?.value.trim() || "", maxLen: $("maxLen").value.trim(), minLen: $("minLen").value.trim(), maxWords: $("maxWords").value.trim(), minWords: $("minWords").value.trim(), gapSplit: $("gapSplit").value.trim(), qwenAudioContext: $("qwenAudioContext").value.trim(), qwenAudioHotwordsMode: $("qwenAudioHotwordsMode").value, qwenAudioHotwords: $("qwenAudioHotwords").value.trim(), qwenAudioHotwordsFile: $("qwenAudioHotwordsFile").value.trim(), qwenAudioHotwordWeight: $("qwenAudioHotwordWeight").value, qwenKeepDialect: $("qwenAudioKeepDialect").checked, sonioxContextGeneral: $("sonioxContextGeneral").value.trim(), sonioxContextText: $("sonioxContextText").value.trim(), sonioxContextTerms: $("sonioxContextTerms").value.trim(), sonioxContextTranslationTerms: $("sonioxContextTranslationTerms").value.trim(), testRun: $("testRun").checked, debugRaw: $("debugRaw").checked, speakerColors: Boolean(selectedModel().supportsSpeaker && $("speakerColors").checked), generateSpectral: $("generateSpectral").checked, generateKeyframes: $("generateKeyframes").checked, generateThumbnails: $("generateThumbnails").checked, generateHtml: $("generateHtml").checked, autoPostprocess: launcherRuntime?.getAutoPostprocessPayload?.() || null, ...languagePayload() }; }
function serverPayload() { return { jsonPath: $("jsonPath").value.trim(), mediaPath: $("serverMediaPath").value.trim(), rememberMedia: $("serverRememberMedia").checked, port: $("port").value || "8350", ...languagePayload() }; }
function renderServerButton() {
  const button = $("openMawe");
  if (!button) return;
  button.querySelector("span").textContent = state.serverStarting
    ? SERVER_STARTING_TEXT[state.lang]
    : t("open_editor");
  const resumeBrowser = !$("jsonPath").value.trim() && (state.serverRunning || state.detectedServerUrl);
  button.disabled = state.serverStarting || (Boolean(state.webviewEditorRequestId) && !resumeBrowser);
  const sampleButton = $("openSampleProject");
  if (sampleButton) sampleButton.disabled = state.serverStarting || state.serverStopping;
  $("stopServer").classList.toggle("hidden", !state.serverRunning && !state.detectedServerUrl);
  $("stopServer").disabled = state.serverStarting || state.serverStopping;
  for (const id of ["workbenchOpenSample", "workbenchImportCaptions", "workbenchResumeButton"]) {
    if ($(id)) $(id).disabled = state.serverStarting || state.serverStopping
      || (id !== "workbenchOpenSample" && Boolean(state.webviewEditorRequestId));
  }
  launcherProjects?.renderServer();
}
async function stopEditorServer() { if (state.serverStopping) return; state.serverStopping = true; renderServerButton(); try { const result = await bridge("stop_server", serverPayload()); if (!result.ok) { applyErrorResult(result); return; } stopServerStatusMonitor(); serverRestartProjectPath = null; state.serverRunning = false; state.serverProjectPath = ""; state.detectedServerUrl = ""; setStatus(t("ready")); } finally { state.serverStopping = false; renderServerButton(); } }
async function checkExistingServer(prefix = "") { const requestId = ++serverStatusRequest; const previousUrl = state.detectedServerUrl; state.detectedServerUrl = ""; const result = await bridge("get_server_status", serverPayload()); if (requestId !== serverStatusRequest) return result; if (!result.ok || !result.running || !result.url) { state.serverRunning = false; state.serverProjectPath = ""; if (prefix) setStatus(prefix); else if (previousUrl) setStatus(t("ready")); renderServerButton(); return result; } const isExternalServer = !state.serverRunning; state.detectedServerUrl = isExternalServer ? result.url : ""; setServerStatus(result.url, isExternalServer, prefix); renderServerButton(); startServerStatusMonitor(); return result; }
function syncHtmlMenu() {
  const supported = state.config?.standaloneEditorSupported !== false;
  const enabled = supported && $("generateHtml").checked;
  $("generateHtml").disabled = !supported;
  $("openMenu").classList.toggle("hidden", !supported);
  $("openBlankHtml").classList.toggle("hidden", !supported);
  $("openHtml").classList.toggle("hidden", !enabled);
  $("openHtml").disabled = enabled && !state.result?.htmlPath;
}
function syncThumbnailFields() {
  const checkbox = $("generateKeyframes");
  // 纯音频输入（非视频扩展名）没有画面流，底图无从生成：禁用开关并置灰，
  // 但不清空勾选，切回视频后用户原选择继续生效；音频转写时 payload 仍按
  // 勾选上报，画面缓存由后端视频探测天然跳过（load_or_build_base 早退）。
  const media = $("mediaPath").value.trim();
  const audioOnly = Boolean(media) && !VIDEO_EXTS.has(ext(media));
  checkbox.disabled = audioOnly;
  $("generateKeyframesField").classList.toggle("unavailable", audioOnly);
  const baseOn = checkbox.checked;
  $("generateThumbnailsField").classList.toggle("hidden", audioOnly || !baseOn);
  $("generateKeyframesHint").textContent = t(audioOnly ? "asr_audio_only" : "asr_frames_hint");
}
function renderChevron(id) { const arrow = $(id).querySelector(".chevron"); if (arrow) arrow.textContent = $(id).classList.contains("collapsed") ? "▸" : "▾"; }
function renderStickerCurrent() { const path = String(state.config?.stickerDir || "").trim(); const button = $("stickerCurrent"); button.textContent = path || t("unset"); button.disabled = !path; $("stickerDir").value = path; }
async function saveStickerDirectory(path) { $("stickerDir").value = path; const result = await bridge("save_sticker_dir", { path }); setError("stickerDir", result.ok ? "" : errText(result.code, result.detail || result.error)); if (result.ok) { state.config.stickerDir = result.stickerDir; renderStickerCurrent(); setStatus(t("saved")); } else setStatus(errText(result.code, result.detail || result.error)); return result; }
function renderKeyHint() {
  const current = provider();
  const isOpenai = current?.id === "openai";
  const isMoss = current?.id === "moss";
  $("openKeyUrl").textContent = isOpenai ? t("openai_official")
    : isMoss ? t("moss_console") : (state.lang === "zh" ? (current?.keyButtonLabel || current?.label || "") : localizedSelectLabel("provider", current || {}));
  $("openKeyHintOr")?.classList.toggle("hidden", !isOpenai);
  const openRouterLink = $("openRouterKeyUrl");
  if (openRouterLink) {
    openRouterLink.textContent = t("openrouter");
    openRouterLink.classList.toggle("hidden", !isOpenai);
  }
  const suffix = $("keyHintSuffix");
  if (suffix) suffix.textContent = t(isOpenai ? "openai_key_hint_suffix" : isMoss ? "moss_key_hint_suffix" : "key_hint_suffix");
  const mossCredits = $("mossCreditsHint");
  if (mossCredits) mossCredits.classList.toggle("hidden", !isMoss);
}
function renderKeyStatus() {
  const masked = state.config && !isLocalProvider() ? provider().maskedApiKey : "";
  const target = $("keyStatus");
  if (!masked) { target.textContent = t("key_empty"); return; }
  const [before, after] = t("key_loaded").split("{key}");
  const code = document.createElement("code");
  code.textContent = masked;
  target.replaceChildren(before, code, after || "");
}
function syncQwenAudioOptions(model) { const enabled = provider().id === "qwen" && Boolean(model?.supportsContext || model?.supportsHotwords); $("qwenAudioOptions").classList.toggle("hidden", !enabled); $("qwenAudioContextField").classList.toggle("hidden", !(provider().id === "qwen" && model?.supportsContext)); $("qwenAudioKeepDialectField").classList.toggle("hidden", !(provider().id === "qwen" && model?.supportsKeepDialect)); $("qwenAudioHotwordsSection").classList.toggle("hidden", !(provider().id === "qwen" && model?.supportsHotwords)); syncQwenAudioHotwordsMode(); }
function syncSonioxContextOptions(model) { const enabled = provider().id === "soniox" && Boolean(model?.supportsContext); $("sonioxContextOptions").classList.toggle("hidden", !enabled); }
function syncMossOptions(model) { const enabled = provider().id === "moss" && Boolean(model?.supportsKeywords); $("mossAdvancedOptions").classList.toggle("hidden", !enabled); $("mossKeytermsField").classList.toggle("hidden", !enabled); }
function syncOpenAiAdvancedOptions(model) {
  const openai = isOpenAiProvider();
  const baseUrl = $("openaiBaseUrl")?.value || state.config?.openaiBaseUrl;
  const diarize = Boolean(openai && model?.supportsDiarization);
  $("openaiAdvancedOptions").classList.toggle("hidden", !(openai && (model?.supportsPrompt || model?.supportsKeywords || diarize)));
  $("openaiPromptField").classList.toggle("hidden", !(openai && model?.supportsPrompt));
  $("openaiKeywordsField").classList.toggle("hidden", !(openai && model?.supportsKeywords));
  $("openaiDiarizationField").classList.toggle("hidden", !diarize);
  $("openaiDiarizationUnsupported").classList.toggle("visible", diarize && isOpenRouterBaseUrl(baseUrl));
}
function syncFireRedPunc(model = selectedModel()) {
  const field = $("fireRedPuncField");
  const select = $("fireRedPunc");
  if (!field || !select) return;
  const visible = isFireRedModel(model);
  field.classList.toggle("hidden", !visible);
  if (visible && !["none", "ct-punc"].includes(select.value)) select.value = "ct-punc";
}
function renderPromptCharacterCount() { const count = Array.from($("qwenAudioContext").value).length; const counter = $("qwenAudioContextCount"); counter.textContent = t("qwen_audio_context_count").replace("{count}", String(count)); counter.classList.toggle("over-limit", count > 400); }
function renderSonioxContextCharacterCount() { const value = [$("sonioxContextGeneral").value, $("sonioxContextText").value, $("sonioxContextTerms").value, $("sonioxContextTranslationTerms").value].join("\n"); const count = Array.from(value).length; const counter = $("sonioxContextCount"); counter.textContent = t("soniox_context_count").replace("{count}", String(count)); counter.classList.toggle("over-limit", count > 10000); }
function splitHotwordEntries(value, ignoreComments = false) { return String(value || "").split(/[\n,，;；]+/u).map((word) => word.trim()).filter((word) => word && (!ignoreComments || !word.startsWith("#"))); }
function parseHotwordEntry(value, defaultWeight) { const match = value.match(/^(.+?)\s*[:：]\s*(\d+)\s*$/u); const text = (match ? match[1] : value).trim(); if (!text) return { code: "empty" }; const weight = match ? Number(match[2]) : defaultWeight; if (!HOTWORD_WEIGHTS.has(weight)) return { code: "invalid_weight" }; const chars = Array.from(text).length; if (Array.from(text).some((char) => char.codePointAt(0) > 127) && chars > 15) return { code: "text_too_long" }; if (!Array.from(text).some((char) => char.codePointAt(0) > 127) && text.split(/\s+/u).filter(Boolean).length > 7) return { code: "too_many_ascii_words" }; return { text, weight }; }
function collectHotwordWarnings(value, weight, ignoreComments = false) { const parsed = new Map(); const issues = []; splitHotwordEntries(value, ignoreComments).forEach((raw, index) => { const entry = parseHotwordEntry(raw, weight); if (entry.code) { issues.push({ index: index + 1, code: entry.code, text: raw }); return; } parsed.set(entry.text, { index: index + 1, entry }); }); let validCount = 0; let superCount = 0; Array.from(parsed.values()).sort((left, right) => left.index - right.index).forEach(({ index, entry }) => { if (validCount >= MAX_HOTWORDS) { issues.push({ index, code: "too_many", text: entry.text }); return; } if (entry.weight === 50 && superCount >= MAX_SUPER_HOTWORDS) { issues.push({ index, code: "too_many_super", text: entry.text }); return; } validCount += 1; if (entry.weight === 50) superCount += 1; }); return issues; }
function hotwordWarningLabel(issue) { const text = String(issue.text || "").trim(); if (!text) return t("qwen_audio_hotword_warning_index").replace("{index}", String(issue.index)); const chars = Array.from(text); const truncated = chars.length > 16 ? `${chars.slice(0, 16).join("")}…` : text; return state.lang !== "en" ? `「${truncated}」` : `“${truncated}”`; }
function renderHotwordWarnings(value = $("qwenAudioHotwords").value, weight = Number($("qwenAudioHotwordWeight").value), ignoreComments = false) { const warning = $("qwenAudioHotwordsWarning"); const issues = collectHotwordWarnings(value, weight, ignoreComments); if (!issues.length) { warning.textContent = ""; warning.classList.remove("visible"); return; } const details = issues.slice(0, 5).map((issue) => t("qwen_audio_hotword_warning_item").replace("{label}", hotwordWarningLabel(issue)).replace("{reason}", t(`qwen_audio_hotword_issue_${issue.code}`))); if (issues.length > details.length) details.push(t("qwen_audio_hotword_warning_more")); warning.textContent = `${t("qwen_audio_hotwords_warning").replace("{count}", String(issues.length))}\n${details.join("\n")}`; warning.classList.add("visible"); }
function setInputSourceMode(prefix, mode) {
  $(`${prefix}Mode`).value = mode;
  for (const [suffix, value] of [["Text", "text"], ["File", "file"]]) {
    const active = mode === value;
    const button = $(`${prefix}Mode${suffix}`);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    $(`${prefix}${suffix}Field`).classList.toggle("hidden", !active);
  }
}
function syncQwenAudioHotwordsMode() { const fileMode = $("qwenAudioHotwordsMode").value === "file"; setInputSourceMode("qwenAudioHotwords", fileMode ? "file" : "text"); renderHotwordWarnings(fileMode ? "" : $("qwenAudioHotwords").value, Number($("qwenAudioHotwordWeight").value)); }
function setHotwordsMode(mode) { $("qwenAudioHotwordsMode").value = mode; syncQwenAudioHotwordsMode(); }
function clearDropState() { dragState.depth = 0; state.dropTarget = ""; setDropHighlight(false); ["mediaPath", "qwenAudioHotwords", "qwenAudioHotwordsFile", "jsonPath", "serverMediaPath", "localModelCachePath", "localModelPath", "localRuntimePath", "ocrRuntimePath", "ffmpegPath", "stickerDir", "toolboxInputDropZone", "toolboxUtilityMediaDropZone", "toolboxTimestampMediaDropZone", "toolboxTimestampScriptDropZone", "toolboxBurnSubtitleDropZone", "toolboxFfconcatDropZone", "toolboxAlignmentProjectDropZone", "toolboxAlignmentScriptDropZone", "ocrVideoPathField", "postprocessScriptPath"].forEach((id) => $(id)?.classList.remove("drag-over")); }
function setQwenAudioHotwordsFile(path) { if (ext(path) !== ".txt") { setError("qwenAudioHotwordsFile", errText("hotwords_file_missing", "")); return false; } $("qwenAudioHotwordsFile").value = path; setHotwordsMode("file"); setError("qwenAudioHotwordsFile", ""); return true; }
async function loadHotwordFile(path, appendToText = false) { if (ext(path) !== ".txt") { setError("qwenAudioHotwordsFile", errText("hotwords_file_missing", "")); clearDropState(); return; } const result = await bridge("read_hotword_file", { path }); if (!result.ok) { applyErrorResult(result, false); clearDropState(); return; } if (appendToText) { const incoming = String(result.text || "").trim(); if (incoming) { const current = $("qwenAudioHotwords").value.trimEnd(); $("qwenAudioHotwords").value = current ? `${current}\n${incoming}` : incoming; } setHotwordsMode("text"); renderHotwordWarnings($("qwenAudioHotwords").value); setStatus(t("qwen_audio_hotwords_loaded")); } else { setQwenAudioHotwordsFile(result.path || path); renderHotwordWarnings(String(result.text || ""), Number($("qwenAudioHotwordWeight").value), true); } clearDropState(); }
