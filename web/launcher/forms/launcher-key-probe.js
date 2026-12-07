// The provider result is untrusted: render only local messages and fixed documentation.
const keyProbeDocs = {
  probe_auth: "get-api-key/",
  probe_workspace: "regions/",
  probe_model_access: "asr-model",
  probe_model_unavailable: "asr-model",
  probe_success: "get-temporary-file-url",
  probe_balance: "error-code",
  probe_free_quota: "error-code",
  probe_throttled: "error-code",
  probe_quota: "error-code",
  probe_denied: "error-code",
  probe_service: "error-code",
  probe_unexpected: "error-code",
};
let keySavePending = false;
let keyProbeRevision = 0;
let keyProbeOutcome = "";

function renderKeyProbe() {
  const supported = $("provider").value === "qwen";
  const code = keyProbeOutcome || (!supported ? "probe_unsupported" : "");
  $("testSaveSettings").disabled = keySavePending || !supported;
  $("saveSettings").disabled = keySavePending;
  for (const id of ["apiKey", "provider", "workspaceId", "region", "saveDashscopeRegionSettings"]) $(id).disabled = keySavePending;
  if ($("provider").value !== "local") $("model").disabled = keySavePending;
  $("keyProbeText").textContent = code ? t("key_" + code) : "";
  $("keyProbeFeedback").classList.toggle("hidden", !code);
  $("keyProbeDocs").classList.toggle("hidden", !Object.hasOwn(keyProbeDocs, code));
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
  if (Object.hasOwn(keyProbeDocs, keyProbeOutcome)) {
    void bridge("open_url", { url: "https://help.aliyun.com/zh/model-studio/" + keyProbeDocs[keyProbeOutcome] });
  }
});
["apiKey", "model", "region", "workspaceId"].forEach(id => {
  for (const event of ["input", "change"]) $(id).addEventListener(event, resetKeyProbe);
});
$("testSaveSettings").addEventListener("click", async () => {
  if (keySavePending || $("provider").value !== "qwen") return;
  const { providerId, modelId, apiKey, region, workspaceId } = formPayload();
  if (!apiKey || apiKeyFormatInvalid(apiKey)) {
    keyProbeOutcome = apiKey ? "api_key_invalid_format" : "api_key_missing";
    renderKeyProbe();
    $("apiKey").focus();
    return;
  }
  const current = provider();
  const revision = keyProbeRevision;
  keySavePending = true;
  keyProbeOutcome = "probe_pending";
  renderKeyProbe();
  try {
    // Do not pass credentials through bridge()'s raw exception logging.
    const result = await api.test_and_save_asr_settings({ providerId, modelId, apiKey, region, workspaceId });
    if (result?.ok === true) {
      state.config.region = region;
      state.config.workspaceId = workspaceId;
      current.apiKey = apiKey;
      current.maskedApiKey = result.maskedApiKey;
      if (provider() === current) {
        state.config.apiKey = apiKey;
        state.config.maskedApiKey = result.maskedApiKey;
        renderKeyStatus();
      }
    }
    if (revision !== keyProbeRevision) return;
    if ($("apiKey").value.trim() !== apiKey || $("model").value !== modelId ||
        $("region").value !== region || $("workspaceId").value.trim() !== workspaceId || provider() !== current) {
      keyProbeOutcome = "";
      return;
    }
    const code = result?.errorCode;
    keyProbeOutcome = result?.ok === true ? "probe_success" :
      (Object.hasOwn(keyProbeDocs, code) && code !== "probe_success" ||
       ["api_key_missing", "api_key_invalid_format", "config_save_failed", "probe_network", "probe_timeout", "probe_demo", "probe_unsupported"].includes(code)
        ? code : "probe_unexpected");
  } catch {
    if (revision === keyProbeRevision) keyProbeOutcome = "probe_bridge";
  } finally {
    keySavePending = false;
    renderKeyProbe();
  }
});
