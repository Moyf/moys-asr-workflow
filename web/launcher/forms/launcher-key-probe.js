// Service text, URLs or error messages must never be echoed back to the user.
const keyProbeDocs = {
  probe_inactive: "error-code-start", probe_unauthenticated: "error-code-start",
  probe_auth: "get-api-key/", probe_workspace: "regions/", probe_model_access: "asr-model",
  probe_model_unavailable: "asr-model", probe_success: "get-temporary-file-url",
};
const keyProviderDocs = {
  soniox: "https://docs.soniox.com/api-reference/errors",
  moss: "https://platform.moss.cn/docs/errors-and-limits/error-codes/",
  doubao: "https://docs.volcengine.com/docs/doubao-voice/error-code-query?lang=zh",
  openai: "https://platform.openai.com/docs/guides/error-codes",
  openrouter: "https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key",
};
const keyProbeFailures = new Set(["api_key_missing", "api_key_invalid_format", "config_save_failed",
  "probe_auth", "probe_unauthenticated", "probe_inactive", "probe_model_access", "probe_model_unavailable", "probe_workspace", "probe_balance",
  "probe_free_quota", "probe_throttled", "probe_quota", "probe_denied", "probe_service", "probe_unexpected",
  "probe_network", "probe_timeout", "probe_demo", "probe_unsupported", "probe_endpoint", "probe_consent"]);
let keySavePending = false;
let keyProbeRevision = 0;
let keyProbeOutcome = "";

function keyProbeOpenAiHost(url = $("openaiBaseUrl").value) {
  try { return new URL(url).hostname; } catch { return ""; }
}
function keyDocUrl() {
  if (!keyProbeOutcome.startsWith("probe_") || ["probe_pending", "probe_demo", "probe_bridge", "probe_unsupported"].includes(keyProbeOutcome)) return "";
  const id = $("provider").value;
  if (id === "qwen") return "https://help.aliyun.com/zh/model-studio/" + (keyProbeDocs[keyProbeOutcome] || "error-code");
  return keyProviderDocs[id === "openai" && keyProbeOpenAiHost() === "openrouter.ai" ? "openrouter" : id] || "";
}
function keyProbeMessage(id, code) {
  const specific = { soniox: ["probe_denied"], moss: ["probe_denied"], doubao: ["probe_model_access", "probe_auth"], openai: ["probe_denied"] };
  if (specific[id]?.includes(code)) code += "_" + id;
  else if (id !== "qwen" && ["probe_pending", "probe_auth", "probe_denied", "probe_model_access",
    "probe_model_unavailable", "probe_balance", "probe_network", "probe_service", "probe_unexpected"].includes(code)) code += "_vendor";
  return code ? t("key_" + code) : "";
}
function renderKeyProbe() {
  const id = $("provider").value;
  const supported = id === "qwen" || Object.hasOwn(keyProviderDocs, id);
  $("testSaveSettings").disabled = keySavePending || !supported;
  $("saveSettings").disabled = keySavePending;
  for (const key of ["apiKey", "provider", "workspaceId", "region", "saveDashscopeRegionSettings", "openaiBaseUrl", "openaiModel"]) $(key).disabled = keySavePending;
  if (id !== "local") $("model").disabled = keySavePending;
  $("keyProbeText").textContent = keyProbeMessage(id, keyProbeOutcome);
  $("keyProbeFeedback").classList.toggle("hidden", !keyProbeOutcome);
  $("keyProbeDocs").classList.toggle("hidden", !keyDocUrl());
  const custom = id === "openai" && !["api.openai.com", "openrouter.ai"].includes(keyProbeOpenAiHost());
  $("keyProbeDocs").textContent = t(custom ? "key_probe_protocol_docs" : "key_probe_docs");
}
async function saveKeySettings(payload, onSaved) {
  if (keySavePending) return;
  keySavePending = true;
  renderKeyProbe();
  try {
    const result = await bridge("save_settings", payload);
    if (result.ok) onSaved(result);
    else applyErrorResult(result);
  } finally {
    keySavePending = false;
    renderKeyProbe();
  }
}
function resetKeyProbe() {
  keyProbeRevision += 1;
  keyProbeOutcome = "";
  renderKeyProbe();
}
$("keyProbeDocs").addEventListener("click", () => {
  const url = keyDocUrl();
  if (url) void bridge("open_url", { url });
});
["apiKey", "model", "region", "workspaceId", "openaiBaseUrl", "openaiModel"].forEach(id => {
  for (const event of ["input", "change"]) $(id).addEventListener(event, resetKeyProbe);
});
// Both forms submit a complete, immutable snapshot. Keep raw responses out of
// the logs and let each form decide whether it still owns the result.
async function verifyAndSaveAsrKey(payload, unchanged) {
  const { providerId } = payload;
  try {
    // Do not use bridge()'s raw exception logger for credentials.
    let result = await api.test_and_save_asr_settings(payload);
    let sample = false;
    if (!result?.ok && (result?.code ?? result?.errorCode) === "probe_consent") {
      const host = providerId === "doubao" ? "openspeech.bytedance.com" : keyProbeOpenAiHost(payload.openaiBaseUrl);
      if (!host) return { code: "probe_endpoint" };
      if (!unchanged() || !await confirmAction(t("key_probe_confirm_sample").replace("{host}", host)) ||
          !unchanged()) {
        return { code: "" };
      }
      sample = true;
      result = await api.test_and_save_asr_settings({ ...payload, allowSampleRequest: true });
    }
    const error = result?.code ?? result?.errorCode;
    const code = result?.ok === true ?
      (providerId === "qwen" ? "probe_success" : sample ? "probe_success_sample" :
       providerId === "openai" && keyProbeOpenAiHost(payload.openaiBaseUrl) === "openrouter.ai" ? "probe_success_identity" : "probe_success_model") :
      (keyProbeFailures.has(error) ? error : "probe_unexpected");
    return { code, ok: result?.ok === true, maskedApiKey: result?.maskedApiKey };
  } catch {
    return { code: "probe_bridge" };
  }
}

$("testSaveSettings").addEventListener("click", async () => {
  if (keySavePending) return;
  const { providerId, modelId, apiKey, region, workspaceId, openaiBaseUrl, openaiModel } = formPayload();
  if (!apiKey || apiKeyFormatInvalid(apiKey)) {
    keyProbeOutcome = apiKey ? "api_key_invalid_format" : "api_key_missing";
    renderKeyProbe();
    $("apiKey").focus();
    return;
  }
  const current = provider();
  const revision = keyProbeRevision;
  const payload = { providerId, modelId, apiKey, region, workspaceId, openaiBaseUrl, openaiModel };
  const unchanged = () => {
    const fields = formPayload();
    return revision === keyProbeRevision && Object.keys(payload).every(key => fields[key] === payload[key]);
  };
  keySavePending = true;
  keyProbeOutcome = "probe_pending";
  renderKeyProbe();
  try {
    const result = await verifyAndSaveAsrKey(payload, unchanged);
    if (result?.ok === true) {
      if (providerId === "qwen") Object.assign(state.config, { region, workspaceId });
      if (providerId === "openai") Object.assign(state.config, { openaiBaseUrl, openaiModel });
      current.apiKey = apiKey;
      current.maskedApiKey = result.maskedApiKey;
      if (provider() === current) {
        state.config.apiKey = apiKey;
        state.config.maskedApiKey = result.maskedApiKey;
        renderKeyStatus();
      }
    }
    keyProbeOutcome = unchanged() ? result.code : "";
  } finally {
    keySavePending = false;
    renderKeyProbe();
  }
});
