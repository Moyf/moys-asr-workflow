// 媒体表单：音轨探测、媒体/工程路径设置与校验提示。

function audioTrackIndex(track) {
  const value = Number(track?.audioIndex ?? track?.index);
  return Number.isInteger(value) && value >= 0 ? value : null;
}
function audioTrackIsDefault(track) {
  return Boolean(track?.default ?? track?.isDefault);
}
function audioTrackOptionLabel(track) {
  const index = audioTrackIndex(track);
  const parts = [`${t("audio_track_number")}${(index ?? 0) + 1}`];
  if (track.title) parts.push(String(track.title));
  if (track.language) parts.push(String(track.language).toUpperCase());
  if (Number.isInteger(track.channels) && track.channels > 0) parts.push(t("audio_track_channels").replace("{count}", String(track.channels)));
  if (Number.isInteger(track.sampleRate) && track.sampleRate > 0) parts.push(t("audio_track_sample_rate").replace("{rate}", String(Math.round(track.sampleRate / 100) / 10)));
  if (track.streamIndex !== undefined && track.streamIndex !== null && String(track.streamIndex) !== "") parts.push(t("audio_track_id").replace("{id}", String(track.streamIndex)));
  if (audioTrackIsDefault(track)) parts.push(t("audio_track_default"));
  return parts.join(" · ");
}
function renderAudioTracks(tracks = state.audioTracks) {
  const field = $("audioTrackField");
  const select = $("audioTrack");
  if (!field || !select) return;
  const validTracks = Array.isArray(tracks) ? tracks.filter((track) => audioTrackIndex(track) !== null) : [];
  const multiple = validTracks.length > 1;
  field.classList.toggle("hidden", !multiple);
  select.disabled = !multiple;
  select.innerHTML = "";
  if (!multiple) return;
  validTracks.forEach((track) => select.add(new Option(audioTrackOptionLabel(track), String(audioTrackIndex(track)))));
  const defaultTrack = validTracks.find(audioTrackIsDefault) || validTracks[0];
  const selected = Number.isInteger(state.audioTrack) && validTracks.some((track) => audioTrackIndex(track) === state.audioTrack)
    ? state.audioTrack
    : (audioTrackIndex(defaultTrack) ?? 0);
  state.audioTrack = Number(selected);
  select.value = String(state.audioTrack);
}
let mediaReadTimer, pendingMediaDrop;
// Native path replies must not overwrite a newer field/project selection.
let projectDropRevision = 0, serverMediaDropRevision = 0;
let probingAudioTracks = false;
function updateMediaReadStatus() {
  const status = $("mediaReadStatus");
  if (!pendingMediaDrop && !probingAudioTracks) {
    clearTimeout(mediaReadTimer);
    mediaReadTimer = undefined;
    status.hidden = true;
  } else if (mediaReadTimer === undefined) {
    // One delay covers both native path resolution and the metadata probe.
    mediaReadTimer = setTimeout(() => { status.hidden = false; }, 120);
  }
}
async function refreshAudioTracks(path) {
  const value = String(path || "").trim();
  const key = audioTrackPathKey(value);
  const token = ++state.audioTrackProbeToken;
  state.audioTrackPath = key;
  state.audioTracks = [];
  state.audioTrackCount = null;
  state.audioTrack = null;
  renderAudioTracks([]);
  probingAudioTracks = VIDEO_EXTS.has(ext(value));
  updateMediaReadStatus();
  if (!probingAudioTracks) return;
  const result = await bridge("get_audio_tracks", { mediaPath: value });
  if (token !== state.audioTrackProbeToken || key !== audioTrackPathKey($("mediaPath").value)) return;
  probingAudioTracks = false;
  updateMediaReadStatus();
  const tracks = result?.ok && Array.isArray(result.tracks) ? result.tracks : [];
  state.audioTracks = tracks;
  // Only a successful, well-formed probe can establish that there are zero tracks.
  state.audioTrackCount = result?.ok && Array.isArray(result.tracks)
    && tracks.every((track) => audioTrackIndex(track) !== null) ? tracks.length : null;
  renderAudioTracks(tracks);
  if (state.audioTrackCount === null && tracks.length === 0) $("audioTrackHint").textContent = t("audio_track_probe_failed");
  else if (tracks.length > 1) $("audioTrackHint").textContent = t("audio_track_hint");
}
function scheduleAudioTrackProbe(path) {
  clearTimeout(state.audioTrackProbeTimer);
  const value = String(path || "").trim();
  state.audioTrackProbeToken += 1;
  state.audioTrackPath = audioTrackPathKey(value);
  state.audioTracks = [];
  state.audioTrackCount = null;
  state.audioTrack = null;
  pendingMediaDrop = null;
  probingAudioTracks = false;
  updateMediaReadStatus();
  renderAudioTracks([]);
  if (!value || !VIDEO_EXTS.has(ext(value))) return;
  state.audioTrackProbeTimer = window.setTimeout(() => { void refreshAudioTracks(value); }, 280);
}
function audioTrackPathKey(path) { return String(path || "").trim().replace(/[\\/]+/gu, "\\").toLocaleLowerCase(); }
function getAudioTrackForMedia(path) {
  const value = String(path || "").trim();
  if (audioTrackPathKey(value) !== state.audioTrackPath || state.audioTracks.length <= 1 || !Number.isInteger(state.audioTrack)) return null;
  return state.audioTrack;
}
function getAudioTrackCountForMedia(path) {
  if (audioTrackPathKey(path) !== state.audioTrackPath) return null;
  return state.audioTrackCount;
}
function getDefaultAudioTrackForMedia(path) {
  const value = String(path || "").trim();
  if (audioTrackPathKey(value) !== state.audioTrackPath || state.audioTracks.length <= 1) return 0;
  const defaultTrack = state.audioTracks.find(audioTrackIsDefault) || state.audioTracks[0];
  return audioTrackIndex(defaultTrack) ?? 0;
}
function recordingReviewTranscriptionPayload(mediaOverride) {
  const payload = formPayload();
  const mediaPath = mediaOverride || payload.mediaPath;
  return {
    ...payload,
    mediaPath,
    audioTrack: getAudioTrackForMedia(mediaPath),
    audioTrackCount: getAudioTrackCountForMedia(mediaPath),
    defaultAudioTrack: getDefaultAudioTrackForMedia(mediaPath),
    srtPath: state.srtAuto ? "" : (state.testSuffixAdded ? removeTestSuffix(payload.srtPath) : payload.srtPath),
  };
}
function setMedia(path, { refreshOcrVideo = false } = {}) {
  pendingMediaDrop = null;
  clearTimeout(state.audioTrackProbeTimer);
  $("mediaPath").value = path;
  setError("mediaPath", "");
  setOutputNotice("");
  syncFlvHints();
  syncDefaultOutput();
  syncThumbnailFields();
  void refreshAudioTracks(path);
  window.MAWLauncher?.onMediaPathChanged?.({ refreshOcrVideo });
}
function setDroppedPath(field, path, eventType = "input") {
  const value = String(path || "").trim();
  const input = $(field);
  if (!input || !value) return false;
  input.value = value;
  input.dispatchEvent(new Event(eventType, { bubbles: true }));
  setError(field, "");
  return true;
}
function setServerMedia(path) {
  const value = String(path || "").trim();
  if (!MEDIA_EXTS.has(ext(value))) {
    setError("serverMediaPath", mediaDropError());
    return false;
  }
  return setDroppedPath("serverMediaPath", value);
}
function resetServerMediaSelection() { serverMediaDropRevision += 1; $("serverMediaPath").value = ""; $("serverRememberMedia").checked = true; $("serverMediaField").classList.add("hidden"); setError("serverMediaPath", ""); syncFlvHints(); }
function setJsonPath(path) { projectDropRevision += 1; if ($("jsonPath").value !== path) resetServerMediaSelection(); $("jsonPath").value = path; setError("jsonPath", ""); if (path !== state.serverProjectPath) $("openMawe").classList.add("attention"); refreshServerMedia(); window.MAWLauncher?.onProjectPathChanged?.(); }
function applyErrorResult(result, logDetail = true, noticeOptions) {
  const detail = result.detail || result.error || "";
  const diagnostics = diagnosticText(result.diagnostics);
  const message = errText(result.code, detail, result);
  const fieldMessage = result.code === "server_start_failed" ? t("server_start_failed_hint") : (result.code === "server_no_response" ? t("server_no_response_hint") : message);
  if (result.field) setError(result.field, fieldMessage);
  if (result.field === "port" || result.field === "serverMediaPath" || result.field === "jsonPath") expandServer();
  if (result.postprocessStep) window.MAWLauncher?.openAutoPostprocessStep?.(result.postprocessStep, result.field);
  else if (result.field === "autoPostprocessEnabled") $("autoPostprocessCard")?.scrollIntoView({ behavior: "smooth", block: "start" });
  setStatus(message);
  if (logDetail && detail) appendLog(`[detail] ${detail}`);
  if (logDetail && diagnostics) appendLog("[diagnostics] " + diagnostics);
  showErrorNotice(message, result.code || "", detail, diagnostics, result.errorContext, noticeOptions);
}
function validateSegmentation(data) { for (const [field, minimum] of [["maxLen", 1], ["minLen", 1], ["maxWords", 1], ["minWords", 1], ["gapSplit", 0]]) { const value = data[field]; if (!value) continue; if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < minimum) return fail(field, errText("segmentation_invalid", "")); } if (data.maxLen && data.minLen && Number(data.maxLen) < Number(data.minLen)) return fail("maxLen", errText("segmentation_invalid", "")); if (data.maxWords && data.minWords && Number(data.maxWords) < Number(data.minWords)) return fail("maxWords", errText("segmentation_invalid", "")); return true; }
// 断句与标点偏好快照（issue #355）：save_prefs 输入、启动回填与预设应用共用同一组字段。
function segmentationPrefsPayload() { return { gapSplit: $("gapSplit").value, minLen: $("minLen").value, maxLen: $("maxLen").value, minWords: $("minWords").value, maxWords: $("maxWords").value }; }
function validateLocal() { clearErrors(); const data = formPayload(); if (isDeepSeekProvider()) return fail("provider", errText("deepseek_transcribe_unsupported", "")); if (!data.mediaPath) return fail("mediaPath", errText("media_not_found", "")); if (!data.srtPath) return fail("srtPath", errText("output_missing", "")); if (data.audioTrackCount === 0) { applyErrorResult({ field: "mediaPath", code: "audio_tracks_missing" }, false); return false; } if (!validateSegmentation(data)) return false; if (isLocalProvider()) { const runtime = state.config.localRuntime || {}; const status = localStatus(); if (state.localRuntimeInstalling || runtime.status === "installing") return fail("model", t("local_runtime_installing")); if (state.localPreparing) return fail("model", t("local_prepare_running")); if (runtime.status === "checking") return fail("model", t("local_runtime_checking")); if (!runtime.ready && runtime.status !== "ready") return fail("model", errText("local_runtime_missing", "")); if (!status.status || status.status === "checking") return fail("model", t("local_checking")); if (status.status === "runtime_missing") return fail("model", errText("local_runtime_missing", "")); if (status.status === "path_invalid") { // 与 renderLocalModelStatus 一致：带上后端 detail，「可能选了运行时/缓存根目录」两处都能看到。
  const detail = status.detail ? `${state.lang === "zh" ? "：" : ": "}${status.detail}` : ""; return fail("localModelPath", errText("local_model_path_invalid", "") + detail); } if (status.status === "path_mismatch") return fail("localModelPath", errText("local_model_path_mismatch", "")); if (status.status === "missing") return fail("model", errText("local_model_missing", "")); if (status.status === "partial") return fail("model", errText("local_model_incomplete", "")); if (isFireRedModel() && data.fireredPunc === "ct-punc" && !status.puncReady) return fail("model", errText("firered_punc_missing", "")); if (data.alignmentModel) { const alignment = (state.config.alignmentModels || []).find((item) => item.id === data.alignmentModel); if (!alignment || alignment.status === "checking") return fail("recognitionAlignmentModel", t("alignment_model_checking")); if (alignment.status === "runtime_missing" || alignment.runtimeAvailable === false) return fail("recognitionAlignmentModel", t("alignment_model_runtime_missing")); if (!alignment.installed) return fail("recognitionAlignmentModel", errText("alignment_model_missing", "")); } return true; } if (!validateApiKey()) return false; if (provider().id === "openai" && !data.openaiBaseUrl) return fail("openaiBaseUrl", errText("custom_asr_base_url_missing", "")); if (isCustomOpenAiModel() && !data.openaiModel) return fail("openaiModel", errText("custom_asr_model_missing", "")); if (provider().id === "openai" && selectedModel().supportsKeywords && /[<>]/u.test(data.openaiKeywords)) return fail("openaiKeywords", errText("openai_keywords_invalid", "")); if (provider().id === "moss" && selectedModel().supportsKeywords) { const mossTerms = String(data.mossKeyterms || "").split(/\n/u).map((word) => word.trim()).filter(Boolean); if (mossTerms.length > 20) return fail("mossKeyterms", errText("moss_keyterms_too_many", "")); if (mossTerms.some((word) => Array.from(word).length > 30)) return fail("mossKeyterms", errText("moss_keyterm_too_long", "")); } if (provider().id === "openai" && selectedModel().supportsDiarization && isOpenRouterBaseUrl(data.openaiBaseUrl)) return fail("model", errText("openai_diarize_openrouter_unsupported", "")); if (provider().regions.length > 0 && data.region === "singapore" && !data.workspaceId) return fail("workspaceId", errText("workspace_missing", "")); if (provider().id === "qwen" && selectedModel().supportsContext && Array.from(data.qwenAudioContext).length > 400) return fail("qwenAudioContext", errText("context_too_long", "")); if (provider().id === "soniox" && selectedModel().supportsContext && Array.from([data.sonioxContextGeneral, data.sonioxContextText, data.sonioxContextTerms, data.sonioxContextTranslationTerms].join("\n")).length > 10000) return fail("sonioxContextText", errText("soniox_context_too_long", "")); if (provider().id === "qwen" && selectedModel().supportsHotwords && data.qwenAudioHotwordsMode === "file" && ext(data.qwenAudioHotwordsFile) !== ".txt") return fail("qwenAudioHotwordsFile", errText("hotwords_file_missing", "")); return true; }
function fail(field, message) {
  setError(field, message);
  setStatus(message);
  const input = $(field);
  const settingsSection = input?.closest?.(".settings-section");
  if (settingsSection?.id) openSettings(settingsSection.id, field);
  else if (input?.scrollIntoView) input.scrollIntoView({ behavior: "smooth", block: "center" });
  return false;
}
function toggle(id) { $(id).classList.toggle("collapsed"); renderChevron(id); }
function setupScrollbarFlash() {
  const VISIBLE_MS = 900;
  const bind = (target, host) => { let timer = 0; target.addEventListener("scroll", () => { host.classList.add("scrolling"); clearTimeout(timer); timer = setTimeout(() => host.classList.remove("scrolling"), VISIBLE_MS); }, { passive: true }); };
  const shellScroll = document.querySelector(".shell-scroll");
  if (shellScroll) bind(shellScroll, shellScroll);
  else bind(window, document.documentElement);
  document.querySelectorAll(".batch-queue, .batch-details pre, .llm-model-options, .script-preview pre, .replace-rule-preview pre, .log, .modal-card, .settings-scroll, .toolbox-content, .toolbox-chain-list, .toolbox-result, .toolbox-stream-text, select[multiple], textarea").forEach((el) => bind(el, el));
}
function expandServer() { $("serverCard").classList.remove("collapsed"); renderChevron("serverCard"); }
