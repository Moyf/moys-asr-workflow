// The first-run page and Help share one flow. Keep the draft separate from
// the transcription form until the selected service accepts the key.
function initializeLauncherOnboarding() {
  const guide = $("pageOnboarding");
  const entry = $("helpOnboarding");
  const icon = k => `<svg class="i" aria-hidden="true"><use href="#i-${k}"></use></svg>`;
  const compass = entry.querySelector("svg").outerHTML;
  const next = `<span class="guide-arrow">${icon("back")}</span>`;
  const cardArt = kind => {
    const bars = [6, 14, 9, 26, 16, 36, 48, 22, 8, 19, 38, 60, 44, 15, 23, 30, 12, 7, 18, 11];
    const track = kind === "asr"
      ? bars.map((h, i) => `<rect x="${i * 6 + 4}" y="${39 - h / 2}" width="3" height="${h}" rx="1.5" opacity="${i < 12 ? 1 : 0.42}"/>`).join("")
      : '<g opacity=".48"><rect x="4" y="20" width="32" height="14" rx="3"/><rect x="40" y="20" width="50" height="14" rx="3"/><rect x="94" y="20" width="27" height="14" rx="3"/></g><rect x="4" y="39" width="53" height="16" rx="3"/><rect x="61" y="39" width="60" height="16" opacity=".4" rx="3"/><path d="M48 7h12l-5 7v52h-2V14z"/>';
    return `<svg class="guide-art" viewBox="0 0 125 78" fill="currentColor" aria-hidden="true">${track}</svg>`;
  };
  const hero = (action, title, body, cta) => `<button class="guide-hero" data-go="${action}">${cardArt(action)}
    <strong>${title}</strong><span>${body}</span><b>${cta}${next}</b></button>`;
  const item = (action, glyph, title, detail) => `<button class="guide-item" data-go="${action}">
    ${icon(glyph)}<span><strong>${title}</strong><small>${detail}</small></span>${next}</button>`;
  let step = "home";
  let from = "transcribe";
  let previousSettingsTarget;
  let draft = {};
  let pending = false;
  let generation = 0;
  const active = () => activePage === "onboarding";
  // Never send an official key to a previously configured relay. A custom
  // endpoint, OpenRouter and local models use the full recognition form.
  const officialBase = "https://api.openai.com/v1";
  const cloud = () => state.config.providers.filter(p =>
    p.requiresApiKey !== false && p.keyUrl && p.models.length &&
    (p.id !== "openai" || (state.config.openaiBaseUrl || officialBase).replace(/\/$/, "") === officialBase));
  const selected = () => cloud().find(p => p.id === draft.provider);
  const models = () => selected().models.filter(m => draft.provider !== "openai" ||
    (OPENAI_ASR_OFFICIAL_MODEL_IDS.has(m.id) && !m.id.startsWith("whisper-large-")));
  const model = () => models().find(m => m.id === draft.model) || models()[0];
  const languages = () => {
    const p = selected(), m = model();
    if (p.supportsLanguage === false) return [];
    const all = m.languages?.length ? m.languages : p.languages || [];
    return all.filter(o => !o.id || state.config.showRareLangs || !p.commonLanguages?.length || p.commonLanguages.includes(o.id));
  };
  const label = (key, value) => localizedSelectLabel(key, value);
  const fill = (id, key, items, wanted) => {
    const el = $(id);
    el.replaceChildren(...items.map(item => new Option(label(key, item), item.id)));
    el.value = wanted;
    if (el.selectedIndex < 0 && items.length) el.selectedIndex = 0;
    return el.value;
  };
  function startDraft(providerId) {
    const p = cloud().find(v => v.id === providerId) || cloud()[0];
    const same = $("provider").value === p.id;
    draft = {
      batch: draft.batch, quick: draft.quick, provider: p.id,
      model: same ? $("model").value : "",
      lang: same ? $("language").value : "",
      region: $("region").value || state.config.region || "beijing",
      workspace: $("workspaceId").value.trim(),
    };
    draft.model = model().id;
  }

  function open() {
    if (pending) return;
    if (!active()) {
      from = activePage;
      // Opening Settings again inside this guide temporarily changes its Back target.
      if (from === "settings") previousSettingsTarget = settingsReturnPage;
    }
    draft = { batch: from === "batch" };
    showPage("onboarding");
    render("home");
  }

  function leave() {
    if (from === "settings") settingsReturnPage = previousSettingsTarget;
    showPage(from);
    $("helpButton").focus({ preventScroll: true });
  }

  const secondary = (action, title) => `<button type="button" class="ghost" data-go="${action}">${title}</button>`;
  const primary = (action, title) => `<button type="button" class="primary" data-go="${action}">${title}${action === "console" ? "" : next}</button>`;
  const title = (heading, sub) => `<h1 id="guideTitle" tabindex="-1">${heading}</h1><p class="guide-lead">${sub}</p>`;
  const section = (heading, contents) => `<h2>${heading}</h2><div class="guide-list">${contents}</div>`;
  const group = (heading, contents) => `<div class="field">
    <h3 id="guideTaskLabel" class="guide-label">${heading}</h3>
    <div id="guideTask" class="choices" role="group" aria-labelledby="guideTaskLabel">${contents}</div>
  </div>`;
  const choice = (action, caption, on) => `<button data-go="${action}" aria-pressed="${on}">${caption}</button>`;
  const field = (id, caption) => `<div><label for="${id}">${caption}</label><select id="${id}"></select></div>`;
  const row = (caption, id) => `<div class="guide-kv"><span>${caption}</span><b id="${id}"></b></div>`;
  const footer = (back, action, caption) => `<div class="guide-actions">${secondary(back, t("guide_back"))}${primary(action, caption)}</div>`;
  const steps = () => `<ol class="guide-progress" aria-label="${t("guide_progress")}">${[t("guide_recognition"), t("guide_connect"), t("guide_ready")].map((v, i) => {
    const n = ["asr", "key", "ready"].indexOf(step);
    return `<li ${i === n ? 'aria-current="step"' : i < n ? 'class="complete"' : ""}><span>${i < n ? icon("check") : i + 1}</span>${v}</li>`;
  }).join("")}</ol>`;
  function home() {
    const quickStart = cloud().some(p => p.id === "qwen");
    const welcome = quickStart ? `<section class="guide-welcome">
      <div><h1>${t("welcome_title")}</h1><p>${t("welcome_path")}</p>
      ${primary("quick", t("welcome_cta"))}</div>
      <svg class="welcome-track" viewBox="0 0 254 128" fill="currentColor" aria-hidden="true">
        <path opacity=".45" stroke="currentColor" stroke-dasharray="1 11" stroke-width="6" d="M5 13h246"/>
        <g opacity=".18"><rect x="5" y="77" width="64" height="31" rx="6"/><rect x="157" y="77" width="92" height="31" rx="6"/></g>
        <rect x="75" y="77" width="76" height="31" rx="6"/>
        <path d="M16 92h24m7 0h10m111 0h16m7 0h45" stroke="currentColor" stroke-width="4" stroke-linecap="round" opacity=".65"/>
        <path d="M87 92h15m8 0h28" stroke="var(--bg-panel)" stroke-width="4" stroke-linecap="round"/>
        ${[5,12,20,10,26,37,28,11,8,16,5,8,17,35,24,42,29,11,23,36,16,7,9,19,13,5,14,11,23,41,29,14,7,14,30,19,8,12,6,10,5].map((h,i) =>
          `<rect x="${5+i*6}" y="${46-h/2}" width="3" height="${h}" rx="1.5" opacity="${i<18 ? 1 : .45}"/>`).join("")}
        <path d="M106 6h14v7l-6 6v103h-2V19l-6-6z"/>
      </svg></section>
      <h2 id="guideTitle" tabindex="-1">${t("guide_start")}</h2>` : title(t("guide_start"), t("guide_intro"));
    return welcome +
      `<div class="guide-heroes">${hero("asr", t("guide_transcribe"), t("guide_transcribe_hint"), t("guide_configure"))}
       ${hero("edit", t("guide_editor"), t("guide_editor_hint"), t("guide_choose_entry"))}</div>` +
      section(t("guide_more"), [
        item("align", "mic", t("guide_match"), t("guide_match_hint")),
        item("burn", "play", t("guide_burn"), t("guide_burn_hint")),
        item("translate", "language", t("guide_translate"), t("guide_translate_hint"))
      ].join("")) + (quickStart ? `<p class="guide-help">${t("guide_intro")}</p>` : "");
  }
  function editor() {
    return title(t("guide_open_editor"), t("guide_no_key")) +
      `<div class="guide-list">${item("project", "folder", t("guide_open_existing"), t("guide_open_existing_hint"))}
      ${item("blank", "doc", t("guide_blank"), t("guide_blank_hint"))}
      ${item("recent", "clock", t("guide_recent"), t("guide_recent_hint"))}</div>
      <div class="guide-actions">${secondary("home", t("guide_back_home"))}</div>`;
  }
  function settings() {
    if (draft.quick) return title(t("guide_speech"), t("welcome_defaults")) +
      `<div class="guide-panel"><div class="guide-pair">${field("guideModel", t("guide_model"))}${field("guideLanguage", t("guide_audio"))}</div>
      <div class="guide-check" role="status" id="guideTools"></div>
      <p class="guide-help">${t("guide_paid")}</p>
      <p class="guide-help">${t("welcome_local")}</p>
      ${footer("home", "key", t("guide_next"))}</div>`;
    return title(t("guide_speech"), t("guide_defaults")) +
      `<div class="guide-panel">${group(t("guide_task"), choice("single", t("guide_single"), !draft.batch) + choice("batch", t("guide_batch"), draft.batch))}
      <div class="guide-pair">${field("guideProvider", t("guide_service"))}${field("guideLanguage", t("guide_audio"))}</div>
      <div class="guide-model">${field("guideModel", t("guide_model"))}</div>
      <p class="guide-help" id="guideModelNote"></p>
      <div class="guide-linkline"><button class="inline-link" data-go="advanced">${t("guide_other_model")}${next}</button></div>
      ${footer("home", "key", t("guide_next"))}</div>`;
  }
  function syncSettings() {
    if (!draft.quick) draft.provider = fill("guideProvider", "provider", cloud(), draft.provider);
    draft.model = fill("guideModel", "model", models(), draft.model);
    const options = languages();
    if (!options.some(o => !o.id)) options.unshift({ id: "", label: t("guide_auto") });
    draft.lang = fill("guideLanguage", "language", options, draft.lang);
    $("guideLanguage").disabled = selected().supportsLanguage === false;
    if ($("guideModelNote")) $("guideModelNote").textContent = t("guide_paid");
  }
  async function checkTools() {
    const box = $("guideTools");
    if (!box) return;
    box.textContent = "FFmpeg · ffprobe …";
    const pick = guide.querySelector('[data-go="pick"]');
    if (pick) pick.disabled = true;
    let tools;
    try { tools = await bridge("check_ffmpeg"); } catch { tools = null; }
    if (box !== $("guideTools") || !active()) return;
    const ready = tools?.ok && tools.found;
    box.classList.toggle("missing", !ready);
    box.innerHTML = ready ? icon("check") + t("welcome_tools")
      : `<span>${t("ffmpeg_missing")} · ${t("ffmpeg_need")}</span>${secondary("tools", t("welcome_repair"))}`;
    if (pick) pick.disabled = !ready;
  }
  function key() {
    const q = draft.provider === "qwen";
    return title(t("guide_connect_title"), t("guide_connect_hint")) +
      `<div class="guide-panel"><div class="guide-provider">${icon("mic")}<strong id="guideProviderName"></strong><span id="guideModelName"></span></div>
      ${draft.quick ? `<ol class="guide-key-steps"><li>${t("welcome_account")}</li><li>${t("welcome_region")}</li><li>${t("welcome_copy")}</li></ol>` : ""}
      <div class="guide-key"><div><label for="guideKey">API Key</label><button class="inline-link" data-go="obtain">${t("guide_key_help")}</button></div>
      <div class="guide-key-row">
        <input type="password" id="guideKey" autocomplete="off" spellcheck="false" aria-describedby="guideKeyHelp guideStatus">
        <button type="button" class="ghost" data-go="get-key">${t("guide_get_key")}</button>
      </div>
      <p class="guide-help" id="guideKeyHelp"></p></div>
      ${q ? `<details id="guideAdvanced"${draft.region === "singapore" ? " open" : ""}><summary>${t("advanced")}</summary>
       <div class="guide-pair">${field("guideRegion", t("guide_region"))}
       <div><label for="guideWorkspace">${t("guide_workspace")} <small id="guideRequired"></small></label>
       <input id="guideWorkspace" type="text" autocomplete="off" spellcheck="false" aria-describedby="guideStatus" placeholder="${t("guide_workspace_hint")}"></div></div></details>` : ""}
      <div id="guideStatus" role="status" aria-live="polite"></div>
      ${footer("asr", "probe", t("guide_test"))}</div>`;
  }
  function ready() {
    if (draft.quick) return title(t("welcome_saved"), t("welcome_output")) +
      `<div class="guide-panel"><div class="guide-success">${icon("check")}${t("guide_verified")}</div>
      ${row(t("guide_service_summary"), "guideProviderName")}${row(t("guide_model_summary"), "guideModelName")}
      ${row(t("guide_audio"), "guideLanguageName")}
      <div class="guide-check" role="status" id="guideTools"></div>
      <p class="guide-help" id="guideResult"></p>
      <div class="guide-actions">${secondary("finish", t("guide_go_single"))}${primary("pick", t("welcome_pick"))}</div></div>`;
    return title(t("guide_done"), t("guide_done_hint")) +
      `<div class="guide-panel"><div class="guide-success">${icon("check")}${t("guide_verified")}</div>
      ${row(t("guide_service_summary"), "guideProviderName")}${row(t("guide_model_summary"), "guideModelName")}${row(t("guide_audio"), "guideLanguageName")}
      ${row(t("guide_task"), "guideModeName")}
      <p class="guide-help" id="guideResult"></p>
      ${footer("key", "finish", draft.batch ? t("guide_go_batch") : t("guide_go_single"))}</div>`;
  }
  function render(to) {
    step = to; guide.lang = state.lang;
    const flow = ["asr", "key", "ready"].includes(step);
    const content = { home, edit: editor, asr: settings, key, ready }[step]();
    guide.innerHTML = `<div class="page-scroll"><div class="guide-wrap">
       <div class="guide-head"><span>${compass}${t("help_onboarding")}</span><button class="ghost small" data-go="skip">${t("guide_exit")}${icon("x")}</button></div>
       <div class="guide-content ${flow ? "flow" : ""}">${flow ? steps() : ""}${content}</div></div></div>`;
    if (step === "asr") syncSettings();
    if (step === "key" || step === "ready") {
      $("guideProviderName").textContent = label("provider", selected());
      $("guideModelName").textContent = label("model", model());
    }
    if (step === "key") {
      if ($("guideRegion")) {
        draft.region = fill("guideRegion", "region", selected().regions, draft.region);
        for (const o of $("guideRegion").options) o.textContent = o.textContent.split(/[（(]/)[0].trim();
        $("guideWorkspace").value = draft.workspace; syncRegion();
      }
      const saved = selected().apiKey;
      $("guideKey").placeholder = saved
        ? t("guide_saved_key")
        : t("guide_paste_key");
      if (launcherRuntime.backend === "mock") {
        $("guideKey").readOnly = true;
        $("guideKeyHelp").textContent = t("key_probe_demo");
      } else {
        $("guideKeyHelp").textContent = draft.provider === "openai"
          ? t("guide_official")
          : t("guide_test_hint");
      }
    }
    if (step === "ready") {
      $("guideResult").textContent = draft.warning
        ? t("guide_prefs_error")
        : draft.code === "probe_success"
          ? t("guide_test_scope")
          : keyProbeMessage(draft.provider, draft.code);
      $("guideLanguageName").textContent = $("language").selectedOptions[0]?.textContent || t("guide_auto");
      if (!draft.quick) $("guideModeName").textContent = draft.batch ? t("guide_batch") : t("guide_single");
    }
    if ($("guideTools")) void checkTools();
    $("guideTitle").focus({ preventScroll: true });
  }
  function syncRegion() {
    const required = draft.region === "singapore";
    $("guideRequired").textContent = required ? t("guide_required") : t("guide_optional");
    $("guideWorkspace").required = required;
  }
  function status(msg, error = false) {
    const el = $("guideStatus");
    el.textContent = msg; el.classList.toggle("bad", error);
  }
  function obtain() {
    const box = document.createElement("dialog");
    box.className = "guide-dialog"; box.setAttribute("aria-labelledby", "guideHelpTitle");
    box.innerHTML = `<h2 id="guideHelpTitle">${t("guide_key_title")}</h2>
      <ol><li>${t("guide_manage_keys").replace("{provider}", "<strong></strong>")}</li>
      <li>${draft.provider === "qwen" ? t("welcome_region") : t("guide_enable_speech")}</li>
      <li>${t("guide_copy_key")}</li></ol>
      <div class="guide-actions">${secondary("close", t("guide_close"))}${primary("console", t("guide_get_key"))}</div>`;
    box.querySelector("strong").textContent = selected().keyButtonLabel || label("provider", selected());
    box.querySelector('[data-go="close"]').onclick = () => box.close();
    box.onclose = () => { box.remove(); refreshGuideLanguage(); };
    guide.append(box); box.showModal();
  }

  async function applySettings(payload, result) {
    const { providerId, modelId, apiKey, region, workspaceId, openaiBaseUrl, openaiModel } = payload;
    const current = selected();
    Object.assign(current, { apiKey, maskedApiKey: result.maskedApiKey });
    Object.assign(state.config, { apiKey, maskedApiKey: result.maskedApiKey, lastModel: modelId });
    if (providerId === "qwen") Object.assign(state.config, { region, workspaceId });
    if (providerId === "openai") Object.assign(state.config, { openaiBaseUrl, openaiModel });
    $("provider").value = providerId;
    applyProvider(false);
    if (providerId === "qwen") $("workspaceId").value = workspaceId;
    const language = $("language");
    if (current.supportsLanguage !== false) {
      if (language.multiple) {
        for (const option of language.options) option.selected = Boolean(draft.lang) && option.value === draft.lang;
      } else language.value = draft.lang;
    }
    // Refresh both single and batch summaries through the normal form listeners.
    $("apiKey").dispatchEvent(new Event("input", { bubbles: true }));
    const prefs = { modelId };
    if (current.supportsLanguage !== false) {
      state.config.lastLanguage = languageValue();
      prefs.language = state.config.lastLanguage;
    }
    return savePrefsNow(prefs);
  }

  function failField(field, message) {
    status(message, true);
    $(field).setAttribute("aria-invalid", "true");
    if (!$(field).disabled) $(field).focus();
  }

  async function probe() {
    if (pending) return;
    if (launcherRuntime.backend !== "real") return status(t("key_probe_demo"), true);
    if (state.running || keySavePending) {
      return status(t("guide_busy"), true);
    }
    if ($("guideWorkspace")?.required && !draft.workspace) {
      $("guideAdvanced").open = true;
      return failField("guideWorkspace", t("guide_workspace_required"));
    }
    const apiKey = $("guideKey").value.trim() || selected().apiKey;
    if (!apiKey || apiKeyFormatInvalid(apiKey)) {
      return failField("guideKey", t(apiKey ? "key_api_key_invalid_format" : "key_api_key_missing"));
    }
    const payload = {
      providerId: draft.provider, modelId: draft.model, apiKey,
      region: draft.region, workspaceId: draft.workspace,
      openaiBaseUrl: officialBase, openaiModel: draft.model,
    };
    const target = selected();
    const token = ++generation;
    const ownsForm = () => active() && token === generation;
    const controls = [...guide.querySelectorAll("button, input, select")];
    pending = keySavePending = true;
    renderKeyProbe();
    controls.forEach(el => el.disabled = true);
    status(keyProbeMessage(draft.provider, "probe_pending"));
    try {
      const result = await verifyAndSaveAsrKey(payload, ownsForm);
      if (!ownsForm()) {
        // The bridge may have saved the key after the user left this page.
        // Refresh the saved credential, without overwriting the active draft.
        if (result.ok) Object.assign(target, { apiKey, maskedApiKey: result.maskedApiKey });
        return;
      }
      if (!result.ok) {
        if (!result.code) {
          status(t("guide_cancelled"));
        } else if (draft.provider === "qwen" && result.code === "probe_auth") {
          failField("guideKey", t("guide_invalid"));
        } else {
          status(keyProbeMessage(draft.provider, result.code), true);
        }
        return;
      }
      $("guideKey").value = "";
      draft.code = result.code;
      const saved = await applySettings(payload, result);
      draft.warning = !saved.ok;
      if (ownsForm()) render("ready");
    } finally {
      pending = keySavePending = false;
      renderKeyProbe();
      controls.forEach(el => el.disabled = false);
      refreshGuideLanguage();
      if (ownsForm() && step === "key") {
        const focus = guide.querySelector('[aria-invalid="true"]') || guide.querySelector('[data-go="probe"]');
        focus.focus({ preventScroll: true });
      }
    }
  }

  function routeTool(tab) {
    navigateTo("toolbox");
    $(tab).click();
    $(tab).focus();
  }

  guide.addEventListener("change", event => {
    const { id, value } = event.target;
    if (id === "guideProvider") { startDraft(value); syncSettings(); }
    if (id === "guideModel") { draft.model = value; syncSettings(); }
    if (id === "guideLanguage") draft.lang = value;
    if (id === "guideRegion") {
      draft.region = value;
      syncRegion();
      $("guideWorkspace").removeAttribute("aria-invalid");
      status("");
    }
  });
  guide.addEventListener("input", event => {
    if (event.target.id === "guideWorkspace") draft.workspace = event.target.value.trim();
    if (["guideWorkspace", "guideKey"].includes(event.target.id)) {
      event.target.removeAttribute("aria-invalid");
      status("");
    }
  });
  guide.addEventListener("click", event => {
    const action = event.target.closest("[data-go]")?.dataset.go;
    if (!action || pending) return;
    if (action === "console" || action === "get-key") {
      void bridge("open_url", { url: selected().keyUrl });
      return;
    }
    if (action === "skip") return leave();
    if (action === "quick") {
      draft = { quick: true, batch: false };
      startDraft("qwen");
      draft.lang = "";
      return render("asr");
    }
    if (action === "tools") return openSettings("ffmpegSettingsSection", "ffmpegPath");
    if (action === "pick") {
      navigateTo("transcribe");
      $("pickMedia").click();
      return;
    }
    if (action === "asr" && step === "home") {
      draft = { batch: from === "batch" };
      startDraft($("provider").value);
    }
    if (["home", "asr", "key", "edit"].includes(action)) return render(action);
    if (action === "single" || action === "batch") {
      draft.batch = action === "batch";
      for (const b of guide.querySelectorAll("#guideTask button")) {
        b.setAttribute("aria-pressed", String(b.dataset.go === action));
      }
    }
    if (action === "advanced") {
      navigateTo("transcribe");
      launcherWorkflow.openModel();
    }
    if (action === "obtain") obtain();
    if (action === "probe") void probe();
    if (action === "finish") {
      navigateTo(draft.batch ? "batch" : "transcribe");
      $(draft.batch ? "batchAddFiles" : $("mediaPath").value ? "replaceMedia" : "dropZone").focus();
    }
    if (["recent", "blank", "project"].includes(action)) {
      navigateTo("projects");
      if (action === "recent") $("recentProjectSearch").focus();
      else $(action === "blank" ? "projectOpenBlank" : "projectChoose").click();
    }
    if (action === "align") routeTool("toolboxScriptAlignmentTab");
    if (action === "burn") routeTool("toolboxBurnSubtitleTab");
    if (action === "translate") routeTool("toolboxLlmTab");
  });

  const previousLanguageChanged = launcherRuntime.onLanguageChanged;
  function refreshGuideLanguage() {
    if (!active() || pending || guide.lang === state.lang || !guide.lang || guide.querySelector("dialog[open]")) return;
    // Keep the actual password field, never write its contents into HTML or the draft.
    const key = $("guideKey");
    const focused = guide.contains(document.activeElement) ? document.activeElement.id : "";
    render(step);
    const replacement = $("guideKey");
    if (key && replacement) {
      key.placeholder = replacement.placeholder;
      replacement.replaceWith(key);
    }
    if (focused) $(focused)?.focus({ preventScroll: true });
  }
  launcherRuntime.onLanguageChanged = () => {
    previousLanguageChanged?.();
    refreshGuideLanguage();
  };
  entry.addEventListener("click", open);
  window.addEventListener("mawpagechange", () => {
    $("helpButton").classList.toggle("active", active());
    if (active()) {
      refreshGuideLanguage();
      if ($("guideTools")) void checkTools();
      return;
    }
    generation++;
    guide.querySelector("dialog[open]")?.close();
    if ($("guideKey")) $("guideKey").value = "";
  });

  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || !active()) return;
    if (pending || document.querySelector("dialog[open], .modal:not(.hidden)") || !$("helpMenu").classList.contains("hidden")) return;
    event.preventDefault();
    if (step === "home") leave();
    else render(({ key: "asr", ready: "key" })[step] || "home");
  });

  if (!state.config.startupMedia && state.config.firstLauncherRun && !state.config.providers.some(p => p.apiKey || p.maskedApiKey)) {
    window.MawFeatureStartup?.finish();
    open();
  }
}
