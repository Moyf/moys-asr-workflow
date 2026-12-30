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
  const desktop = window.MAWLauncher.backend === "real";
  // Other desktop hosts route absolute paths through the Python DOM listener.
  if (desktop && !state.config?.webview2Drop) return;
  const files = Array.from(event.dataTransfer?.files || []);
  const target = state.dropTarget, targetId = event.target.id;
  const batch = $("singleMediaFields").classList.contains("hidden");
  clearDropState();
  if (!files.length) return;
  let paths;
  if (desktop) {
    const single = !batch && (!target || target === "media") && files.some(file => MEDIA_EXTS.has(ext(file.name)));
    const projectTarget = target === "json" || (files.length === 1 && targetId === "jsonPath");
    const singleMospToolbox = !batch && files.length === 1
      && (targetId === "dropZone" || targetId === "mediaPath") && ext(files[0].name) === ".mosp";
    const routesProject = projectTarget || (!target && !singleMospToolbox
      && files.some(file => PROJECT_EXTS.has(ext(file.name))));
    const projectRevision = routesProject ? ++projectDropRevision : projectDropRevision;
    const serverRevision = target === "serverMedia" ? ++serverMediaDropRevision : serverMediaDropRevision;
    const request = nativeDropQueue.then(() => readNativeDrop(files)).catch(() => []);
    nativeDropQueue = request;
    if (single) {
      pendingMediaDrop = request;
      updateMediaReadStatus();
    }
    paths = await request;
    const staleMedia = single && pendingMediaDrop !== request;
    if (single && !staleMedia) pendingMediaDrop = null;
    const modeChanged = batch !== $("singleMediaFields").classList.contains("hidden") && (!target || target === "media");
    if (staleMedia || modeChanged) {
      if (!staleMedia) updateMediaReadStatus();
      // A newer media selection supersedes only media. An unbound mixed drop
      // may also contain projects/hotwords with their own independent routes.
      if (target || singleMospToolbox) return;
      paths = paths.filter(path => PROJECT_EXTS.has(ext(path)) || ext(path) === ".txt");
      if (!paths.length) return;
    }
    // Explicit server media is only valid for the project and field selection
    // current at drop time, even if the user switched away and back.
    if (target === "serverMedia" &&
        (projectRevision !== projectDropRevision || serverRevision !== serverMediaDropRevision)) return;
    if (routesProject && projectRevision !== projectDropRevision) {
      if (projectTarget) return;
      paths = paths.filter(path => !PROJECT_EXTS.has(ext(path)));
      if (!paths.length) {
        updateMediaReadStatus();
        return;
      }
    }
    if (!paths.length) {
      updateMediaReadStatus();
      if (single) setError("mediaPath", t("drop_path_failed"));
      else setStatus(t("drop_path_failed"));
      return;
    }
  } else {
    paths = files.map(file => file.path || file.name);
  }
  if (!target && batch) {
    if (!desktop) {
      window.MAWLauncher.onBatchDrop?.(paths);
      return;
    }
    // Match the existing native dispatcher: only media and generic rejects
    // go to the batch queue. Projects, hotwords and special file types keep
    // their regular routes, including project-only drops in batch mode.
    const batchPaths = [];
    for (const path of paths) {
      const suffix = ext(path);
      if (PROJECT_EXTS.has(suffix) || suffix === ".txt" || suffix === ".srt" || suffix === ".ffconcat") {
        handleRoutedDrop(path, files.length, targetId, target);
      } else batchPaths.push(path);
    }
    if (batchPaths.length) window.MAWLauncher.onBatchDrop?.(batchPaths);
    return;
  }
  // Desktop routes mixed selections individually. A single media input
  // keeps the last selected media without probing each intermediate file.
  if (desktop && (!target || target === "media") && paths.length > 1) {
    const lastMedia = paths.findLast(path => MEDIA_EXTS.has(ext(path)));
    for (const path of paths) {
      if (!MEDIA_EXTS.has(ext(path)) || path === lastMedia) handleRoutedDrop(path, files.length, targetId, target);
    }
    return;
  }
  handleRoutedDrop(paths[0], files.length, targetId, target);
}

function handleRoutedDrop(path, fileCount, targetId, dropTarget) {
  if (dropTarget === undefined) {
    dropTarget = state.dropTarget;
    clearDropState();
  }
  const target = fileCount === 1 && targetId === "jsonPath" ? "json"
    : fileCount === 1 && targetId === "mediaPath" ? "media" : dropTarget;
  const droppedOnMedia = (targetId === "dropZone" || targetId === "mediaPath") && !$('singleMediaFields').classList.contains('hidden');
  if (target === "toolboxUtilityMedia" && $("toolboxUtilityMediaPath").disabled) return;
  const value = String(path || "").trim();
  const suffix = ext(value);
  if (droppedOnMedia && fileCount === 1 && suffix === ".mosp" && window.MAWLauncher.openDroppedMosp?.(value)) {
    setError("mediaPath", "");
    return;
  }
  if (target === "media") {
    if (MEDIA_EXTS.has(suffix)) {
      setMedia(value, { refreshOcrVideo: true });
      setStatus(t("media"));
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
    } else setError("jsonPath", t("drop_reject_json"));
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
    setStatus(t("media"));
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
  $("serverMediaField").classList.toggle("hidden", state.serverMediaOk || projectError);
  if (projectError) setError("jsonPath", errText(result.code, result.detail));
  else if (result.ok || result.status) setError("jsonPath", "");
  return result;
}
async function refreshFfmpeg() { const requestId = ++ffmpegRequest; const result = await bridge("check_ffmpeg"); if (requestId !== ffmpegRequest) return result; $("modalFfmpegFound").classList.toggle("hidden", !result.found); $("modalFfmpegMissing").classList.toggle("hidden", Boolean(result.found)); $("ffmpegPathBox").classList.toggle("hidden", Boolean(result.found)); $("settingsDot").classList.toggle("hidden", Boolean(result.found)); $("modalFfmpegFound").title = result.directory || ""; $("ffmpegDir").textContent = result.directory || ""; return result; }
function ffmpegSaveError(result) { if (result.code) return errText(result.code, result.detail || result.error); if (result.found === false) return t("ffmpeg_missing"); return compactDetail(result.error) || t("failed"); }
// 最近工程：读取编辑器持久化的 recent_projects，点击条目即填入工程文件输入框
// 并走 setJsonPath 既有的 refreshServerMedia 流程；失效条目置灰但仍可点击尝试。
const COLLAPSED_RECENT_PROJECTS = 3;
function setRecentProjectsExpanded(expanded) {
  const toggle = $("recentProjectsToggle");
  const items = $("recentProjectsList").children;
  const hasMore = items.length > COLLAPSED_RECENT_PROJECTS;
  expanded = hasMore && expanded;
  toggle.classList.toggle("hidden", !hasMore);
  toggle.setAttribute("aria-expanded", String(expanded));
  toggle.dataset.i18n = expanded ? "recent_projects_show_less" : "recent_projects_show_more";
  toggle.textContent = t(toggle.dataset.i18n);
  Array.from(items).forEach((item, index) => {
    item.classList.toggle("hidden", !expanded && index >= COLLAPSED_RECENT_PROJECTS);
  });
}
function renderRecentProjects(projects) {
  const list = $("recentProjectsList");
  const field = $("recentProjectsField");
  const toggle = $("recentProjectsToggle");
  if (!list || !field || !toggle) return;
  const items = Array.isArray(projects) ? projects : [];
  list.replaceChildren();
  items.forEach((project) => {
    if (!project || typeof project.path !== "string" || typeof project.name !== "string") return;
    const item = document.createElement("button");
    item.type = "button";
    item.className = "recent-project-item";
    item.dataset.projectPath = project.path;
    const label = document.createElement("span");
    label.className = "recent-project-name";
    label.textContent = project.name;
    item.append(label);
    const missing = project.exists === false;
    if (missing || project.isSample === true) {
      item.classList.toggle("is-missing", missing);
      const badge = document.createElement("span");
      badge.className = "recent-project-badge";
      badge.dataset.i18n = missing ? "recent_project_missing_badge" : "recent_project_sample_badge";
      badge.textContent = t(badge.dataset.i18n);
      item.append(badge);
    }
    item.title = project.path;
    item.addEventListener("click", () => setJsonPath(project.path));
    list.append(item);
  });
  field.classList.toggle("hidden", !list.childElementCount);
  setRecentProjectsExpanded(toggle.getAttribute("aria-expanded") === "true");
}
let recentProjectsRequest = 0;
async function loadRecentProjects() {
  const requestId = ++recentProjectsRequest;
  try {
    const result = await bridge("recent_projects");
    if (requestId === recentProjectsRequest && result?.ok && Array.isArray(result.projects)) renderRecentProjects(result.projects);
    return result;
  } catch (_error) {
    return { ok: false };
  }
}
