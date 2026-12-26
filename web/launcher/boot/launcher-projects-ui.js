// 工程页：本机历史由桌面后端保存，浏览器 mock 使用隔离的演示存储。
let launcherProjects = null;
function initializeLauncherProjects() {
  const $ = (id) => document.getElementById(id);
  let history = { enabled: true, entries: [] };
  let request = 0;
  let updating = false;
  const dialog = $("projectDialog");
  const menu = $("projectMenu");
  const service = $("serviceDialog");
  for (const panel of [dialog, menu, service]) {
    panel.querySelector(".project-close").addEventListener("click", () => panel.close());
    // Older desktop WebViews lack native light dismissal.
    if (!("closedBy" in panel)) {
      let pressedOutside = false;
      const outside = (event) => {
        const r = panel.getBoundingClientRect();
        return event.target === panel && (event.clientX < r.left || event.clientX >= r.right || event.clientY < r.top || event.clientY >= r.bottom);
      };
      panel.addEventListener("pointerdown", (e) => { pressedOutside = e.button === 0 && outside(e); });
      panel.addEventListener("click", (e) => {
        if (pressedOutside && outside(e)) panel.close();
        pressedOutside = false;
      });
    }
  }
  function button(key, action) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "ghost small";
    node.textContent = t(key);
    node.addEventListener("click", action);
    return node;
  }
  function projectActions(entry) {
    $("projectMenuTitle").textContent = entry.name || baseName(entry.path);
    $("projectMenuPath").textContent = entry.path;
    const actions = $("projectMenuActions");
    actions.replaceChildren();
    function add(key, icon, run) {
      const node = button(key, () => { menu.close(); run(); });
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.classList.add("i");
      svg.setAttribute("aria-hidden", "true");
      const use = document.createElementNS(svg.namespaceURI, "use");
      use.setAttribute("href", `#i-${icon}`);
      svg.append(use);
      node.prepend(svg);
      actions.append(node);
    }
    add("project_fill", "sliders", () => { setJsonPath(entry.path); expandServer(); });
    if (entry.exists) {
      add("redesign_use_toolbox", "tool", () => launcherRuntime.openToolbox(entry.path));
      add("project_folder", "folder", async () => {
        const result = await bridge("open_containing_folder", { path: entry.path });
        if (!result.ok) $("recentProjectStatus").textContent = t("redesign_recent_error");
      });
    }
    add("redesign_remove_recent", "x", () => update({ action: "remove", path: entry.path }));
    menu.showModal();
  }
  $("projectChoose").addEventListener("click", () => expandServer());
  $("serviceSettings").addEventListener("click", () => service.showModal());
  $("manageHistory").addEventListener("click", () => openSettings("recentProjectsSettings", "recordRecentProjects"));
  function renderServer() {
    const running = state.serverRunning || Boolean(state.detectedServerUrl);
    $("projectServerState").textContent = state.serverStarting ? SERVER_STARTING_TEXT[state.lang]
      : running ? `${t("redesign_server_running")} · 127.0.0.1:${currentServerPort()}${state.serverProjectPath ? ` · ${baseName(state.serverProjectPath)}` : ""}` : t("redesign_server_stopped");
    $("projectStopServer").classList.toggle("hidden", !running);
    $("projectStopServer").disabled = state.serverStarting || state.serverStopping;
    $("projectOpenEditor").classList.toggle("hidden", !running && !$("jsonPath").value.trim());
    $("projectOpenEditor").disabled = state.serverStarting;
    $("projectOpenAgentEditor").disabled = state.serverStarting || state.serverStopping;
    $("projectOpenSelected").disabled = state.serverStarting || !$("jsonPath").value.trim();
    $("projectOpenSelectedAgent").disabled = $("projectOpenSelected").disabled || state.serverStopping;
    $("projectOpenPortable").classList.toggle("hidden", state.config?.standaloneEditorSupported === false);
  }
  async function openProject(path, options) {
    if (state.serverStarting) return;
    setJsonPath(path);
    await openServerEditor(options);
  }
  function render() {
    const query = $("recentProjectSearch").value.trim().toLocaleLowerCase();
    const entries = history.entries.filter((entry) => entry.path.toLocaleLowerCase().includes(query) || entry.name?.toLocaleLowerCase().includes(query));
    const list = $("recentProjectList"); list.replaceChildren();
    $("projectCount").textContent = String(entries.length);
    entries.forEach((entry) => {
      const row = document.createElement("article"); row.className = `recent-project-row${entry.exists ? "" : " missing"}`;
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg"); icon.classList.add("i"); icon.setAttribute("aria-hidden", "true");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use"); use.setAttribute("href", "#i-doc"); icon.append(use);
      const meta = document.createElement("div"); meta.className = "recent-project-meta";
      const name = document.createElement("strong"); name.textContent = entry.name || baseName(entry.path); name.title = entry.path;
      const detail = document.createElement("p"); detail.className = "hint";
      detail.textContent = entry.path.slice(0, Math.max(entry.path.lastIndexOf("/"), entry.path.lastIndexOf("\\")));
      detail.title = entry.path;
      const time = document.createElement("span");
      time.className = "hint project-time";
      const date = new Date(entry.openedAt);
      if (!entry.exists) time.textContent = t("redesign_project_missing");
      else if (!Number.isNaN(date.getTime())) {
        const today = date.toDateString() === new Date().toDateString();
        const locale = document.documentElement.lang;
        time.textContent = today ? date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" }) : date.toLocaleDateString(locale);
        time.title = date.toLocaleString(locale);
      }
      meta.append(name, detail);
      if (state.serverRunning && state.serverProjectPath === entry.path) { const active = document.createElement("span"); active.className = "recent-project-active"; active.textContent = t("redesign_project_editing"); name.append(" ", active); }
      const actions = document.createElement("div"); actions.className = "recent-project-actions";
      if (entry.exists) {
        actions.append(button("redesign_open_project", () => openProject(entry.path)));
      } else {
        actions.append(button("redesign_relocate_project", async () => {
          const chosen = await bridge("choose_file", { kind: "json" });
          if (chosen.ok) await update({ action: "relocate", path: chosen.path, previousPath: entry.path });
        }));
      }
      const more = button("project_more", () => projectActions(entry));
      more.title = more.textContent;
      more.setAttribute("aria-label", more.textContent);
      more.setAttribute("aria-haspopup", "dialog");
      more.textContent = "•••";
      more.classList.add("project-more");
      actions.append(more);
      row.append(icon, meta, time, actions); list.append(row);
    });
    $("recentProjectEmpty").classList.toggle("hidden", entries.length > 0);
    $("recentProjectEmpty").textContent = t(query ? "redesign_no_search_results" : history.enabled ? "redesign_no_recent_projects" : "project_off");
    $("recordRecentProjects").checked = history.enabled;
    $("recordRecentProjects").disabled = updating;
    const resume = $("reopenLastProject");
    resume.disabled = updating || !history.enabled;
    resume.checked = history.enabled && history.reopenLast !== false;
    $("reopenLastProjectHint").textContent = t(!history.enabled ? "project_resume_disabled"
      : resume.checked ? "project_resume_on" : "project_resume_off");
    $("clearRecentProjects").disabled = updating || !history.entries.length;
    renderServer();
  }
  function syncWorkbench(result) {
    if (typeof renderWorkbenchRecent === "function") {
      renderWorkbenchRecent(result?.ok && result.enabled !== false && Array.isArray(result.entries) ? result.entries : [], result?.lastEditedPath);
    }
  }
  async function load() {
    const token = ++request;
    const result = await bridge("get_recent_projects").catch(() => ({ ok: false }));
    if (token !== request) return result;
    syncWorkbench(result);
    if (result.ok && Array.isArray(result.entries)) history = result;
    else $("recentProjectStatus").textContent = t("redesign_recent_error");
    updating = false; render();
    return result;
  }
  async function update(payload) {
    const token = ++request;
    updating = true; render();
    const result = await bridge("update_recent_projects", payload).catch(() => ({ ok: false }));
    if (token !== request) return result;
    syncWorkbench(result);
    updating = false;
    if (result.ok && Array.isArray(result.entries)) { history = result; $("recentProjectStatus").textContent = ""; }
    else $("recentProjectStatus").textContent = t("redesign_recent_error");
    render(); return result;
  }
  $("recentProjectSearch").addEventListener("input", render);
  $("recordRecentProjects").addEventListener("change", () => { void update({ action: "enabled", enabled: $("recordRecentProjects").checked }); });
  $("reopenLastProject").addEventListener("change", () => { void update({ action: "reopenLast", enabled: $("reopenLastProject").checked }); });
  $("clearRecentProjects").addEventListener("click", async () => { if (await confirmAction(t("redesign_clear_recent_confirm"))) await update({ action: "clear" }); });
  $("projectOpenEditor").addEventListener("click", () => { void openServerEditor({ allowBlank: state.serverRunning || Boolean(state.detectedServerUrl) }); });
  $("projectOpenAgentEditor").addEventListener("click", () => { void openServerEditor({ allowBlank: true, agentPairing: true }); });
  $("projectStopServer").addEventListener("click", () => { void stopEditorServer(); });
  // Let Open perform the media check. A blur check on pointer-down can resize
  // the dialog and move the button away before the click is delivered.
  for (const id of ["projectOpenSelected", "projectOpenSelectedAgent"]) {
    $(id).addEventListener("mousedown", (event) => {
      if (event.button === 0 && document.activeElement === $("jsonPath")) event.preventDefault();
    });
  }
  $("projectOpenSelected").addEventListener("click", () => { dialog.close(); void openProject($("jsonPath").value.trim()); });
  $("projectOpenSelectedAgent").addEventListener("click", () => { dialog.close(); void openServerEditor({ agentPairing: true }); });
  $("projectOpenBlank").addEventListener("click", () => { void openProject("", { allowBlank: true }); });
  $("projectOpenPortable").addEventListener("click", async () => {
    if (state.config?.standaloneEditorSupported === false) return;
    service.close();
    const result = await bridge("open_blank_html");
    if (!result.ok) $("recentProjectStatus").textContent = errText(result.code, result.detail || result.error);
  });
  $("jsonPath").addEventListener("input", renderServer);
  $("jsonPath").addEventListener("change", renderServer);
  const aboutVersion = String(state.config?.appVersion || $("appVersion").textContent).replace(/^v/, "");
  $("aboutAppVersion").textContent = aboutVersion ? "v" + aboutVersion : "";
  $("aboutTutorial").addEventListener("click", () => $("tutorialVideoLink").click());
  $("aboutSupport").addEventListener("click", () => $("supportLink").click());
  $("aboutGithub").addEventListener("click", () => $("homeLink").click());
  $("aboutGuide").addEventListener("click", () => $("helpGuide").click());
  window.addEventListener("mawpagechange", (event) => { if (["projects", "settings"].includes(event.detail.page)) void load(); });
  if (state.config?.webviewEditor) {
    window.addEventListener("focus", () => { if (activePage === "projects" && !updating) void load(); });
  }
  const previousLanguageChanged = launcherRuntime.onLanguageChanged;
  launcherRuntime.onLanguageChanged = () => { previousLanguageChanged?.(); render(); };
  launcherProjects = { load, renderServer, remember(path) { if (path && history.enabled) void update({ action: "remember", path }); } };
  launcherRuntime.rememberRecentProject = (path) => launcherProjects.remember(path);
}
