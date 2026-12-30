// Copy explicit, editable words into a supported field. No changes to the
// recognition request, file mode, or saved preset until the user applies it.
function wireGlobalWords() {
  const dialog = $("globalWordsDialog");
  const text = $("globalWordsText"), status = $("globalWordsStatus");
  const group = $("globalWordsGroup");
  const selectedWords = () => globalWordSelection(text.value, group, t("global_words_all"), t("global_words_ungrouped"));
  const add = $("globalWordsAdd"), save = $("globalWordsSave"), use = $("globalWordsUse");
  let target, revision, loading = 0, saving = false;
  function busy(value) {
    text.disabled = save.disabled = use.disabled = group.disabled = value;
    add.disabled = value || !target.value.trim();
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
    const next = [field.value.trimEnd(), ...extra].filter(Boolean).join("\n");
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
  for (const button of document.querySelectorAll("[data-global-words]")) {
    button.addEventListener("click", async () => {
      const token = ++loading;
      target = $(button.dataset.globalWords);
      group.hidden = true;
      group.value = "";
      busy(true);
      text.value = status.textContent = "";
      dialog.showModal();
      const result = await bridge("get_hotwords");
      if (!dialog.open || token !== loading) return;
      if (!result.ok) { status.textContent = t("global_words_error"); return; }
      revision = result.revision;
      text.value = result.text;
      selectedWords();
      busy(false);
      text.focus();
    });
  }
  text.oninput = () => { status.textContent = ""; selectedWords(); };
  add.onclick = () => append(text, globalWordSelection(text.value), currentWords());
  save.onclick = async () => {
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
    selectedWords();
    status.textContent = t("saved");
  };
  use.onclick = () => {
    if (append(target, currentWords(), selectedWords())) {
      dialog.close();
      target.focus();
    }
  };
  dialog.oncancel = event => { if (saving) event.preventDefault(); };
  $("globalWordsClose").onclick = () => { if (!saving) dialog.close(); };
}
