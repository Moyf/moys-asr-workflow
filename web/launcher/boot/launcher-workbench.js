// Workbench: switch to existing tools; never submit a task from an intent card.
let workbenchRecent = null;
let workbenchStatusKey = "";

function renderWorkbenchRecent(projects) {
  workbenchRecent = projects.find((p) => p && p.exists !== false && typeof p.path === "string" && p.path.trim()) || null;
  $("workbenchContinue").classList.toggle("hidden", !workbenchRecent);
  $("workbenchProjectName").textContent = workbenchRecent ? workbenchRecent.name || baseName(workbenchRecent.path) : "";
  $("workbenchProjectName").title = workbenchRecent?.path || "";
}

function workbenchStatus(key = "") {
  workbenchStatusKey = key;
  $("workbenchStatus").textContent = key ? t(key) : "";
}

async function openWorkbenchEditor(sample) {
  if (state.serverStarting || state.serverStopping) return;
  state.serverStarting = true;
  renderServerButton();
  workbenchStatus("workbench_sample_working");
  try {
    const result = await bridge(sample ? "start_sample_project" : "start_workbench_blank", { port: currentServerPort(), ...languagePayload() });
    if (!result.ok || !result.url || (sample && !result.projectPath)) {
      workbenchStatus(result.code === "sample_project_editor_active" ? "workbench_sample_active" :
        result.code === "sample_project_mock" ? "workbench_sample_demo" : "workbench_sample_error");
      return;
    }
    serverStatusRequest += 1;
    serverRestartProjectPath = null;
    state.serverRunning = true;
    state.serverProjectPath = sample ? result.projectPath : "";
    state.detectedServerUrl = "";
    setServerStatus(result.url);
    startServerStatusMonitor();
    await openEditorInBrowser(result.url);
    workbenchStatus();
  } finally {
    state.serverStarting = false;
    renderServerButton();
  }
}

function initializeLauncherWorkbench() {
  document.querySelectorAll("#pageWorkbench [data-intent]").forEach((button) => {
    button.addEventListener("click", () => {
      switch (button.dataset.intent) {
        case "recording":
          navigateTo("transcribe");
          if (activePage === "transcribe") $("dropZone").focus();
          break;
        case "script":
        case "retakes":
          launcherRuntime.openWorkbenchTool(button.dataset.intent);
          break;
        case "project":
          $("workbenchProjectOptions").classList.remove("hidden");
          button.setAttribute("aria-expanded", "true");
          $("workbenchPickProject").focus();
          break;
      }
    });
  });
  $("workbenchPickProject").addEventListener("click", () => {
    expandServer("pickJson");
    $("pickJson").click();
  });
  $("workbenchImportCaptions").addEventListener("click", () => {
    if (state.config?.webviewEditor) {
      if (state.serverStarting || state.serverStopping) return;
      resetServerMediaSelection();
      setJsonPath("");
      void openServerEditor({ allowBlank: true });
      return;
    }
    void openWorkbenchEditor(false);
  });
  $("workbenchResumeButton").addEventListener("click", () => {
    if (!workbenchRecent || state.serverStarting || state.serverStopping) return;
    const path = workbenchRecent.path;
    navigateTo("projects");
    resetServerMediaSelection();
    setJsonPath(path);
    void openServerEditor();
  });
  $("workbenchOpenSample").addEventListener("click", () => { void openWorkbenchEditor(true); });
  window.addEventListener("mawpagechange", (event) => {
    if (event.detail.page === "workbench") void loadRecentProjects();
  });
  const prevLang = launcherRuntime.onLanguageChanged;
  launcherRuntime.onLanguageChanged = () => { prevLang?.(); workbenchStatus(workbenchStatusKey); };
}
