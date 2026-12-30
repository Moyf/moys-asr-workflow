// Manual insertion is a copy. A topic link is resolved once at job admission,
// without touching provider fields, credentials or the saved ASR preset.
function wireGlobalWords() {
  const dialog = $("globalWordsDialog");
  const text = $("globalWordsText"), status = $("globalWordsStatus");
  const group = $("globalWordsGroup");
  const tools = createHotwordTools();
  const example = $("globalWordsExample");
  text.placeholder = tools.example;
  example.onclick = () => tools.fillExample(text);
  const selectedWords = () => tools.selection(text.value, group, t("global_words_all"), t("global_words_ungrouped"));
  const add = $("globalWordsAdd"), save = $("globalWordsSave"), use = $("globalWordsUse");
  const scope = $("globalWordsScope"), clear = $("topicWordsClear"), summary = $("topicWordsSummary");
  const picker = tools.picker(scope, text, {
    count: () => t("topic_words_count"), missing: () => t("topic_words_missing"), empty: () => t("topic_words_empty"),
  });
  let target, revision, loading = 0, saving = false, linked = null, sharedCount = 0;
  function busy(value) {
    text.disabled = save.disabled = use.disabled = group.disabled = value;
    example.hidden = value || !!text.value.trim();
    scope.inert = value;
    clear.disabled = saving;
    add.disabled = value || !target?.value.trim();
  }
  function words(value) {
    return value.split("\n").map(line => line.trim()).filter(Boolean);
  }
  function qwenTerm(word) {
    return word.replace(/[:：]\s*\d+\s*$/u, "").trim();
  }
  function currentWords() {
    if (target.id === "qwenAudioHotwords") {
      return splitHotwordEntries(target.value).map(qwenTerm);
    }
    if (["sonioxContextTerms", "multiAsrWords"].includes(target.id)) return splitHotwordEntries(target.value);
    return words(target.value);
  }
  function append(field, existing, incoming) {
    const key = word => target.id === "qwenAudioHotwords" ? qwenTerm(word) : word;
    const seen = new Set(existing.map(key));
    const extra = [];
    for (const word of incoming) {
      const term = key(word);
      if (term && !seen.has(term)) {
        seen.add(term);
        extra.push(word);
      }
    }
    const next = field === text ? tools.appendToLibrary(text.value, extra.map(value => ({ value })))
      : [field.value.trimEnd(), ...extra].filter(Boolean).join("\n");
    if (field.maxLength > 0 && next.length > field.maxLength) {
      status.textContent = t("global_words_overflow");
      return false;
    }
    if (extra.length) {
      field.value = next;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    return true;
  }
  async function open(field) {
    const token = ++loading;
    target = field;
    group.hidden = true;
    group.value = "";
    scope.hidden = !!target;
    clear.hidden = !!target || !linked;
    add.hidden = save.hidden = !target;
    for (const [id, key] of [["globalWordsTitle", target ? "global_words" : "topic_words_topic"],
      ["globalWordsHint", target ? "global_words_hint" : "topic_words_library"],
      ["globalWordsUse", target ? "global_words_use" : "topic_words_save"]]) {
      $(id).dataset.i18n = key;
      $(id).textContent = t(key);
    }
    busy(true);
    text.value = status.textContent = "";
    if (!target) picker.reset(linked?.hotwordScope);
    dialog.showModal();
    const result = await bridge("get_hotwords");
    if (!dialog.open || token !== loading) return;
    if (!result.ok) { status.textContent = t("global_words_error"); return; }
    revision = result.revision;
    text.value = result.text;
    if (target) selectedWords();
    else picker.refresh();
    busy(false);
    if (target || !text.value) text.focus();
  }
  $("topicWordsOpen").onclick = () => open(null);
  for (const button of document.querySelectorAll("[data-global-words]")) {
    button.addEventListener("click", () => open($(button.dataset.globalWords)));
  }
  text.oninput = () => {
    status.textContent = "";
    example.hidden = !!text.value.trim();
    if (target) selectedWords();
  };
  add.onclick = () => append(text, tools.effective(text.value, tools.scope(null)), currentWords());
  async function persist() {
    saving = true;
    busy(true);
    const result = await bridge("save_hotwords", { text: text.value, revision });
    saving = false;
    busy(false);
    if (!result.ok) {
      status.textContent = t(result.code === "stale" ? "global_words_stale"
        : result.code === "invalid_text" ? "global_words_invalid" : "global_words_error");
      return;
    }
    revision = result.revision;
    text.value = result.text;
    if (target) selectedWords();
    status.textContent = t("saved");
    return true;
  }
  save.onclick = persist;
  function link(active, count, version) {
    if (!active || (!active.include_global && !active.words && !active.topics.length)) {
      linked = null;
      summary.dataset.i18n = "topic_words_none";
      summary.textContent = t("topic_words_none");
      return;
    }
    linked = { hotwordScope: active, hotwordRevision: version };
    const names = [active.include_global && t("global_words"), ...active.topics, active.words && t("topic_words_local")];
    delete summary.dataset.i18n;
    summary.textContent = names.filter(Boolean).join(" + ") + " · " + count;
  }
  clear.onclick = () => { link(null); dialog.close(); };
  use.onclick = async () => {
    if (!target) {
      const active = picker.read();
      if (!await persist()) return;
      sharedCount = tools.effective(text.value, { ...active, words: "" }).length;
      link(active, tools.effective(text.value, active).length, revision);
      dialog.close();
      return;
    }
    if (append(target, currentWords(), selectedWords())) {
      dialog.close();
      target.focus();
    }
  };
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  $("globalWordsClose").onclick = () => { if (!saving) dialog.close(); };
  return {
    current: () => linked,
    admitted(snapshot) {
      if (linked === snapshot && linked?.hotwordScope.words) {
        link({ ...linked.hotwordScope, words: "" }, sharedCount, linked.hotwordRevision);
        picker.words.value = "";
      }
    },
  };
}
