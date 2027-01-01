function mockOutputs(base, formats = ["mosp", "srt"], names = {}, batch = false) {
  const result = {};
  if (formats.includes("srt")) result.srtPath = base + ".srt";
  if (formats.includes("mosp")) result.jsonPath = base + ".mosp";
  if (formats.includes("txt")) result.txtPath = base + ".txt";
  if (formats.includes("video")) result.videoPath = base + ".rendered.mp4";
  const split = Math.max(base.lastIndexOf("/"), base.lastIndexOf("\\")) + 1;
  for (const [key, role] of Object.entries({ mosp: "jsonPath", srt: "srtPath", video: "videoPath", txt: "txtPath" })) {
    if (!names[key] || !result[role]) continue;
    const stem = batch ? names[key].replaceAll("{name}", () => base.slice(split)) : names[key];
    result[role] = base.slice(0, split) + stem + result[role].slice(result[role].lastIndexOf("."));
  }
  return result;
}
// 无 pywebview 后端时的 mock API（浏览器直接打开页面用）。

// 与浏览器演示的设置一样，预设仅在当前页面内有效。
function mockAsrPresets(presets = new Map()) {
  function save(name, description, options, binding) {
    presets.set(name, {
      name, description, options: copyPresetOptions(options), binding: binding || null,
      modified: Math.floor(Date.now() / 1000), valid: true,
    });
    return { ok: true, name };
  }
  return {
    asr_preset_library: async () => ({ ok: true, items: Array.from(presets.values()) }),
    recognition_presets: async ({ action, name, newName, description, options, suffix, binding }) => {
      const item = presets.get(name);
      if (action !== "create" && !item) return { ok: false, detail: "preset not found" };
      const exists = value => Array.from(presets.keys()).some(key =>
        key.toLowerCase() === value.toLowerCase() && (action === "create" || key !== name));
      switch (action) {
        case "load": case "preview":
          return { ok: true, name, options: copyPresetOptions(item.options), binding: item.binding };
        case "delete":
          presets.delete(name);
          return { ok: true };
        case "bind": return save(name, item.description, item.options, binding);
        case "update": return save(name, item.description, options, binding);
        case "copy": {
          const stem = name + " " + suffix.trim();
          let copy = stem;
          for (let i = 2; exists(copy); i++) copy = stem + " " + i;
          return save(copy, item.description, item.options, item.binding);
        }
        case "create": case "save_info": {
          const target = newName ?? name;
          if (!target.trim() || /[\\/:*?"<>|]/.test(target)) return { ok: false, detail: "preset name contains invalid characters" };
          if (exists(target)) return { ok: false, detail: "name already exists" };
          if (newName && name !== newName) presets.delete(name);
          return save(target, description, options ?? item.options, binding ?? item?.binding);
        }
        default: return { ok: false, detail: "invalid preset action" };
      }
    },
  };
}

function mockApi() {
  // Browser demo uses the same one-shot handoff as the desktop bridge.
  const reviews = [];
  const drafts = new Map();
  const spellingPairs = new Map();
  let scanKey = "", scanGeneration = 0;
  const episodeWords = new Map();
  let globalWords = { ok: true, text: "", revision: "0" };
  const mockTerms = () => ({ ok: true, terms: Array.from(spellingPairs, ([source, target]) => ({ source, target })) });
  let reviewSerial = 0;
  let batchRun = 0;
  function mockReview(operation, owner, comboOptions) {
    const row = (text, start, end, bold = []) => ({ text, start, end, bold, colors: [] });
    const translating = operation.startsWith("translate_");
    const groups = [
      { id: "g1", start: 1200, end: 5400, speaker: "A", changed: true, kinds: ["text", "break", "style"],
        source: [row("录音以经准备好了我们开始吧", 1200, 5400)],
        suggested: [row("录音已经准备好了", 1200, 3400, [[2, 4]]), row("我们开始吧", 3400, 5400)] },
      { id: "g2", start: 5600, end: 7700, speaker: "B", changed: true, kinds: ["number"],
        source: [row("还有 15 分钟", 5600, 7700)], suggested: [row("还有 50 分钟", 5600, 7700)] },
      { id: "g3", start: 7900, end: 9600, speaker: "A", changed: false, kinds: [],
        source: [row("好，开始吧", 7900, 9600)], suggested: [row("好，开始吧", 7900, 9600)] },
    ];
    if (operation === "ai_cleanup") {
      Object.assign(groups[0], { locked: false, kinds: ["cut", "filler"], notes: [t("review_cut_mock_filler")],
        source: [row("今天嗯我们开始吧", 1200, 5400)], suggested: [row("今天我们开始吧", 1200, 5400)] });
      Object.assign(groups[1], { locked: false, kinds: ["cut"], notes: [t("review_cut_mock_take")],
        source: [row("这句重来一次", 5600, 7700)], suggested: [] });
      Object.assign(groups[2], { locked: true, kinds: ["review"], notes: [t("review_cut_mock_review")],
        source: [row("嗯", 7900, 9600)], suggested: [row("嗯", 7900, 9600)] });
    }
    if (operation === "resegment" || (operation === "combo" && comboOptions?.resegment)) {
      groups[0].locked = false;
      groups[0].alternatives = [
        { id: "s1", type: "shift", reason: t("review_mock_pause"), rows: [row("录音已经准备好了", 1200, 3200, [[2, 4]]), row("我们开始吧", 3650, 5400)] },
        { id: "j1", type: "join", reason: t("review_mock_join"), rows: [row("录音已经准备好了我们开始吧", 1200, 5400, [[2, 4]])] },
      ];
    }
    if (translating) groups.forEach((group, i) => {
      const english = [row(["Ready to record. Let's start.", "15 minutes left.", "Okay, let's start."][i], group.start, group.end)];
      if (operation === "translate_zh") {
        group.suggested = group.source;
        group.source = english;
      } else group.suggested = english;
      group.changed = true;
      group.kinds = ["text"];
    });
    return new Promise(resolve => {
      reviews.push({ owner, reviewId: "demo-" + ++reviewSerial, view: { operation, groups }, resolve });
      launcherRuntime.onBackendEvent({ type: "ai_review_ready" });
    });
  }
  function stopReview(owner) {
    const index = reviews.findIndex(item => item.owner === owner);
    if (index < 0) return false;
    reviews.splice(index, 1)[0].resolve(false);
    return true;
  }
  function mockSteps(plan) {
    const steps = plan.steps.filter(step => step.enabled);
    const source = steps.filter(step => ["proofread", "resegment"].includes(step.id));
    const compatible = source.length && source.every((step, i) =>
      steps[steps.indexOf(source[0]) + i] === step && step.providerId === source[0].providerId
      && step.customPrompt === source[0].customPrompt);
    if (!compatible && plan.reviewBold) return null;
    const operations = compatible && (source.length > 1 || plan.reviewBold)
      ? [{ id: "combo", comboOptions: { proofread: source[0].id === "proofread",
        resegment: source.at(-1).id === "resegment", bold: plan.reviewBold } }] : source;
    const translation = steps.find(step => step.id === "translate");
    if (translation) operations.push({ id: "translate", operation: "translate_" + translation.target });
    return operations;
  }
  async function mockPlan(plan, owner) {
    const steps = mockSteps(plan);
    if (!steps) return false;
    if (owner === "single" && plan.steps.some(step => step.enabled && step.id === "cleanup")) {
      steps.unshift({ id: "cleanup", operation: "ai_cleanup" });
    }
    for (const [i, { id, operation, comboOptions }] of steps.entries()) {
      const event = { type: "postprocess_pipeline", step: id, comboOptions, index: i + 1, total: steps.length };
      launcherRuntime.onBackendEvent({ ...event, stage: "step_start" });
      if (!await mockReview(operation || id, owner, comboOptions)) return false;
      launcherRuntime.onBackendEvent({ ...event, stage: "step_done" });
    }
    return true;
  }
  let recentHistory = { enabled: true, entries: [] };
  try { const raw = JSON.parse(localStorage.getItem("maw.launcher.mock.recent_projects")); if (raw && Array.isArray(raw.entries)) recentHistory = raw; } catch (_) { /* 默认空记录。 */ }
  const recentPayload = () => ({ ok: true, enabled: recentHistory.enabled !== false,
    reopenLast: recentHistory.reopenLast !== false, lastEditedPath: recentHistory.enabled ? recentHistory.lastEditedPath || "" : "",
    entries: recentHistory.entries.map((entry) => ({ ...entry, exists: true })), limit: 30 });
  let saved = { apiKey: "", region: "beijing", language: "", workspaceId: "", guiLang: localStorage.getItem("maw.launcher.ui-language") || "", customDisplayName: "", openaiBaseUrl: "https://api.openai.com/v1", openaiModel: "whisper-1", postprocessApiKeys: {}, postprocessVerified: {}, theme: null, outputSubfolder: true, perVideoSubfolder: false, attachModelName: false, notifyOnComplete: false, gapSplit: "", minLen: "", maxLen: "", minWords: "", maxWords: "" };
  const chainedPath = (path, operation, fallback) => path
    ? path.replace(/(\.[^.\\/]+)$/u, `.${operation}$1`)
    : fallback;
  const postprocessSettings = {};
  const comboKey = "maw.launcher.mock.ai-workflows";
  const readCombo = () => { try { const value = JSON.parse(localStorage.getItem(comboKey) || "[]"); return Array.isArray(value) ? value : null; } catch { return null; } };
  const writeCombo = (items) => { localStorage.setItem(comboKey, JSON.stringify(items)); };
  const validComboName = (name) => typeof name === "string" && Boolean(name.trim()) && name.length <= 120 && !/[<>:"/\\|?*\u0000-\u001f]/u.test(name) && !/[. ]$/u.test(name) && !/\.json$/iu.test(name) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name) && !["__proto__", "constructor", "prototype", ".", ".."].includes(name.toLowerCase());
  const apiKeyRequired = (id, baseUrl) => {
    if (!isCustomSlotId(id)) return true;
    try {
      const url = String(baseUrl || "");
      return !["localhost", "127.0.0.1", "[::1]"].includes(new URL(url.includes("://") ? url : `http://${url}`).hostname);
    } catch { return true; }
  };
  const savePostprocessSettings = ({ providerId, apiKey, ...values }) => {
    const previous = postprocessSettings[providerId] || {};
    const next = { ...previous };
    if (values.defaultParallelism) {
      saved.batchSettings = {defaultParallelism:values.defaultParallelism, reduceOnLimit:values.reduceOnLimit};
      next.providerParallelism = values.providerParallelism;
    }
    for (const key of ["baseUrl", "model", "reasoningMode", "displayName"]) {
      if (typeof values[key] === "string") next[key] = values[key].trim();
    }
    const previousKey = saved.postprocessApiKeys[providerId] || "";
    if (apiKey) saved.postprocessApiKeys[providerId] = apiKey;
    if (previous.baseUrl !== next.baseUrl || previous.model !== next.model || previousKey !== (saved.postprocessApiKeys[providerId] || "")) {
      saved.postprocessVerified[providerId] = false;
    }
    postprocessSettings[providerId] = next;
    return {
      ok: true, providerId, ...next,
      label: isCustomSlotId(providerId) ? (next.displayName || "Custom API (or local model)") : (providerId === "deepseek" ? "DeepSeek" : (providerId === "zhipu" ? "智谱 Coding Plan" : "阿里云 Qwen")),
      maskedApiKey: saved.postprocessApiKeys[providerId] ? "sk-…mock" : "",
      apiKeyRequired: apiKeyRequired(providerId, next.baseUrl),
      verified: Boolean(saved.postprocessVerified[providerId]),
    };
  };
  let modelPrepareTimer = 0;
  let alignmentPrepareTimer = 0;
  let alignmentModels = [
    { id: "qwen3-forced-aligner-0.6b", modelId: "qwen3-forced-aligner-0.6b", engine: "qwen", modelRef: "Qwen/Qwen3-ForcedAligner-0.6B", label: "Qwen3-ForcedAligner 0.6B", note: "文本 + 音频输入，输出字词级时间码；复用 Qwen Local Hugging Face 缓存", runtimePackages: ["qwen_asr", "torch"], estimatedSize: "1.7G+", deviceSupport: "gpu_preferred", resourceLevel: "medium", supportsWordTimestamps: true, installed: false, status: "missing", runtimeAvailable: false, detail: "" },
    { id: "firered-asr2-ctc", modelId: "firered-asr2-ctc", engine: "firered", modelRef: "sherpa-onnx-fire-red-asr2-ctc-zh_en-int8-2026-02-25", label: "FireRedASR2-CTC", note: "已知稿对齐；中英及多方言；CPU 可运行；字词时间码", runtimePackages: ["sherpa_onnx", "soundfile"], estimatedSize: "0.9G", deviceSupport: "cpu", resourceLevel: "low", supportsWordTimestamps: true, installed: false, status: "missing", runtimeAvailable: false, detail: "" },
  ];
  return {
    ...mockAsrPresets(),
    get_recent_projects: async () => recentPayload(),
    update_recent_projects: async (payload) => {
      if (payload.action === "clear") { recentHistory.entries = []; recentHistory.lastEditedPath = ""; }
      if (payload.action === "reopenLast") recentHistory.reopenLast = payload.enabled;
      if (payload.action === "remove" && payload.path === recentHistory.lastEditedPath) recentHistory.lastEditedPath = "";
      if (payload.action === "enabled") recentHistory.enabled = payload.enabled;
      if (["remember", "relocate", "remove"].includes(payload.action)) {
        if (!/\.(?:mosp|json)$/iu.test(payload.path || "")) return { ok: false, code: "recent_projects_failed" };
        const previous = payload.previousPath;
        recentHistory.entries = recentHistory.entries.filter((entry) => entry.path !== payload.path && (!previous || entry.path !== previous));
        if (payload.action === "relocate" || (payload.action !== "remove" && recentHistory.enabled)) recentHistory.entries.unshift({ path: payload.path, openedAt: new Date().toISOString() });
        recentHistory.entries = recentHistory.entries.slice(0, 30);
      }
      try { localStorage.setItem("maw.launcher.mock.recent_projects", JSON.stringify(recentHistory)); } catch (_) { return { ok: false, code: "recent_projects_failed" }; }
      return recentPayload();
    },
    get_supporters: async () => ({ ok: true, supporters: [], updatedAt: "", checkedAt: "", source: "none", refreshing: false, error: "" }),
    get_config: async () => {
      const verifiedProvider = (id) => Boolean(saved.postprocessVerified?.[id]);
      const config = {
      platform: /^Mac/u.test(navigator.platform) ? "darwin" : "win32",
      webviewEditor: false,
      webview2Drop: false,
      projectAssociation: false,
      apiKey: saved.apiKey,
      maskedApiKey: saved.apiKey ? "sk-…demo" : "",
      providerId: "qwen",
      modelId: "qwen-audio-3.0-asr-flash-filetrans",
      lastModel: localStorage.getItem(LAST_MODEL_KEY),
      localModelPaths: saved.localModelPaths || {},
       lastLanguage: localStorage.getItem(LAST_LANGUAGE_KEY),
       zoomPercent: Number(localStorage.getItem(ZOOM_PERCENT_KEY)) || ZOOM_DEFAULT,
      region: saved.region,
      language: saved.language,
      workspaceId: saved.workspaceId,
       guiLang: saved.guiLang,
       firstLauncherRun: false,
       startupMedia: "",
       startupPage: localStorage.getItem("maw.launcher.startup-page") === "workbench" ? "workbench" : "transcribe",
       theme: saved.theme,
      openaiBaseUrl: saved.openaiBaseUrl,
      openaiModel: saved.openaiModel,
      showRareLangs: saved.showRareLangs || false,
      outputSubfolder: saved.outputSubfolder,
      perVideoSubfolder: saved.perVideoSubfolder,
      attachModelName: saved.attachModelName,
      gapSplit: saved.gapSplit || "",
      minLen: saved.minLen || "",
      maxLen: saved.maxLen || "",
      minWords: saved.minWords || "",
      maxWords: saved.maxWords || "",
      notifyOnComplete: saved.notifyOnComplete === true,
      appVersion: "2.0.0-beta.1",
      // The demo is not a packaged install; don't guess its architecture or edition.
      windowStyle: navigator.platform.startsWith("Win") ? "integrated" : "native",
      dashscopePricePerSecond: 0.00022,
      jev: { provider: "typesafe", hasApiKey: false, autoSpacing: false },
      releaseTarget: {
        platform: /^Mac/u.test(navigator.platform) ? "macos" :
          /^Win/u.test(navigator.platform) ? "windows" : /^Linux/u.test(navigator.platform) ? "linux" : "",
        arch: "",
        variant: "",
      },
      autoCheckUpdates: true,
      includeBetaUpdates: false,
      asrPresetRoot: saved.asrPresetRoot || "D:\\Models\\MAW\\asr-presets",
      asrPresetRootConfigured: Boolean(saved.asrPresetRoot),
      serverPort: null,
      stickerDir: saved.stickerDir || "",
      postprocessProviders: [
        { id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-flash", reasoningMode: "off", maskedApiKey: "", verified: verifiedProvider("deepseek"), hasApiKey: false, hasBaseUrl: true, hasModel: true, selected: true },
        { id: "zhipu", label: "智谱 Coding Plan", baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4", model: "glm-5.2", reasoningMode: "off", maskedApiKey: "", verified: verifiedProvider("zhipu"), hasApiKey: false, hasBaseUrl: true, hasModel: true, selected: false },
        { id: "qwen", label: "阿里云 Qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus", reasoningMode: "off", maskedApiKey: "", verified: verifiedProvider("qwen"), hasApiKey: false, hasBaseUrl: true, hasModel: true, selected: false },
        { id: "custom", label: saved.customDisplayName || "Custom API (or local model)", defaultLabel: "Custom API (or local model)", displayName: saved.customDisplayName || "", baseUrl: "", model: "", reasoningMode: "off", maskedApiKey: "", verified: verifiedProvider("custom"), hasApiKey: false, hasBaseUrl: false, hasModel: false, selected: false },
        { id: "custom2", label: "Custom API #2", defaultLabel: "Custom API #2", displayName: "", baseUrl: "", model: "", reasoningMode: "off", maskedApiKey: "", verified: verifiedProvider("custom2"), hasApiKey: false, hasBaseUrl: false, hasModel: false, selected: false },
        { id: "custom3", label: "Custom API #3", defaultLabel: "Custom API #3", displayName: "", baseUrl: "", model: "", reasoningMode: "off", maskedApiKey: "", verified: verifiedProvider("custom3"), hasApiKey: false, hasBaseUrl: false, hasModel: false, selected: false },
      ].map((item) => {
        const values = postprocessSettings[item.id] || {};
        const baseUrl = values.baseUrl ?? item.baseUrl;
        const model = values.model ?? item.model;
        return {
          ...item, ...values, ...saved.batchSettings, baseUrl, model,
          label: values.displayName || item.defaultLabel || item.label,
          maskedApiKey: saved.postprocessApiKeys[item.id] ? "sk-…mock" : "",
          hasApiKey: Boolean(saved.postprocessApiKeys[item.id]),
          apiKeyRequired: apiKeyRequired(item.id, baseUrl),
          hasBaseUrl: Boolean(baseUrl), hasModel: Boolean(model),
        };
      }),
      postprocessAutoPlan: saved.postprocessAutoPlan || { version: 1, enabled: false, retainIntermediate: true, steps: [] },
      modelCacheRoot: saved.modelCacheRoot || "D:\\Models\\MAW",
      localRuntime: { status: "missing", ready: false, path: "", pythonPath: "", modelCachePath: saved.modelCacheRoot || "D:\\Models\\MAW", detail: "" },
      ocrRuntime: { status: "missing", ready: false, path: "D:\\Users\\Demo\\AppData\\Local\\MAW\\ocr-runtime", pythonPath: "", modelId: "pp-ocrv6-tiny", modelLabel: "PP-OCRv6 tiny（CPU）", detail: "" },
      ocrModels: [
        { id: "pp-ocrv6-tiny", label: "PP-OCRv6 tiny（CPU）", installed: false, status: "missing", detail: "" },
        { id: "pp-ocrv6-small", label: "PP-OCRv6 small（CPU）", installed: false, status: "missing", detail: "" }
      ],
       ocrModelId: "pp-ocrv6-tiny",
       alignmentModels: alignmentModels.map((model) => ({ ...model, runtimeAvailable: Boolean(state.config?.localRuntime?.ready) })),
      asrPresetRootConfigured: true,
      providers: [
        {
          id: "qwen",
          label: "阿里云百炼（千问）",
          keyButtonLabel: "千问AI平台",
          keyUrl: "https://platform.qianwenai.com/home/",
          apiKey: saved.apiKey,
          maskedApiKey: saved.apiKey ? "sk-…demo" : "",
          supportsSpeaker: true,
          multiLanguage: false,
          commonLanguages: ["", "zh", "yue", "en"],
          models: [
            { id: "qwen-audio-3.0-asr-flash-filetrans", label: "qwen-audio-3.0-asr（热词 / 上下文）", envKey: "DASHSCOPE_API_KEY", note: "支持即时热词、上下文与说话人分离。", priceNote: "阿里云百炼参考价：¥0.00022 / 秒（约 ¥0.792 / 小时）", supportsSpeaker: true, supportsContext: true, supportsHotwords: true, supportsVocabulary: true, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Chinese" }, { id: "yue", label: "粤语 / Cantonese" }, { id: "en", label: "英语 / English" }] },
            { id: "qwen-audio-3.1-asr-flash-filetrans", label: "qwen-audio-3.1-asr（方言 / 热词 / 上下文）", envKey: "DASHSCOPE_API_KEY", note: "支持即时热词、上下文与说话人分离；可选保留方言表达。", priceNote: "阿里云百炼参考价：按 Token 计费，输入 ¥0.8 / 百万 Token、输出 ¥2.7 / 百万 Token", supportsSpeaker: true, supportsContext: true, supportsHotwords: true, supportsVocabulary: true, supportsKeepDialect: true, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Chinese" }, { id: "yue", label: "粤语 / Cantonese" }, { id: "en", label: "英语 / English" }] },
            { id: "fun-asr", label: "fun-asr（支持说话人）", envKey: "DASHSCOPE_API_KEY", note: "支持说话人分离与词级时间戳。", priceNote: "阿里云百炼参考价：¥0.00022 / 秒（约 ¥0.792 / 小时）", supportsSpeaker: true, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] },
            { id: "qwen3-asr-flash-filetrans", label: "qwen3-asr（准确率更高）", envKey: "DASHSCOPE_API_KEY", note: "", priceNote: "阿里云百炼参考价：¥0.00022 / 秒（约 ¥0.792 / 小时）", supportsSpeaker: false, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] }
          ],
          regions: [{ id: "beijing", label: "北京（华北 2，默认）" }, { id: "singapore", label: "新加坡（需要 Workspace ID）" }],
          languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }, { id: "da", label: "丹麦语 / Danish" }]
        },
        {
          id: "openai",
          label: "OpenAI 格式通用接口",
          keyUrl: "https://platform.openai.com/api-keys",
          secondaryKeyUrl: "https://openrouter.ai/keys",
          apiKey: saved.apiKey,
          maskedApiKey: saved.apiKey ? "sk-…demo" : "",
          supportsSpeaker: false,
          multiLanguage: false,
          note: "默认连接 OpenAI 官方服务；OpenRouter 会自动适配预设模型 ID。其他中转站请选择“自定义（Custom）”模型，并填写服务商提供的名称。",
          commonLanguages: ["", "zh", "en"],
          models: [
            { id: "whisper-1", label: "whisper-1", envKey: "MAW_OPENAI_ASR_API_KEY", note: "支持 Prompt 提示词；Whisper 提示词最多 224 tokens。", openrouterNote: "OpenRouter 参考价：$0.006 / 分钟。", priceNote: "OpenAI 官方参考价：$0.006 / 分钟（约 $0.36 / 小时）", supportsSpeaker: false, supportsPrompt: true, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] },
            { id: "gpt-4o-transcribe", label: "gpt-4o-transcribe", envKey: "MAW_OPENAI_ASR_API_KEY", note: "支持 Prompt 提示词。", openrouterNote: "OpenRouter 参考价：输入 $2.50 / 1M tokens，输出 $10 / 1M tokens", priceNote: "OpenAI 官方参考价：输入 $2.50 / 1M audio tokens，输出 $10 / 1M audio tokens", supportsSpeaker: false, supportsPrompt: true, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] },
            { id: "gpt-4o-mini-transcribe", label: "gpt-4o-mini-transcribe", envKey: "MAW_OPENAI_ASR_API_KEY", note: "支持 Prompt 提示词。", openrouterNote: "OpenRouter 参考价：输入 $1.25 / 1M tokens，输出 $5 / 1M tokens", priceNote: "OpenAI 官方参考价：输入 $1.25 / 1M audio tokens，输出 $5 / 1M audio tokens", supportsSpeaker: false, supportsPrompt: true, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] },
            { id: "gpt-transcribe", label: "gpt-transcribe（支持关键词）", envKey: "MAW_OPENAI_ASR_API_KEY", note: "OpenAI 官方推荐的文件转写模型；支持 Prompt 提示词和 Keywords。", openrouterNote: "OpenRouter 参考价：$0.0045 / 分钟；支持 Prompt、Keywords 和 languages[]。", priceNote: "OpenAI 官方参考价：$0.0045 / 分钟（约 $0.27 / 小时）", supportsSpeaker: false, supportsPrompt: true, supportsKeywords: true, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] },
            { id: "gpt-4o-transcribe-diarize", label: "gpt-4o-transcribe-diarize（说话人分离）", envKey: "MAW_OPENAI_ASR_API_KEY", note: "OpenAI 官方说话人分离模型；返回段级 speaker 与时间戳。", openrouterNote: "OpenRouter 不支持 diarize；请改用 OpenAI 官方 Base URL。", priceNote: "OpenAI 官方参考价：输入 $2.50 / 1M audio tokens，输出 $10 / 1M audio tokens", supportsSpeaker: true, supportsDiarization: true, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] },
            { id: "whisper-large-v3-turbo", label: "whisper-large-v3-turbo（OpenRouter）", envKey: "MAW_OPENAI_ASR_API_KEY", note: "", openrouterNote: "OpenRouter 参考价：$0.04 / 小时", supportsSpeaker: false, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] },
            { id: "whisper-large-v3", label: "whisper-large-v3（OpenRouter）", envKey: "MAW_OPENAI_ASR_API_KEY", note: "", openrouterNote: "OpenRouter 参考价：$0.0015 / 分钟（约 $0.09 / 小时）", supportsSpeaker: false, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] },
            { id: OPENAI_ASR_CUSTOM_MODEL_ID, label: "自定义（Custom）", envKey: "MAW_OPENAI_ASR_API_KEY", note: "选择后填写自定义 ASR 模型名。", supportsSpeaker: false, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }] }
          ],
          regions: [],
          languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }]
        },
        {
          id: "local",
          label: "本地模型（Beta）",
          kind: "local",
          requiresApiKey: false,
          keyUrl: "",
          apiKey: "",
          maskedApiKey: "",
          supportsSpeaker: false,
          multiLanguage: false,
          commonLanguages: ["", "zh", "en", "ja", "ko", "fr", "de", "es", "ru"],
          models: [
            { id: "qwen3-asr-local", label: "Qwen3-ASR 0.6B（推荐）", envKey: "", note: "轻量多语种识别；原生字词级时间码；可复用 Qwen3-ForcedAligner", supportsSpeaker: false, supportsWordTimestamps: true, deviceSupport: "cpu_gpu", resourceLevel: "medium", estimatedSize: "1.7G+", kind: "local", engine: "qwen-asr", modelRef: "Qwen/Qwen3-ASR-0.6B", languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }], localStatus: { status: "missing", runtimeAvailable: true, installed: false, path: "", detail: "", canPrepare: true } },
            { id: "qwen3-asr-1.7b-local", label: "Qwen3-ASR 1.7B", envKey: "", note: "更高识别质量；原生字词级时间码；可复用 Qwen3-ForcedAligner；资源占用更高", supportsSpeaker: false, supportsWordTimestamps: true, deviceSupport: "gpu_preferred", resourceLevel: "high", estimatedSize: "4G+", kind: "local", engine: "qwen-asr", modelRef: "Qwen/Qwen3-ASR-1.7B", languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }], localStatus: { status: "missing", runtimeAvailable: true, installed: false, path: "", detail: "", canPrepare: true } },
            { id: "fun-asr-nano-local", label: "Fun-ASR-Nano 2512（GPU）", envKey: "", note: "LLM-ASR 路线；中英日及中文方言，建议使用 CUDA", supportsSpeaker: false, hidden: true, kind: "local", engine: "funasr", modelRef: "FunAudioLLM/Fun-ASR-Nano-2512", languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Chinese" }, { id: "yue", label: "粤语 / Cantonese" }, { id: "en", label: "英语 / English" }, { id: "ja", label: "日语 / Japanese" }], localStatus: { status: "missing", runtimeAvailable: true, installed: false, path: "", detail: "", canPrepare: true } },
            { id: "funasr-local", label: "FunASR paraformer-zh", envKey: "", note: "中文向 FunASR 路线；保留作为兼容选项", supportsSpeaker: false, hidden: true, kind: "local", engine: "funasr", modelRef: "paraformer-zh", languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Chinese" }, { id: "en", label: "英语 / English" }], localStatus: { status: "missing", runtimeAvailable: true, installed: false, path: "", detail: "", canPrepare: true } },
            { id: "sensevoice-small-local", label: "SenseVoice Small", envKey: "", note: "多语种识别；默认配合 FSMN-VAD；CPU/GPU 均可运行；可用对齐模型补齐字词时间码", supportsSpeaker: false, supportsWordTimestamps: false, deviceSupport: "cpu_gpu", resourceLevel: "low", estimatedSize: "1G+", kind: "local", engine: "funasr", modelRef: "iic/SenseVoiceSmall", languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Chinese" }, { id: "yue", label: "粤语 / Cantonese" }, { id: "en", label: "英语 / English" }, { id: "ja", label: "日语 / Japanese" }, { id: "ko", label: "韩语 / Korean" }], localStatus: { status: "missing", runtimeAvailable: true, installed: false, path: "", detail: "", canPrepare: true } },
            { id: "moss-transcribe-diarize-local", label: "MOSS Transcribe-Diarize 0.9B", envKey: "", note: "多人转写与说话人分离；仅段级时间码，可用对齐模型补齐字词时间码；建议 GPU", supportsSpeaker: true, supportsWordTimestamps: false, deviceSupport: "gpu_preferred", resourceLevel: "high", estimatedSize: "1.7G+", kind: "local", engine: "moss", modelRef: "OpenMOSS-Team/MOSS-Transcribe-Diarize", languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Chinese" }, { id: "en", label: "英语 / English" }], localStatus: { status: "missing", runtimeAvailable: true, installed: false, path: "", detail: "", canPrepare: true } },
    { id: "firered-asr2-ctc-local", label: "FireRedASR2", envKey: "", note: "中英及多方言；CPU 可运行；字词时间码；可用 ct-punc 改善标点和断句", supportsSpeaker: false, supportsWordTimestamps: true, deviceSupport: "cpu", resourceLevel: "low", estimatedSize: "2G+", kind: "local", engine: "firered", modelRef: "firered-asr2-ctc", languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Chinese" }, { id: "en", label: "英语 / English" }], localStatus: { status: "missing", runtimeAvailable: true, installed: false, path: "", detail: "", canPrepare: true } },
            { id: "whisper-large-v3-local", label: "Faster-Whisper large-v3（实验）", envKey: "", note: "多语种识别；原生词级时间码；CPU/GPU 均可运行；GPU 速度更佳；无说话人分离", supportsSpeaker: false, supportsWordTimestamps: true, deviceSupport: "cpu_gpu", resourceLevel: "high", estimatedSize: "3G+", kind: "local", engine: "whisper", modelRef: "Systran/faster-whisper-large-v3", languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Chinese" }, { id: "en", label: "英语 / English" }], localStatus: { status: "missing", runtimeAvailable: true, installed: false, path: "", detail: "", canPrepare: true } }
          ],
          regions: [],
          languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }, { id: "ja", label: "日语 / Japanese" }]
        },
        {
          id: "doubao",
          label: "火山引擎（豆包）",
          keyUrl: "https://console.volcengine.com/speech/new/setting/apikeys",
          apiKey: "",
          maskedApiKey: "",
          supportsSpeaker: true,
          multiLanguage: false,
          dividerBefore: true,
          note: "媒体会直接上传到火山引擎；单文件需 ≤25MB 且 ≤120 分钟。",
          commonLanguages: ["", "zh", "yue", "en", "ja", "ko"],
          models: [{ id: "volc.seedasr.auc", label: "豆包录音文件识别 2.0（Seed-ASR）", envKey: "VOLC_API_KEY", note: "支持说话人分离与即时热词；2.0 准确率更高。", supportsSpeaker: true, languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }, { id: "ja", label: "日语 / Japanese" }, { id: "ko", label: "韩语 / Korean" }] }],
          regions: [],
          languages: [{ id: "", label: "自动识别" }, { id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }, { id: "ja", label: "日语 / Japanese" }, { id: "ko", label: "韩语 / Korean" }]
        },
        {
          id: "moss",
          label: "MOSS（模思智能 / 说话人分离）",
          keyUrl: "https://platform.moss.cn/app/api-keys",
          keyButtonLabel: "MOSS 控制台",
          secondaryKeyUrl: "https://create.moss.cn/",
          apiKey: "",
          maskedApiKey: "",
          supportsSpeaker: true,
          supportsLanguage: false,
          note: "多人转写向云端服务：媒体会直接上传到 MOSS（模思智能开放平台）；单次任务需 ≤60 分钟；自动识别语言，不支持指定语言。",
          commonLanguages: [],
          models: [{ id: "moss-transcribe-diarize-pro", label: "MOSS 转写说话人分离（Pro）", envKey: "MOSS_API_KEY", note: "多人转写与说话人分离；超长句段按断句设置自动拆分，字词时间码可用对齐模型补齐。", priceNote: "MOSS 参考价：说话人分离转写促销价 ¥1.20 / 小时（原价 ¥2 / 小时）", supportsSpeaker: true, supportsKeywords: true, languages: [] }],
          regions: [],
          languages: []
        },
        {
          id: "soniox",
          label: "Soniox STT（海外 / 小语种）",
          keyUrl: "https://console.soniox.com",
          apiKey: "",
          maskedApiKey: "",
          supportsSpeaker: true,
          multiLanguage: true,
          commonLanguages: ["zh", "en", "ja", "ko"],
          models: [{ id: "stt-async-v6", label: "Soniox Async STT（v6，上下文）", envKey: "SONIOX_API_KEY", note: "当前主力模型；支持提示词、说话人与字词时间码。", priceNote: "Soniox 参考价：异步文件转写约 $0.10 / 小时；按 token 计费，音频输入 $1.50 / 1M，输入文本 $3.50 / 1M。", supportsSpeaker: true, supportsContext: true, languages: [{ id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }, { id: "ja", label: "日语 / Japanese" }, { id: "ko", label: "韩语 / Korean" }, { id: "fr", label: "法语 / French" }, { id: "de", label: "德语 / German" }] }, { id: "stt-async-v5", label: "Soniox Async STT（v5，旧版）", envKey: "SONIOX_API_KEY", note: "旧版模型，2026-12-15 移除后自动转 v6；支持提示词、说话人与字词时间码。", priceNote: "Soniox 参考价：异步文件转写约 $0.10 / 小时；按 token 计费，音频输入 $1.50 / 1M，输入文本 $3.50 / 1M。", supportsSpeaker: true, supportsContext: true, languages: [{ id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }, { id: "ja", label: "日语 / Japanese" }, { id: "ko", label: "韩语 / Korean" }, { id: "fr", label: "法语 / French" }, { id: "de", label: "德语 / German" }] }],
          regions: [],
          languages: [{ id: "zh", label: "中文 / Mandarin" }, { id: "en", label: "英语 / English" }, { id: "ja", label: "日语 / Japanese" }, { id: "ko", label: "韩语 / Korean" }, { id: "fr", label: "法语 / French" }, { id: "de", label: "德语 / German" }]
        },
        {
          id: "bcut",
          label: "必剪（非官方 / 免费 / 实验性）",
          keyUrl: "https://github.com/SocialSisterYi/bcut-asr",
          apiKey: "",
          maskedApiKey: "",
          supportsSpeaker: false,
          multiLanguage: false,
          requiresApiKey: false,
          supportsLanguage: false,
          note: "非官方免费接口：无需 API Key，仅支持中文，单文件上限 2 小时；接口可能随时变更、失效或触发限流，请勿高频调用。重要或批量任务建议使用上方正式供应商。",
          commonLanguages: [],
          models: [{ id: "bcut-asr", label: "必剪（免 Key / 仅中文）", envKey: "", note: "逐字毫秒时间戳；无需 API Key。", supportsSpeaker: false, languages: [{ id: "", label: "中文（自动识别）" }] }],
          regions: [],
          languages: [{ id: "", label: "中文（自动识别）" }]
        },
        {
          id: "deepseek", label: "DeepSeek（？）", keyUrl: "", apiKey: "", maskedApiKey: "",
          supportsSpeaker: false, multiLanguage: false, requiresApiKey: false, supportsLanguage: false,
          note: "🐳 蓝色大肥鱼上线了语音识别，但只回纯文本：没有时间码、单次最长 2 分钟，做不了字幕！\n不过你可以在「AI处理」中使用它来翻译啥的。", commonLanguages: [], regions: [], languages: [],
          models: [{ id: "deepseek-not-an-asr", label: "DeepSeek ASR 只生成纯文本，不带时间码，真不适合", envKey: "", note: "被问太多次了所以专门加上这个说明 _(:з」∠)_", languages: [] }],
        }
      ]
      };
      const version = /^v?(\d+)\.\d+\.\d+(?:[-+.]?[0-9A-Za-z.-]+)?$/u.exec(config.appVersion);
      const standaloneEditorSupported = version !== null && Number(version[1]) < 2;
      const provider = config.providers.find(item => item.id === config.providerId);
      return { ...config, standaloneEditorSupported, models: provider.models, regions: provider.regions, languages: provider.languages };
    },
    default_output: async ({ mediaPath, providerId, modelId, testRun }) => {
      let path = "";
      if (mediaPath) {
        const sep = mediaPath.includes("\\") ? "\\" : "/";
        const dirIndex = Math.max(mediaPath.lastIndexOf("/"), mediaPath.lastIndexOf("\\"));
        const dir = dirIndex >= 0 ? mediaPath.slice(0, dirIndex + 1) : "";
        const stem = mediaPath.slice(dirIndex + 1).replace(/\.[^.\\/]+$/, "");
        const tag = saved.attachModelName === false ? "" : (providerId === "openai" ? ".custom-asr" : (providerId === "soniox" ? ".soniox" : (providerId === "moss" ? ".moss-pro" : (providerId === "bcut" ? ".bcut" : (providerId === "local" ? (modelId.includes("sensevoice") ? ".sensevoice-local" : (modelId.includes("firered") ? ".firered-local" : (modelId.includes("moss") ? ".moss-local" : ((modelId.includes("funasr") || modelId.includes("fun-asr")) ? ".funasr-local" : (modelId.includes("1.7b") ? ".qwen3-asr-1.7b-local" : ".qwen-asr-local"))))) : (modelId === "fun-asr" ? ".fun-asr" : ((modelId === "qwen-audio-3.0-asr-flash-filetrans" || modelId === "qwen-audio-3.1-asr-flash-filetrans") ? ".qwen-audio" : ".qwen3-asr-api")))))));
        let outputDir = dir;
        if (saved.outputSubfolder) {
          const root = saved.perVideoSubfolder ? `${stem}_maw` : "_maw";
          outputDir = dir ? `${dir}${root}${sep}` : `${root}${sep}`;
        }
        path = `${outputDir}${stem}${tag}${testRun ? "-test" : ""}.srt`;
      }
      return { ok: true, path };
    },
    get_audio_tracks: async ({ mediaPath = "" } = {}) => VIDEO_EXTS.has(ext(mediaPath)) ? ({ ok: true,
      metadata: { durationSeconds: 1421, width: 1920, height: 1080, sizeBytes: 509607936 },
      tracks: [
      { audioIndex: 0, streamIndex: 1, title: "Mix", channels: 2, sampleRate: 48000, default: true },
      { audioIndex: 1, streamIndex: 2, title: "Voice", channels: 2, sampleRate: 48000, default: false },
      { audioIndex: 2, streamIndex: 3, title: "OriginSound", channels: 2, sampleRate: 48000, default: false },
    ] }) : ({ ok: true, tracks: [], metadata: { durationSeconds: 180, sampleRate: 48000 } }),
    choose_file: async ({ kind, multiple }) => kind === "media" && multiple
      ? { ok: true, paths: ["D:\\Demo\\clip.mp4", "D:\\Demo\\interview.mp4", "D:\\Demo\\podcast.m4a"] }
      : ({ ok: true, path: kind === "json" ? "D:\\Demo\\project.json" : (kind === "subtitle" ? "D:\\Demo\\project.mosp" : (kind === "subtitle-burn" ? "D:\\Demo\\clip.srt" : (kind === "video" ? "D:\\Demo\\clip.mp4" : (kind === "ffconcat" ? "D:\\Demo\\clip.ffconcat" : (kind === "script" ? "D:\\Demo\\script.txt" : (kind === "hotwords" ? "D:\\Demo\\hotwords.txt" : "D:\\Demo\\clip.mp4")))))) }),
    read_script_preview: async () => ({ ok: true, path: "D:\\Demo\\script.txt", preview: "第一行\n第二行", truncated: false }),
    read_hotword_file: async () => ({ ok: true, path: "D:\\Demo\\hotwords.txt", text: "张三\n阿里云百炼\n专业术语\n" }),
    test_and_save_asr_settings: async () => ({ ok: false, errorCode: "probe_demo" }),
    save_settings: async (payload) => { saved = { ...saved, ...payload }; if (Object.prototype.hasOwnProperty.call(payload, "modelCacheRoot")) { state.config.modelCacheRoot = payload.modelCacheRoot || ""; state.config.localRuntime = { ...(state.config.localRuntime || {}), modelCachePath: payload.modelCacheRoot || "D:\\Models\\MAW" }; } return { ok: true, maskedApiKey: payload.apiKey ? "sk-…mock" : "", modelCacheRoot: Object.prototype.hasOwnProperty.call(payload, "modelCacheRoot") ? (payload.modelCacheRoot || "") : (state.config?.modelCacheRoot || ""), message: "mock saved" }; },
    get_local_runtime: async () => ({ ok: true, ...(state.config?.localRuntime || { status: "missing", ready: false }) }),
    get_local_runtime_inventory: async () => {
      const runtime = state.config?.localRuntime || { status: "missing", ready: false };
      const installed = Boolean(runtime.ready);
      const components = ["faster_whisper", "funasr", "qwen_asr", "jieba", "torch", "torchaudio", "quapeaks", "sherpa_onnx", "soundfile"].map((name) => ({ name, required: true, installed }));
      const inventory = runtime.inventory || { status: runtime.status || "missing", ready: installed, runtimeVersionExpected: "7", runtimeVersionInstalled: installed ? (runtime.runtimeVersion || "7") : "", pythonVersionExpected: "3.11", pythonVersionInstalled: installed ? "3.11" : "", manifestStatus: installed ? "ready" : "", installedAt: installed ? Math.floor(Date.now() / 1000) : 0, components };
      return { ok: true, ...runtime, inventory };
    },
    install_local_runtime: async () => { state.config.localRuntime = { status: "ready", ready: true, path: "D:\\Users\\Demo\\AppData\\Local\\MAW\\local-runtime", detail: "本地运行环境已就绪。" }; setTimeout(() => launcherRuntime.onBackendEvent({ type: "localRuntimeReady", runtime: state.config.localRuntime }), 400); return { ok: true, installing: true }; },
     cancel_local_runtime: async () => ({ ok: true }),
     get_alignment_models: async () => ({ ok: true, runtime: state.config?.localRuntime || {}, modelCacheRoot: state.config?.modelCacheRoot || "D:\\Models\\MAW", models: alignmentModels.map((model) => ({ ...model, runtimeAvailable: Boolean(state.config?.localRuntime?.ready) })) }),
     prepare_alignment_model: async ({ modelId }) => { clearTimeout(alignmentPrepareTimer); alignmentPrepareTimer = setTimeout(() => { const model = alignmentModels.find((item) => item.id === modelId); if (model) { model.status = "installed"; model.installed = true; model.runtimeAvailable = true; model.detail = "已检测到对齐模型。"; } launcherRuntime.onBackendEvent({ type: "alignmentModelPrepared", modelId, status: "installed" }); }, 400); return { ok: true, preparing: true, modelId }; },
     cancel_alignment_model: async () => { clearTimeout(alignmentPrepareTimer); setTimeout(() => launcherRuntime.onBackendEvent({ type: "alignmentPrepareCancelled" }), 80); return { ok: true, cancelling: true }; },
    get_ocr_term_live: async () => ({ok:true}),
    prepare_ocr_term_model: async ({modelId, confirmed}) => {
      const model = state.config.ocrModels?.find(m => m.id === modelId);
      if (!confirmed || !model || !state.config.ocrRuntime?.ready) return {ok:false};
      model.offlineReady = true;
      return {ok:true};
    },
    get_ocr_term_options: async () => ({ok:true, cacheRoot:"demo/ocr-terms", providers:[]}),
    run_ocr_terms: async ({ rescan, cacheOnly, operationId, aiProvider, expectedModel, expectedBaseUrl, lowReasoning, aiParallelism, ...options }) => {
      if (!cacheOnly && !state.config.ocrRuntime.ready) return { ok: false, code: "ocr_runtime_missing" };
      const key = JSON.stringify(options);
      const cacheHit = !rescan && key === scanKey;
      if (cacheOnly && !cacheHit) return { ok: false, code: "ocr_terms_rescan_required" };
      if (!cacheHit) scanGeneration++;
      scanKey = key;
      const candidates = ["丝柯克", "芙宁娜", "福宁娜", "MAW", "设置"].map((word, i) => ({
        word, eventCount: 5 - i, score: 70 - i * 15, variants: [], contexts: [word],
        reasons: [{ key: i === 4 ? "ignore_word" : "high_confidence", delta: i === 4 ? -60 : 6 }],
        events: [{ evidence: [{ tMs: 2000 * i, sourceText: word, box: [255, 94, 385, 146], frame: "frame-" + i + ".jpg" }] }],
      }));
      return { ok: true, sourceId: options.mediaPath, generation: String(scanGeneration), cacheHit,
        candidates, scan: { framesTotal: 12, framesFailed: 0, truncated: false } };
    },
    get_ocr_term_frame: async ({ frame }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 640; canvas.height = 240;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#242635"; ctx.fillRect(0, 0, 640, 240);
      ctx.fillStyle = "#fff"; ctx.font = "32px sans-serif"; ctx.textAlign = "center";
      ctx.fillText(["丝柯克", "芙宁娜", "福宁娜", "MAW", "设置"][Number(frame.split("-")[1].split(".")[0])], 320, 132);
      return { ok: true, image: canvas.toDataURL("image/jpeg") };
    },
    get_ocr_runtime: async () => ({ ok: true, ...(state.config?.ocrRuntime || { status: "missing", ready: false }), models: (state.config?.ocrModels || []).map(m => ({ ...m, offlineReady: m.offlineReady ?? !!state.config.ocrRuntime.ready })) }),
    save_ocr_settings: async ({ runtimePath }) => { state.config.ocrRuntime = { ...(state.config.ocrRuntime || {}), path: runtimePath || "D:\\Users\\Demo\\AppData\\Local\\MAW\\ocr-runtime" }; return { ok: true, runtimePath: state.config.ocrRuntime.path, runtime: state.config.ocrRuntime }; },
save_local_settings: async ({ runtimePath }) => { state.config.localRuntime = { ...(state.config.localRuntime || {}), path: runtimePath || "D:\\Users\\Demo\\AppData\\Local\\MAW\\local-runtime" }; return { ok: true, runtimePath: state.config.localRuntime.path, runtime: state.config.localRuntime }; },
    install_ocr_runtime: async () => { state.config.ocrRuntime = { ...(state.config.ocrRuntime || {}), status: "ready", ready: true, modelInstalled: true, detail: "OCR 模型已安装，可以在工具箱中使用。" }; state.config.ocrModels = (state.config.ocrModels || []).map((model) => ({ ...model, installed: true, status: "installed", detail: state.config.ocrRuntime.detail })); setTimeout(() => launcherRuntime.onBackendEvent({ type: "ocrRuntimeReady", runtime: state.config.ocrRuntime, models: state.config.ocrModels }), 400); return { ok: true, installing: true }; },
    cancel_ocr_runtime: async () => ({ ok: true }),
    inspect_model_cache: async () => ({ ok: true, rows: [] }),
    get_local_models: async ({ modelId, modelPath, modelPaths = {} }) => ({ ok: true, runtime: state.config?.localRuntime || {}, models: (state.config?.providers.find((item) => item.id === "local")?.models || []).map((model) => { const path = model.id === modelId ? modelPath : modelPaths[model.id]; return { ...model, localStatus: { ...(model.localStatus || {}), ...(path ? { status: "installed", installed: true, path, detail: "已使用指定的模型目录。" } : {}) } }; }) }),
    prepare_local_model: async ({ modelId }) => { clearTimeout(modelPrepareTimer); modelPrepareTimer = setTimeout(() => { state.config?.providers.find((item) => item.id === "local")?.models.forEach((model) => { if (model.id === modelId) model.localStatus = { ...(model.localStatus || {}), status: "installed", installed: true, runtimeAvailable: true, canPrepare: false, detail: "已检测到本地模型。" }; }); launcherRuntime.onBackendEvent({ type: "modelPrepared", modelId }); }, 400); return { ok: true, preparing: true, modelId }; },
    cancel_local_model: async () => { clearTimeout(modelPrepareTimer); setTimeout(() => launcherRuntime.onBackendEvent({ type: "localPrepareCancelled" }), 80); return { ok: true, cancelling: true }; },
     save_prefs: async (payload) => {
       if (Object.prototype.hasOwnProperty.call(payload, "startupPage")) {
         if (!["workbench", "transcribe"].includes(payload.startupPage)) return { ok: false, code: "config_save_failed" };
         try {
           localStorage.setItem("maw.launcher.startup-page", payload.startupPage);
         } catch {
           return { ok: false, code: "config_save_failed" };
         }
       }
       if (Object.prototype.hasOwnProperty.call(payload, "guiLang")) { saved.guiLang = payload.guiLang; localStorage.setItem("maw.launcher.ui-language", payload.guiLang); } if (Object.prototype.hasOwnProperty.call(payload, "modelId")) localStorage.setItem(LAST_MODEL_KEY, payload.modelId || ""); if (Object.prototype.hasOwnProperty.call(payload, "localModelPaths")) saved.localModelPaths = payload.localModelPaths; if (Object.prototype.hasOwnProperty.call(payload, "language")) localStorage.setItem(LAST_LANGUAGE_KEY, payload.language || ""); if (Object.prototype.hasOwnProperty.call(payload, "showRareLangs")) saved.showRareLangs = Boolean(payload.showRareLangs); for (const key of ["outputSubfolder", "perVideoSubfolder", "attachModelName", "notifyOnComplete"]) { if (Object.prototype.hasOwnProperty.call(payload, key)) saved[key] = Boolean(payload[key]); } if (["gapSplit", "minLen", "maxLen", "minWords", "maxWords"].some((key) => Object.prototype.hasOwnProperty.call(payload, key))) { for (const key of ["gapSplit", "minLen", "maxLen", "minWords", "maxWords"]) { saved[key] = String(payload[key] ?? "").trim(); } } if (Object.prototype.hasOwnProperty.call(payload, "theme")) saved.theme = payload.theme || "system"; if (Object.prototype.hasOwnProperty.call(payload, "zoomPercent")) localStorage.setItem(ZOOM_PERCENT_KEY, String(payload.zoomPercent)); return { ok: true, zoomPercent: Number(localStorage.getItem(ZOOM_PERCENT_KEY)) || ZOOM_DEFAULT }; },
    open_url: async ({ url }) => { window.open(url, "_blank"); return { ok: true }; },
    open_runtime_folder: async () => ({ ok: true }),
    open_blank_html: async () => ({ ok: true }),
    check_ffmpeg: async () => ({ ok: true, found: true, directory: "D:\\FFmpeg\\bin", ffmpeg: "D:\\FFmpeg\\bin\\ffmpeg.exe", ffprobe: "D:\\FFmpeg\\bin\\ffprobe.exe" }),
    save_ffmpeg_path: async ({ path }) => ({ ok: Boolean(path), found: Boolean(path), directory: path || "", ffmpeg: path || "", ffprobe: path || "" }),
    choose_folder: async ({ kind } = {}) => ({ ok: true, path: kind === "transcription-output" ? "D:\\Exports" : kind === "model-cache" ? "D:\\Models\\MAW" : (kind === "ocr-runtime" ? "D:\\Models\\MAW\\ocr-runtime" : (kind === "runtime" ? "D:\\Users\\Demo\\AppData\\Local\\MAW\\local-runtime" : "D:\\Stickers")) }),
    save_sticker_dir: async ({ path }) => { saved.stickerDir = path || ""; return { ok: Boolean(path), stickerDir: saved.stickerDir, field: path ? "" : "stickerDir", error: path ? "" : "missing" }; },
    open_sticker_folder: async () => saved.stickerDir ? { ok: true } : { ok: false, code: "sticker_dir_invalid" },
    get_postprocess_settings: async ({ providerId }) => { const apiKey = saved.postprocessApiKeys[providerId] || ""; return { ok: true, providerId, apiKey, maskedApiKey: apiKey ? "sk-…mock" : "" }; },
    save_postprocess_settings: async (payload) => savePostprocessSettings(payload),
    test_postprocess_connection: async () => ({
      ok: false, code: "postprocess_connection_failed", connectionHint: "demo",
    }),
    save_postprocess_plan: async ({ plan }) => { saved.postprocessAutoPlan = plan; return { ok: true, plan }; },
    list_combo_presets: async () => { const items = readCombo(); return items ? { ok: true, presets: items.map(({ name }) => ({ name, valid: true })) } : { ok: false }; },
    get_combo_preset: async ({ name }) => { const found = readCombo()?.find((item) => item.name === name); return found ? { ok: true, parameters: { ...found.parameters } } : { ok: false }; },
    save_combo_preset: async ({ name, parameters, overwrite = false }) => {
      const items = readCombo();
      if (!items || !validComboName(name) || typeof overwrite !== "boolean") return { ok: false };
      const index = items.findIndex((item) => item.name.toLowerCase() === String(name).toLowerCase());
      if (index >= 0 && !overwrite) return { ok: false, code: "combo_preset_exists" };
      if (index < 0 && overwrite) return { ok: false };
      if (!parameters || Object.keys(parameters).length !== 6 || !["proofread", "resegment", "bold", "generateComparison"].every((key) => typeof parameters[key] === "boolean") || !(parameters.proofread || parameters.resegment || parameters.bold) || !Number.isInteger(parameters.maxChars) || parameters.maxChars < 0 || parameters.maxChars > 500 || typeof parameters.customPrompt !== "string") return { ok: false };
      const fields = ["proofread", "resegment", "bold", "maxChars", "customPrompt", "generateComparison"];
      const entry = { name: index < 0 ? name : items[index].name, parameters: Object.fromEntries(fields.map((key) => [key, parameters[key]])) };
      if (index < 0) items.push(entry); else items[index] = entry;
      writeCombo(items); return { ok: true, name: entry.name };
    },
    rename_combo_preset: async ({ oldName, newName }) => { const items = readCombo(); if (!items || !validComboName(newName)) return { ok: false }; const item = items.find((entry) => entry.name === oldName); if (!item || items.some((entry) => entry.name.toLowerCase() === newName.toLowerCase())) return { ok: false }; item.name = newName; writeCombo(items); return { ok: true, name: newName }; },
    delete_combo_preset: async ({ name, confirmed }) => { if (confirmed !== true) return { ok: false }; const items = readCombo(); if (!items || !items.some((entry) => entry.name === name)) return { ok: false }; writeCombo(items.filter((entry) => entry.name !== name)); return { ok: true }; },
    preview_postprocess_plan: async ({ plan }) => {
      const operations = plan.manualReview ? mockSteps(plan) : [];
      if (!operations) return { ok: false, code: "incompatible_plan" };
      const combo = operations.find(step => step.id === "combo");
      const steps = [];
      for (const step of plan.steps.filter(s => s.enabled)) {
        if (combo && ["proofread", "resegment"].includes(step.id)) {
          if (!steps.some(s => s.id === "combo")) steps.push({ ...combo, review: true });
        } else steps.push({ id: step.id, review: plan.manualReview && ["cleanup", "proofread", "resegment", "translate"].includes(step.id) });
      }
      return { ok: true, steps };
    },
    validate_postprocess_plan: async ({ plan }) => plan?.manualReview && plan.reviewBold && !mockSteps(plan)
      ? { ok: false, errors: [{ step: "combo", field: "autoReviewBold", message: t("review_incompatible") }] }
      : { ok: true, plan, errors: [] },
    get_postprocess_models: async ({ providerId }) => ({ ok: true, providerId, models: providerId === "qwen" ? ["qwen-plus", "qwen3-max"] : (providerId === "zhipu" ? ["glm-5.2", "glm-4.5"] : (providerId === "custom" ? ["local-model"] : ["deepseek-flash", "deepseek-v4-pro"])) }),
    open_file: async ({ path }) => ({ ok: Boolean(path) }),
    open_containing_folder: async ({ path }) => ({ ok: Boolean(path) }),
    retry_postprocess: async () => ({ ok: false, error: "No failed automatic post-processing run." }),
    get_background_tasks: async () => ({ ok: true, tasks: [] }),
    run_script_match: async ({ projectPath, srtPath, outputMode }) => ({ ok: true, projectPath: outputMode === "srt" ? "" : chainedPath(projectPath, "match", "D:\\Demo\\clip.match.mosp"), srtPath: outputMode === "json" ? "" : chainedPath(srtPath, "match", "D:\\Demo\\clip.match.srt"), warnings: [] }),
     run_ocr_dedup: async ({ projectPath, srtPath, outputMode, report }) => ({ ok: true, projectPath: outputMode === "srt" ? "" : chainedPath(projectPath, "ocr-dedup", "D:\\Demo\\clip.ocr-dedup.mosp"), srtPath: outputMode === "json" ? "" : chainedPath(srtPath, "ocr-dedup", "D:\\Demo\\clip.ocr-dedup.srt"), reportPath: report ? "D:\\Demo\\clip.ocr-dedup.csv" : "", warnings: ["OCR 字幕去重完成：新增禁用 1 条，已有禁用 0 条，实际 OCR 1 条，跳过 0 条。"] }),
     run_timestamp_alignment: async ({ projectPath, srtPath, outputMode }) => ({ ok: true, projectPath: outputMode === "srt" ? "" : chainedPath(projectPath, "timestamps", "D:\\Demo\\clip.timestamps.mosp"), srtPath: outputMode === "json" ? "" : chainedPath(srtPath, "timestamps", "D:\\Demo\\clip.timestamps.srt"), warnings: [] }),
    get_episode_words: async ({ mediaPath }) => episodeWords.get(mediaPath) || { ok:true, text:"", revision:"0" },
    save_episode_words: async ({ mediaPath, text, revision }) => {
      if ((episodeWords.get(mediaPath)?.revision || "0") !== revision) return { ok:false, code:"stale" };
      const next = { ok:true, text, revision:String(Number(revision) + 1) };
      episodeWords.set(mediaPath, next);
      return next;
    },
    get_hotwords: async () => globalWords,
    save_hotwords: async ({ text, revision }) => {
      if (revision !== globalWords.revision) return { ok: false, code: "stale" };
      // Repeated section headers and identical words in separate topics are significant.
      const normalized = /^\s*\[[^\]\n]*\]\s*$/mu.test(text) ? text.trim()
        : [...new Set(text.split("\n").map(word => word.trim()).filter(Boolean))].join("\n");
      globalWords = { ok: true, text: normalized, revision: String(Number(revision) + 1) };
      return globalWords;
    },
    list_review_terms: async () => mockTerms(),
    save_review_term: async ({ source, target, overwrite, previous }) => {
      if (overwrite && (!previous || spellingPairs.get(source) !== previous)) return { ok: false, code: "stale" };
      if (!overwrite && spellingPairs.has(source)) return { ok: false, code: "duplicate" };
      if (!overwrite && spellingPairs.size >= 250) return { ok: false, code: "limit" };
      for (let word = target; word; word = spellingPairs.get(word)) {
        if (word === source) return { ok: false, code: "cycle" };
      }
      spellingPairs.set(source, target);
      return mockTerms();
    },
    delete_review_term: async ({ source, target, confirmed }) => {
      if (!confirmed || spellingPairs.get(source) !== target) return { ok: false, code: "stale" };
      spellingPairs.delete(source);
      return mockTerms();
    },
    get_ai_review: async (payload = {}) => {
      if (!payload || typeof payload !== "object" || Array.isArray(payload)
        || (Object.keys(payload).length && (Object.keys(payload).length !== 1
          || typeof payload.knownReviewId !== "string" || !/^[a-zA-Z0-9_-]+$/u.test(payload.knownReviewId)))) {
        return { ok: false, code: "invalid_review" };
      }
      if (!reviews.length) return { ok: true, pending: false };
      const { reviewId, view } = reviews[0];
      if (payload.knownReviewId === reviewId) return { ok: true, pending: true, reviewId, unchanged: true };
      return { ok: true, pending: true, reviewId, view };
    },
    review_draft: async ({ reviewId, action, state }) => {
      if (reviews[0]?.reviewId !== reviewId) return { ok: false };
      const key = JSON.stringify(reviews[0].view);
      if (action === "save") drafts.set(key, JSON.parse(JSON.stringify(state)));
      if (action === "delete") drafts.delete(key);
      return { ok: true, state: drafts.get(key) };
    },
    submit_ai_review: async ({ reviewId, answer }) => {
      if (!reviews.length || reviews[0].reviewId !== reviewId) return { ok: false, code: "stale_review" };
      if (answer.action !== "cancel") drafts.delete(JSON.stringify(reviews[0].view));
      reviews.shift().resolve(answer.action !== "cancel");
      return { ok: true };
    },
    cancel_postprocess: async ({ operationId }) => ({ ok: stopReview(operationId) }),
    run_ai_cleanup: async ({ projectPath, srtPath, manualReview, operationId }) => {
      if (manualReview && !await mockReview("ai_cleanup", operationId)) return { ok: false, code: "postprocess_cancelled" };
      return { ok: true, projectPath: chainedPath(projectPath, "cleanup", "demo.cleanup.mosp"),
        srtPath: chainedPath(srtPath, "cleanup", "demo.cleanup.srt"), warnings: [] };
    },
    run_llm_postprocess: async ({ projectPath, srtPath, outputMode, operation, comboOptions, manualReview, operationId }) => {
      if (manualReview && !await mockReview(operation, operationId, comboOptions)) return { ok: false, code: "postprocess_cancelled" };
      return { ok: true, projectPath: outputMode === "srt" && !(operation === "combo" && comboOptions?.bold) ? "" : chainedPath(projectPath, "llm", "D:\\Demo\\clip.llm.mosp"), srtPath: outputMode === "json" ? "" : chainedPath(srtPath, "llm", "D:\\Demo\\clip.llm.srt"), warnings: [], ...(operation === "combo" ? { stats: { batches: 1, successful: 1, failed: 0, unattempted: 0, requests: 1 } } : {}) };
    },
    run_fixed_process: async ({ projectPath, srtPath, outputMode }) => ({ ok: true, projectPath: outputMode === "srt" ? "" : chainedPath(projectPath, "fixed", "D:\\Demo\\clip.fixed.mosp"), srtPath: outputMode === "json" ? "" : chainedPath(srtPath, "fixed", "D:\\Demo\\clip.fixed.srt"), warnings: [] }),
    send_notification: async () => ({ ok: true, sent: false }),
    run_fixed_replacement: async (payload) => launcherRuntime.callBackend("run_fixed_process", payload),
     run_ffconcat_rebuild: async () => ({ ok: true, mediaPath: "D:\\Demo\\clip.gap-removed.mp4" }),
     probe_audio_tracks: async () => ({ ok: true, tracks: [{ audioIndex: 0, streamIndex: 1, codec: "aac", channels: 2, sampleRate: 48000, language: "zh", title: "中文", default: true }, { audioIndex: 1, streamIndex: 2, codec: "aac", channels: 2, sampleRate: 48000, language: "en", title: "English", default: false }] }),
     run_burn_subtitles: async () => ({ ok: true, mediaPath: "D:\\Demo\\clip.subtitled.mp4" }),
     get_burn_subtitle_settings: async () => ({ ok: true, crf: "", preset: "", audioBitrate: "" }),
     save_burn_subtitle_settings: async () => ({ ok: true, message: "saved" }),
     run_extract_audio: async () => ({ ok: true, mediaPath: "D:\\Demo\\clip.audio.m4a", audioTrack: { audioIndex: 0 } }),
     cancel_media_tool: async () => ({ ok: true, cancelling: true }),
     generate_waveform_project: async ({ mediaPath }) => ({ ok: true, mediaPath, projectPath: "D:\\Demo\\clip.waveform.mosp", warnings: [], reapeaksPath: "" }),
     start_alignment_server: async ({ projectPath, scriptPath, mediaPath, gapRemove, guiLang }) => ({ ok: true, url: `http://127.0.0.1:8260/?lang=${guiLang || "zh"}`, projectPath, scriptPath, mediaPath: mediaPath || "D:\\Demo\\clip.mp4", gapRemove }),
     stop_alignment_server: async () => ({ ok: true, stopped: true }),
     check_server_media: async ({ jsonPath }) => ({ ok: Boolean(jsonPath), hasMedia: Boolean(jsonPath), mediaPath: "D:\\Demo\\clip.mp4", mediaExists: Boolean(jsonPath) }),
    start_server: async ({ jsonPath } = {}) => {
      if (jsonPath && recentHistory.enabled) recentHistory.lastEditedPath = jsonPath;
      setTimeout(() => launcherRuntime.onBackendEvent({ type: "log", message: "[mock] would open http://127.0.0.1:8350/ after server responds" }), 120);
      return { ok: true, url: "http://127.0.0.1:8350/" };
    },
    start_workbench_blank: async () => ({ ok: false, code: "sample_project_mock" }),
    start_sample_project: async () => ({ ok: false, code: "sample_project_mock" }),
    get_server_status: async ({ port = "8350" }) => ({ ok: true, running: false, url: `http://127.0.0.1:${port}/` }),
    recent_projects: async () => ({ ok: true, projects: [
      { path: "D:\\Demo\\clip.json", name: "clip.json" },
      { path: "D:\\Demo\\archived\\old-project.mosp", name: "old-project.mosp", exists: false },
    ] }),
    stop_server: async () => ({ ok: true }),
    start_transcription: async ({ autoPostprocess, outputFormats, outputNames, srtPath } = {}) => {
      const result = mockOutputs((srtPath || "D:\\Demo\\clip.srt").replace(/\.srt$/iu, ""), outputFormats, outputNames);
      if (autoPostprocess?.enabled && autoPostprocess.manualReview) {
        void mockPlan(autoPostprocess, "single").then(ok => launcherRuntime.onBackendEvent(ok
          ? { type: "done", result }
          : { type: "error", code: "transcription_cancelled" }));
        return { ok: true };
      }
      setTimeout(() => launcherRuntime.onBackendEvent({ type: "log", message: "[mock] 上传完成" }), 250);
      setTimeout(() => launcherRuntime.onBackendEvent({ type: "done", demo: true, result }), 900);
      return { ok: true };
    },
    cancel_transcription: async () => {
      if (stopReview("single")) return { ok: true };
      setTimeout(() => launcherRuntime.onBackendEvent({ type: "error", code: "transcription_cancelled", detail: "Transcription cancelled" }), 120); return { ok: true }; },
    start_batch_transcription: async ({ items, settings }) => {
      const current = ++batchRun;
      const emit = event => launcherRuntime.onBackendEvent(event);
      const plan = settings?.autoPostprocess;
      const srtOnly = Boolean(settings?.batchSrtOnly);
      const config = { local: settings?.providerId === "local", srtOnly, postprocess: Boolean(plan?.enabled) };
      emit({ type: "batchStarted", total: items.length });
      void (async () => {
        for (const [index, item] of items.entries()) {
          const identity = { itemId: item.id, index };
          emit({ type: "batchItem", ...identity, status: "running" });
          for (const stage of transcriptionStages(config)) {
            emit({ type: "batchItemStage", ...identity, stage, ...config });
            if (stage === "post" && plan.manualReview) {
              if (!await mockPlan(plan, "batch")) {
                if (current === batchRun) emit({ type: "batchDone", cancelled: true });
                return;
              }
            } else {
              await new Promise(resolve => setTimeout(resolve, 180));
            }
            if (current !== batchRun) return;
          }
          const base = item.mediaPath.replace(/\.[^.\\/]+$/u, "");
          const result = mockOutputs(base, settings.outputFormats || (srtOnly ? ["srt"] : undefined), settings.outputNames, true);
          if (!VIDEO_EXTS.has(ext(item.mediaPath))) delete result.videoPath;
          emit({ type: "batchItem", ...identity, status: "done", result });
        }
        emit({ type: "batchDone", total: items.length, manifestPath: "D:\\Demo\\batch.json" });
      })();
      return { ok: true };
    },
    cancel_batch_transcription: async () => {
      ++batchRun;
      stopReview("batch");
      launcherRuntime.onBackendEvent({ type: "batchDone", cancelled: true });
      return { ok: true };
    },
    open_output_folder: async () => ({ ok: true }),
    open_postprocess_folder: async ({ directory }) => ({ ok: Boolean(directory) }),
    open_log_folder: async () => ({ ok: true }),
    open_html: async () => ({ ok: true }),
    open_faq: async () => ({ ok: true })
  };
}
