// On-demand metadata scan. Keep filesystem paths as text and never send paths for deletion.
let cacheInventoryKey = "";
let cacheInventoryScanId = 0;

function syncCacheInventorySelection() {
  const modelId = managedLocalModel()?.id || "";
  const key = JSON.stringify([modelId, state.lang, state.localModelPaths?.[modelId] || "", state.config?.modelCacheRoot || ""]);
  if (cacheInventoryKey === key) return;
  cacheInventoryKey = key;
  cacheInventoryScanId++;
  $("cacheInventoryRows")?.replaceChildren();
  if ($("cacheInventory")?.open && modelId) void scanModelCache();
}
async function scanModelCache() {
  const id = ++cacheInventoryScanId;
  const modelId = managedLocalModel()?.id;
  const rows = $("cacheInventoryRows");
  if (!modelId || !rows) return;
  rows.textContent = t("cache_inventory_working");
  let result;
  const modelPath = state.localModelPaths?.[modelId] || "";
  try { result = await bridge("inspect_model_cache", { modelId, modelPath }); } catch {}
  if (id !== cacheInventoryScanId || modelId !== managedLocalModel()?.id) return;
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
