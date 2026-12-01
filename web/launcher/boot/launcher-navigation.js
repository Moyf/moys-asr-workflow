// 页面只管理现有控件的可见性。转写、队列与工具箱仍各自拥有任务状态。
const launcherShell = document.querySelector(".shell");
const launcherScroll = document.querySelector(".shell-scroll");
const launcherPages = {
  transcribe: "singleMode", batch: "batchMode", toolbox: "toolboxFab", projects: "projectsPageButton",
};
let launcherReturnPage = "transcribe";

function launcherPage() { return launcherShell.dataset.launcherPage; }
window.MAWLauncher.isBatchPage = () => launcherPage() === "batch";

function showLauncherPage(page) {
  if (page === launcherPage()) return;
  clearDropState();
  launcherShell.dataset.launcherPage = page;
  for (const [name, id] of Object.entries(launcherPages)) {
    if (name === page) $(id).setAttribute("aria-current", "page");
    else $(id).removeAttribute("aria-current");
  }
  launcherScroll.scrollTop = 0;
}

function navigateLauncher(page) {
  if (page === "batch" && state.running) return;
  if (page === "transcribe" && window.MAWLauncher.isBatchRunning?.()) return;
  if (page === "transcribe" || page === "batch") window.MAWLauncher.setTranscribeMode?.(page === "batch" ? "batch" : "single");
  if (launcherPage() === "toolbox") window.MAWLauncher.closeToolboxPage?.({ restoreFocus: false });
  showLauncherPage(page);
}

function maybeNavigateToBatch(mediaCount) {
  if (mediaCount > 1 && launcherPage() === "transcribe" && !state.running) navigateLauncher("batch");
}

window.MAWLauncher.syncToolboxPlacement = (mode) => {
  const drawer = $("toolboxDrawer");
  const page = mode === "manual";
  const config = mode === "auto-config";
  const backdrop = $("toolboxConfigBackdrop");
  if (page && launcherPage() !== "toolbox") launcherReturnPage = launcherPage();
  drawer.classList.toggle("toolbox-page", page);
  drawer.classList.toggle("toolbox-config", config);
  backdrop.classList.toggle("hidden", !config);
  if (page) {
    if (drawer.parentElement !== launcherScroll) launcherScroll.insertBefore(drawer, $("status"));
    drawer.setAttribute("role", "region");
    drawer.removeAttribute("aria-modal");
    showLauncherPage("toolbox");
  } else {
    if (drawer.parentElement !== backdrop.parentElement) backdrop.after(drawer);
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-modal", String(config));
    if (launcherPage() === "toolbox") showLauncherPage(launcherReturnPage);
  }
  launcherShell.inert = config || !document.body.classList.contains("launcher-ready");
};

let resultMedia = "";
let resultProject = "";

function renderTranscriptionResult(result = null) {
  resultProject = result?.jsonPath || "";
  const path = resultProject || result?.srtPath || result?.videoPath || "";
  const file = $("transcriptionResultFile");
  file.title = path;
  file.textContent = baseName(path);
  $("transcriptionResult").classList.toggle("hidden", !path);
  $("reviewTranscription").classList.toggle("hidden", !resultProject);
}

function syncTranscriptionResult() {
  if ($("mediaPath").value.trim() !== resultMedia) renderTranscriptionResult();
}

$("singleMode").addEventListener("click", () => navigateLauncher("transcribe"));
$("batchMode").addEventListener("click", () => navigateLauncher("batch"));
$("projectsPageButton").addEventListener("click", () => navigateLauncher("projects"));
$("toolboxConfigBackdrop").addEventListener("click", () => window.MAWLauncher.closeToolboxPage?.());
$("dropZone").addEventListener("click", () => $("pickMedia").click());
$("mediaPath").addEventListener("input", syncTranscriptionResult);
$("reviewTranscription").addEventListener("click", () => {
  void openLauncherProject(resultProject);
});
