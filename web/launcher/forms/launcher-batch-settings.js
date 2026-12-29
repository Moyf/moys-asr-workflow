// Batch presets are read-only snapshots. Applying one to the single-file form would
// also change the active model, draft key, and persisted segmentation preferences.
function createBatchSettings() {
  const source = $("batchSource");
  let names = [];
  let preset = null;
  let revision = 0;
  let loading = false;
  let libraryFailed = false;

  function label(name) {
    return name ? t("batch_preset").replace("{name}", () => name) : t("batch_current");
  }

  function renderSources() {
    const selected = source.value;
    const group = document.createElement("optgroup");
    group.label = t("preset_library_title");
    for (const name of names) group.append(new Option(label(name), name));
    // A deleted or broken preset must not silently switch the job to a different model.
    if (selected && !names.includes(selected)) {
      const missing = new Option(label(selected), selected);
      missing.disabled = true;
      group.append(missing);
    }
    source.replaceChildren(new Option(label(""), ""));
    if (group.childElementCount) source.append(group);
    source.value = selected;
    source.dataset.title = label(selected);
  }

  async function loadSelection() {
    const request = ++revision;
    const name = source.value;
    source.dataset.title = label(name);
    preset = null;
    loading = Boolean(name && names.includes(name));
    launcherWorkflow?.refresh();
    if (!loading) return;
    const result = await launcherRuntime.callBackend("recognition_presets", { action: "load", name });
    if (request !== revision || name !== source.value) return;
    loading = false;
    if (result.ok && validAsrPresetOptions(result.options)) preset = result;
    launcherWorkflow?.refresh();
  }

  async function refreshLibrary() {
    const request = ++revision;
    loading = Boolean(source.value);
    if (loading) launcherWorkflow?.refresh();
    const result = await launcherRuntime.callBackend("asr_preset_library");
    if (request !== revision) return;
    libraryFailed = !result.ok;
    names = (result.items || []).filter(item => item.valid).map(item => item.name);
    renderSources();
    await loadSelection();
  }

  // The provider owns its endpoint and key. Only the active provider may use a
  // key typed into the single-file form. A preset never supplies either value.
  let outputError = "";
  function resolve() {
    if (source.value && (loading || !preset)) {
      return { error: t(loading ? "batch_preset_loading" : "batch_preset_missing") };
    }
    const { providerId, modelId, custom } = preset?.binding || currentModelBinding();
    const service = state.config.providers.find(item => item.id === providerId);
    const model = service?.models.find(item => item.id === modelId);
    if (!model) return { error: t("asr_missing_model") };
    const local = providerId === "local" || service.kind === "local";
    const current = providerId === provider().id;
    const needsKey = !local && service.requiresApiKey !== false;
    const typed = current ? $("apiKey").value.trim() : "";
    const key = needsKey ? typed || service.apiKey || "" : "";
    const keyError = !needsKey ? "" : !key ? t("redesign_key_missing") : apiKeyFormatInvalid(key) ? t("asr_key_invalid") : "";
    const options = preset?.options;
    const openaiModel = providerId === "openai" ? (modelId === OPENAI_ASR_CUSTOM_MODEL_ID ? custom : modelId) : "";
    const error = providerId === "deepseek" ? t("asr_no_timing")
      : providerId === "openai" && !openaiModel ? t("asr_custom_empty")
      : preset?.missingHotwords && model.supportsHotwords ? t("preset_missing")
      : keyError || outputError;
    const { mediaPath, srtPath, audioTrack, defaultAudioTrack, audioTrackCount, ...settings } = formPayload();
    if (options) {
      // Copy only fields covered by the portable recognition preset format.
      for (const id of [...ASR_PRESET_TEXT_FIELDS, ...ASR_PRESET_BOOL_FIELDS]) {
        if (Object.hasOwn(settings, id)) settings[id] = typeof options[id] === "string" ? options[id].trim() : options[id];
      }
      for (const id of ASR_SHARED_PROMPT_INPUTS) settings[id] = options.promptContext.trim();
      settings.device = options.localDevice;
      if (settings.device === "mps" && (state.config.platform !== "darwin" || model.engine !== "qwen-asr")) settings.device = "auto";
      settings.qwenKeepDialect = options.qwenAudioKeepDialect;
      settings.alignmentModel = local ? options.recognitionAlignmentModel : "";
      settings.fireredPunc = local && model.engine === "firered" ? options.fireRedPunc : "ct-punc";
      if (!current) {
        settings.openaiBaseUrl = providerId === "openai" ? state.config.openaiBaseUrl || "https://api.openai.com/v1" : "";
        settings.region = state.config.region || "beijing";
        settings.workspaceId = state.config.workspaceId || "";
      }
      if (!current || modelId !== $("model").value) {
        settings.localModelPath = local ? state.localModelPaths[modelId] || "" : "";
      }
      const languages = model.languages?.length ? model.languages : service.languages || [];
      const codes = options.language.split(",").filter(code => code && languages.some(item => item.id === code));
      settings.language = service.multiLanguage ? codes.join(",") : codes[0] || "";
    }
    Object.assign(settings, { providerId, modelId, openaiModel, apiKey: key, generateHtml: false, batchSrtOnly: !selectedOutputs("batch").includes("mosp") });
    if (service.supportsLanguage === false) settings.language = "";
    if (!model.supportsSpeaker) settings.speakerColors = false;
    applyOutputs(settings, "batch");
    if (settings.batchSrtOnly && !settings.outputFormats.includes("txt")) {
      settings.generateKeyframes = settings.generateThumbnails = settings.generateSpectral = settings.speakerColors = false;
    }
    const plan = settings.autoPostprocess;
    if (plan) {
      for (const step of plan.steps) if (["match", "cleanup"].includes(step.id)) step.enabled = false;
      if (!plan.steps.some(step => step.enabled)) plan.enabled = false;
    }
    return { settings, service, model, needsKey, keyError, current, error, draft: typed && typed !== service.apiKey };
  }

  function optionSummary({ settings, service, model }) {
    const parts = [];
    if (service.supportsLanguage !== false) {
      const languages = model.languages?.length ? model.languages : service.languages || [];
      const values = settings.language.split(",").filter(Boolean).map(code => {
        const entry = languages.find(item => item.id === code);
        return entry ? localizedSelectLabel("language", entry).split(" / ")[0] : code;
      });
      parts.push(values.join(state.lang === "en" ? ", " : "、") || t("guide_auto"));
    }
    if (settings.testRun) parts.push(t("asr_test_short"));
    if (model.supportsHotwords && (settings.qwenAudioHotwordsMode === "file" ? settings.qwenAudioHotwordsFile : settings.qwenAudioHotwords)) {
      parts.push(t("qwen_audio_hotwords"));
    }
    if (settings.generateKeyframes) parts.push(t(settings.generateThumbnails ? "asr_precise_short" : "asr_frames_short"));
    if (settings.generateSpectral) parts.push(t("asr_spectrum_short"));
    if (settings.speakerColors) parts.push(t("asr_speakers_short"));
    if (settings.debugRaw) parts.push(t("debug_raw"));
    return parts.join(" · ") || t("audio_track_default");
  }

  function refresh(count, locked, videos) {
    outputError = refreshOutputs("batch", locked, !count || videos > 0, videos > 0 && videos < count);
    source.disabled = $("batchEditSettings").disabled = locked;
    const key = $("batchKeyStatus"), start = $("startBatch");
    const total = t(count === 1 ? "batch_one_file" : "batch_file_count").replace("{count}", count);
    const ready = [total, label(source.value), selectedOutputs("batch").map(id => t("outputs_" + id)).join(" + ")].filter(Boolean).join(" · ");
    if (locked) {
      key.disabled = start.disabled = true;
      return ready;
    }
    const selection = resolve();
    const { settings, service, model, error, needsKey, keyError, draft, current } = selection;
    const vendor = service && chipEntry(localizedSelectLabel("provider", service)).text;
    const modelName = model && (settings.modelId === OPENAI_ASR_CUSTOM_MODEL_ID
      ? settings.openaiModel : chipEntry(localizedSelectLabel("model", model)).text);
    $("batchProvider").textContent = vendor || "—";
    $("batchModel").textContent = modelName || "";
    $("batchModel").hidden = !modelName || vendor === modelName;
    key.hidden = !needsKey;
    key.dataset.state = keyError ? "missing" : draft ? "draft" : "configured";
    key.textContent = keyError || t(draft ? "asr_key_unsaved" : "redesign_key_ready");
    key.disabled = !current || !keyError;
    $("batchOptions").textContent = settings ? optionSummary(selection) : "—";
    $("batchOptions").classList.toggle("limited", Boolean(settings?.testRun));
    const plan = settings?.autoPostprocess;
    const steps = plan?.enabled ? plan.steps.filter(step => step.enabled).map(step => t("auto_step_" + step.id)) : [];
    const summary = $("autoPostprocessSummary");
    const invalid = plan?.enabled && summary.classList.contains("needs-config");
    $("batchPostprocessSummary").textContent = invalid ? summary.textContent : steps.join(" → ") || t("auto_status_disabled");
    $("batchPostprocessSummary").classList.toggle("warn", Boolean(invalid));
    const notice = $("batchSourceNotice");
    const message = keyError && !current ? t("batch_check_provider").replace("{name}", () => vendor)
      : error && error !== keyError ? error : libraryFailed ? t("batch_library_error") : "";
    notice.textContent = message;
    notice.hidden = !message;
    start.disabled = !count || Boolean(error);
    start.dataset.title = error || "";
    if (!count) return t("batch_add_first");
    return error ? total + " · " + error : ready;
  }

  source.addEventListener("change", loadSelection);
  $("batchKeyStatus").addEventListener("click", () => validateApiKey());
  function prepare() {
    const { error, settings } = resolve();
    return error ? null : settings;
  }
  return { refreshLibrary, renderSources, refresh, prepare };
}
