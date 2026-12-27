// The first-run page and Help share one flow. Keep the draft separate from
// the transcription form until the selected service accepts the key.
function initializeLauncherOnboarding() {
  const guide = $("pageOnboarding");
  const entry = $("helpOnboarding");
  const say = (zh, en) => state.lang === "en" ? en : zh;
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
      batch: draft.batch, provider: p.id,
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
  const group = (heading, contents) => `<div class="guide-label">${heading}</div><div class="guide-choice choices" role="group" aria-label="${heading}">${contents}</div>`;
  const choice = (action, caption, on) => `<button data-go="${action}" aria-pressed="${on}">${caption}</button>`;
  const field = (id, caption) => `<div><label for="${id}">${caption}</label><select id="${id}"></select></div>`;
  const row = (caption, id) => `<div class="guide-kv"><span>${caption}</span><b id="${id}"></b></div>`;
  const footer = (back, action, caption) => `<div class="guide-actions">${secondary(back, say("上一步", "Back"))}${primary(action, caption)}</div>`;
  const steps = () => `<ol class="guide-progress" aria-label="${say("转写设置进度", "Transcription setup")}">${[say("识别设置", "Recognition"), say("连接服务", "Connect"), say("准备就绪", "Ready")].map((v, i) => {
    const n = ["asr", "key", "ready"].indexOf(step);
    return `<li ${i === n ? 'aria-current="step"' : i < n ? 'class="complete"' : ""}><span>${i < n ? icon("check") : i + 1}</span>${v}</li>`;
  }).join("")}</ol>`;
  function home() {
    return title(say("想从哪里开始？", "What would you like to do?"), say("选一个场景，跟着引导开始。之后可以从「帮助」重新进入。", "Choose a starting point. You can reopen this guide from Help.")) +
      `<div class="guide-heroes">${hero("asr", say("启动器转写", "Transcribe media"), say("把音视频转成字幕和工程。", "Turn video or audio into subtitles and a project."), say("设置转写", "Set up recognition"))}
       ${hero("edit", say("字幕编辑器", "Subtitle editor"), say("校对字幕，调整时间码。", "Open a project, edit text and adjust timing."), say("选择打开方式", "Choose how to open"))}</div>` +
      section(say("其他常用任务", "Already have files?"), [
        item("align", "mic", say("文稿匹配", "Align a script"), say("有录音和完整文稿，按原声为文稿配上时间码。", "Time an existing script against a recording.")),
        item("burn", "play", say("烧录字幕", "Burn in subtitles"), say("有视频和字幕，把字幕直接压进画面。", "Render your subtitles into a video.")),
        item("translate", "language", say("AI 翻译", "AI translation"), say("有字幕或工程，翻译成另一种语言，或生成双语字幕。", "Translate a subtitle file or create bilingual captions."))
      ].join(""));
  }
  function editor() {
    return title(say("打开字幕编辑器", "Open the subtitle editor"), say("编辑和校对不需要转写 API Key。", "Editing and proofreading do not require an ASR API key.")) +
      `<div class="guide-list">${item("project", "folder", say("打开已有工程", "Open a project"), say("选择或拖入 .mosp 或旧版 .json 工程，继续上次的工作。", "Continue working on a .mosp or legacy .json project."))}
      ${item("blank", "doc", say("从空白编辑器开始", "Start with an empty editor"), say("进入后再导入字幕或媒体，适合手里只有 SRT 的情况。", "Import subtitles or media in the editor. Use this for an SRT file."))}
      ${item("recent", "clock", say("从最近工程中选择", "Browse recent projects"), say("查看本机记录的工程，或在工程页打开示例。", "Find a recent project or open the example from Projects."))}</div>
      <div class="guide-actions">${secondary("home", say("返回场景选择", "Back to start"))}</div>`;
  }
  function settings() {
    return title(say("设置语音识别", "Set up speech recognition"), say("第一次使用可以保留默认选项。转写时仍能更换模型和语言。", "The defaults work as a starting point. You can change the model and language later.")) +
      `<div class="guide-panel">${group(say("转写任务", "Task"), choice("single", say("单个文件", "Single file"), !draft.batch) + choice("batch", say("批量转写", "Batch"), draft.batch))}
      <div class="guide-pair">${field("guideProvider", say("识别方式", "Recognition service"))}${field("guideLanguage", say("音频语言", "Audio language"))}</div>
      <div class="guide-model">${field("guideModel", say("识别模型", "Recognition model"))}</div>
      <p class="guide-help" id="guideModelNote"></p>
      <div class="guide-linkline"><button class="inline-link" data-go="advanced">${say("使用本地模型或其他接口", "Local models and other endpoints")}${next}</button></div>
      ${footer("home", "key", say("下一步", "Next"))}</div>`;
  }
  function syncSettings() {
    draft.provider = fill("guideProvider", "provider", cloud(), draft.provider);
    draft.model = fill("guideModel", "model", models(), draft.model);
    const options = languages();
    if (!options.some(o => !o.id)) options.unshift({ id: "", label: say("自动识别", "Auto-detect") });
    draft.lang = fill("guideLanguage", "language", options, draft.lang);
    $("guideLanguage").disabled = selected().supportsLanguage === false;
    $("guideModelNote").textContent = say("生成时会将音频发送给所选服务商，可能产生费用。", "Transcribing sends audio to the selected provider and may incur charges.");
  }
  function key() {
    const q = draft.provider === "qwen";
    return title(say("连接转写服务", "Connect the service"), say("使用所选服务商的语音识别密钥。此处无需配置 AI 翻译模型。", "Use an ASR key for this service. Translation is configured separately.")) +
      `<div class="guide-panel"><div class="guide-provider">${icon("mic")}<strong id="guideProviderName"></strong><span id="guideModelName"></span></div>
      ${q ? `<div class="guide-pair">${field("guideRegion", say("地域", "Region"))}
       <div><label for="guideWorkspace">${say("工作空间 ID", "Workspace ID")} <small id="guideRequired"></small></label>
       <input id="guideWorkspace" type="text" autocomplete="off" spellcheck="false" aria-describedby="guideStatus" placeholder="${say("与密钥所属工作空间一致", "Same workspace as the key")}"></div></div>` : ""}
      <div class="guide-key"><div><label for="guideKey">API Key</label><button class="inline-link" data-go="obtain">${say("如何获取密钥？", "How do I get a key?")}</button></div>
      <div class="guide-key-row">
        <input type="password" id="guideKey" autocomplete="off" spellcheck="false" aria-describedby="guideKeyHelp guideStatus">
        <button type="button" class="ghost" data-go="get-key">${say("获取密钥 ↗", "Get API key ↗")}</button>
      </div>
      <p class="guide-help" id="guideKeyHelp"></p></div>
      <div id="guideStatus" role="status" aria-live="polite"></div>
      ${footer("asr", "probe", say("测试并保存", "Test and save"))}</div>`;
  }
  function ready() {
    return title(say("可以开始转写了", "Ready to transcribe"), say("选择媒体后点击「开始生成」，就能获得字幕和可编辑的工程。", "Select media and start transcription to generate subtitles and an editable project.")) +
      `<div class="guide-panel"><div class="guide-success">${icon("check")}${say("验证通过，密钥已保存在本机。", "Key verified and saved on this device.")}</div>
      ${row(say("识别方式", "Service"), "guideProviderName")}${row(say("识别模型", "Model"), "guideModelName")}${row(say("音频语言", "Audio language"), "guideLanguageName")}
      ${row(say("转写任务", "Task"), "guideModeName")}
      <p class="guide-help" id="guideResult"></p>
      ${footer("key", "finish", draft.batch ? say("前往批量转写", "Go to batch") : say("前往转写", "Go to Transcribe"))}</div>`;
  }
  function render(to) {
    step = to; guide.lang = state.lang;
    const flow = ["asr", "key", "ready"].includes(step);
    const content = { home, edit: editor, asr: settings, key, ready }[step]();
    guide.innerHTML = `<div class="page-scroll"><div class="guide-wrap">
       <div class="guide-head"><span>${compass}${t("help_onboarding")}</span><button class="ghost small" data-go="skip">${say("退出引导", "Exit guide")}${icon("x")}</button></div>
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
        ? say("留空使用该服务商已保存的密钥", "Leave blank to use the saved key")
        : say("粘贴服务商提供的 API Key", "Paste your API key");
      if (launcherRuntime.backend === "mock") {
        $("guideKey").readOnly = true;
        $("guideKeyHelp").textContent = t("key_probe_demo");
      } else {
        $("guideKeyHelp").textContent = draft.provider === "openai"
          ? say("仅连接 api.openai.com。其他接口请返回上一步，打开完整识别设置。", "Only api.openai.com is used. For another endpoint, go back and open full settings.")
          : say("验证通过后才会保存。测试不会上传你的媒体文件。", "Saved only after verification. Your media is not used for this test.");
      }
    }
    if (step === "ready") {
      $("guideResult").textContent = draft.warning
        ? say("模型和语言仅应用于本次使用，未能保存偏好。", "The model and language were applied for this session only. Preferences could not be saved.")
        : draft.code === "probe_success"
          ? say("测试未上传媒体或发起转写。余额和完整转写权限请在服务商后台确认。", "No media was uploaded or transcribed. Check your balance and transcription access with the provider.")
          : keyProbeMessage(draft.provider, draft.code);
      $("guideLanguageName").textContent = $("language").selectedOptions[0]?.textContent || say("自动识别", "Auto-detect");
      $("guideModeName").textContent = draft.batch ? say("批量转写", "Batch") : say("单个文件", "Single file");
    }
    $("guideTitle").focus({ preventScroll: true });
  }
  function syncRegion() {
    const required = draft.region === "singapore";
    $("guideRequired").textContent = required ? say("必填", "Required") : say("选填", "Optional");
    $("guideWorkspace").required = required;
  }
  function status(msg, error = false) {
    const el = $("guideStatus");
    el.textContent = msg; el.classList.toggle("bad", error);
  }
  function obtain() {
    const box = document.createElement("dialog");
    box.className = "guide-dialog"; box.setAttribute("aria-labelledby", "guideHelpTitle");
    box.innerHTML = `<h2 id="guideHelpTitle">${say("获取 API Key", "Get an API key")}</h2>
      <ol><li>${say("登录", "Sign in to ")}<strong></strong>${say("，打开 API Key 管理页。", " and open API key management.")}</li>
      <li>${draft.provider === "qwen" ? say("选择与上面相同的地域和工作空间，创建密钥。", "Choose the same region and workspace, then create a key.") : say("确认账号已开通语音识别服务，创建密钥。", "Enable speech recognition for this account, then create a key.")}</li>
      <li>${say("复制密钥本身，回到启动器粘贴，再点击「测试并保存」。", "Copy just the key, paste it in the Launcher, then choose Test and save.")}</li></ol>
      <div class="guide-actions">${secondary("close", say("关闭", "Close"))}${primary("console", say("获取密钥 ↗", "Get API key ↗"))}</div>`;
    box.querySelector("strong").textContent = selected().keyButtonLabel || label("provider", selected());
    const outside = e => {
      const r = box.getBoundingClientRect();
      return e.target === box && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
    };
    let down = false;
    box.onpointerdown = e => { down = outside(e); };
    box.onclick = e => {
      if ((down && outside(e)) || e.target.closest('[data-go="close"]')) box.close();
      down = false;
    };
    box.onclose = () => box.remove();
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
      return status(say("请等待当前任务结束后再试。", "Wait for the current task to finish."), true);
    }
    if ($("guideWorkspace")?.required && !draft.workspace) {
      return failField("guideWorkspace", say("新加坡地域需要工作空间 ID。", "Singapore requires a workspace ID."));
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
          status(say("已取消测试，原有设置未改变。", "Test cancelled. Settings unchanged."));
        } else if (draft.provider === "qwen" && result.code === "probe_auth") {
          failField("guideKey", say("密钥验证失败，请核对密钥及上方所选地域。", "Check your API key and make sure it was created in the region selected above."));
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
    if (action === "asr" && step === "home") startDraft($("provider").value);
    if (["home", "asr", "key", "edit"].includes(action)) return render(action);
    if (action === "single" || action === "batch") {
      draft.batch = action === "batch";
      for (const b of guide.querySelectorAll(".guide-choice button")) {
        b.setAttribute("aria-pressed", String(b.dataset.go === action));
      }
    }
    if (action === "advanced") {
      navigateTo("transcribe");
      if ($("recognitionExpand").getAttribute("aria-expanded") !== "true") $("recognitionExpand").click();
      $("provider").focus();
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

  entry.addEventListener("click", open);
  window.addEventListener("mawpagechange", () => {
    $("helpButton").classList.toggle("active", active());
    if (active()) {
      if (guide.lang && guide.lang !== state.lang) render(step);
      return;
    }
    generation++;
    guide.querySelector("dialog[open]")?.close();
    if ($("guideKey")) $("guideKey").value = "";
  });

  const confirm = $("batchConfirmModal");
  confirm.querySelector(".modal-backdrop").addEventListener("click", event => {
    if (active() && pending && event.target === event.currentTarget) finishConfirm(false);
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.defaultPrevented || !active()) return;
    if (pending && !confirm.classList.contains("hidden")) {
      event.preventDefault();
      finishConfirm(false);
      return;
    }
    if (pending || document.querySelector("dialog[open], .modal:not(.hidden)") || !$("helpMenu").classList.contains("hidden")) return;
    event.preventDefault();
    if (step === "home") leave();
    else render(({ key: "asr", ready: "key" })[step] || "home");
  });

  if (state.config.firstLauncherRun && !state.config.providers.some(p => p.apiKey || p.maskedApiKey)) {
    window.MawFeatureStartup?.finish();
    open();
  }
}
