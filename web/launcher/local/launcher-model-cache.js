// On-demand metadata scan. Keep filesystem paths as text and never send paths for deletion.
Object.assign(STRINGS.zh, {
  cache_inventory: "此模型的本地缓存", cache_inventory_hint: "只扫描本机；不知道的修订版本不会猜测。仅查看，不会删除文件。",
  cache_inventory_empty: "没有找到此模型的缓存。", cache_inventory_error: "无法读取缓存目录，请检查目录权限后重试。",
  cache_inventory_working: "正在扫描…", cache_inventory_unknown: "版本未知", cache_inventory_size_unknown: "大小未知",
  cache_inventory_custom: "自定义目录", cache_inventory_readonly: "只读",
});
Object.assign(STRINGS.en, {
  cache_inventory: "Local cache for this model", cache_inventory_hint: "Local scan only. Unverified revisions are not inferred. Read-only; no files are removed.",
  cache_inventory_empty: "No cache found for this model.", cache_inventory_error: "Cannot read the cache. Check the directory permissions and retry.",
  cache_inventory_working: "Scanning…", cache_inventory_unknown: "Revision unknown", cache_inventory_size_unknown: "Size unknown",
  cache_inventory_custom: "Custom directory", cache_inventory_readonly: "Read-only",
});
let cacheInventoryKey = "";
let cacheInventoryScanId = 0;

function syncCacheInventorySelection() {
  const modelId = isLocalProvider() ? $("model")?.value || "" : "";
  const key = JSON.stringify([modelId, state.lang, state.localModelPaths?.[modelId] || "", state.config?.modelCacheRoot || ""]);
  if (cacheInventoryKey === key) return;
  cacheInventoryKey = key;
  cacheInventoryScanId++;
  $("cacheInventoryRows")?.replaceChildren();
  if ($("cacheInventory")?.open && modelId) void scanModelCache();
}
async function scanModelCache() {
  const id = ++cacheInventoryScanId;
  const modelId = $("model")?.value;
  const rows = $("cacheInventoryRows");
  if (!modelId || !rows || !isLocalProvider()) return;
  rows.textContent = t("cache_inventory_working");
  let result;
  const modelPath = state.localModelPaths?.[modelId] || "";
  try { result = await bridge("inspect_model_cache", { modelId, modelPath }); } catch {}
  if (id !== cacheInventoryScanId || modelId !== $("model").value) return;
  rows.replaceChildren();
  if (!result?.ok || !Array.isArray(result.rows)) { rows.textContent = t("cache_inventory_error"); return; }
  if (!result.rows.length) { rows.textContent = t("cache_inventory_empty"); return; }
  for (const row of result.rows) {
    const line = document.createElement("div");
    line.className = "field";
    const label = document.createElement("span");
    label.textContent = [row.source === "custom" ? t("cache_inventory_custom") : row.source,
      row.ref, row.version || t("cache_inventory_unknown"),
      Number.isSafeInteger(row.sizeBytes) ? modelProgressSize(row.sizeBytes) : t("cache_inventory_size_unknown"),
      t("cache_inventory_readonly")].filter(Boolean).join(" · ");
    const pathLine = document.createElement("p");
    pathLine.className = "runtime-path-line";
    pathLine.textContent = row.path;
    line.append(label, pathLine);
    rows.append(line);
  }
}
$("cacheInventory")?.addEventListener("toggle", () => { if ($("cacheInventory").open) void scanModelCache(); });
$("cacheInventoryScan")?.addEventListener("click", () => void scanModelCache());
