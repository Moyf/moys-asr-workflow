// 转写页使用与设置页、预设和转写任务相同的表单控件。
function transcriptionControls() {
  const make = (tag, text = "") => Object.assign(document.createElement(tag), { textContent: text });
  const button = text => Object.assign(make("button", text), { type: "button", className: "inline-link" });
  const icon = id => {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const use = document.createElementNS(svg.namespaceURI, "use");
    use.setAttribute("href", "#" + id);
    svg.setAttribute("class", "i");
    svg.setAttribute("aria-hidden", "true");
    svg.append(use);
    return svg;
  };
  return { make, button, icon };
}

function syncSpeakerColors(model) {
  const unsupported = !model.supportsSpeaker;
  const field = $("speakerColorsField");
  $("speakerColors").disabled = unsupported || $("generateSpectral").disabled;
  if (unsupported) {
    field.dataset.title = t("asr_speakers_unsupported");
    field.setAttribute("aria-label", field.dataset.title);
    field.tabIndex = 0;
  } else {
    delete field.dataset.title;
    field.removeAttribute("aria-label");
    field.removeAttribute("tabindex");
  }
}

function attachSecretInput(input, { make, button, icon }) {
  const container = make("div");
  container.className = "asr-key-input";
  input.before(container);
  input.spellcheck = false;
  const eye = button("");
  eye.className = "asr-key-visibility";
  eye.setAttribute("aria-controls", input.id);
  eye.append(icon("i-eye"));
  container.append(icon("i-key"), input, eye);
  function refresh() {
    eye.disabled = input.disabled || !input.value;
    if (eye.disabled) input.type = "password";
    const action = t(input.type === "text" ? "asr_key_hide" : "asr_key_show");
    eye.setAttribute("aria-label", action);
    eye.dataset.title = action;
  }
  function hide() {
    input.type = "password";
    refresh();
  }
  eye.addEventListener("click", () => {
    input.type = input.type === "text" ? "password" : "text";
    refresh();
  });
  eye.addEventListener("mousedown", event => {
    if (document.activeElement === input) event.preventDefault();
  });
  // A provider can fill a key without dispatching input. Never retain reveal across changes.
  input.addEventListener("input", refresh);
  new MutationObserver(refresh).observe(input, { attributeFilter: ["disabled", "placeholder"] });
  window.addEventListener("mawpagechange", hide);
  hide();
  return { hide, refresh };
}

function initRecognitionSheet(controls) {
  const sheet = $("asrModelSheet");
  const rail = $("asrProviders");
  const pane = sheet.querySelector(".postprocess-sheet-body");
  const picker = $("provider");
  const connection = $("asrConnection"), context = $("asrContext");
  const serviceTab = $("asrServiceTab"), termsTab = $("asrTermsTab");
  const asrKey = attachSecretInput($("apiKey"), controls);
  const llmKey = attachSecretInput($("llmApiKey"), controls);
  const models = new Map();
  const asrConfig = $("recognitionSettingsBody");
  const speaker = $("speakerColorsField");
  speaker.setAttribute("role", "group");
  speaker.setAttribute("data-tooltip-on-focus", "");
  $("recognitionExpand").parentElement.addEventListener("click", event => {
    if (!event.target.closest("button")) $("recognitionExpand").click();
  });
  asrConfig.addEventListener("click", event => {
    if (event.target.closest("input, label, button, a, select, textarea")) return;
    const input = event.target.closest(".misc-option")?.querySelector("input");
    if (input && !input.disabled) input.click();
  });
  $("asrApiSheet").addEventListener("close", llmKey.hide);
  $("llmProvider").addEventListener("change", llmKey.hide);
  $("llmModel").addEventListener("input", llmKey.hide);
  $("llmModelOptions").addEventListener("click", llmKey.hide);
  new MutationObserver(() => {
    if ($("settingsLlmPanel").classList.contains("hidden")) llmKey.hide();
  }).observe($("settingsLlmPanel"), { attributeFilter: ["class"] });
  new MutationObserver(() => launcherWorkflow?.refresh()).observe($("keyStatus"), { childList: true });
  function contextLabel() {
    const visible = id => !$(id).classList.contains("hidden");
    if (visible("qwenAudioOptions")) return t(visible("qwenAudioHotwordsSection") ? "qwen_audio_options_title" : "asr_prompt");
    if (visible("sonioxContextOptions")) return t("asr_terms_soniox");
    if (visible("mossAdvancedOptions")) return t("asr_terms");
    if (visible("openaiAdvancedOptions")) {
      const prompt = visible("openaiPromptField"), terms = visible("openaiKeywordsField");
      if (prompt || terms) return t(prompt && terms ? "asr_terms_openai" : prompt ? "asr_prompt" : "asr_keywords");
    }
    return "";
  }
  function showTab(requested) {
    const name = contextLabel();
    const showing = Boolean(requested && name);
    if (showing) asrKey.hide();
    $("asrTabs").hidden = !name;
    termsTab.textContent = name;
    serviceTab.setAttribute("aria-pressed", String(!showing));
    termsTab.setAttribute("aria-pressed", String(showing));
    connection.hidden = showing;
    context.hidden = !showing;
    const requiresKey = provider().requiresApiKey !== false && !isLocalProvider();
    $("asrModelHint").textContent = t(showing ? "asr_hint_terms" : requiresKey ? "asr_hint_service" : "asr_hint_model");
    pane.scrollTop = 0;
  }
  function renderProviders() {
    const entries = [];
    for (const option of picker.options) {
      if (option.disabled) continue;
      const entry = controls.button(option.text.split(/[（(]/u)[0].trim().replace("OpenAI 格式通用接口", "OpenAI 兼容"));
      entry.dataset.provider = option.value;
      entry.className = "";
      entry.addEventListener("click", () => {
        entry.scrollIntoView({ block: "nearest", inline: "nearest" });
        if (picker.value === option.value || picker.disabled) return;
        models.set(picker.value, $("model").value);
        picker.value = option.value;
        picker.dispatchEvent(new Event("change", { bubbles: true }));
        const previous = models.get(picker.value);
        if (previous && [...$("model").options].some(model => model.value === previous)) {
          $("model").value = previous;
          $("model").dispatchEvent(new Event("change", { bubbles: true }));
        }
      });
      entries.push(entry);
    }
    rail.replaceChildren(...entries);
    rail.inert = picker.disabled;
    syncSheet();
  }
  function syncSheet() {
    asrKey.hide();
    for (const item of rail.children) {
      const active = item.dataset.provider === picker.value;
      item.classList.toggle("active", active);
      item.setAttribute("aria-pressed", String(active));
    }
    $("asrProviderTitle").textContent = picker.selectedOptions[0]?.text || t("provider");
    $("advancedParamsGroup").querySelector("h3").hidden = !isLocalProvider();
    showTab(false);
    renderCurrentAsrPreset();
    launcherWorkflow?.refresh();
  }
  function openModel(field = "") {
    if (!sheet.open) {
      syncSheet();
      sheet.showModal();
    }
    const requested = field && $(field);
    const terms = field === "terms" || Boolean(requested && context.contains(requested));
    showTab(terms);
    const active = rail.querySelector(".active");
    const missing = $("recognitionSummary").dataset.keyState === "missing";
    const focus = requested?.getClientRects?.().length ? requested : terms && !context.hidden
      ? termsTab : missing ? $("apiKey") : active;
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
    focus?.focus({ preventScroll: true });
    focus?.scrollIntoView({ block: "nearest" });
  }
  serviceTab.onclick = () => showTab(false);
  termsTab.onclick = () => showTab(true);
  picker.addEventListener("change", syncSheet);
  $("model").addEventListener("change", syncSheet);
  new MutationObserver(() => { rail.inert = picker.disabled; }).observe(picker, { attributeFilter: ["disabled"] });
  $("asrConfigure").onclick = () => openModel();
  $("asrModelClose").onclick = $("asrModelDone").onclick = () => sheet.close();
  sheet.addEventListener("click", event => {
    if (event.target === sheet && event.clientX >= sheet.getBoundingClientRect().right) sheet.close();
  });
  sheet.addEventListener("close", () => {
    asrKey.hide();
    launcherWorkflow?.refresh();
  });
  for (const id of ["openLocalRuntimeSettings", "openLocalModelSettings", "openRecognitionAlignmentSettings", "openDashscopeRegionSettings", "openLanguageSettings"]) {
    $(id)?.addEventListener("click", () => sheet.close(), true);
  }
  window.addEventListener("mawpagechange", () => {
    if (sheet.open && launcherRuntime.getActivePage() !== "transcribe") sheet.close();
  });
  renderProviders();
  return { openModel, renderProviders, refresh() {
    asrKey.refresh();
    llmKey.refresh();
    syncSpeakerColors(selectedModel());
    const audio = $("generateKeyframes").disabled;
    $("generateKeyframesHint").textContent = t(audio ? "asr_audio_only" : "asr_frames_hint");
    const details = [];
    if ($("testRun").checked) details.push(t("asr_test_short"));
    if (!audio && $("generateKeyframes").checked) details.push(t($("generateThumbnails").checked ? "asr_precise_short" : "asr_frames_short"));
    if ($("generateSpectral").checked) details.push(t("asr_spectrum_short"));
    if (selectedModel().supportsSpeaker && $("speakerColors").checked) details.push(t("asr_speakers_short"));
    if ($("debugRaw").checked) details.push(t("debug_raw"));
    const overview = $("asrOptionsSummary");
    const detail = details.join(" · ");
    if (overview.getAttribute("aria-label") !== detail) {
      overview.setAttribute("aria-label", detail);
      overview.replaceChildren(...details.map(text => controls.make("span", text)));
    }
    overview.classList.toggle("asr-limited", $("testRun").checked);
  }};
}

function enableSheetNavigation() {
  const resize = new ResizeObserver(entries => {
    for (const { target } of entries) {
      if (target.closest("dialog[open], .postprocess-sheet.open")) {
        target.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    }
  });
  for (const rail of [$("asrProviders"), $("postprocessSheetSteps")]) {
    resize.observe(rail);
    rail.addEventListener("keydown", event => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const row = getComputedStyle(rail).flexDirection === "row";
      const prev = row ? "ArrowLeft" : "ArrowUp", next = row ? "ArrowRight" : "ArrowDown";
      const item = event.target.closest("button");
      if (!item || ![prev, next, "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const target = event.key === "Home" ? rail.firstElementChild : event.key === "End" ? rail.lastElementChild
        : event.key === prev ? item.previousElementSibling : item.nextElementSibling;
      target?.focus();
    });
  }
}
