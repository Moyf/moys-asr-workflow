// 主题解析/应用与后端桥接（bridge/waitForBackend）、首屏 reveal。
// L02 过渡接入：常量与无状态判断来自 ESM 叶子（theme/launcher-theme-keys.js），
// 经 transition 机制注入 classic 作用域；localStorage 读写仍在本文件。

const themeKeys = createThemeKeys();
const { THEME_KEY, isThemePreference } = themeKeys;
function readStoredTheme() { try { const savedTheme = localStorage.getItem(THEME_KEY); return isThemePreference(savedTheme) ? savedTheme : "system"; } catch (error) { return "system"; } }
function storeTheme(pref) { try { localStorage.setItem(THEME_KEY, pref); } catch (error) { /* localStorage 不可用时交给后端持久化 */ } }
function resolveTheme() { if (state.theme === "light" || state.theme === "dark") return state.theme; return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; }
function applyTheme() {
  if (resolveTheme() === "light") document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
  for (const [id, preference] of [["themeLight", "light"], ["themeDark", "dark"], ["themeSystem", "system"]]) {
    const selected = state.theme === preference;
    $(id).classList.toggle("active", selected);
    $(id).setAttribute("aria-pressed", String(selected));
  }
}
function setTheme(pref) { if (!isThemePreference(pref)) return; state.theme = pref; storeTheme(pref); applyTheme(); void bridge("save_prefs", { theme: pref }).then((result) => { if (result.ok) { if (state.config) state.config.theme = pref; } else applyErrorResult(result); }); }
function revealLauncher() {
  state.initializing = false;
  const shell = document.querySelector(".shell");
  shell?.removeAttribute("inert");
  shell?.setAttribute("aria-busy", "false");
  document.body.classList.add("launcher-ready");
}

async function bridge(method, payload = {}) {
  try {
    return await api[method](method === "choose_file" ? { ...payload, uiLocale: state.lang } : payload);
  } catch (error) {
    if (method === "save_jev_settings" || method === "open_series_review") return { ok: false };
    if (["get_ai_review", "submit_ai_review", "review_draft", "preview_postprocess_plan"].includes(method)) return { ok: false, code: "review_bridge" };
    if (["list_review_terms", "save_review_term", "delete_review_term", "get_hotwords", "save_hotwords", "get_episode_words", "save_episode_words"].includes(method)) {
      return { ok: false, code: "storage_error" };
    }
    // A native exception could echo a caller’s API key, URL or request headers.
    if (method === "test_postprocess_connection") {
      return { ok: false, code: "postprocess_connection_failed", connectionHint: "bridge" };
    }
    if (method === "get_postprocess_models") {
      return { ok: false, code: "postprocess_models_failed", connectionHint: "models_bridge" };
    }
    const message = `${method}: ${error && error.message ? error.message : error}`;
    appendLog(`[bridge] ${message}`);
    const summary = t("system.unexpected");
    setStatus(summary);
    return { ok: false, code: "bridge_failed", messageId: "system.unexpected", args: [], error: summary, detail: message };
  }
}

function waitForBackend(timeoutMs = 1800) {
  if (window.pywebview && window.pywebview.api) return Promise.resolve(window.pywebview.api);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    window.addEventListener("pywebviewready", () => finish(window.pywebview && window.pywebview.api ? window.pywebview.api : null), { once: true });
    setTimeout(() => finish(window.pywebview && window.pywebview.api ? window.pywebview.api : null), timeoutMs);
  });
}

function setRunning(running, mediaPath, payload) {
  if (!running) launcherRuntime.reviewWorkbench?.watch("single", false);
  state.running = running;
  ocrTerms.updateSelection();
  $("progress").classList.toggle("hidden", !running);
  $("start").classList.toggle("hidden", running);
  $("stop").classList.toggle("hidden", !running);
  $("start").disabled = running;
  $("stop").disabled = !running;
  setStatus(running ? t("running") : t("ready"));
  launcherWorkflow?.setRunning(running, mediaPath, payload);
}
