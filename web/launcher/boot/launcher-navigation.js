// 左侧导航与页面切换：转写 / 批量 / 工具箱 / 工程 / 设置，以及帮助菜单与顶栏主题切换。
// 批量使用独立页面；模式仍由 batch.js 管理，运行中不能被导航改写。

const GUIDE_URL = "https://moyf.github.io/moys-asr-workflow/docs/";
let activePage = "transcribe";
let settingsReturnPage = "transcribe";

function pageSection(page) { return page; }
function showPage(page) {
  const previous = activePage;
  // Sidebar navigation is also a settings exit; invalidate in-flight verification.
  const leavingSettings = previous === "settings" && page !== "settings";
  if (leavingSettings) launcherRuntime?.onSettingsClosed?.();
  const section = pageSection(page);
  document.querySelectorAll(".page[data-page]").forEach((node) => node.classList.toggle("hidden", node.dataset.page !== section));
  activePage = page;
  if (leavingSettings) {
    const notice = $("errorNotice");
    const hadFocus = notice.contains(document.activeElement);
    if (restoreMainErrorNotice(notice)) {
      if (hadFocus) $("settingsButton").focus({ preventScroll: true });
      if (page === "transcribe" && !notice.classList.contains("hidden")) revealErrorNotice(notice);
    }
  }
  syncNavHighlight();
  if (section === "transcribe") syncFixedFooterClearance();
  if (previous !== page) window.dispatchEvent(new CustomEvent("mawpagechange", { detail: { page, previous } }));
}
// 两个导航入口共用工具面板、输入文件和任务状态。
function currentNavPage() {
  return activePage === "toolbox" && $("toolboxPanel").classList.contains("ai-active") ? "ai" : activePage;
}
function syncNavHighlight() {
  const page = currentNavPage();
  document.querySelectorAll("[data-nav-page]").forEach((item) => {
    const active = item.dataset.navPage === page;
    item.classList.toggle("active", active);
    if (active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}
function navigateTo(page) {
  if (page === "settings") { openSettings(); return; }
  if (page === "ai") { launcherRuntime?.openToolbox?.(undefined, "ai"); return; }
  if (page === "toolbox" && launcherRuntime?.openToolbox) { launcherRuntime.openToolbox(); return; }
  if (page === "transcribe" || page === "batch") {
    launcherRuntime?.setTranscribeMode?.(page === "batch" ? "batch" : "single");
    // 批量运行中不能切换模式：导航跟随实际模式，而不是点击目标。
    const mode = launcherRuntime?.getTranscribeMode?.() || "single";
    showPage(mode === "batch" ? "batch" : "transcribe");
    return;
  }
  showPage(page);
}
// batch.js 的单文件/批量切换回调：停留在转写页时同步导航高亮。
function onTranscribeModeChanged(mode) {
  if (!["transcribe", "batch"].includes(activePage)) return;
  showPage(mode === "batch" ? "batch" : "transcribe");
}

function setHelpMenuOpen(open) {
  $("helpMenu").classList.toggle("hidden", !open);
  $("helpButton").setAttribute("aria-expanded", String(open));
  $("helpButton").classList.toggle("open", open);
  if (open) $("helpMenu").querySelector('[role="menuitem"]:not(:disabled)')?.focus();
}
function moveHelpMenuFocus(event) {
  const items = [...$("helpMenu").querySelectorAll('[role="menuitem"]:not(:disabled)')];
  const index = items.indexOf(document.activeElement);
  const target = event.key === "Home" ? items[0]
    : event.key === "End" ? items.at(-1)
      : items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length];
  if (!target) return;
  event.preventDefault();
  target.focus();
}

document.querySelectorAll("[data-nav-page]").forEach((item) => item.addEventListener("click", () => {
  const page = item.dataset.navPage;
  if (page === "settings" && activePage === "settings") closeSettings();
  else navigateTo(page);
}));
$("helpButton").addEventListener("click", () => setHelpMenuOpen($("helpMenu").classList.contains("hidden")));
$("helpMenu").addEventListener("keydown", (event) => {
  if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) moveHelpMenuFocus(event);
});
$("helpMenu").addEventListener("click", (event) => { if (event.target.closest('[role="menuitem"]:not(:disabled)')) setHelpMenuOpen(false); });
$("helpGuide").addEventListener("click", () => bridge("open_url", { url: GUIDE_URL }));
document.addEventListener("click", (event) => { if (!event.target.closest(".help-wrap")) setHelpMenuOpen(false); });
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || $("helpMenu").classList.contains("hidden")) return;
  event.preventDefault();
  setHelpMenuOpen(false);
  $("helpButton").focus();
});
document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented || event.key !== "Escape" || activePage !== "settings" || document.querySelector("dialog[open], .modal:not(.hidden)")) return;
  event.preventDefault();
  closeSettings();
  $("settingsButton").focus({ preventScroll: true });
});
$("themeToggle").addEventListener("click", () => setTheme(resolveTheme() === "dark" ? "light" : "dark"));
