// 原型 v4 的工具导航、可见步骤和配置抽屉。移动真实面板，绝不克隆表单。
function createLauncherPostprocessUI({ steps, checkboxes, tools, panels, label, ready, isChecking, selectTool, switchOperation, render, persist, onClose }) {
  const $ = (id) => document.getElementById(id);
  const tr = (key) => launcherRuntime.translate(key);
  const storageKey = "maw.launcher.postprocess.visible_steps";
  const defaults = ["replace", "proofread", "resegment", "translate"];
  let pins = new Set(defaults);
  let hasPreference = false;
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (Array.isArray(saved)) { pins = new Set(saved.filter((id) => steps.includes(id))); hasPreference = true; }
  } catch (_) { /* 存储不可用时，本次会话仍可配置。 */ }
  let currentStep = "";
  let currentTool = "match";
  let currentOperation = "translate_zh";
  let lastTool = "match";
  let lastAI = "proofread";
  let returnFocus = null;
  let movedPanel = null;
  let panelHome = null;
  const nav = $("toolboxToolNav");
  const icons = { ocrTerms: "eye", match: "doc", replace: "text", ocr: "eye", timestamps: "clock", scriptAlignment: "text", ai_cleanup: "spark", combo: "spark", proofread: "check", resegment: "cut", translate: "language", custom: "text", burnSubtitle: "play", alignment: "mic", extractAudio: "music", waveform: "wave" };
  const slot = $("toolboxPanelSlot");
  const toolItems = [
    ["match", "toolboxMatchTab", "toolbox_match"],
    ["replace", "toolboxReplaceTab", "auto_step_replace"],
    ["ocr", "toolboxOcrTab", "auto_step_ocr"],
    ["timestamps", "toolboxTimestampsTab", "toolbox_timestamps"],
    ["llm", "toolboxComboTab", "toolbox_combo", "combo"],
    ["llm", "toolboxCleanupTab", "auto_step_cleanup", "ai_cleanup"],
    ["llm", "toolboxProofreadTab", "auto_step_proofread", "proofread"],
    ["llm", "toolboxResegmentTab", "auto_step_resegment", "resegment"],
    ["llm", "toolboxLlmTab", "auto_step_translate", "translate"],
    ["llm", "toolboxCustomTab", "toolbox_custom", "custom"],
    ["scriptAlignment", "toolboxScriptAlignmentTab", "toolbox_script_alignment"],
    ["burnSubtitle", "toolboxBurnSubtitleTab", "auto_step_burn"],
    ["alignment", "toolboxAlignmentTab", "toolbox_alignment"],
    ["extractAudio", "toolboxExtractAudioTab", "toolbox_extract_audio"],
    ["waveform", "toolboxWaveformTab", "toolbox_waveform"],
    ["ocrTerms", "toolboxOcrTermsTab", "terms_title"],
  ];
  toolItems.forEach(([tool, id, key, operation]) => {
    if (tool === "match" || tool === "scriptAlignment") {
      const heading = document.createElement("h3");
      heading.dataset.i18n = tool === "match" ? "toolbox_group_postprocess" : "toolbox_group_utilities";
      nav.append(heading);
    }
    const button = $(id) || document.createElement("button");
    button.id = id;
    button.type = "button";
    button.className = "toolbox-tab";
    button.dataset.tool = tool;
    if (operation) button.dataset.operation = operation;
    button.dataset.i18n = key;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", panels[tool]);
    nav.append(button);
  });
  const mode = $("postprocessMatchMode");
  const clean = $("postprocessCleanMarkdownSymbols");
  const choices = $("matchOptions").querySelectorAll("[data-match-mode]");
  function renderMatchOptions() {
    choices.forEach((choice) => {
      choice.setAttribute("aria-pressed", String(choice.dataset.matchMode === mode.value));
    });
    const label = tr(mode.value === "text" ? "toolbox_match_mode_text" : "match_script");
    $("matchSummary").textContent = clean.checked ? label + " · " + tr("match_clean") : label;
  }
  choices.forEach((choice) => choice.addEventListener("click", () => {
    mode.value = choice.dataset.matchMode;
    mode.dispatchEvent(new Event("change", { bubbles: true }));
  }));
  mode.addEventListener("change", renderMatchOptions);
  clean.addEventListener("input", renderMatchOptions);
  const compactNav = window.matchMedia("(max-width: 660px)");
  const orientNav = () => nav.setAttribute("aria-orientation", compactNav.matches ? "horizontal" : "vertical");
  compactNav.addEventListener("change", orientNav);
  orientNav();
  Object.values(panels).forEach((id) => slot.append($(id)));
  slot.before($("toolboxAudioTrackField"));
  $("postprocessTaskPrompt").closest(".toolbox-preset-prompt").classList.add("preset-collapsible");
  const promptBlock = $("postprocessTaskPrompt").closest(".toolbox-preset-prompt");
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.dataset.i18n = "redesign_builtin_prompt";
  details.append(summary);
  promptBlock.before(details);
  details.append(promptBlock);
  const llmPanel = $("toolboxLlmPanel");
  const toolHeading = $("toolHeading");
  const panelHints = new Map();
  for (const [tool, panel] of Object.entries(panels)) {
    const hint = $(panel).querySelector(":scope > .toolbox-panel-hint");
    if (hint) panelHints.set(tool, { hint, full: hint.dataset.i18n });
  }
  const titleRow = llmPanel.querySelector(".llm-title-row");
  llmPanel.setAttribute("aria-labelledby", "toolboxLlmTitle");
  $("postprocessPrompt").closest(".adv-group").querySelector("h3").classList.add("hidden");
  // 追加要求在前，内置提示词折叠放在后；两个入口移动同一组控件。
  details.before($("postprocessPrompt").closest(".field"));
  const targetField = document.createElement("div");
  targetField.className = "field";
  targetField.innerHTML = '<label for="toolboxTranslateTarget" data-i18n="auto_translate_target"></label><select id="toolboxTranslateTarget"><option value="zh" data-i18n="auto_translate_zh"></option><option value="en" data-i18n="auto_translate_en"></option></select>';
  $("postprocessTranslationOptions").prepend(targetField);
  $("toolboxTranslateTarget").addEventListener("change", () => {
    $("autoTranslateTarget").value = $("toolboxTranslateTarget").value;
    $("autoTranslateTarget").dispatchEvent(new Event("change", { bubbles: true }));
    switchOperation(`translate_${$("toolboxTranslateTarget").value}`);
  });
  const pinToggle = $("toolboxAutoAvailable");
  const footer = pinToggle.closest("label");
  const stepForTool = () => currentTool === "llm"
    ? ({ ai_cleanup: "cleanup", proofread: "proofread", resegment: "resegment", translate_zh: "translate", translate_en: "translate" }[currentOperation] || "")
    : ({ burnSubtitle: "burn" }[currentTool] || (steps.includes(currentTool) ? currentTool : ""));
  const visibleSteps = () => steps.filter((id) => pins.has(id));

  function savePins() {
    hasPreference = true;
    try { localStorage.setItem(storageKey, JSON.stringify(visibleSteps())); }
    catch (_) { launcherRuntime.appendLog(tr("redesign_local_memory_unavailable")); }
  }
  function restorePanel() {
    if (movedPanel && panelHome) panelHome.append(movedPanel);
    movedPanel = panelHome = null;
  }
  function close({ focus = true } = {}) {
    if (!currentStep) return;
    const sheet = $("postprocessSheet");
    sheet.classList.remove("open");
    $("postprocessScrim").classList.remove("open");
    const slide = focus && sheet.getAnimations().find(a => a.transitionProperty === "transform");
    if (!slide) return finishClose({focus});
    if (sheet.inert) return;
    sheet.inert = true;
    const finish = () => {
      sheet.inert = false;
      if (!sheet.classList.contains("open")) finishClose({focus});
    };
    slide.finished.then(finish, finish);
  }
  function finishClose({focus}) {
    if (!currentStep) return;
    restorePanel();
    currentStep = "";
    // class 切换而不是 display，让滑出动画可播完。
    $("postprocessSheet").classList.remove("open");
    $("postprocessScrim").classList.remove("open");
    document.querySelector("main.shell").inert = false;
    onClose();
    selectTool(currentTool);
    if (focus && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  }
  function renderSheet() {
    const visible = visibleSteps();
    const rail = $("postprocessSheetSteps");
    rail.replaceChildren();
    visible.forEach((id, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = id === currentStep ? "active" : "";
      button.setAttribute("aria-current", id === currentStep ? "step" : "false");
      const n = document.createElement("span"); n.className = "step-number"; n.textContent = String(index + 1);
      const text = document.createElement("span"); text.textContent = label(id);
      // 校验中的勾选可再次点击撤销，序号和读屏提示等确认通过再更新。
      if (!$(checkboxes[id]).checked || isChecking(id)) {
        button.classList.add("inactive");
        button.setAttribute("aria-description", tr("auto_status_disabled"));
      }
      button.append(n, text);
      button.addEventListener("click", () => open(id));
      rail.append(button);
    });
    $("postprocessSheetTitle").textContent = label(currentStep);
    $("postprocessSheetIndex").textContent = `${visible.indexOf(currentStep) + 1} / ${visible.length}`;
    $("postprocessSheetEnabled").checked = $(checkboxes[currentStep]).checked;
    $("postprocessSheetEnabled").disabled = $(checkboxes[currentStep]).disabled;
    $("postprocessSheetPrev").disabled = visible.indexOf(currentStep) <= 0;
    $("postprocessSheetNext").disabled = visible.indexOf(currentStep) >= visible.length - 1;
  }
  function open(id) {
    if (!steps.includes(id)) return;
    if (!currentStep) returnFocus = document.activeElement;
    restorePanel();
    if (!pins.has(id)) { pins.add(id); savePins(); }
    currentStep = id;
    selectTool(tools[id]);
    if (["cleanup", "proofread", "resegment", "translate"].includes(id)) {
      switchOperation(id === "cleanup" ? "ai_cleanup" : id === "translate" ? ($("autoTranslateTarget").value === "en" ? "translate_en" : "translate_zh") : id);
    }
    movedPanel = $(panels[tools[id]]);
    panelHome = movedPanel.parentElement;
    $("postprocessSheetBody").append(movedPanel);
    movedPanel.classList.remove("hidden");
    $("postprocessSheet").classList.add("open");
    $("postprocessScrim").classList.add("open");
    document.querySelector("main.shell").inert = true;
    render();
    renderSheet();
    const active = $("postprocessSheetSteps").querySelector(".active");
    active.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (![$("postprocessSheetPrev"), $("postprocessSheetNext")].includes(document.activeElement)) {
      active.focus({ preventScroll: true });
    }
    $("postprocessSheetBody").scrollTop = 0;
  }
  pinToggle.addEventListener("change", () => {
    const id = stepForTool();
    if (!id) return;
    if (pinToggle.checked) pins.add(id);
    else { pins.delete(id); $(checkboxes[id]).checked = false; }
    savePins(); render(); persist();
  });
  $("postprocessSheetClose").addEventListener("click", () => close());
  $("postprocessSheetDone").addEventListener("click", () => close());
  $("postprocessScrim").addEventListener("click", () => close());
  $("postprocessSheetEnabled").addEventListener("change", () => {
    const checkbox = $(checkboxes[currentStep]);
    checkbox.checked = $("postprocessSheetEnabled").checked;
    checkbox.dispatchEvent(new Event("change", { bubbles: true }));
    if (currentStep) renderSheet();
  });
  ["Prev", "Next"].forEach((direction) => $("postprocessSheet" + direction).addEventListener("click", () => {
    const visible = visibleSteps();
    const next = visible[visible.indexOf(currentStep) + (direction === "Prev" ? -1 : 1)];
    if (next) open(next);
  }));
  $("postprocessSheetToolbox").addEventListener("click", () => {
    const tool = tools[currentStep]; const operation = currentOperation;
    close({ focus: false }); launcherRuntime.openToolbox(); selectTool(tool);
    if (tool === "llm") switchOperation(operation);
    nav.querySelector(".toolbox-tab.active")?.focus();
  });
  $("autoPostprocessManage").addEventListener("click", () => {
    launcherRuntime.openToolbox();
    selectTool($("toolboxMatchTab").disabled ? "replace" : "match");
  });
  document.addEventListener("keydown", (event) => {
    if (!currentStep || document.querySelector("dialog[open], .modal:not(.hidden)")) return;
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key !== "Tab") return;
    const controls = [...$("postprocessSheet").querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]')].filter((node) => node.getClientRects().length);
    const first = controls[0]; const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  });
  window.addEventListener("mawpagechange", () => close({ focus: false }));

  function refresh() {
    const visible = visibleSteps();
    steps.forEach((id) => {
      const row = document.querySelector(`[data-auto-step-row="${id}"]`);
      row.classList.toggle("hidden", !pins.has(id));
      let number = row.querySelector(".auto-step-num");
      if (!number) { number = document.createElement("span"); number.className = "auto-step-num"; row.prepend(number); }
      number.textContent = String(visible.indexOf(id) + 1);
      const name = row.querySelector(".auto-step-name");
      if (["cleanup", "proofread", "resegment", "translate"].includes(id) && name && !row.querySelector(".auto-step-badge")) {
        const badge = document.createElement("span"); badge.className = "auto-step-badge"; badge.textContent = "LLM";
        name.append(badge);
      }
      const configure = row.querySelector("button");
      configure.textContent = tr(ready(id) ? "auto_configure" : "redesign_go_configure");
      configure.classList.toggle("needs-config", !ready(id));
    });
    renderMatchOptions();
    const ai = currentTool === "llm";
    $("toolboxPanel").classList.toggle("ai-active", ai);
    $("workspaceHeading").textContent = tr(ai ? "ai_workspace" : "toolbox_title");
    nav.parentElement.querySelector(".toolbox-compare-row").classList.toggle("hidden", ai);
    syncNavHighlight();
    nav.querySelectorAll("[data-i18n]").forEach((node) => { node.textContent = tr(node.dataset.i18n); });
    nav.querySelectorAll(".toolbox-tab").forEach((button) => {
      const operation = button.dataset.operation;
      button.classList.toggle("off-workspace", Boolean(operation) !== ai);
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.classList.add("i"); icon.setAttribute("aria-hidden", "true");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", `#i-${icons[operation || button.dataset.tool] || "tool"}`); icon.append(use); button.prepend(icon);
      const active = button.dataset.tool === currentTool && (!operation || (operation === "translate" ? currentOperation.startsWith("translate_") : operation === currentOperation));
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      const id = operation ? ({ ai_cleanup: "cleanup", translate: "translate" }[operation] || operation) : ({ burnSubtitle: "burn" }[button.dataset.tool] || button.dataset.tool);
      if (active) {
        toolHeading.textContent = tr(button.dataset.i18n);
        // 标题旁只放当前工具的短说明。切换工具或进入转写抽屉时归还原说明。
        for (const [tool, { hint, full }] of panelHints) {
          const inline = !currentStep && tool === currentTool;
          const description = tool === "llm" && currentOperation === "resegment" ? "resegment_hint" : full;
          if (inline) {
            if (hint.previousElementSibling !== toolHeading) toolHeading.after(hint);
            hint.dataset.i18n = ai ? `ai_hint_${id}` : `tool_hint_${tool}`;
            hint.dataset.title = tr(description);
          } else if (hint.parentElement !== $(panels[tool])) {
            if (tool === "llm") titleRow.after(hint);
            else $(panels[tool]).prepend(hint);
            hint.dataset.i18n = description;
            delete hint.dataset.title;
          } else continue;
          hint.textContent = tr(hint.dataset.i18n);
        }
      }
      if (steps.includes(id) && pins.has(id)) {
        const mark = document.createElement("span");
        mark.className = "step-bookmark";
        mark.setAttribute("aria-hidden", "true");
        button.append(mark);
        button.setAttribute("aria-description", tr("redesign_auto_available"));
      } else {
        button.removeAttribute("aria-description");
      }
    });
    $("autoPostprocessHiddenCount").textContent = tr("redesign_hidden_steps").replace("{count}", String(steps.length - visible.length));
    const id = stepForTool();
    footer.classList.toggle("hidden", !id || Boolean(currentStep));
    pinToggle.checked = pins.has(id);
    $("toolboxPanel").classList.toggle("ocr-active", currentTool === "ocr");
    $("toolboxLlmTitle").textContent = currentOperation === "combo" ? tr("toolbox_combo") : currentOperation === "custom" ? tr("toolbox_custom") : label(({ ai_cleanup: "cleanup", translate_zh: "translate", translate_en: "translate" }[currentOperation] || currentOperation));
    const target = $("toolboxTranslateTarget");
    const unavailable = $("autoTranslateTarget").querySelector("[data-unsupported]");
    const previous = target.querySelector("[data-unsupported]");
    if (previous?.value !== unavailable?.value) {
      previous?.remove();
      if (unavailable) target.add(unavailable.cloneNode(true));
    }
    target.value = $("autoTranslateTarget").value;
    summary.textContent = tr("redesign_builtin_prompt");
    footer.dataset.title = pinToggle.dataset.title = tr("auto_visibility_hint");
    pinToggle.setAttribute("aria-description", footer.dataset.title);
    targetField.querySelector("label").textContent = tr("auto_translate_target");
    targetField.querySelectorAll("option").forEach((node) => { node.textContent = tr(node.dataset.i18n); });
    if (currentStep) renderSheet();
  }
  return {
    open, close, refresh,
    isVisible: (id) => pins.has(id),
    initialize(plan) {
      // 升级时保留旧计划已开启的步骤，不能悄悄停用用户已有流水线。
      if (!hasPreference) (plan.steps || []).filter((step) => step.enabled).forEach((step) => pins.add(step.id));
      steps.forEach((id) => { if (!pins.has(id)) $(checkboxes[id]).checked = false; });
      refresh();
    },
    lastTool: () => lastTool === "match" && $("toolboxMatchTab").disabled ? "replace" : lastTool,
    // 翻译方向与转写抽屉共用，返回时按当前方向恢复对应的模型和提示词。
    lastAI: () => lastAI.startsWith("translate_") ? `translate_${$("autoTranslateTarget").value}` : lastAI,
    select(tool, operation) {
      currentTool = tool;
      currentOperation = operation;
      // 配置抽屉复用真实面板，浏览步骤时不覆盖主导航的选择。
      if (!currentStep && launcherRuntime.getActivePage() === "toolbox") {
        if (tool === "llm") lastAI = operation;
        else lastTool = tool;
      }
      refresh();
      // 窄屏两组工具共用横向滚动条，切回时让已选项重新进入视口。
      if (compactNav.matches && !currentStep && launcherRuntime.getActivePage() === "toolbox") {
        nav.querySelector(".toolbox-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
      }
    },
  };
}
