// A single-media transcription owns the parallel runs. The batch and recording forms stay independent.
const multiRecognition = (() => {
  const copy = {
    title: ["多重转写对比", "Compare transcripts", "多重轉寫對比", "複数の認識結果を比較"],
    off: ["比较不同模型的结果", "Compare recognition results", "比較不同模型的結果", "認識結果を比較"],
    legend: ["识别与分歧处理", "Recognition and differences", "辨識與差異處理", "認識結果と差分"],
    base: ["基准", "Base", "基準", "基準"],
    provider: ["供应商", "Provider", "供應商", "プロバイダー"],
    add: ["＋ 添加模型", "＋ Add model", "＋ 新增模型", "＋ モデルを追加"],
    remove: ["移除", "Remove", "移除", "削除"],
    judge: ["分歧判断", "Referee", "差異判斷", "差分の判定"],
    local: ["仅本地比对，不调用 LLM", "Compare locally without an LLM", "只在本機比較，不呼叫 LLM", "ローカル比較のみ（LLM なし）"],
    words: ["参考热词", "Hotwords", "參考熱詞", "キーワード"],
    note: ["分别保存原稿和分歧报告。额外模型使用已保存的配置。支持的模型共用参考热词，基准模型使用热词文件时以文件为准。判断模型只收到参考热词和分歧片段。云端服务分别计费。",
      "Keep each transcript and a difference report. Additional models use saved settings. Supported models share these hotwords. A hotword file takes priority on the base model. The referee receives only shared hotwords and disputed passages. Cloud services may charge separately.",
      "分別保留原稿和差異報告。額外模型使用已儲存的設定，支援的模型共用參考熱詞。基準模型以熱詞檔案優先。判斷模型只收到參考熱詞和差異片段。雲端服務分別計費。",
      "各原稿と差分レポートを保存します。追加モデルには保存済みの設定を使い、対応モデルでキーワードを共有します。基準モデルはキーワードファイルを優先します。判定モデルには差分と共有キーワードだけを送ります。クラウドの料金は個別に発生します。"],
    consent: ["将同一媒体交给以下模型并行转写。请核对云端上传范围及费用。继续吗？", "Transcribe the same media with these models in parallel? Check cloud uploads and charges.",
      "將同一媒體交給以下模型平行轉寫。請確認雲端上傳範圍及費用。繼續嗎？", "次のモデルで同じメディアを並列に認識します。アップロード先と料金を確認して続行しますか？"],
    changed: ["媒体或转写选项已变化，请重新核对后开始。", "Media or transcription settings changed. Review them before starting.",
      "媒體或轉寫選項已變更，請重新確認後再開始。", "メディアか認識設定が変わりました。再確認してから開始してください。"],
    choose: ["请选择不同的转写模型。", "Choose distinct ASR models.", "請選擇不同的轉寫模型。", "異なる認識モデルを選択してください。"],
    saved: ["各路原稿已分别保存。请在分歧报告中对照候选，在筛选版中复听未决标记。", "Originals saved separately. Compare candidates in the report and review pending markers in the selected version.",
      "各路原稿已分別儲存。請在差異報告中對照候選，在篩選版中複聽待確認標記。", "原稿は個別に保存しました。差分レポートで候補を比較し、選択版で要確認マーカーを再生できます。"],
    partial: ["部分任务未完成。已保留成功结果，请查看分歧报告。", "Some steps failed. See the report and saved transcripts.",
      "部分工作未完成。已保留成功結果，請檢視差異報告。", "一部未完了です。保存済みの結果と差分レポートを確認してください。"],
    report: ["分歧报告", "Differences", "差異報告", "差分レポート"],
    smart: ["智能筛选版", "Selected version", "智慧篩選版", "選択版"],
  };
  const tr = key => copy[key][({ en: 1, "zh-TW": 2, ja: 3 })[state.lang] || 0];
  const { make, button } = transcriptionControls();
  const enabled = $("multiAsrEnabled"), options = $("multiAsrOptions"), judge = $("multiAsrJudge");
  const sheet = $("multiAsrSheet"), sheetEnabled = $("multiAsrSheetEnabled"), configure = $("multiAsrConfigure");
  let choices = [], previous = "", primary = "", selected = [], judgePicked = false;
  const token = (p, m) => JSON.stringify([p.id, m.id]);
  const choice = value => choices.find(item => item.value === value);
  const preferred = items => items.find(item => item.configured) || items[0];
  function error(message) {
    if (message && $("advancedBody").classList.contains("hidden")) $("advancedExpand").click();
    $("multiAsrWarning").textContent = message || "";
    $("multiAsrWarning").scrollIntoView({ block: "nearest" });
  }
  function draw(focus = "") {
    const sources = $("multiAsrSources");
    sources.replaceChildren();
    const header = make("div");
    header.className = "multi-asr-columns";
    header.setAttribute("aria-hidden", "true");
    header.append(make("span", tr("provider")), make("span", t("model")));
    sources.append(header);
    const keys = [primary, ...selected];
    const providers = new Map(choices.map(item => [item.providerId, item.providerLabel]));
    keys.forEach((value, i) => {
      const row = make("div"), name = i ? "ASR " + (i + 1) : tr("base");
      row.className = "multi-asr-source";
      row.append(make("span", name));
      const current = choice(value);
      if (i === 0) {
        const base = make("strong", shortAsrProviderLabel(current?.providerLabel || ""));
        base.title = current?.providerLabel || "";
        row.append(base, make("strong", current?.modelLabel));
      } else {
        const vendor = document.createElement("select"), model = document.createElement("select");
        vendor.id = "multiAsrProvider" + i;
        model.id = "multiAsrSource" + i;
        vendor.setAttribute("aria-label", name + " " + tr("provider"));
        model.setAttribute("aria-label", name + " " + t("model"));
        const available = choices.filter(item => item.value === value || !keys.includes(item.value));
        for (const [id, label] of providers) {
          const option = new Option(shortAsrProviderLabel(label), id);
          option.disabled = !available.some(item => item.providerId === id);
          vendor.add(option);
        }
        vendor.value = current.providerId;
        vendor.title = current.providerLabel;
        vendor.onchange = () => {
          selected[i - 1] = preferred(available.filter(item => item.providerId === vendor.value)).value;
          draw(vendor.id);
        };
        for (const item of available) {
          if (item.providerId === current.providerId) model.add(new Option(item.modelLabel, item.value));
        }
        model.value = value;
        model.title = current.modelLabel;
        model.onchange = () => { selected[i - 1] = model.value; draw(model.id); };
        row.append(vendor, model);
        if (i > 1) {
          const remove = button(tr("remove"));
          remove.setAttribute("aria-label", tr("remove") + " " + name);
          remove.onclick = () => { selected.splice(i - 1, 1); draw("multiAsrProvider" + (i - 1)); };
          row.append(remove);
        }
      }
      sources.append(row);
    });
    $("multiAsrAdd").hidden = keys.length >= Math.min(6, choices.length);
    $("multiAsrWarning").textContent = "";
    $("multiAsrSummary").textContent = enabled.checked ? keys.length + " × ASR" : tr("off");
    if (focus) $(focus)?.focus();
  }
  function refresh() {
    if (!state.config?.providers || !provider() || !selectedModel()) return;
    const next = token(provider(), selectedModel());
    const judges = state.config.postprocessProviders || [];
    const signature = JSON.stringify([next, state.lang, enabled.checked,
      state.config.providers.map(p => [p.id, Boolean(p.maskedApiKey), p.models?.map(m => [m.id, m.localStatus?.installed])]),
      judges.map(p => [p.id, p.label, p.model, Boolean(p.baseUrl), p.hasApiKey, p.apiKeyRequired, p.selected])]);
    options.disabled = enabled.disabled = sheetEnabled.disabled = configure.disabled = Boolean(state.running);
    sheetEnabled.checked = enabled.checked;
    if (signature === previous) return;
    previous = signature;
    primary = next;
    document.querySelectorAll("[data-multi-copy]").forEach(node => { node.textContent = tr(node.dataset.multiCopy); });
    choices = state.config.providers.filter(p => p.id !== "deepseek").flatMap(p => (p.models || []).map(m => ({
      value: token(p, m), providerId: p.id,
      providerLabel: localizedSelectLabel("provider", p), modelLabel: localizedSelectLabel("model", m),
      configured: p.kind === "local" ? m.localStatus?.installed === true
        : (p.id === provider().id || Boolean(p.maskedApiKey)) && (m.id !== "custom-asr" || state.config.openaiModel),
    })));
    selected = selected.filter(x => x !== primary && choice(x));
    const available = choices.filter(x => x.value !== primary);
    if (!selected.length && available.length) selected = [preferred(available).value];
    const current = judgePicked ? judge.value : "";
    judge.replaceChildren(new Option(tr("local"), "off"));
    for (const p of judges) judge.add(new Option(p.label + (p.model ? " · " + p.model : ""), p.id));
    const ready = judges.filter(p => p.model && p.baseUrl && (p.hasApiKey || p.apiKeyRequired === false));
    judge.value = current || ready.find(p => p.selected)?.id || ready[0]?.id || "off";
    if (!judge.value) judge.value = "off";
    draw();
  }
  function openSheet() {
    if (!enabled.checked || sheet.open || configure.disabled) return;
    sheet.showModal();
    sheet.querySelector(".postprocess-sheet-body").scrollTop = 0;
    $("multiAsrProvider1")?.focus({ preventScroll: true });
  }
  configure.onclick = openSheet;
  sheet.addEventListener("close", () => {
    if (!enabled.checked) enabled.focus({ preventScroll: true });
  });
  enabled.onchange = event => {
    refresh();
    if (event.isTrusted && enabled.checked) openSheet();
  };
  sheetEnabled.onchange = () => {
    enabled.checked = sheetEnabled.checked;
    enabled.dispatchEvent(new Event("change", { bubbles: true }));
  };
  window.addEventListener("mawpagechange", event => {
    if (sheet.open && event.detail.page !== "transcribe") sheet.close();
  });
  judge.onchange = () => { judgePicked = true; };
  options.addEventListener("input", () => { $("multiAsrWarning").textContent = ""; });
  $("multiAsrAdd").onclick = () => {
    const remaining = choices.filter(item => item.value !== primary && !selected.includes(item.value));
    const next = preferred(remaining);
    if (next && selected.length < 5) { selected.push(next.value); draw("multiAsrProvider" + selected.length); }
  };
  async function confirmPlan(payload) {
    if (!enabled.checked) return null;
    if (state.running || launcherRuntime.confirmResolve) return false;
    if (judge.value && judge.value !== "off") {
      const check = await launcherRuntime.checkAiModels([judge.value]);
      if (check.error) { refresh(); error(check.error); return false; }
    }
    refresh();
    const models = [primary, ...selected];
    if (models.length < 2 || !models.every(choice) || new Set(models).size !== models.length) {
      error(tr("choose")); return false;
    }
    const fileName = payload.mediaPath.split(/[\\/]/).pop();
    const message = [tr("consent"), "", fileName, ...models.map((m, i) => {
      const item = choice(m);
      return (i + 1) + ". " + item.providerLabel + " · " + item.modelLabel;
    }),
      "", tr("judge") + " · " + judge.selectedOptions[0].text,
      ...(linkedHotwords.current() ? [t("topic_words_topic") + " · " + $("topicWordsSummary").textContent] : []),
      "", tr("note")].join("\n");
    const plan = { models: selected.map(value => {
      const [providerId, modelId] = JSON.parse(value);
      return { providerId, modelId };
    }), hotwords: $("multiAsrWords").value.trim(), referee: judge.value, confirmed: true };
    const referee = state.config.postprocessProviders.find(item => item.id === plan.referee);
    if (referee) plan.expectedModel = referee.model;
    const modal = $("batchConfirmModal");
    modal.classList.add("multi-asr-confirm");
    try {
      if (!await confirmAction(message)) return false;
    } finally {
      modal.classList.remove("multi-asr-confirm");
    }
    // Media drops and asynchronous model/track discovery can finish under the modal.
    if (state.running || !enabled.checked || JSON.stringify(payload) !== JSON.stringify(formPayload())
        || primary !== models[0] || JSON.stringify(selected) !== JSON.stringify(models.slice(1))
        || plan.hotwords !== $("multiAsrWords").value.trim() || plan.referee !== judge.value
        || plan.expectedModel !== referee?.model) {
      error(tr("changed"));
      return false;
    }
    return plan;
  }
  function delivery(result, phase) {
    const note = $("multiAsrDelivery");
    note.hidden = !result?.asrReportPath;
    if (note.hidden) return {};
    note.textContent = tr(phase === "partial" ? "partial" : "saved");
    return { asrReportPath: tr("report"), [result.asrSmartPath ? "asrSmartPath" : "jsonPath"]: tr("smart") };
  }
  function seriesPlan() {
    refresh();
    if (!enabled.checked) return null;
    return {
      models: selected.map(value => {
        const [providerId, modelId] = JSON.parse(value);
        return { providerId, modelId };
      }),
      hotwords: $("multiAsrWords").value.trim(),
    };
  }
  return { refresh, confirmPlan, error, delivery, seriesPlan };
})();
