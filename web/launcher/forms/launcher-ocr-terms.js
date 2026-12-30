// 两个入口使用同一份审阅草稿。来源和缓存代际均匹配才恢复人工编辑。
function wireOcrTerms(linked) {
  const { make, button } = transcriptionControls();
  const tools = createHotwordTools();
  const call = (method, payload) => launcherRuntime.callBackend(method, payload);
  const el = name => $("terms" + name);
  const tr = (name, n) => t("terms_" + name).replace("{n}", String(n));
  const key = value => value.normalize("NFKC").trim().toLowerCase();
  const time = ms => [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
  const dialog = el("Dialog"), filter = el("Filter"), list = el("List");
  const toggle = $("advancedExpand"), body = $("advancedBody");
  let taskId = "", operationId = "", backgroundStatus = "";
  const meter = el("Progress");
  function summary() {
    $("advancedSummary").textContent = [
      backgroundStatus,
      linked.current() && $("topicWordsSummary").textContent,
      $("multiAsrEnabled").checked && $("multiAsrSummary").textContent,
    ].filter(Boolean).join(" · ");
  }
  for (const id of ["topicWordsSummary", "multiAsrSummary"]) {
    new MutationObserver(summary).observe($(id), { childList: true });
  }
  $("advancedHeader").onclick = () => {
    const expanded = !body.classList.toggle("hidden");
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.dataset.i18n = expanded ? "asr_collapse" : "asr_expand";
    toggle.textContent = t(toggle.dataset.i18n);
  };

  let cacheRoot = "", providers = [], canScan = false;
  const provider = () => el("Ai").checked && providers.find(p => p.id === el("Provider").value);
  for (let count = 2; count <= 10; count++) {
    el("Concurrency").add(new Option(tr("workers", count), String(count), count === 5, count === 5));
  }
  el("Parallel").onchange = () => { el("Concurrency").hidden = !el("Parallel").checked; };
  function privacy() {
    el("Provider").hidden = !el("Ai").checked || !providers.length;
    el("AiSetup").hidden = !el("Ai").checked || !!providers.length;
    const model = provider();
    el("AiOptions").hidden = !model;
    el("Effort").hidden = model?.id !== "zhipu" || !model.model.toLowerCase().startsWith("glm-5.3");
    let destination = model?.label;
    if (model) {
      try { destination = new URL(model.baseUrl).origin; } catch { /* Keep the configured label. */ }
    }
    el("Privacy").textContent = !el("Ai").checked ? tr("offline") :
      model ? tr("privacy", destination) : tr("no_ai");
  }
  function inheritBatches() {
    const model = provider();
    const limit = model?.providerParallelism || model?.defaultParallelism || 5;
    const cap = model?.providerParallelism || model?.defaultParallelism || 10;
    for (const option of el("Concurrency").options) option.disabled = Number(option.value) > cap;
    el("Parallel").disabled = cap === 1;
    el("Cap").textContent = tr("cap", cap);
    el("Parallel").checked = limit > 1;
    el("Concurrency").value = String(limit > 1 ? limit : 5);
    el("Concurrency").hidden = limit === 1;
    privacy();
  }
  el("Ai").onchange = el("Provider").onchange = inheritBatches;
  el("AiSetup").onclick = () => { dialog.close(); openSettings("llmSettingsSection"); };
  function loadOptions(options) {
    cacheRoot = options.cacheRoot || "";
    el("Path").textContent = result ? resultPath() : cacheRoot || tr("location_error");
    providers = options.providers || [];
    const chosen = el("Provider").value;
    el("Provider").replaceChildren(...providers.map(p => new Option(p.label + " · " + p.model, p.id)));
    el("Provider").value = (providers.find(p => p.id === chosen) || providers.find(p => p.selected) || providers[0])?.id || "";
    inheritBatches();
  }
  function resultPath() {
    return cacheRoot + (cacheRoot.includes("\\") ? "\\" : "/") + result.sourceId;
  }
  el("Folder").onclick = async () => {
    const opened = await call("open_containing_folder", { path: resultPath() + "/ocr.json" });
    if (!opened.ok) el("Feedback").textContent = tr("location_error");
  };
  for (const [name, action] of [["Choose","choose"],["Default","reset"]]) {
    el(name).onclick = async () => {
      const token = serial;
      const options = await call("get_ocr_term_options", { action, mediaPath: path });
      if (token !== serial || !dialog.open || options.cancelled || busy) return;
      if (!options.ok) { el("Status").textContent = tr("location_error"); return; }
      if (cacheRoot !== options.cacheRoot) {
        clearResult();
        previous = null;
        taskId = "";
        void refreshLauncherTasks();
        el("Status").textContent = "";
      }
      loadOptions(options);
      el("Scan").disabled = !ready || !canScan;
      if (ready && options.hasCache && !result) await scan(true, true);
    };
  }
  let source, path, busy = false, serial = 0, ready = false;
  let snapshot, library, scope, effective, index, result, previous;
  let rows = [], visible = [], limit = 40, rescan = false;
  const categories = ["new", "known", "alias", "conflict", "ignored", "all"];
  const matches = () => source.value.trim() === path;
  const sameJob = () => matches() && $("mediaPath").value.trim() === path && linked.current() === snapshot;
  const selected = () => rows.filter(row => row.selected && !row.blocked);
  function prepareLibrary() {
    snapshot = linked.current();
    scope = tools.scope(snapshot?.hotwordScope || { include_global: false });
    effective = new Set(tools.effective(library.text, scope).map(key));
    index = new Map();
    const episode = tools.entries(scope.words, false).map(item => ({ ...item, group: t("topic_words_local") }));
    for (const entry of [...tools.entries(library.text), ...episode]) {
      for (const name of [entry.name, ...entry.aliases].filter(Boolean)) {
        const id = key(name);
        if (!index.has(id)) index.set(id, []);
        index.get(id).push(entry);
      }
    }
    el("Topics").textContent = t("terms_library") + " · " + $("topicWordsSummary").textContent;
  }
  // Preserve independent selection and evidence. Only suggest a relationship for
  // two accepted person names, never for every pair of overlapping strings.
  function pairNames() {
    const people = new Map();
    for (const row of rows) {
      row.related = [];
      const { ai, aiAddition, word } = row.item;
      if ((aiAddition?.type || (ai?.verdict === "keep" && ai.type)) === "人物") people.set(word, row);
    }
    for (const [name, row] of people) {
      for (let i = name.length - 1; i >= 2; --i) {
        const short = people.get(name.slice(0, i));
        if (!short || /^(先生|女士|夫人|小姐)$/u.test(name.slice(i))) continue;
        row.related.push(short);
        short.related.push(row);
        break;
      }
    }
    const ordered = new Set();
    for (const row of rows) {
      ordered.add(row);
      for (const other of row.related) ordered.add(other);
    }
    rows = [...ordered];
  }
  function relatedNames(row) {
    return row.word === row.item.word ? row.related.filter(r => r.word === r.item.word).map(r => r.word) : [];
  }
  function classify() {
    const counts = new Map();
    for (const row of rows) counts.set(key(row.word), (counts.get(key(row.word)) || 0) + 1);
    for (const row of rows) {
      const id = key(row.word), hits = index.get(id) || [];
      const owners = new Set(hits.map(h => key(h.name)));
      const invalid = !id || /[\p{C}\u2028\u2029\[\]|]/u.test(id);
      const duplicate = counts.get(id) > 1;
      const alias = hits.some(h => key(h.name) !== id);
      const variants = row.item.variants || [];
      const ignored = row.word === row.item.word && row.item.reasons.some(r => r.key === "ignore_word");
      row.category = invalid || duplicate || owners.size > 1 ? "conflict" : alias ? "alias"
        : hits.length ? "known" : ignored ? "ignored" : variants.length ? "alias" : "new";
      row.blocked = row.category === "conflict" || alias || effective.has(id);
      if (row.blocked) row.selected = false;
      const origins = hits.map(h => (h.group || t("global_words")) + (alias ? " → " + h.name : ""));
      row.note = invalid ? tr("invalid") : duplicate ? tr("duplicate") : [
        ...new Set(origins), hits.length && !alias && tr(effective.has(id) ? "effective" : "other"),
      ].filter(Boolean).join(" · ");
    }
  }
  function updateSelection() {
    const words = selected().map(row => row.word);
    el("Count").textContent = tr("selected", words.length);
    el("Preview").querySelector("p").textContent = words.join("\n");
    el("Copy").disabled = busy || !words.length;
    el("Apply").disabled = el("Copy").disabled || !sameJob() || state.running;
    el("Feedback").textContent = result && !sameJob() ? tr("different") : "";
    const available = visible.filter(row => !row.blocked);
    el("Select").disabled = !available.length;
    el("Select").textContent = tr(available.length && available.every(row => row.selected) ? "clear" : "select");
  }
  function resetLimits() {
    el("Search").value = "";
    el("Length").value = "6";
    el("Frequency").value = "1";
    el("Minimum").value = "";
    el("Sentences").checked = true;
    const partial = result?.aiStatus === "partial";
    el("Unchecked").hidden = !partial;
    el("Verdict").disabled = !partial && result?.aiStatus !== "done";
    el("Verdict").value = el("Verdict").disabled ? "any" : "keep";
    if (partial && !applyLimits().length) el("Verdict").value = "any";
    filter.replaceChildren(new Option("", applyLimits().some(r => r.category === "new") ? "new" : "all"));
  }
  function applyLimits() {
    const verdict = el("Verdict").value;
    const length = Number(el("Length").value) || Infinity;
    const frequency = Number(el("Frequency").value);
    const minimum = el("Minimum").value === "" ? -Infinity : Number(el("Minimum").value);
    const sentences = el("Sentences").checked;
    const matches = rows.filter(({word, item}) => {
      const added = !!item.aiAddition;
      if (verdict === "unchecked" && (item.ai || added)) return false;
      if (verdict === "added" && !added) return false;
      if (verdict === "keep" && !added && item.ai?.verdict !== "keep") return false;
      if (verdict === "reject" && (added || item.ai?.verdict !== "reject")) return false;
      if ([...word].length > length) return false;
      if (item.eventCount < frequency) return false;
      if (item.score < minimum) return false;
      return !sentences || !(/[，。！？；…!?,]/u.test(word)
        || (word === item.word && item.reasons.some(r => r.key === "sentence_like")));
    });
    if (verdict !== "keep") return matches;
    // 仅在裸词也通过筛选时折叠敬称和界面标签。保留手动选择、编辑及原始证据。
    const names = new Set(matches.map(row => row.word));
    return matches.filter(({word, item, selected}) => {
      if (selected || word !== item.word) return true;
      const bare = word.replace(/^(?:获得道具|道具|新技能|技能|物品|任务)[：:]\s*|(?:先生|女士|夫人|小姐)$/gu, "");
      return bare === word || !names.has(bare);
    });
  }
  function updateCounts() {
    const category = filter.value || "new";
    const query = key(el("Search").value);
    list.classList.toggle("compact", el("Compact").checked);
    const limited = applyLimits();
    el("Matches").textContent = "· " + limited.length + " / " + rows.length;
    const found = limited.filter(row => !query || [row.word, row.item.word, ...relatedNames(row),
      ...row.item.variants.map(v => v.text)].some(value => key(value).includes(query)));
    filter.replaceChildren(...categories.map(id => new Option(tr(id) + " · " +
      (id === "all" ? found.length : found.filter(row => row.category === id).length), id)));
    filter.value = category;
    return found.filter(row => category === "all" || row.category === category);
  }
  function render(reset = false) {
    if (reset) limit = 40;
    visible = updateCounts();
    list.replaceChildren(...visible.slice(0, limit).map(renderRow));
    if (!visible.length) list.append(make("p", tr("empty")));
    el("More").hidden = visible.length <= limit;
    updateSelection();
  }
  function renderRow(row) {
    const { item } = row;
    const card = make("article"), head = make("div"), main = make("div");
    head.className = "term-head";
    main.className = "term-word";
    const check = make("input");
    check.type = "checkbox";
    check.checked = !!row.selected;
    check.disabled = row.blocked;
    check.setAttribute("aria-label", tr("choose") + " " + row.word);
    check.onchange = () => { row.selected = check.checked; updateSelection(); };
    const edit = make("input");
    edit.type = "text";
    edit.value = row.word;
    edit.spellcheck = false;
    edit.setAttribute("aria-label", tr("edit") + " " + item.word);
    edit.oninput = () => {
      row.word = edit.value.trim();
      classify();
      for (const child of list.children) child.refreshTerm?.();
      // Keep the caret and the edited row in place until the user changes filters.
      updateCounts();
      updateSelection();
    };
    edit.onkeydown = event => { if (event.key === "Enter" && !event.isComposing) edit.blur(); };
    const note = make("span");
    main.append(edit, note);
    const score = make("span", item.score + " · " + tr("times", item.eventCount));
    const evidence = button(tr("evidence"));
    const detail = make("div");
    detail.className = "term-evidence";
    detail.hidden = true;
    evidence.setAttribute("aria-expanded", "false");
    evidence.onclick = () => {
      detail.hidden = !detail.hidden;
      evidence.setAttribute("aria-expanded", String(!detail.hidden));
      if (!detail.hidden && !detail.childElementCount) showEvidence(item, detail);
    };
    card.refreshTerm = () => {
      check.checked = !!row.selected;
      check.disabled = row.blocked;
      const names = relatedNames(row);
      note.textContent = [tr(row.category), names.length && tr("related", names.join(" / ")), item.aiAddition ? tr("added") : item.ai?.verdict === "reject" ? tr("rejected")
        : result.aiStatus === "partial" && !item.ai && tr("unchecked"), row.note, row.word !== item.word && tr("original") + " · " + item.word]
        .filter(Boolean).join(" · ");
      note.dataset.category = row.category;
    };
    card.refreshTerm();
    head.append(check, main, score, evidence);
    card.append(head, detail);
    return card;
  }
  function showEvidence(item, detail) {
    const sources = item.aiAddition?.sources || [];
    const frames = [...item.events, ...(item.aiAddition?.events || [])].flatMap(event => event.evidence);
    // Prefer the exact quoted line. Keep the rest chronological and skip duplicate boxes.
    if (sources.length) {
      const seen = new Set();
      for (const frame of frames.splice(0)) {
        const id = JSON.stringify([frame.frame, frame.box, frame.sourceText]);
        if (!seen.has(id)) frames.push(frame);
        seen.add(id);
      }
      frames.sort((a, b) => Number(sources.includes(b.sourceText)) - Number(sources.includes(a.sourceText))
        || a.tMs - b.tMs);
    }
    const reason = item.aiAddition?.reason || item.ai?.reason;
    if (reason) detail.append(make("p", "AI · " + reason));
    const notes = [tr("points", item.score), ...item.reasons.map(reason =>
      tr("reason_" + reason.key) + " " + (reason.delta > 0 ? "+" : "") + reason.delta)];
    detail.append(make("p", notes.join(" · ")));
    if (item.variants.length) detail.append(make("p", tr("alias") + " · " + item.variants.map(v => v.text).join(" / ")));
    if (!frames.length) { detail.append(make("p", tr("frame_error"))); return; }
    const prev = button(tr("prev")), next = button(tr("next")), caption = make("span");
    const bar = make("div"), image = make("canvas");
    image.setAttribute("role", "img");
    bar.className = "terms-bar";
    bar.append(prev, caption, next);
    prev.hidden = next.hidden = frames.length === 1;
    detail.append(bar, image);
    let current = 0;
    async function show(i) {
      const frame = frames[i];
      current = i;
      prev.disabled = i === 0;
      next.disabled = i === frames.length - 1;
      caption.textContent = time(frame.tMs) + " · " + frame.sourceText;
      image.hidden = true;
      const data = await call("get_ocr_term_frame", {
        sourceId: result.sourceId, generation: result.generation, frame: frame.frame,
      });
      if (current !== i || !detail.isConnected) return;
      if (!data.ok) { caption.textContent += " · " + tr("frame_error"); return; }
      const frameImage = new Image();
      frameImage.src = data.image;
      try { await frameImage.decode(); }
      catch { if (current === i) caption.textContent += " · " + tr("frame_error"); return; }
      if (current !== i || !detail.isConnected) return;
      image.setAttribute("aria-label", caption.textContent);
      image.width = frameImage.naturalWidth;
      image.height = frameImage.naturalHeight;
      const ctx = image.getContext("2d");
      ctx.drawImage(frameImage, 0, 0);
      if (frame.box?.length === 4) {
        const [left, top, right, bottom] = frame.box;
        ctx.lineWidth = Math.max(2, image.width / 400);
        ctx.strokeStyle = "#ff564d";
        ctx.strokeRect(left, top, right - left, bottom - top);
      }
      image.hidden = false;
    }
    prev.onclick = () => show(current - 1);
    next.onclick = () => show(current + 1);
    void show(0);
  }
  el("Reset").onclick = () => { resetLimits(); render(true); };
  el("Unfiltered").onclick = () => {
    resetLimits();
    el("Length").value = el("Frequency").value = "";
    el("Sentences").checked = false;
    el("Verdict").value = "any";
    filter.replaceChildren(new Option("", "all"));
    render(true);
  };
  for (const id of ["Length","Frequency","Minimum","Verdict","Sentences","Compact"]) {
    el(id).oninput = () => render(true);
  }
  filter.onchange = el("Search").oninput = () => render(true);
  el("More").onclick = () => { limit += 40; render(); };
  el("Select").onclick = () => {
    const check = visible.some(row => !row.selected && !row.blocked);
    for (const row of visible) if (!row.blocked) row.selected = check;
    render();
  };
  el("Copy").onclick = async () => {
    const words = selected().map(row => row.word).join("\n");
    try {
      await navigator.clipboard.writeText(words);
      el("Feedback").textContent = tr("copied");
    } catch {
      el("Preview").open = true;
      el("Feedback").textContent = tr("manual");
    }
  };
  el("Apply").onclick = async () => {
    const token = serial;
    const latest = await call("get_hotwords");
    if (!dialog.open || token !== serial || !sameJob() || busy || state.running) return;
    if (!latest.ok || latest.revision !== library.revision) {
      el("Feedback").textContent = t(latest.ok ? "global_words_stale" : "global_words_error");
      return;
    }
    if (!selected().length) return;
    const words = [scope.words, ...selected().map(row => row.word)].filter(Boolean).join("\n");
    if (words.length > $("globalWordsScope").querySelector(".words-local").maxLength) {
      el("Feedback").textContent = t("global_words_overflow");
      return;
    }
    dialog.close();
    linked.reviewEpisode(latest, { ...scope, words });
  };
  const settings = [el("Model"), el("Region"), el("Fps")];
  function config() {
    el("Config").textContent = settings.map(s => s.selectedOptions[0]?.textContent).filter(Boolean).join(" · ");
  }
  // 只允许当前抽屉、当前任务、当前阶段的最后一次轮询写入预览。
  let livePhase = "", liveTimer, liveToken = 0, nextFrameAt = 0;
  function stopPolling() {
    ++liveToken;
    clearTimeout(liveTimer);
  }
  let chipState = "";
  function renderSuggestions(data, streams) {
    const verified = new Set(data.verified || []);
    const preview = [...new Set(streams.flatMap(stream => stream.preview || []))].filter(word => !verified.has(word));
    const signature = JSON.stringify([data.verifiedCount, ...verified, null, ...preview]);
    if (signature === chipState) return;
    chipState = signature;
    const chips = el("Chips");
    const words = [...verified, ...preview];
    el("Suggestions").hidden = !words.length;
    el("SuggestionCount").textContent = [tr("verified", data.verifiedCount || 0),
      preview.length && tr("provisional", preview.length)].filter(Boolean).join(" · ");
    const follow = chips.scrollTop + chips.clientHeight >= chips.scrollHeight - 12;
    chips.replaceChildren(...words.map(word => {
      const chip = make("span", word);
      chip.setAttribute("role", "listitem");
      chip.toggleAttribute("data-preview", !verified.has(word));
      return chip;
    }));
    if (follow) chips.scrollTop = chips.scrollHeight;
  }
  function renderStream(data) {
    const text = el("LiveText");
    const meta = el("LiveMeta");
    const streams = data.streams || [data];
    const stalled = streams.some(item => item.idle >= 30);
    el("LiveTime").textContent = [tr("finished", (data.completed || 0) + " / " + data.batches),
      tr("active", streams.length)].join(" · ");
    meta.toggleAttribute("data-stalled", stalled || !!data.failed || !!data.reduced);
    const labels = streams.map(item => [
      tr("batch", item.batch + " / " + item.batches), item.attempt > 1 && tr("attempt", item.attempt),
      tr(item.text ? "writing" : item.receiving ? "thinking" : "waiting"),
      tr("elapsed", item.elapsed), item.chunks > 0 && tr("chunks", item.chunks),
      item.idle >= 3 && tr("idle", item.idle)].filter(Boolean).join(" · "));
    meta.textContent = [data.reduced && tr("reduced", data.reduced), data.failed && tr("batch_error", data.failed),
      ...labels, stalled && tr("stalled")].filter(Boolean).join("\n");
    renderSuggestions(data, streams);
    const output = streams.filter(item => item.text).map(item =>
      tr("batch", item.batch) + "\n" + item.text).join("\n\n");
    if (text.textContent === output) return;
    const follow = text.hidden || text.scrollTop + text.clientHeight >= text.scrollHeight - 12;
    text.textContent = output;
    el("Raw").hidden = text.hidden = !output;
    if (follow) text.scrollTop = text.scrollHeight;
  }
  function startPolling() {
    stopPolling();
    const token = liveToken;
    const current = () => liveToken === token && busy && livePhase && dialog.open && !el("Stop").disabled;
    const delay = () => livePhase === "ai" ? 300 : Math.max(0, Math.ceil(nextFrameAt - performance.now()));
    async function poll() {
      if (!current()) return;
      if (livePhase === "frame") nextFrameAt = performance.now() + 1000;
      const data = await call("get_ocr_term_live", {operationId, visible:true});
      if (!current()) return;
      if (data?.ok && livePhase === "ai" && data.batch) {
        renderStream(data);
      } else if (data?.ok && livePhase === "frame" && data.image?.startsWith("data:image/jpeg;base64,")) {
        el("LiveFrame").src = data.image;
        el("LiveFrame").hidden = false;
        el("LiveTime").textContent = time(data.tMs);
        el("LiveFrame").alt = tr("frame") + " · " + time(data.tMs);
        el("LiveMeta").textContent = "";
      }
      liveTimer = setTimeout(poll, delay());
    }
    if (current()) liveTimer = setTimeout(poll, livePhase === "frame" ? delay() : 0);
  }
  function switchLive(phase) {
    if (phase === livePhase) return;
    livePhase = phase;
    stopPolling();
    el("Live").hidden = !phase;
    chipState = "";
    el("Chips").replaceChildren();
    el("Suggestions").hidden = el("Raw").hidden = el("LiveText").hidden = el("LiveFrame").hidden = true;
    el("LiveFrame").removeAttribute("src");
    el("LiveText").textContent = el("LiveTime").textContent = "";
    el("LiveMeta").removeAttribute("data-stalled");
    if (!phase) return;
    el("Stop").dataset.i18n = phase === "ai" ? "terms_cancel_ai" : "terms_stop";
    el("Stop").textContent = t(el("Stop").dataset.i18n);
    el("LiveLabel").textContent = tr(phase === "ai" ? "output" : "frame");
    el("LiveMeta").textContent = tr(phase === "ai" ? "waiting" : "preparing");
    startPolling();
  }
  dialog.addEventListener("close", () => {
    if (dialog.open || !busy || !livePhase) return;
    stopPolling();
    void call("get_ocr_term_live", {operationId, visible:false});
  });
  function aiFailure(data) {
    const error = data.aiError;
    const message = data.aiStatus === "partial"
      ? tr("ai_partial", data.aiProcessed + " / " + data.aiTotal) : tr("ai_failed");
    const type = ["network","timeout","protocol","provider_response"].includes(error?.category)
      ? tr("failure_" + error.category) : "";
    return [type, error?.status && "HTTP " + error.status, message].filter(Boolean).join(" · ");
  }
  let downloading = false, pendingModel = null;
  function chooseDownload(model) {
    if (busy) return;
    pendingModel = model;
    el("DownloadList").hidden = !!model;
    el("DownloadPrompt").hidden = !model;
    if (model) {
      el("DownloadQuestion").textContent = tr("download_question", model.label);
      el("DownloadConfirm").focus();
    }
  }
  function configureModels(runtime, preferred) {
    const models = runtime.models || [];
    const available = models.filter(m => runtime.ready && m.offlineReady === true);
    canScan = available.length > 0;
    el("Model").replaceChildren(...models.map(m => {
      const installed = available.includes(m);
      const option = new Option(installed ? m.label : m.label + " · " + tr("unavailable"), m.id);
      option.disabled = !installed;
      return option;
    }));
    el("Model").value = (available.find(m => m.id === preferred) || available[0])?.id || "";
    config();
    el("Options").hidden = !canScan;
    el("Setup").hidden = canScan;
    const missing = runtime.ready ? models.filter(m => !available.includes(m)) : [];
    el("DownloadList").replaceChildren(...missing.map(model => {
      const download = button(tr("download", model.label));
      download.dataset.modelId = model.id;
      download.onclick = () => chooseDownload(model);
      return download;
    }));
    el("Downloads").hidden = !missing.length;
    el("Downloads").open = runtime.ready && !canScan;
    el("DownloadsTitle").textContent = tr("downloads");
    chooseDownload(null);
  }
  el("DownloadBack").onclick = () => {
    const previousId = pendingModel?.id;
    chooseDownload(null);
    [...el("DownloadList").children].find(b => b.dataset.modelId === previousId)?.focus();
  };
  el("DownloadConfirm").onclick = async () => {
    if (busy || !pendingModel) return;
    const model = pendingModel;
    operationId = String(++serial);
    downloading = true;
    el("Downloads").open = false;
    el("Options").open = false;
    el("Stop").disabled = false;
    el("Duration").hidden = true;
    setBusy(true);
    meter.removeAttribute("value");
    backgroundStatus = el("Status").textContent = tr("downloading", model.label);
    summary();
    const outcome = await call("prepare_ocr_term_model", {modelId:model.id, confirmed:true, operationId});
    const runtime = await call("get_ocr_runtime", {offlineOnly:true});
    downloading = false;
    setBusy(false);
    const installed = runtime.models?.some(m => m.id === model.id && m.offlineReady);
    configureModels(runtime, installed ? model.id : el("Model").value);
    el("Scan").disabled = !ready || !cacheRoot || !matches() || !canScan;
    el("Status").textContent = outcome.ok && installed ? tr("downloaded", model.label)
      : outcome.code === "media_tool_cancelled" ? tr("download_cancelled")
      : outcome.code === "media_tool_busy" ? errText(outcome.code)
      : !runtime.ready ? tr("missing") : tr("download_error", model.label);
    if (!installed && !el("Downloads").hidden) el("Downloads").open = true;
    backgroundStatus = dialog.open ? "" : el("Status").textContent;
    summary();
  };
  function setBusy(value) {
    busy = value;
    if (!busy) switchLive("");
    el("Background").hidden = el("Timing").hidden = meter.hidden = !value;
    el("Scan").hidden = value;
    el("Stop").hidden = !value;
    el("Stop").dataset.i18n = downloading ? "local_prepare_cancel" : "terms_stop";
    el("Stop").textContent = t(el("Stop").dataset.i18n);
    el("Downloads").hidden = value || !el("DownloadList").childElementCount;
    if (value) el("Downloads").open = false;
    for (const field of [...settings, el("Choose"), el("Default"), el("Ai"), el("Low"), el("Parallel"), el("Concurrency"), el("Provider"), el("AiSetup")]) field.disabled = value || (field === el("Parallel") && el("Concurrency").options[0].disabled);
    el("Refine").hidden = value || !result;
    el("Review").inert = value;
    updateSelection();
  }
  function clearResult() {
    el("Duration").hidden = true;
    rows = visible = [];
    result = null;
    el("Path").textContent = cacheRoot;
    el("Folder").hidden = el("Refine").hidden = true;
    el("Scan").className = "primary";
    list.replaceChildren();
    el("Review").hidden = true;
    el("Preview").open = false;
    dialog.querySelector("footer").hidden = true;
    el("Scan").textContent = tr("scan");
    rescan = false;
  }
  function progress(event) {
    if (!busy || downloading || (event.operationId && event.operationId !== operationId)) return;
    if (event.taskId && taskId !== event.taskId) {
      taskId = event.taskId;
      void refreshLauncherTasks();
    }
    if (el("Stop").disabled) return;
    switchLive(event.key === "ocr_filter_terms" ? "ai" : event.key === "ocr_scan_frame" ? "frame" : "");
    if (event.total > 0 && Number.isFinite(event.current)) {
      meter.max = event.total;
      meter.value = event.current;
    } else meter.removeAttribute("value");
    el("Status").textContent = event.key === "ocr_verify_source" ? tr("verify")
      : event.key === "ocr_extract_candidates" ? tr("score")
      : tr(event.key === "ocr_filter_terms" ? "ai_running" : "running") + (event.total ? " · " + event.current + " / " + event.total
        + " · " + Math.floor(meter.position * 100) + "%" : "…");
    backgroundStatus = el("Status").textContent;
    summary();
    const bar = $("backgroundTaskList").querySelector("progress");
    if (bar && bar.dataset.task === taskId) syncMeter(bar);
  }
  function syncMeter(bar) {
    bar.dataset.task = taskId;
    bar.setAttribute("aria-label", el("Status").textContent);
    bar.max = meter.max;
    if (meter.hasAttribute("value")) bar.value = meter.value;
    else bar.removeAttribute("value");
  }
  function showCurrent() {
    dialog.showModal();
    if (busy && livePhase) startPolling();
    updateSelection();
    if (!busy) {
      backgroundStatus = "";
      summary();
    }
  }
  async function scan(cacheOnly = false, passive = false) {
    if (busy || !ready || (!cacheOnly && !canScan)) return;
    if (!matches()) {
      clearResult();
      el("Status").textContent = tr("stale");
      el("Scan").disabled = true;
      return;
    }
    operationId = String(++serial);
    chooseDownload(null);
    const previousTask = passive ? taskId : "";
    taskId = "";
    el("Stop").disabled = false;
    setBusy(true);
    el("Options").open = false;
    const started = performance.now();
    const tick = () => { el("Duration").textContent = tr("duration", time(performance.now() - started)); };
    el("Duration").hidden = passive;
    tick();
    const clock = passive ? null : setInterval(tick, 1000);
    progress({ key: "ocr_verify_source" });
    const ai = !passive && provider();
    const data = await call("run_ocr_terms", {
      cacheRoot,
      ...(ai ? { aiParallelism: el("Parallel").checked ? Number(el("Concurrency").value) : 1,
        aiProvider: ai.id, expectedModel: ai.model, expectedBaseUrl: ai.baseUrl } : {}),
      ...(ai && !el("Effort").hidden && el("Low").checked ? { lowReasoning: true } : {}),
      mediaPath: path, modelId: el("Model").value, regionMode: el("Region").value,
      fps: Number(el("Fps").value), rescan: rescan && !cacheOnly, cacheOnly, operationId,
    }).catch(() => ({ok:false})).finally(() => {
      clearInterval(clock);
      tick();
    });
    const cancelled = livePhase === "ai" ? tr("ai_cancelled") : tr("cancelled");
    setBusy(false);
    taskId = data.ok ? data.taskId || previousTask : "";
    backgroundStatus = dialog.open ? "" : ["failed", "partial"].includes(data.aiStatus) ? aiFailure(data) : data.ok ? tr("done")
      : data.code === "media_tool_cancelled" ? cancelled : tr("failed");
    summary();
    void refreshLauncherTasks();
    el("Scan").disabled = !matches() || !canScan;
    if (!data.ok) {
      const stale = data.code === "ocr_terms_rescan_required";
      if (stale) {
        clearResult();
        rescan = true;
        el("Scan").textContent = tr("rescan");
      }
      const missing = data.code?.startsWith("ocr_runtime_") || data.code === "ocr_model_missing";
      el("Setup").hidden = canScan && !missing && data.code !== "media_tool_failed";
      el("Status").textContent = stale ? tr("stale")
        : data.code === "ocr_model_missing" ? tr("no_weights") : missing ? tr("missing")
        : data.code === "media_tool_cancelled" ? cancelled
        : data.code === "ocr_terms_location_changed" ? tr("location_error")
        : data.code === "llm_config_changed" ? errText(data.code)
        : data.detail || tr("failed");
      return;
    }
    el("Setup").hidden = canScan;
    if (cacheOnly && data.cacheHit) {
      // 展示上次采样设置。缺失的旧模型不影响审阅，也不能作为下一次扫描的默认值。
      for (const [field, value] of [[el("Model"), data.modelId], [el("Fps"), data.scan.fps],
        [el("Region"), data.region?.mode]]) {
        if ([...field.options].some(o => !o.disabled && o.value === String(value))) field.value = value;
      }
      config();
    }
    const same = previous?.sourceId === data.sourceId && previous?.generation === data.generation;
    const restore = same && passive;
    result = restore ? previous.result : data;
    const edits = new Map(same ? previous.rows.map(r => [r.item.word, r]) : []);
    rows = restore ? previous.rows : data.candidates.map(item => {
      const old = edits.get(item.word);
      return { item, word: old?.word ?? item.word, selected: !!old?.selected };
    });
    // Retain manually selected/edited AI additions even if a later pass omits them.
    if (same && !restore) {
      const returned = new Set(rows.map(r => r.item.word));
      for (const old of previous.rows) {
        if (returned.has(old.item.word) || (!old.selected && old.word === old.item.word)) continue;
        rows.push({ ...old, item: { ...old.item, aiAddition: undefined, ai: undefined } });
      }
    }
    pairNames();
    const duration = passive ? (restore && previous.duration) : el("Duration").textContent;
    el("Duration").hidden = !duration;
    el("Duration").textContent = duration || "";
    previous = { sourceId: data.sourceId, generation: data.generation, rows, path, result, duration };
    el("Path").textContent = resultPath();
    el("Folder").hidden = el("Refine").hidden = false;
    el("Scan").className = "ghost";
    classify();
    if (!restore) resetLimits();
    const stats = data.scan;
    el("Status").textContent = [tr(data.cacheHit ? "cached" : "done"), tr("total", rows.length),
      !canScan && tr("cache_only"), result.aiStatus === "done" && tr("ai_done"),
      ["failed", "partial"].includes(result.aiStatus) && aiFailure(result),
      stats.framesFailed && tr("partial", stats.framesFailed),
      stats.truncated && tr("truncated") + " " + time(stats.sampledThroughMs)].filter(Boolean).join(" · ");
    el("Review").hidden = dialog.querySelector("footer").hidden = false;
    rescan = true;
    el("Scan").textContent = tr("rescan");
    render(true);
  }
  async function open(field) {
    if (busy) return showCurrent();
    const token = ++serial;
    if (field.value.trim() !== path && taskId) {
      taskId = "";
      void refreshLauncherTasks();
    }
    backgroundStatus = "";
    summary();
    source = field;
    path = field.value.trim();
    ready = false;
    clearResult();
    el("Options").open = false;
    el("Path").textContent = "";
    el("Config").textContent = t("toolbox_ocr_model");
    el("Scan").disabled = true;
    el("Setup").hidden = el("Downloads").hidden = true;
    el("Status").textContent = "";
    el("Video").textContent = path.split(/[\\/]/u).pop() || tr("no_media");
    el("Video").title = path;
    el("Topics").textContent = "";
    dialog.showModal();
    dialog.querySelector(".terms-content").scrollTop = 0;
    if (!VIDEO_EXTS.has(ext(path))) {
      el("Status").textContent = t("toolbox_ocr_video_reject");
      el("Options").hidden = true;
      return;
    }
    el("Options").hidden = false;
    const [runtime, words, options] = await Promise.all([
      call("get_ocr_runtime", { offlineOnly: true }), call("get_hotwords"), call("get_ocr_term_options", { mediaPath: path }),
      linked.mediaChanged(),
    ]);
    if (token !== serial || !dialog.open) return;
    loadOptions(options);
    library = words;
    const preferred = el("Model").value || $("ocrModel").value || runtime.modelId;
    configureModels(runtime, preferred);
    if (!words.ok) {
      el("Status").textContent = t("global_words_error");
      return;
    }
    prepareLibrary();
    ready = true;
    el("Scan").disabled = !canScan || !cacheRoot;
    el("Status").textContent = !cacheRoot ? tr("location_error") : !runtime.ready ? tr("missing")
      : !canScan ? tr("no_weights") : "";
    if (cacheRoot && (options.hasCache || previous?.path === path)) await scan(true, true);
  }
  for (const field of settings) field.onchange = () => {
    taskId = "";
    void refreshLauncherTasks();
    clearResult();
    config();
    el("Status").textContent = "";
  };
  el("Refine").onclick = () => scan(true);
  el("Scan").onclick = () => scan();
  el("Stop").onclick = () => {
    el("Stop").disabled = true;
    stopPolling();
    el("Status").textContent = t("toolbox_status_cancelling");
    const current = operationId;
    const cancel = taskId && !downloading ? call("cancel_background_task", { taskId }) : call("cancel_media_tool", { operationId });
    void cancel.then(response => {
      if (busy && current === operationId && !response.cancelling) {
        el("Stop").disabled = false;
        if (livePhase) startPolling();
      }
      void refreshLauncherTasks();
    });
  };
  el("Background").onclick = el("Close").onclick = () => dialog.close();
  el("Setup").onclick = () => { dialog.close(); openSettings("ocrSettingsSection"); };
  el("Open").onclick = () => open($("mediaPath"));
  $("toolboxTermsOpen").onclick = () => open($("toolboxUtilityMediaPath"));
  return {
    progress, updateSelection,
    canView: id => !!id && taskId === id && !downloading && (busy || !!result),
    syncMeter,
    viewTask(id) {
      if (id !== taskId) return refreshLauncherTasks();
      if (!busy && matches() && linked.current() !== snapshot) return open(source);
      showCurrent();
    },
  };
}
