// Only the integrated toolbox frame loads this script. Keep the Launcher's
// navigation, task forms and pin behaviour; all sample results stay in memory.
window.addEventListener("mawlauncherready", () => requestAnimationFrame(() => {
  const byId = id => document.getElementById(id);
  const tr = key => launcherRuntime.translate(key);
  const panel = byId("toolboxPanel");
  const nav = byId("toolboxToolNav");
  const input = byId("toolboxInputPath");
  const run = byId("runLlmPostprocess");
  const active = () => nav.querySelector(".toolbox-tab.active");

  byId("toolboxInputDropZone").insertAdjacentHTML("afterbegin", `
    <div class="p2-source">
      <svg class="i" aria-hidden="true"><use href="#i-doc"></use></svg>
      <label for="p2File" data-i18n="workspace_shared"></label>
      <select id="p2File" aria-describedby="p2Hint"></select>
      <button type="button" class="ghost small" id="p2Edit" aria-expanded="false">编辑路径</button>
    </div>
    <p id="p2Hint" data-i18n="workspace_shared_hint"></p>`);
  const files = byId("p2File");
  const addFile = path => {
    if ([...files.options].some(option => option.value === path)) return;
    const name = path.split(/[\\/]/).pop() || tr("toolbox_input_empty");
    const duplicate = [...files.options].find(option => option.value && option.value.split(/[\\/]/).pop() === name);
    if (duplicate) duplicate.text = duplicate.value;
    files.add(new Option(duplicate ? path : name, path));
  };
  for (const name of ["访谈-第三期.mosp", "课程-第 5 讲.srt"]) addFile("D:\\Demo\\" + name);
  function selectFile(path) {
    input.value = path;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  function syncFile() {
    addFile(input.value);
    files.value = input.value;
    files.title = input.value;
  }
  files.onchange = () => selectFile(files.value);
  input.addEventListener("input", () => {
    if (document.activeElement !== input) syncFile();
  });
  input.addEventListener("change", syncFile);
  byId("p2Edit").onclick = event => {
    const open = panel.classList.toggle("p2-editing");
    event.currentTarget.setAttribute("aria-expanded", String(open));
    event.currentTarget.textContent = tr(open ? "workspace_fold" : "workspace_path");
    if (open) input.focus();
    else syncFile();
  };
  if (!input.value) selectFile(files.value);

  const provider = byId("postprocessProvider");
  const model = document.createElement("select");
  model.id = "p2Model";
  byId("postprocessProviderStatus").after(model);
  model.onchange = () => {
    provider.value = model.value;
    provider.dispatchEvent(new Event("change", { bubbles:true }));
    syncModel();
  };
  function syncModel() {
    const providers = launcherRuntime.config.postprocessProviders;
    for (const item of providers) {
      let option = [...model.options].find(o => o.value === item.id);
      if (!option) {
        option = new Option("",item.id);
        model.add(option);
      }
      const label = [...provider.options].find(o => o.value === item.id)?.text || item.label;
      option.text = [label,item.model].filter(Boolean).join(" · ");
    }
    model.value = provider.value;
    model.disabled = provider.disabled;
    model.setAttribute("aria-label", tr("workspace_this_model"));
    model.title = model.selectedOptions[0]?.text || "";
  }
  const demo = document.createElement("button");
  demo.id = "p2Run";
  demo.className = "primary";
  demo.type = "button";
  run.after(demo);
  function render() {
    const op = active()?.dataset.operation;
    byId("p2Edit").textContent = tr(panel.classList.contains("p2-editing") ? "workspace_fold" : "workspace_path");
    byId("p2Hint").textContent = tr("workspace_shared_hint");
    files.labels[0].textContent = tr("workspace_shared");
    demo.textContent = tr(op === "proofread" ? "workspace_try_proof" : "workspace_try_translation");
    const supported = ["proofread","translate"].includes(op);
    demo.classList.toggle("hidden", !supported);
    run.classList.toggle("p2-away", supported);
    if (document.activeElement !== input) syncFile();
    syncModel();
  }
  launcherRuntime.reviewToolbox = { refresh:render };
  new MutationObserver(syncModel).observe(provider, {attributes:true,attributeFilter:["disabled"]});
  window.addEventListener("mawpagechange", render);
  render();

  document.body.insertAdjacentHTML("beforeend", `
    <dialog id="p2Result" aria-labelledby="p2Title">
      <h2 id="p2Title"></h2><p id="p2Meta"></p>
    <div class="p2-example"><small id="p2Before"></small><p></p>
        <small id="p2Label"></small><p id="p2After"></p></div>
      <p id="p2Output"></p>
      <div class="p2-actions"><button class="ghost" id="p2Close">关闭</button>
        <button class="primary" id="p2Next"></button></div>
    </dialog>`);
  const dialog = byId("p2Result");
  byId("p2Close").onclick = () => dialog.close();
  demo.onclick = () => {
    const path = input.value.trim();
    if (!path) {
      if (!panel.classList.contains("p2-editing")) byId("p2Edit").click();
      byId("toolboxInputPathError").textContent = tr("ocr_select_file");
      byId("toolboxInputPathError").classList.add("visible");
      input.focus();
      return;
    }
    const proof = active().dataset.operation === "proofread";
    const english = byId("toolboxTranslateTarget").value === "en";
    const label = proof ? "校对" : "翻译";
    const mode = byId("postprocessOutputMode").value;
    const stem = path.replace(/\.[^.\\/]+$/, "") + "-" + label;
    const output = stem + (mode === "srt" ? ".srt" : ".mosp");
    const review = byId("postprocessManualReview").checked;
    byId("p2Title").textContent = byId("toolHeading").textContent + " · " + tr(review ? "workspace_review_example" : "workspace_result");
    byId("p2Close").textContent = tr("close");
    byId("p2Before").textContent = tr("workspace_before") + " · 00:12";
    byId("p2Meta").textContent = files.selectedOptions[0].text + " · " + model.selectedOptions[0].text + " · " + tr("workspace_preview");
    const original = proof ? "今天来聊聊人工智嗯。" : english ? "今天来聊聊人工智能。" : "Let’s talk about AI today.";
    dialog.querySelector(".p2-example p").textContent = original;
    byId("p2Label").textContent = tr(proof ? "workspace_after_proof" : "workspace_after_translation") + " · 00:12";
    const processed = !proof && english ? "Let’s talk about AI today." : "今天来聊聊人工智能。";
    const bilingual = !proof && mode !== "json" && byId("postprocessMergeBilingual").checked;
    const originalFirst = byId("postprocessBilingualOrder").value === "original_first";
    byId("p2After").textContent = bilingual
      ? (originalFirst ? [original,processed] : [processed,original]).join("\n") : processed;
    byId("p2Output").textContent = tr("workspace_example_output").replace("{file}", () =>
      output.split(/[\\/]/).pop() + (mode === "both" ? " + SRT" : ""));
    const next = byId("p2Next");
    next.textContent = tr((review ? "workspace_accept_" : "workspace_continue_") + (proof ? "proof" : "translation"));
    next.onclick = () => {
      dialog.close();
      selectFile(output);
      syncFile();
      if (proof) {
        byId("toolboxLlmTab").click();
        const target = byId("toolboxTranslateTarget");
        target.value = "en";
        target.dispatchEvent(new Event("change", {bubbles:true}));
      }
      files.focus();
    };
    dialog.showModal();
  };
}));
