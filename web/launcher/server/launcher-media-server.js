// 拖放绑定与服务器媒体/FFmpeg 刷新。

function hasFileDrag(event) { return !event.dataTransfer || Array.from(event.dataTransfer.types || []).includes("Files"); }
function setDropHighlight(active) { $("mediaCard").classList.toggle("drag-over", active); }
function isInsideMediaCard(node) { return node instanceof Node && $("mediaCard").contains(node); }
function onDragEnter(event) { if (!hasFileDrag(event) || !isInsideMediaCard(event.target)) return; event.preventDefault(); if (isInsideMediaCard(event.relatedTarget)) return; dragState.depth += 1; setDropHighlight(true); }
function onDragLeave(event) { if (!isInsideMediaCard(event.target)) return; if (isInsideMediaCard(event.relatedTarget)) return; dragState.depth = Math.max(0, dragState.depth - 1); if (dragState.depth === 0) setDropHighlight(false); }
function bindDropField(id, target, controlId) { const field = $(id); const control = $(controlId || id); field.addEventListener("dragenter", (event) => { if (!hasFileDrag(event) || control.getAttribute("aria-disabled") === "true") return; event.preventDefault(); state.dropTarget = target; control.classList.add("drag-over"); }); field.addEventListener("dragover", (event) => { if (!hasFileDrag(event) || control.getAttribute("aria-disabled") === "true") return; event.preventDefault(); state.dropTarget = target; control.classList.add("drag-over"); }); field.addEventListener("dragleave", (event) => { if (!field.contains(event.relatedTarget)) { control.classList.remove("drag-over"); if (state.dropTarget === target) state.dropTarget = ""; } }); }
// Preserve batch order. A timed-out reply must never resolve a later drop,
// even if it contains identical filenames from a different directory.
let nativeDropQueue = Promise.resolve();
let nativeDropSequence = 0;
let latestMediaDrop;
function readNativeDrop(files) {
  const host = window.chrome?.webview;
  return new Promise(resolve => {
    if (!host?.postMessageWithAdditionalObjects) return resolve([]);
    const requestId = window.crypto?.randomUUID?.() ?? `drop-${Date.now()}-${++nativeDropSequence}`;
    const timer = setTimeout(() => finish([]), 3000);
    function finish(paths) {
      clearTimeout(timer);
      host.removeEventListener("message", receive);
      resolve(paths);
    }
    function receive({ data }) {
      if (data?.type !== "maw-launcher-drop" || data.requestId !== requestId) return;
      const paths = data.paths;
      const matches = Array.isArray(paths) && paths.length === files.length
        && paths.every((path, i) => typeof path === "string" && baseName(path) === files[i].name);
      finish(matches ? paths : []);
    }
    host.addEventListener("message", receive);
    try {
      // pywebview also receives this message. Use its normal event format
      // with an unregistered node so it won't dispatch a duplicate DOM drop.
      const payload = { nodeId: "maw-launcher-drop", event: { type: "maw-launcher-drop" } };
      host.postMessageWithAdditionalObjects(["pywebviewEventHandler", JSON.stringify(payload), requestId], files);
    } catch {
      finish([]);
    }
  });
}

async function handleFileDrop(event) {
  event.preventDefault();
  const desktop = launcherRuntime.backend === "real";
  // Other hosts supply full paths via the Python DOM listener.
  if (desktop && !state.config?.webview2Drop) return;
  const files = Array.from(event.dataTransfer?.files || []);
  const target = state.dropTarget, targetId = event.target.id;
  clearDropState();
  if (!files.length) return;
  let paths;
  if (desktop) {
    const single = activePage === "transcribe" && (!target || target === "media")
      && files.length === 1 && MEDIA_EXTS.has(ext(files[0].name));
    const probe = state.audioTrackProbeToken;
    const request = nativeDropQueue.then(() => readNativeDrop(files)).catch(() => []);
    nativeDropQueue = request;
    if (single) {
      latestMediaDrop = request;
      setMediaReading(true);
    }
    paths = await request;
    // A second drop, a manual edit or the file picker can supersede this request.
    if (single && (request !== latestMediaDrop || probe !== state.audioTrackProbeToken)) return;
    if (!paths.length) {
      if (single) {
        setMediaReading(false);
        launcherWorkflow?.revealMediaFields();
        setError("mediaPath", t("drop_path_failed"));
      } else setStatus(t("drop_path_failed"));
      return;
    }
  } else {
    paths = files.map(file => file.path || file.name);
  }
  if ((!target || target === "media") && paths.filter(path => MEDIA_EXTS.has(ext(path))).length > 1) {
    launcherRuntime.addBatchPaths?.(paths);
    return;
  }
  if (!target && launcherRuntime.onBatchDrop) {
    let handled = false;
    for (const path of paths) handled = launcherRuntime.onBatchDrop(path) || handled;
    if (handled) return;
  }
  handleRoutedDrop(paths[0], files.length, targetId, target);
}

function handleRoutedDrop(path, fileCount, targetId, dropTarget) {
  // The native path can arrive after another drag has already started.
  // Only the fallback DOM callback still needs to consume the active target.
  if (dropTarget === undefined) {
    dropTarget = state.dropTarget;
    clearDropState();
  }
  const target = fileCount === 1 && ["jsonPath", "projectDrop", "projectDropZone", "pickJson"].includes(targetId) ? "json"
    : fileCount === 1 && targetId === "mediaPath" ? "media" : dropTarget;
  const droppedOnMedia = (targetId === "dropZone" || targetId === "mediaPath") && !$('singleMediaFields').classList.contains('hidden');
  if (target === "toolboxUtilityMedia" && $("toolboxUtilityMediaPath").disabled) return;
  const value = String(path || "").trim();
  const suffix = ext(value);
  // 工作台没有路径输入框。只为可接收的文件显示对应页面，不启动任务。
  if (activePage === "workbench") {
    if ((!target || target === "media") && MEDIA_EXTS.has(suffix)) {
      navigateTo("transcribe");
      if (activePage !== "transcribe") return; // 批量运行中不能切换，不能改写隐藏的单文件输入。
    } else if ((!target || target === "json") && PROJECT_EXTS.has(suffix)) navigateTo("projects");
  }
  if (droppedOnMedia && fileCount === 1 && suffix === ".mosp" && launcherRuntime.openDroppedMosp?.(value)) {
    setError("mediaPath", "");
    return;
  }
  if (target === "media") {
    if (MEDIA_EXTS.has(suffix)) {
      setMedia(value, { refreshOcrVideo: true });
      setStatus(t("ready"));
    } else setError("mediaPath", mediaDropError());
    return;
  }
  if (target === "serverMedia") {
    if (MEDIA_EXTS.has(suffix)) setServerMedia(value);
    else setError("serverMediaPath", mediaDropError());
    return;
  }
  const pathTargets = {
    localModelCache: ["localModelCachePath", "change"],
    localModel: ["localModelPath", "input"],
    localRuntime: ["localRuntimePath", "change"],
    ocrRuntime: ["ocrRuntimePath", "change"],
    ffmpeg: ["ffmpegPath", "input"],
    stickerDir: ["stickerDir", "change"],
  };
  const pathTarget = pathTargets[target];
  if (pathTarget) {
    setDroppedPath(pathTarget[0], value, pathTarget[1]);
    return;
  }
  if (target === "toolboxInput") {
    if (PROJECT_EXTS.has(suffix) || suffix === ".srt") setDroppedPath("toolboxInputPath", value);
    else setError("toolboxInputPath", t("toolbox_drop_reject"));
    return;
  }
  if (target === "toolboxUtilityMedia") {
    if (MEDIA_EXTS.has(suffix)) setDroppedPath("toolboxUtilityMediaPath", value);
    else setError("toolboxUtilityMediaPath", t("toolbox_utility_media_reject"));
    return;
  }
  if (target === "toolboxTimestampMedia") {
    if (MEDIA_EXTS.has(suffix)) setDroppedPath("toolboxTimestampMediaPath", value);
    else setError("toolboxTimestampMediaPath", t("toolbox_timestamp_media_reject"));
    return;
  }
  if (target === "toolboxTimestampScript") {
    if ($("toolboxTimestampScriptPath").disabled || $("toolboxTimestampScriptMode").value !== "file") return;
    if (SCRIPT_EXTS.has(suffix)) setDroppedPath("toolboxTimestampScriptPath", value);
    else setError("toolboxTimestampScriptPath", t("toolbox_alignment_script_missing"));
    return;
  }
  if (target === "toolboxBurnSubtitle") {
    if (SUBTITLE_BURN_EXTS.has(suffix)) setDroppedPath("toolboxBurnSubtitlePath", value);
    else setError("toolboxBurnSubtitlePath", t("toolbox_burn_subtitle_invalid"));
    return;
  }
  if (target === "toolboxFfconcat") {
    if (suffix === ".ffconcat") setDroppedPath("postprocessFfconcatPath", value);
    else setError("postprocessFfconcatPath", t("toolbox_ffconcat_reject"));
    return;
  }
  if (target === "toolboxAlignmentProject") {
    if (PROJECT_EXTS.has(suffix)) setDroppedPath("toolboxAlignmentProjectPath", value);
    else setError("toolboxAlignmentProjectPath", t("toolbox_alignment_project_invalid"));
    return;
  }
  if (target === "toolboxAlignmentScript") {
    if ($("toolboxAlignmentScriptPath").disabled || $("toolboxAlignmentScriptMode").value !== "file") return;
    if (SCRIPT_EXTS.has(suffix)) setDroppedPath("toolboxAlignmentScriptPath", value);
    else setError("toolboxAlignmentScriptPath", t("toolbox_alignment_script_missing"));
    return;
  }
  if (target === "ocrVideo") {
    if (VIDEO_EXTS.has(suffix)) setDroppedPath("ocrVideoPath", value);
    else setError("ocrVideoPath", t("toolbox_ocr_video_reject"));
    return;
  }
  if (target === "script") {
    if (SCRIPT_EXTS.has(suffix)) setDroppedPath("postprocessScriptPath", value);
    else setError("postprocessScriptPath", t("toolbox_script_reject"));
    return;
  }
  if (target === "json") {
    if (PROJECT_EXTS.has(suffix)) {
      setJsonPath(value);
      setStatus(t("json_project"));
    } else {
      expandServer();
      setError("jsonPath", t("drop_reject_json"));
    }
    return;
  }
  if (target === "text" || target === "file") {
    if (suffix === ".txt") void loadHotwordFile(value, target === "text");
    else setError(target === "text" ? "qwenAudioHotwords" : "qwenAudioHotwordsFile", t("drop_reject_txt"));
    return;
  }
  if (PROJECT_EXTS.has(suffix)) {
    setJsonPath(value);
    setStatus(t("json_project"));
    return;
  }
  if (suffix === ".txt") {
    void loadHotwordFile(value, false);
    return;
  }
  if (MEDIA_EXTS.has(suffix)) {
    setMedia(value, { refreshOcrVideo: true });
    setStatus(t("ready"));
    return;
  }
  setError("mediaPath", mediaDropError());
}
let serverMediaRequest = 0;
async function refreshServerMedia() {
  const requestId = ++serverMediaRequest;
  const jsonPath = $("jsonPath").value.trim();
  if (!jsonPath) {
    state.serverMediaOk = false;
    $("serverMediaField").classList.add("hidden");
    setError("jsonPath", "");
    return;
  }
  const result = await bridge("check_server_media", { jsonPath });
  // 快速切换工程时，旧路径的慢响应不能覆盖当前工程的媒体提示。
  if (requestId !== serverMediaRequest || jsonPath !== $("jsonPath").value.trim()) return result;
  state.serverMediaOk = Boolean(result.hasMedia && result.mediaExists);
  const projectError = result.field === "jsonPath";
  const hint = $("serverMediaHint");
  if (hint?.dataset) {
    hint.dataset.i18n = result.canEditWithoutMedia ? (result.hasMedia ? "project_media_offline" : "project_media_optional")
      : result.status === "verification_needed" ? "server_media_verifying" : "server_media_missing";
    hint.classList.toggle("warn", !result.canEditWithoutMedia);
    hint.textContent = t(hint.dataset.i18n);
  }
  $("serverMediaField").classList.toggle("hidden", state.serverMediaOk || projectError);
  if (projectError) setError("jsonPath", errText(result.code, result.detail, result));
  else if (result.ok || result.status) setError("jsonPath", "");
  return result;
}
async function refreshFfmpeg() { const requestId = ++ffmpegRequest; const result = await bridge("check_ffmpeg"); if (requestId !== ffmpegRequest) return result; $("modalFfmpegFound").classList.toggle("hidden", !result.found); $("modalFfmpegMissing").classList.toggle("hidden", Boolean(result.found)); $("ffmpegPathBox").classList.toggle("hidden", Boolean(result.found)); $("settingsDot").classList.toggle("hidden", Boolean(result.found)); $("modalFfmpegFound").title = result.directory || ""; $("ffmpegDir").textContent = result.directory || ""; return result; }
function ffmpegSaveError(result) { if (result.code) return errText(result.code, result.detail || result.error, result); if (result.found === false) return t("ffmpeg_missing"); return compactDetail(result.error) || t("failed"); }
// 编辑器后台加载完成、启动器重新获得焦点时，也刷新合并后的列表。
async function loadRecentProjects() {
  try {
    return await launcherProjects?.load();
  } catch (_error) {
    return { ok: false };
  }
}
