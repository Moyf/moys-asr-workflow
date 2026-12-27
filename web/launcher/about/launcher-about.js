// 关于页：名单后台更新，由 Python 缓存；界面只消费公开展示名，不请求头像或个人主页。
const supporterView = {
  snapshot: null, listKey: "", returnFocus: null,
  pollTimer: null, requesting: false, fullExpanded: false,
};
const SUPPORTER_CARD_LIMIT = 8;

function supporterNameMatches(name, query) {
  // 查询按空白分段后要求按序出现：「首 空格 尾」可跨越打码星号，也匹配
  // 自愿公开的连续全名；无空格时退化为普通子串。统一小写以忽略大小写。
  const text = name.toLowerCase();
  let at = 0;
  for (const part of query.trim().split(/\s+/u)) {
    at = text.indexOf(part.toLowerCase(), at);
    if (at < 0) return false;
    at += part.length;
  }
  return true;
}

function filteredSupporterNames(rows) {
  const query = $("supportersFullFilter").value;
  const names = rows.map((row) => row.name);
  if (!query.trim()) return names;
  return names.filter((name) => supporterNameMatches(name, query));
}

function renderFullSupporterList(rows) {
  $("supportersFullSection").classList.toggle("hidden", !rows.length);
  if (!rows.length) supporterView.fullExpanded = false;
  $("supportersFullToggle").textContent = supporterView.fullExpanded
    ? t("supporters_full_hide") : t("supporters_full_show").replace("{count}", String(rows.length));
  $("supportersFullToggle").setAttribute("aria-expanded", String(supporterView.fullExpanded));
  $("supportersFullPanel").classList.toggle("hidden", !supporterView.fullExpanded);
  $("supportersFullFilter").classList.toggle("hidden", !supporterView.fullExpanded);
  const names = supporterView.fullExpanded ? filteredSupporterNames(rows) : [];
  const text = names.join("、");
  if ($("supportersFullList").value !== text) $("supportersFullList").value = text;
}

function supporterStatus() {
  const value = supporterView.snapshot;
  if (!value) return t("supporters_unavailable");
  if (value.refreshing) return t("supporters_refreshing");
  if (value.error === "cache_write_failed") return t("supporters_cache_write_failed");
  if (value.error === "cache_unavailable") return t("supporters_cache_unavailable");
  if (value.error) {
    if (value.source === "bundled") return t("supporters_bundled");
    return t(value.source === "none" ? "supporters_unavailable" : "supporters_cached");
  }
  return value.updatedAt ? t("supporters_updated").replace("{date}", value.updatedAt) : t("supporters_unavailable");
}

function renderSupporters() {
  const value = supporterView.snapshot;
  $("aboutVersion").textContent = state.config?.appVersion ? `v${state.config.appVersion}` : "";
  $("supportersStatus").textContent = supporterStatus();
  $("supportersRefresh").disabled = supporterView.requesting || Boolean(value?.refreshing);
  $("supportersList").setAttribute("aria-busy", String(Boolean(value?.refreshing)));
  const rows = Array.isArray(value?.supporters) ? value.supporters : [];
  const visibleRows = rows.slice(0, SUPPORTER_CARD_LIMIT);
  $("supportersCount").textContent = t(rows.length > SUPPORTER_CARD_LIMIT ? "supporters_preview" : "supporters_count")
    .replace("{shown}", String(visibleRows.length)).replace("{count}", String(rows.length));
  $("supportersEmpty").classList.toggle("hidden", rows.length > 0);
  renderFullSupporterList(rows);
  // Do not rebuild the cards during status polling; names render as plain text.
  const key = JSON.stringify([state.lang, rows]);
  if (key === supporterView.listKey) return;
  supporterView.listKey = key;
  $("supportersList").replaceChildren();
  visibleRows.forEach((row) => {
    const item = document.createElement("li");
    item.className = "supporter-item";
    const name = document.createElement("span");
    name.className = "supporter-name";
    name.textContent = row.name;
    item.append(name);
    $("supportersList").append(item);
  });
}

async function updateSupporters({ refresh = false, automatic = false } = {}) {
  if (supporterView.requesting) return;
  if (typeof api?.get_supporters !== "function") { renderSupporters(); return; }
  clearTimeout(supporterView.pollTimer);
  supporterView.requesting = true;
  renderSupporters();
  try {
    const result = await window.MAWLauncher.callBackend("get_supporters", { refresh, automatic });
    if (result?.ok) supporterView.snapshot = result;
    else supporterView.snapshot = { ...supporterView.snapshot, refreshing: false, error: "refresh_failed" };
  } catch (error) {
    supporterView.snapshot = { ...supporterView.snapshot, refreshing: false, error: "refresh_failed" };
  } finally {
    supporterView.requesting = false;
    renderSupporters();
    if (supporterView.snapshot?.refreshing) {
      supporterView.pollTimer = setTimeout(() => { void updateSupporters(); }, 500);
    }
  }
}

function openAbout() {
  supporterView.returnFocus = document.activeElement;
  $("aboutModal").classList.remove("hidden");
  document.querySelector(".shell")?.setAttribute("inert", "");
  renderSupporters();
  $("aboutClose").focus();
}

function closeAbout() {
  $("aboutModal").classList.add("hidden");
  document.querySelector(".shell")?.removeAttribute("inert");
  supporterView.returnFocus?.focus();
}

$("aboutLink").addEventListener("click", openAbout);
$("aboutClose").addEventListener("click", closeAbout);
$("aboutBackdrop").addEventListener("click", closeAbout);
$("aboutSupport").addEventListener("click", () => { closeAbout(); $("supportLink").click(); });
$("supportersRefresh").addEventListener("click", () => { void updateSupporters({ refresh: true }); });
$("supportersContact").addEventListener("click", () => { void bridge("open_url", { url: "https://space.bilibili.com/585578" }); });
$("supportersContactSource").addEventListener("click", () => { void bridge("open_url", { url: "https://space.bilibili.com/585578" }); });
$("supportersFullToggle").addEventListener("click", () => {
  supporterView.fullExpanded = !supporterView.fullExpanded;
  renderFullSupporterList(supporterView.snapshot?.supporters || []);
});
// 过滤只作用于完整名单纯文本，且仅基于公开显示串；空查询恢复全量顺序。
$("supportersFullFilter").addEventListener("input", () => {
  renderFullSupporterList(supporterView.snapshot?.supporters || []);
});
document.addEventListener("keydown", (event) => {
  if ($("aboutModal").classList.contains("hidden")) return;
  if (event.key === "Escape") { event.preventDefault(); closeAbout(); }
  if (event.key !== "Tab") return;
  const controls = Array.from($("aboutModal").querySelectorAll("button:not(:disabled), a[href], input:not(:disabled), textarea:not(:disabled)"))
    .filter((element) => element.getClientRects().length > 0);
  const first = controls[0], last = controls[controls.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
});
window.addEventListener("mawlauncherready", () => { void updateSupporters({ refresh: true, automatic: true }); });
