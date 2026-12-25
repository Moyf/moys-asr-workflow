// Named workflows hold task parameters only; selections never start processing.
export function createComboPresets({ $, t, bridge, confirm, parameters, apply, changed }) {
  const select = $("comboPresetSelect");
  const name = $("comboPresetName");
  const status = $("comboPresetStatus");
  const controls = [select, name, ...["comboPresetSaveAs", "comboPresetUpdate", "comboPresetRename", "comboPresetDelete"].map($)];
  let active = false;
  let pending = false;
  let running = false;
  let version = 0;
  let listSequence = 0;
  let selectionVersion = 0;
  let selected = "";
  let baseline = JSON.stringify(parameters());
  let statusKey = "";

  const say = (key) => { statusKey = key; status.textContent = key ? t(key) : ""; };
  const renderLocks = () => {
    controls.forEach((control) => { control.disabled = pending || running; });
    ["comboPresetUpdate", "comboPresetRename", "comboPresetDelete"].forEach((id) => { $(id).disabled = pending || running || !selected; });
    $("comboPresetSaveAs").disabled = pending || running || !name.value.trim() || !valuesValid();
    $("comboPresetUpdate").disabled ||= !valuesValid();
    $("comboPresetRename").disabled ||= !name.value.trim();
  };
  const lock = (value) => { pending = value; renderLocks(); };
  const current = (stamp) => active && version === stamp;
  const dirty = () => JSON.stringify(parameters()) !== baseline;
  const clearSelection = () => { selected = ""; select.value = ""; renderLocks(); };
  const named = (key, target) => t(key).replace("{name}", () => target);
  const valuesValid = () => {
    const p = parameters();
    return (p.proofread || p.resegment || p.bold) && Number.isInteger(p.maxChars) && p.maxChars >= 0 && p.maxChars <= 500;
  };
  async function refresh() {
    const listStamp = ++listSequence;
    const selectionStamp = selectionVersion;
    let result;
    try { result = await bridge("list_combo_presets", {}); }
    catch (_) { result = null; }
    if (!active || listStamp !== listSequence || selectionStamp !== selectionVersion) return null;
    if (!result?.ok || !Array.isArray(result.presets)) { clearSelection(); return false; }
    const empty = document.createElement("option");
    empty.value = "";
    empty.dataset.i18n = "combo_preset_choose";
    empty.textContent = t("combo_preset_choose");
    select.replaceChildren(empty);
    result.presets.forEach((preset) => {
      if (!preset || typeof preset.name !== "string") return;
      const option = document.createElement("option");
      option.value = preset.name;
      option.textContent = preset.name;
      option.disabled = preset.valid !== true;
      select.append(option);
    });
    select.value = [...select.options].some((option) => option.value === selected && !option.disabled) ? selected : "";
    const missing = Boolean(selected && !select.value);
    if (!select.value) selected = "";
    renderLocks();
    return !missing;
  }
  async function refreshAfterWrite(stamp, target, successKey, failureKey) {
    if (!current(stamp)) { clearSelection(); if (active) say(failureKey); return; }
    selected = target;
    select.value = "";
    const refreshed = await refresh();
    if (!current(stamp)) { clearSelection(); if (active) say(failureKey); return; }
    say(refreshed ? successKey : failureKey);
  }
  async function guarded(action) {
    if (!active || pending || running) return;
    lock(true);
    try { await action(); }
    catch (_) { if (active) say("combo_preset_error"); }
    finally { lock(false); changed(); }
  }
  select.addEventListener("change", () => void guarded(async () => {
    const target = select.value;
    selectionVersion += 1;
    const stamp = ++version;
    if (!target) { selected = ""; name.value = ""; say(""); return; }
    const clearFailedLoad = () => { clearSelection(); name.value = ""; };
    let result;
    try {
      if (dirty() && !(await confirm(t("combo_dirty")))) { select.value = selected; return; }
      if (!current(stamp)) { clearFailedLoad(); if (active) say("combo_preset_stale"); return; }
      result = await bridge("get_combo_preset", { name: target });
      if (!current(stamp)) { clearFailedLoad(); if (active) say("combo_preset_stale"); return; }
      if (!result?.ok || !result.parameters) throw new Error("Invalid preset");
      apply(result.parameters);
    } catch (_) {
      clearFailedLoad();
      if (active) say("combo_preset_error");
      return;
    }
    selected = target;
    name.value = target;
    baseline = JSON.stringify(parameters());
    say("combo_preset_loaded");
  }));
  $("comboPresetSaveAs").addEventListener("click", () => void guarded(async () => {
    if (!valuesValid() || !name.value.trim()) { say("combo_preset_error"); return; }
    const stamp = version;
    const target = name.value.trim();
    const snapshot = parameters();
    let result = await bridge("save_combo_preset", { name: target, parameters: snapshot, overwrite: false });
    if (result?.code === "combo_preset_exists") {
      if (!current(stamp)) { if (active) say("combo_preset_stale"); return; }
      if (!(await confirm(named("combo_overwrite", target))) || !current(stamp)) return;
      result = await bridge("save_combo_preset", { name: target, parameters: snapshot, overwrite: true });
    }
    if (!result?.ok) { say(result?.code === "combo_preset_exists" ? "combo_preset_exists" : "combo_preset_error"); return; }
    if (current(stamp)) name.value = result.name;
    baseline = JSON.stringify(snapshot);
    await refreshAfterWrite(stamp, result.name, "combo_preset_saved", "combo_preset_saved_refresh_failed");
  }));
  $("comboPresetUpdate").addEventListener("click", () => void guarded(async () => {
    if (!selected || !valuesValid()) { say("combo_preset_error"); return; }
    const stamp = version;
    const snapshot = parameters();
    if (!(await confirm(named("combo_update_confirm", selected))) || !current(stamp)) return;
    const result = await bridge("save_combo_preset", { name: selected, parameters: snapshot, overwrite: true });
    if (!result?.ok) { say("combo_preset_error"); return; }
    baseline = JSON.stringify(snapshot);
    if (!current(stamp)) { clearSelection(); if (active) say("combo_preset_saved_stale"); return; }
    say("combo_preset_saved");
  }));
  $("comboPresetRename").addEventListener("click", () => void guarded(async () => {
    const target = name.value.trim();
    if (!selected || !target) { say("combo_preset_error"); return; }
    const stamp = version;
    const result = await bridge("rename_combo_preset", { oldName: selected, newName: target });
    if (!result?.ok) { say(result?.code === "combo_preset_exists" ? "combo_preset_exists" : "combo_preset_error"); return; }
    if (current(stamp)) name.value = result.name;
    await refreshAfterWrite(stamp, result.name, "combo_preset_saved", "combo_preset_saved_refresh_failed");
  }));
  $("comboPresetDelete").addEventListener("click", () => void guarded(async () => {
    if (!selected) { say("combo_preset_error"); return; }
    const stamp = version;
    if (!(await confirm(named("combo_delete_confirm", selected))) || !current(stamp)) return;
    const result = await bridge("delete_combo_preset", { name: selected, confirmed: true });
    if (!result?.ok) { say("combo_preset_error"); return; }
    clearSelection();
    if (current(stamp)) name.value = "";
    await refreshAfterWrite(stamp, "", "combo_preset_deleted", "combo_preset_deleted_refresh_failed");
  }));
  name.addEventListener("input", renderLocks);
  renderLocks();
  return {
    activate(value) {
      if (active === value) return;
      active = value;
      version += 1;
      if (!active) listSequence += 1;
      if (active) {
        clearSelection();
        void refresh().then(ok => { if (ok === false && active) say("combo_preset_list_error"); });
      }
    },
    edited() { version += 1; renderLocks(); changed(); },
    setBusy(value) { if (value) version += 1; running = value; renderLocks(); },
    translate() { if (select.options[0]) select.options[0].textContent = t("combo_preset_choose"); say(statusKey); },
  };
}
