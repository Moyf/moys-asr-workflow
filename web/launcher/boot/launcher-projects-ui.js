// 工程页：本机历史由桌面后端保存，浏览器 mock 使用隔离的演示存储。
let launcherProjects = null;
function initializeLauncherProjects() {
  const $ = (id) => document.getElementById(id);
  let history = { enabled: true, entries: [] };
  let request = 0;
  let updating = false;
  const previewLimit = 4;
  let expanded = false;
  let manualPath = false;
  const visibleProjects = [];
  const menu = $("projectMenu");
  const service = $("serviceDialog");
  for (const panel of [menu, service]) {
    panel.querySelector(".project-close").addEventListener("click", () => panel.close());
  }
  function button(key, action) {
    const node = document.createElement("button");
    node.type = "button";
    node.className = "ghost small";
    node.textContent = t(key);
    node.addEventListener("click", action);
    return node;
  }
  function symbol(icon) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.classList.add("i");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#i-" + icon);
    svg.append(use);
    return svg;
  }
  function iconButton(key, icon, run) {
    const node = button(key, run);
    node.title = node.textContent;
    node.setAttribute("aria-label", node.textContent);
    node.textContent = "";
    node.classList.add("project-icon");
    node.append(symbol(icon));
    return node;
  }
  async function showFolder(entry) {
    const result = await bridge("open_containing_folder", { path: entry.path });
    if (!result.ok) $("recentProjectStatus").textContent = t("redesign_recent_error");
  }
  function projectActions(entry) {
    $("projectMenuTitle").textContent = entry.name || baseName(entry.path);
    $("projectMenuPath").textContent = entry.path;
    const actions = $("projectMenuActions");
    actions.replaceChildren();
    function add(key, icon, run) {
      const node = button(key, () => { menu.close(); run(); });
      node.prepend(symbol(icon));
      actions.append(node);
    }
    add("project_fill", "sliders", () => { setJsonPath(entry.path); expandServer(); });
    if (entry.exists) {
      add("redesign_use_toolbox", "tool", () => launcherRuntime.openToolbox(entry.path));
      add("project_folder", "folder", () => showFolder(entry));
    }
    add("redesign_remove_recent", "x", () => update({ action: "remove", path: entry.path }));
    menu.showModal();
  }
  $("projectChoose").addEventListener("click", () => expandServer());
  $("projectDrop").addEventListener("click", () => $("pickJson").click());
  $("jsonPath").addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || $("jsonPath").value.trim()) return;
    manualPath = false;
    renderServer();
    $("projectChoose").focus();
  });
  $("serviceSettings").addEventListener("click", () => {
    $("projectServiceTarget").textContent = $("jsonPath").value.trim() || t("open_blank_html");
    service.showModal();
  });
  $("manageHistory").addEventListener("click", () => openSettings("recentProjectsSettings", "recordRecentProjects"));
  function renderServer() {
    const running = state.serverRunning || Boolean(state.detectedServerUrl);
    const editorBusy = state.serverStarting || state.serverStopping || Boolean(state.webviewEditorRequestId);
    const status = $("projectServerState");
    const label = document.createElement("span");
    label.textContent = state.serverStarting ? SERVER_STARTING_TEXT[state.lang]
      : t(running ? "redesign_server_running" : state.webviewEditorRequestId ? "webview_editor_running" : "redesign_server_stopped");
    status.replaceChildren(label);
    status.classList.toggle("online", (running || Boolean(state.webviewEditorRequestId)) && !state.serverStarting);
    if (running && !state.serverStarting) {
      status.append(" · 127.0.0.1:" + currentServerPort());
      if (state.serverProjectPath) status.append(" · " + baseName(state.serverProjectPath));
    }
    for (const { path, badge, open } of visibleProjects) {
      const current = running && state.serverProjectPath === path;
      open.disabled = editorBusy;
      badge.hidden = !current;
      open.classList.toggle("primary", current);
      open.classList.toggle("ghost", !current);
    }
    const selected = Boolean($("jsonPath").value.trim());
    const showPath = selected || manualPath;
    $("projectChoose").hidden = $("projectDrop").hidden = showPath;
    $("projectChoose").setAttribute("aria-expanded", String(showPath));
    $("projectPathField").hidden = !showPath;
    $("serverMediaField").classList.toggle("project-media-idle", !selected);
    $("serverMediaField").title = selected ? "" : t("project_need_file");
    $("serverMediaPath").disabled = $("pickServerMedia").disabled = !selected;
    const blank = $("projectOpenBlank");
    blank.disabled = editorBusy;
    blank.querySelector("span").textContent = state.serverStarting && !selected
      ? SERVER_STARTING_TEXT[state.lang] : t("open_blank_html");
    $("projectOpenAgentEditor").hidden = selected;
    $("projectOpenSelectedAgent").hidden = !selected;
    $("projectStopServer").classList.toggle("hidden", !running);
    $("projectStopServer").disabled = state.serverStarting || state.serverStopping;
    $("projectOpenEditor").classList.toggle("hidden", !running);
    $("projectOpenEditor").disabled = state.serverStarting || state.serverStopping;
    $("projectOpenAgentEditor").disabled = state.serverStarting || state.serverStopping;
    $("projectOpenSelected").disabled = editorBusy || !selected;
    $("projectOpenSelectedAgent").disabled = state.serverStarting || state.serverStopping || !selected;
    $("projectOpenPortable").classList.toggle("hidden", state.config?.standaloneEditorSupported === false);
  }
  async function openProject(path, options) {
    if (state.serverStarting || state.serverStopping || state.webviewEditorRequestId) return;
    if (!path) manualPath = false;
    setJsonPath(path);
    await openServerEditor(options);
  }
  function render() {
    const query = $("recentProjectSearch").value.trim().toLocaleLowerCase();
    const entries = history.entries.filter((entry) => entry.path.toLocaleLowerCase().includes(query) || entry.name?.toLocaleLowerCase().includes(query));
    const list = $("recentProjectList"); list.replaceChildren();
    const limit = !query && entries.length > previewLimit;
    const showMore = $("showMoreProjects");
    showMore.hidden = !limit;
    showMore.setAttribute("aria-expanded", String(expanded));
    showMore.textContent = expanded ? t("project_less_rows") : t("project_more_rows").replace("{count}", entries.length);
    visibleProjects.length = 0;
    const today = new Date(), yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    const rows = limit && !expanded ? entries.slice(0, previewLimit) : entries;
    rows.forEach((entry) => {
      const row = document.createElement("article");
      row.className = entry.exists ? "recent-project-row" : "recent-project-row missing";
      const icon = symbol("doc");
      const meta = document.createElement("div"); meta.className = "recent-project-meta";
      const name = document.createElement("strong"); name.textContent = entry.name || baseName(entry.path); name.title = entry.path;
      const detail = document.createElement("p"); detail.className = "hint";
      const folder = entry.path.slice(0, Math.max(entry.path.lastIndexOf("/"), entry.path.lastIndexOf("\\")));
      const date = new Date(entry.openedAt);
      let when = "";
      if (!Number.isNaN(date.getTime())) {
        const locale = document.documentElement.lang;
        const day = date.toDateString();
        const relative = day === today.toDateString() ? "project_today" : day === yesterday.toDateString() ? "project_yesterday" : "";
        when = relative ? t(relative) + " " + date.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })
          : date.toLocaleDateString(locale, { month: "short", day: "numeric", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
      }
      detail.textContent = [entry.exists ? folder : t("redesign_project_missing"), when].filter(Boolean).join(" · ");
      detail.title = entry.path;
      const title = document.createElement("div");
      title.className = "recent-project-title";
      title.append(name);
      if (entry.isSample) {
        const sample = document.createElement("span");
        sample.className = "recent-project-active";
        sample.textContent = t("recent_project_sample_badge");
        title.append(sample);
      }
      meta.append(title, detail);
      const actions = document.createElement("div"); actions.className = "recent-project-actions";
      if (entry.exists) {
        const badge = document.createElement("span");
        badge.className = "recent-project-active";
        badge.textContent = t("redesign_project_editing");
        title.append(badge);
        const open = button("redesign_open_project", () => openProject(entry.path));
        visibleProjects.push({ path: entry.path, open, badge });
        actions.append(iconButton("project_folder", "folder", () => showFolder(entry)), open);
      } else {
        actions.append(button("redesign_relocate_project", async () => {
          const chosen = await bridge("choose_file", { kind: "json" });
          if (chosen.ok) await update({ action: "relocate", path: chosen.path, previousPath: entry.path });
        }));
        actions.append(iconButton("redesign_remove_recent", "x", () => update({ action: "remove", path: entry.path })));
      }
      const more = button("project_more", () => projectActions(entry));
      more.title = more.textContent;
      more.setAttribute("aria-label", more.textContent);
      more.setAttribute("aria-haspopup", "dialog");
      more.textContent = "•••";
      more.classList.add("project-more", "project-icon");
      actions.append(more);
      row.append(icon, meta, actions); list.append(row);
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
  $("showMoreProjects").addEventListener("click", () => { expanded = !expanded; render(); });
  $("recentProjectSearch").addEventListener("input", () => { expanded = false; render(); });
  $("recordRecentProjects").addEventListener("change", () => { void update({ action: "enabled", enabled: $("recordRecentProjects").checked }); });
  $("reopenLastProject").addEventListener("change", () => { void update({ action: "reopenLast", enabled: $("reopenLastProject").checked }); });
  if (state.config?.projectAssociation) {
    $("projectDefaults").classList.remove("hidden");
    $("projectDefaults").addEventListener("click", async () => {
      const result = await bridge("open_project_defaults");
      if (!result?.ok) showErrorNotice(t("project_defaults_failed"));
    });
  }
  $("clearRecentProjects").addEventListener("click", async () => { if (await confirmAction(t("redesign_clear_recent_confirm"))) await update({ action: "clear" }); });
  $("projectOpenEditor").addEventListener("click", () => {
    if (state.serverRunning || state.detectedServerUrl) {
      void openEditorWindow(state.detectedServerUrl || "http://127.0.0.1:" + currentServerPort() + "/?lang=" + state.langPreference);
    }
  });
  $("projectOpenAgentEditor").addEventListener("click", () => { service.close(); void openServerEditor({ allowBlank: true, agentPairing: true }); });
  $("projectStopServer").addEventListener("click", () => { void stopEditorServer(); });
  // A blur probe can change the form height before the click reaches Open.
  $("projectOpenSelected").addEventListener("mousedown", (event) => {
    if (event.button === 0 && document.activeElement === $("jsonPath")) event.preventDefault();
  });
  $("projectOpenSelected").addEventListener("click", () => { void openProject($("jsonPath").value.trim()); });
  $("projectOpenSelectedAgent").addEventListener("click", () => { service.close(); void openServerEditor({ agentPairing: true }); });
  $("projectOpenBlank").addEventListener("click", () => { void openProject("", { allowBlank: true }); });
  $("projectOpenPortable").addEventListener("click", async () => {
    if (state.config?.standaloneEditorSupported === false) return;
    service.close();
    const result = await bridge("open_blank_html");
    if (!result.ok) $("recentProjectStatus").textContent = errText(result.code, result.detail || result.error, result);
  });
  $("jsonPath").addEventListener("input", () => { manualPath = true; renderServer(); });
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
  launcherProjects = {
    load, renderServer,
    expandPath() { manualPath = true; renderServer(); },
    remember(path) { if (path && history.enabled) void update({ action: "remember", path }); },
  };
  launcherRuntime.rememberRecentProject = (path) => launcherProjects.remember(path);
}
