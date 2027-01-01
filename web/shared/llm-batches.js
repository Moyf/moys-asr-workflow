// Both desktop entry points use the same saved defaults. Zero only means inherit.
export function fillBatchSettings(item, t, refreshGlobal = true) {
  function fill(id, value, inherit) {
    const select = document.getElementById(id);
    if (!(select instanceof HTMLSelectElement)) return;
    const options = Array.from({ length: 10 }, (_, i) =>
      new Option(i ? t("ai_batch_count").replace("{n}", String(i + 1)) : t("ai_batch_serial"), String(i + 1)));
    if (inherit) options.unshift(new Option(t("ai_batch_inherit"), "0"));
    select.replaceChildren(...options);
    select.value = String(value);
  }
  if (refreshGlobal) {
    fill("aiBatchDefault", item?.defaultParallelism ?? 5, false);
    const toggle = document.getElementById("aiBatchReduce");
    if (toggle instanceof HTMLInputElement) toggle.checked = item?.reduceOnLimit !== false;
  }
  fill("aiBatchProvider", item?.providerParallelism ?? 0, true);
}

export function readBatchSettings() {
  const global = document.getElementById("aiBatchDefault");
  const provider = document.getElementById("aiBatchProvider");
  const toggle = document.getElementById("aiBatchReduce");
  if (!(global instanceof HTMLSelectElement && provider instanceof HTMLSelectElement &&
      toggle instanceof HTMLInputElement && global.value && provider.value)) return {};
  return { defaultParallelism: Number(global.value), providerParallelism: Number(provider.value),
    reduceOnLimit: toggle.checked };
}
