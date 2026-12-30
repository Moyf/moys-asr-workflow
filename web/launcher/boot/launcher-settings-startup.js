// 设置面板导航与启动状态刷新、init 入口。

function selectSettingsTab(tabName) {
  const tabs = [...document.querySelectorAll("[data-settings-tab]")];
  const tab = tabs.find((item) => item.dataset.settingsTab === tabName);
  if (!tab) return;
  activeSettingsTab = tabName;
  if (tabName === "about") showSupporters();
  if (tabName === "models" && state.config && !state.localPreparing) {
    alignmentRuntimeTarget = false;
    void refreshLocalModels();
  }
  if ((tabName === "models" || tabName === "runtime") && state.config && !state.alignmentPreparing) void refreshAlignmentModels();
  tabs.forEach((item) => {
    const active = item === tab;
    item.classList.toggle("active", active);
    item.setAttribute("aria-selected", String(active));
    item.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll("[data-settings-panel]").forEach((panel) => {
    const active = panel.dataset.settingsPanel === tabName;
    panel.classList.toggle("hidden", !active);
    panel.setAttribute("aria-hidden", String(!active));
  });
  const scroll = document.querySelector(".settings-scroll");
  if (scroll) scroll.scrollTop = 0;
}
function settingsTabForSection(sectionId) {
  return $(sectionId)?.closest("[data-settings-panel]")?.dataset.settingsPanel || "";
}
function moveSettingsFocus(event) {
  const tabs = [...event.currentTarget.closest('[role="tablist"]').querySelectorAll("[data-settings-tab]")];
  const currentIndex = tabs.indexOf(event.currentTarget);
  if (currentIndex < 0) return;
  const offset = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : -1;
  const target = event.key === "Home"
    ? tabs[0]
    : event.key === "End"
      ? tabs.at(-1)
      : tabs[(currentIndex + offset + tabs.length) % tabs.length];
  if (!target) return;
  event.preventDefault();
  selectSettingsTab(target.dataset.settingsTab);
  target.focus();
}
function openSettings(sectionId = "", focusId = "") {
  selectSettingsTab(settingsTabForSection(sectionId) || activeSettingsTab);
  // Jump straight to the controls when a tool asks for one runtime.
  const component = $(sectionId)?.closest("details.runtime-component");
  if (component) component.open = true;
  if (activePage !== "settings") settingsReturnPage = currentNavPage();
  showPage("settings");
  const settings = $("pageSettings");
  const notice = $("errorNotice");
  const reportScroll = (state.errorReport?.localRuntimeInstall || state.errorReport?.downloadKind) && !notice.classList.contains("hidden")
    ? placeErrorNoticeInSettings(notice) : null;
  if (reportScroll) reportScroll.scrollTop = 0;
  refreshFfmpeg();
  void refreshOcrRuntime();
  renderStickerCurrent();
  renderAsrPresetRootCurrent();
  $("showRareLangs").checked = Boolean(state.config.showRareLangs);
  $("outputSubfolder").checked = Boolean(state.config.outputSubfolder);
  $("perVideoSubfolder").checked = Boolean(state.config.perVideoSubfolder);
  $("attachModelName").checked = state.config.attachModelName !== false;
  $("notifyOnComplete").checked = state.config.notifyOnComplete === true;
  $("gapSplit").value = state.config.gapSplit || "";
  $("minLen").value = state.config.minLen || "";
  $("maxLen").value = state.config.maxLen || "";
  $("minWords").value = state.config.minWords || "";
  $("maxWords").value = state.config.maxWords || "";
  if (sectionId || reportScroll) {
    requestAnimationFrame(() => {
      if (activePage !== "settings") return;
      const noticeScroll = notice.closest("#pageSettings .settings-scroll");
      if (noticeScroll) {
        noticeScroll.scrollTop = 0;
        const target = focusId ? $(focusId) : null;
        const targetBox = target?.getBoundingClientRect();
        const viewport = noticeScroll.getBoundingClientRect();
        if (targetBox?.height && targetBox.top >= viewport.top && targetBox.bottom <= viewport.bottom) {
          target.focus({ preventScroll: true });
          if (document.activeElement === target) return;
        }
        settings.querySelector('[data-settings-tab][aria-selected="true"]')?.focus({ preventScroll: true });
        return;
      }
      // 只滚动 .settings-scroll 容器；scrollIntoView 会连带滚动外层页面容器，
      // 把分区导航顶出视野，区块位于容器顶部时表现为下坠一小段。
      const section = $(sectionId);
      const scroll = section?.closest(".settings-scroll");
      if (section && scroll) {
        // 组件可嵌套在有独立定位上下文的卡片里，两个 offsetTop 不一定共用原点。
        const distance = section.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
        const top = scroll.scrollTop + viewportPixelsToPage(distance);
        scroll.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      }
      if (focusId) requestAnimationFrame(() => {
        if (activePage === "settings" && !settings.contains(notice)) $(focusId)?.focus();
      });
    });
  }
}

function closeSettings() {
  if (activePage !== "settings") return;
  navigateTo(settingsReturnPage);
}
async function openServerEditor({ allowBlank = false, agentPairing = false, resumeLast = false } = {}) {
  if (state.serverStarting || (agentPairing && state.serverStopping)) return;
  clearErrors();
  $("htmlMenu").classList.add("hidden");
  const projectInput = $("jsonPath");
  const selection = serverPayload();
  const resume = resumeLast && !selection.jsonPath && !agentPairing;
  if (resume && state.serverStopping) return;
  if (resume && (state.serverRunning || state.detectedServerUrl)) {
    await openEditorWindow(state.detectedServerUrl || 'http://127.0.0.1:' + currentServerPort() + '/?lang=' + state.langPreference);
    return;
  }
  let requestedPayload = selection;
  let projectPath = selection.jsonPath;
  if (!projectPath && !allowBlank && !resume) {
    expandServer();
    setError("jsonPath", errText("server_project_required", ""));
    const scroll = document.querySelector(".shell-scroll");
    if (scroll) scroll.scrollTop = scroll.scrollHeight;
    projectInput.scrollIntoView({ block: "nearest" });
    projectInput.focus({ preventScroll: true });
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      projectInput.animate([
        { outline: "3px solid var(--red)", outlineOffset: "2px" },
        { outline: "3px solid transparent", outlineOffset: "7px" },
      ], { duration: 650, easing: "ease-out" });
    }
    return;
  }
  if (agentPairing && (state.serverRunning || state.detectedServerUrl)) {
    showPage("projects");
    showErrorNotice(t("agent_pairing_running"));
    return;
  }
  const webviewEditor = !agentPairing && state.config?.webviewEditor === true;
  if (webviewEditor && state.webviewEditorRequestId) return;
  let confirmedSwitch = false;
  if (!webviewEditor) {
    const currentUrl = state.detectedServerUrl || `http://127.0.0.1:${$("port").value || "8350"}/?lang=${state.langPreference}`;
    if (!requestedPayload.mediaPath && state.serverRunning && projectPath === state.serverProjectPath) {
      await openEditorWindow(currentUrl);
      return;
    }
    // All managed service entry points share this guard, including result cards and batch outputs.
    if (state.detectedServerUrl) {
      $("recentProjectStatus").textContent = t("redesign_external_server_warning");
      showPage("projects");
      return;
    }
    if (state.serverRunning && state.serverProjectPath !== projectPath) {
      confirmedSwitch = await confirmAction(t("redesign_switch_project_warning"));
      if (!confirmedSwitch) return;
    }
  }
  if (state.serverStarting || JSON.stringify(serverPayload()) !== JSON.stringify(requestedPayload)) return;
  const restartProjectPath = serverRestartProjectPath;
  state.serverStarting = true;
  renderServerButton();
  try {
    if (resume) {
      // Consult the editor history without turning an implicit resume into a form selection.
      const recent = await loadRecentProjects();
      const path = recent?.ok && recent.enabled && recent.reopenLast !== false && recent.lastEditedPath;
      if (path) {
        const probe = await bridge("check_server_media", { jsonPath: path });
        if (probe.mediaExists || probe.canEditWithoutMedia || probe.status === "verification_needed") projectPath = path;
      }
      if (state.serverRunning || state.detectedServerUrl || state.serverStopping ||
          JSON.stringify(serverPayload()) !== JSON.stringify(selection)) return;
      requestedPayload = { ...selection, jsonPath: projectPath, mediaPath: "", rememberMedia: false };
    } else if (projectPath) {
      const mediaState = await refreshServerMedia();
      // The form stays editable during media probing; never start an unconfirmed target.
      if (JSON.stringify(serverPayload()) !== JSON.stringify(requestedPayload)) return;
      if (mediaState.field === "jsonPath") {
        expandServer();
        return fail("jsonPath", errText(mediaState.code, mediaState.detail));
      }
      if (!mediaState.canEditWithoutMedia && mediaState.status !== "verification_needed" && (!mediaState.hasMedia || !mediaState.mediaExists) && !requestedPayload.mediaPath) {
        expandServer("serverMediaPath");
        return fail("serverMediaPath", errText("server_media_missing", ""));
      }
    }
    if (webviewEditor) {
      // The bridge returns on process creation. Keep the single-editor lock until exit.
      const requestId = crypto.randomUUID();
      state.webviewEditorRequestId = requestId;
      setStatus(t("webview_editor_requested"));
      $("projectWebviewStatus").classList.remove("hidden");
      const result = await bridge("open_webview_editor", { ...requestedPayload, blank: !projectPath, requestId });
      // An early exit may have already restored the controls and reported the error.
      if (state.webviewEditorRequestId === requestId && !result?.ok) {
        state.webviewEditorRequestId = "";
        $("projectWebviewStatus").classList.add("hidden");
        applyErrorResult(result || { code: "server_start_failed" });
      }
      return;
    }
    serverStatusRequest += 1;
    const payload = !projectPath ? { ...requestedPayload, allowBlank: true, blank: true, replaceOpenProject: confirmedSwitch } : requestedPayload;
    const result = agentPairing ? await bridge("start_server_with_agent", payload) : await bridge("start_server", payload);
    if (agentPairing && (result.agentPairingError || result.serverAlreadyRunning)) {
      if (result.agentPairingError === "cancelled") return;
      showPage("projects");
      if (result.serverAlreadyRunning || result.agentPairingError === "running") {
        showErrorNotice(t("agent_pairing_running"));
        return;
      }
      showErrorNotice(t(result.agentPairingError === "display_failed" ? "agent_pairing_display_failed" : "agent_pairing_unavailable"));
      if (!result.ok) return;
    }
    if (agentPairing && result.ok && !result.url) {
      showErrorNotice(t("server_start_failed_hint"));
      return;
    }
    if (result.ok) {
      resetServerMediaSelection();
      serverRestartProjectPath = null;
      if (projectPath && !result.serverAlreadyRunning) launcherProjects?.remember(projectPath);
      state.serverRunning = !result.serverAlreadyRunning;
      state.serverProjectPath = state.serverRunning ? projectPath : "";
      state.detectedServerUrl = result.serverAlreadyRunning ? result.url || "" : "";
      $("openMawe").classList.remove("attention");
      renderServerButton();
      // HTTP 可用时工程仍可能在后台加载；由状态监控在 ready 后刷新最近工程。
      if (result.url) {
        if (!agentPairing && restartProjectPath !== null && projectPath === restartProjectPath) {
          // 断线重启：编辑器页面通常还开着且 URL 不变，不重复打开新页面，
          // 只更新提示；用户刷新原页面即可继续编辑（未保存内容仍在页面里）。
          startServerStatusMonitor();
          setStatus(t("server_restarted_hint"));
        } else {
          setServerStatus(result.url, Boolean(result.serverAlreadyRunning));
          startServerStatusMonitor();
          await openEditorWindow(result.url);
        }
      } else setStatus(t("ready"));
    } else {
      applyErrorResult(result);
    }
  } finally {
    state.serverStarting = false;
    renderServerButton();
  }
}

async function openSampleProject() {
  if (state.serverStarting || state.serverStopping) return;
  hideErrorNotice();
  state.serverStarting = true;
  renderServerButton();
  try {
    const result = await bridge("start_sample_project", { port: currentServerPort(), ...languagePayload() });
    if (!result.ok) return applyErrorResult(result);
    serverStatusRequest += 1;
    serverRestartProjectPath = null;
    state.serverRunning = true;
    state.serverProjectPath = result.projectPath;
    state.detectedServerUrl = "";
    $("openMawe").classList.remove("attention");
    setServerStatus(result.url);
    startServerStatusMonitor();
    await openEditorWindow(result.url);
  } finally {
    state.serverStarting = false;
    renderServerButton();
  }
}

async function openEditorWindow(url) {
  // Detected servers can return a bare URL or the locale from their first launch.
  // Carry the current choice on every local editor handoff without losing other state.
  try {
    const target = new URL(url);
    if (["http:", "https:"].includes(target.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)) {
      target.searchParams.set("lang", state.langPreference);
      url = target.href;
    }
  } catch { /* Let the normal bridge reject an invalid URL. */ }
  const result = await bridge("open_url", { url, editor: true, uiLocale: state.lang });
  if (result.code === "editor_window_failed") showErrorNotice(t("editor_window_failed"));
  else if (!result.ok) applyErrorResult(result);
}

function refreshStartupState() {
  const tasks = [
    ["default output", syncDefaultOutput()],
    ["FFmpeg", refreshFfmpeg()],
    ["server", checkExistingServer()],
    ["recent projects", loadRecentProjects()],
    ["OCR", refreshOcrRuntime()],
    ["alignment models", refreshAlignmentModels()],
  ];
  if (isLocalProvider()) {
    tasks.push(["local models", refreshLocalModels()]);
  }
  void Promise.allSettled(tasks.map(([, task]) => task)).then((results) => {
    results.forEach((result, index) => {
      if (result.status === "rejected") {
        appendLog(`[init:${tasks[index][0]}] ${result.reason?.message || result.reason}`);
      }
    });
  });
}

async function init() {
  state.initializing = true;
  const realApi = await waitForBackend();
  api = realApi || mockApi();
  window.addEventListener("focus", () => { void loadRecentProjects(); });
  launcherRuntime.backend = realApi ? "real" : "mock";
  const savedTheme = readStoredTheme();
  state.theme = savedTheme;
  applyTheme();
  $("lengthLimitField")?.classList.toggle("hidden", !SHOW_LENGTH_LIMIT_FIELD);
  $("demoBadge").classList.toggle("hidden", launcherRuntime.backend !== "mock");
  state.config = await bridge("get_config");
  state.localModelPaths = { ...(state.config.localModelPaths || {}) };
  const configuredServerPort = Number(state.config.serverPort);
  if (Number.isInteger(configuredServerPort) && configuredServerPort >= 1 && configuredServerPort <= 65535) {
    $("port").value = String(configuredServerPort);
  }
  if (isThemePreference(state.config.theme)) { state.theme = state.config.theme; storeTheme(state.theme); }
  else if (savedTheme !== "system") { state.config.theme = savedTheme; void bridge("save_prefs", { theme: savedTheme }); }
  applyTheme();
  state.config.zoomPercent = applyZoomPercent(state.config.zoomPercent);
  if (realApi && typeof realApi.window_frame === "function" && ["win32", "darwin"].includes(state.config.platform)) {
    if (state.config.platform === "win32") {
      const header = document.querySelector(".topbar");
      const edge = document.createElement("span");
      edge.className = "launcher-resize-top";
      edge.onpointerdown = event => {
        if (event.button !== 0) return;
        event.preventDefault();
        void realApi.window_frame("resize-top");
      };
      header.append(edge);
      mountWindowFrame(header, realApi);
    }
    const style = $("windowStyle");
    style.value = state.config.windowStyle || "integrated";
    $("windowStyleField").hidden = false;
    style.addEventListener("change", async () => {
      style.disabled = true;
      const result = await bridge("save_prefs", { windowStyle: style.value });
      style.disabled = false;
      if (result.ok) state.config.windowStyle = style.value;
      else {
        style.value = state.config.windowStyle || "integrated";
        applyErrorResult(result);
      }
    });
  }
  launcherRuntime.config = state.config;
  launcherRuntime.refreshMultiRecognition = multiRecognition.refresh;
  syncHtmlMenu();
  refreshLanguagePreference(state.config.guiLang);
  if (state.config.firstLauncherRun && !localePolicy.normalizePreference(state.config.guiLang)) {
    // A skipped setup is still a completed first launch. Keep following OS changes.
    const saved = await bridge("save_prefs", { guiLang: "system" });
    if (saved?.ok) state.config.guiLang = "system";
  }
  fillSelect("provider", state.config.providers, state.config.providerId || "qwen");
  applyProvider(false);
  $("workspaceId").value = state.config.workspaceId || "";
  $("gapSplit").value = state.config.gapSplit || "";
  $("minLen").value = state.config.minLen || "";
  $("maxLen").value = state.config.maxLen || "";
  $("minWords").value = state.config.minWords || "";
  $("maxWords").value = state.config.maxWords || "";
  syncTestRun(); syncThumbnailFields(); renderLanguage({ syncPaths: true });
  appendLog(launcherRuntime.backend === "real" ? "MAW launcher ready." : "[mock] Static browser demo mode enabled.");
  setStatus(t("ready"));
  // 在首帧可见前应用普通启动偏好。首次引导和显式的文件打开仍可接管导航。
  if (state.config.startupMedia) setMedia(state.config.startupMedia, { refreshOcrVideo: true });
  else if (state.config.startupPage === "workbench" && activePage === "transcribe") showPage("workbench");
  revealLauncher();
  initializeLauncherOnboarding();
  window.dispatchEvent(new CustomEvent("mawlauncherready"));
  initializeLauncherWorkflow();
  initializeLauncherProjects();
  initializeLauncherWorkbench();
  refreshStartupState();
}
