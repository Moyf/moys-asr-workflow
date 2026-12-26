// Only the integrated toolbox frame loads this script. Keep the Launcher's
// navigation, task forms and pin behaviour; all sample results stay in memory.
window.addEventListener("mawlauncherready", () => requestAnimationFrame(() => {
  const byId = id => document.getElementById(id);
  const tr = key => launcherRuntime.translate(key);
  const nav = byId("toolboxToolNav");
  const input = byId("toolboxInputPath");
  const run = byId("runLlmPostprocess");
  const active = () => nav.querySelector(".toolbox-tab.active");

  // 评审页只提供演示路径，文件切换与任务模型使用正式控件。
  const files = byId("toolboxInputName");
  const model = byId("postprocessProvider");
  function selectFile(path) {
    input.value = path;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const initial = input.value || "D:\\Demo\\访谈-第三期.mosp";
  selectFile(initial);
  selectFile("D:\\Demo\\课程-第 5 讲.srt");
  selectFile(initial);

  const demo = document.createElement("button");
  demo.id = "p2Run";
  demo.className = "primary";
  demo.type = "button";
  run.after(demo);
  function render() {
    const op = active()?.dataset.operation;
    demo.textContent = tr(op === "proofread" ? "workspace_try_proof" : "workspace_try_translation");
    const supported = ["proofread","translate"].includes(op);
    demo.classList.toggle("hidden", !supported);
    run.classList.toggle("p2-away", supported);
  }
  launcherRuntime.reviewToolbox = { refresh:render };
  window.addEventListener("mawpagechange", render);

  const promptGroup = byId("postprocessPrompt")?.closest(".adv-group");
  promptGroup?.classList.add("p2-prompt");
  byId("postprocessComboOptions")?.classList.add("p2-combo");
  render();

  document.body.insertAdjacentHTML("beforeend", `
    <dialog id="p2Result" aria-labelledby="p2Title">
      <header class="p2-result-head">
        <span class="p2-result-kind" id="p2Kind"></span>
        <h2 id="p2Title"></h2>
        <p id="p2Meta"></p>
      </header>
      <div class="p2-example">
        <div class="p2-before"><small id="p2Before"></small><p id="p2BeforeText"></p></div>
        <div class="p2-after"><small id="p2Label"></small><p id="p2After"></p></div>
      </div>
      <p id="p2Output"></p>
      <div class="p2-actions"><button class="ghost" id="p2Close">关闭</button>
        <button class="primary" id="p2Next"></button></div>
    </dialog>`);
  const dialog = byId("p2Result");
  function renderChange(beforeNode, afterNode, before, after) {
    let start = 0, endB = before.length, endA = after.length;
    while (start < endB && start < endA && before[start] === after[start]) start++;
    while (endB > start && endA > start && before[endB - 1] === after[endA - 1]) { endB--; endA--; }
    afterNode.replaceChildren(after.slice(0, start));
    if (endA > start) afterNode.append(Object.assign(document.createElement("mark"), { className: "p2-change", textContent: after.slice(start, endA) }));
    afterNode.append(after.slice(endA));
    beforeNode.replaceChildren(before.slice(0, start));
    if (endB > start) beforeNode.append(Object.assign(document.createElement("del"), { className: "p2-change-del", textContent: before.slice(start, endB) }));
    beforeNode.append(before.slice(endB));
  }
  byId("p2Close").onclick = () => dialog.close();
  demo.onclick = () => {
    const path = input.value.trim();
    if (!path) {
      if (byId("toolboxPathRow").classList.contains("hidden")) byId("toolboxPathToggle").click();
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
    byId("p2Kind").textContent = tr("workspace_preview");
    byId("p2Close").textContent = tr("close");
    byId("p2Before").textContent = tr("workspace_before") + " · 00:12";
    byId("p2Meta").textContent = files.selectedOptions[0].text + " · " + model.selectedOptions[0].text;
    const original = proof ? "今天来聊聊人工智嗯。" : english ? "今天来聊聊人工智能。" : "Let’s talk about AI today.";
    byId("p2BeforeText").textContent = original;
    byId("p2Label").textContent = tr(proof ? "workspace_after_proof" : "workspace_after_translation") + " · 00:12";
    const processed = !proof && english ? "Let’s talk about AI today." : "今天来聊聊人工智能。";
    const bilingual = !proof && mode !== "json" && byId("postprocessMergeBilingual").checked;
    const originalFirst = byId("postprocessBilingualOrder").value === "original_first";
    const after = byId("p2After");
    if (proof) renderChange(byId("p2BeforeText"), after, original, processed);
    else after.textContent = bilingual
      ? (originalFirst ? [original,processed] : [processed,original]).join("\n") : processed;
    byId("p2Output").textContent = tr("workspace_example_output").replace("{file}", () =>
      output.split(/[\\/]/).pop() + (mode === "both" ? " + SRT" : ""));
    const next = byId("p2Next");
    next.textContent = tr((review ? "workspace_accept_" : "workspace_continue_") + (proof ? "proof" : "translation"));
    next.onclick = () => {
      dialog.close();
      selectFile(output);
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
