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
  let episode = null, media = "", restoring = Promise.resolve();
  const mediaPath = () => $("mediaPath").value.trim();
  const clearWords = () => link({ ...linked.hotwordScope, words: "" }, sharedCount, linked.hotwordRevision);
  function mediaChanged() {
    const path = mediaPath();
    if (media === path) return restoring;
    media = path;
    if (episode?.text && linked?.hotwordScope.words) clearWords();
    episode = null;
    if (!path || !MEDIA_EXTS.has(ext(path))) return restoring = Promise.resolve();
    const current = { mediaPath: path };
    episode = current;
    restoring = (async () => {
      const stored = await bridge("get_episode_words", { mediaPath: path });
      if (episode !== current) return;
      if (!stored.ok) { setStatus(t("topic_words_cache_error")); return; }
      Object.assign(current, { revision: stored.revision, text: stored.text || "" });
      if (!current.text) return;
      const library = await bridge("get_hotwords");
      if (episode !== current) return;
      if (!library.ok) { setStatus(t("topic_words_cache_error")); return; }
      // Restoring a single-file draft never opts the user into new shared words.
      const active = { ...tools.scope(linked?.hotwordScope || { include_global:false }), words: current.text };
      link(active, tools.effective(library.text, active).length, linked?.hotwordRevision ?? library.revision);
    })();
    return restoring;
  }
  $("mediaPath").addEventListener("input", mediaChanged);
  async function saveEpisode(cache, value) {
    if (!cache) return true;
    if (value === cache.text && !value) return true;
    const result = await bridge("save_episode_words", {
      mediaPath: cache.mediaPath, text: value, revision: cache.revision,
    });
    if (!result.ok) {
      if (result.code === "stale" && media === cache.mediaPath) media = null;
      status.textContent = t(result.code === "stale" ? "topic_words_cache_stale" : "topic_words_cache_error");
      return false;
    }
    Object.assign(cache, { text: value, revision: result.revision });
    return true;
  }
  const manager = $("topicManager"), destination = $("topicDestination"), name = $("topicName");
  const create = $("topicCreate"), copy = $("topicCopy");
  function topicControls() {
    name.hidden = !!destination.value;
    create.dataset.i18n = destination.value ? "topic_words_locate" : "topic_words_create";
    create.textContent = t(create.dataset.i18n);
    copy.hidden = !picker.words.value.trim();
  }
  function topics() {
    const previous = destination.value;
    const names = new Set(tools.entries(text.value).map(row => row.group));
    for (const line of text.value.split("\n")) {
      const match = line.trim().match(/^\[([^\[\]]+)\]$/u);
      if (match) names.add(match[1].trim());
    }
    names.delete("");
    destination.replaceChildren(new Option(t("topic_words_new"), ""),
      ...Array.from(names, value => new Option(value, value)));
    destination.value = names.has(previous) ? previous : "";
    topicControls();
  }
  function editTopic(includeEpisode) {
    const topic = destination.value || name.value.trim();
    if (!topic || /[\[\]|\r\n]/u.test(topic)) {
      status.textContent = t("topic_words_bad_name");
      name.focus();
      return;
    }
    const lines = text.value.split("\n");
    const index = lines.findIndex(line => line.trim().match(/^\[([^\[\]]+)\]/u)?.[1].trim() === topic);
    let next = text.value;
    if (index < 0) next = (next.trimEnd() ? next.trimEnd() + "\n\n" : "") + "[" + topic + "]\n";
    if (includeEpisode) {
      const entries = tools.entries(picker.words.value, false);
      next = tools.appendToLibrary(next, entries.map(({value}) => ({group:topic, value})));
    }
    if (next.length > text.maxLength) { status.textContent = t("global_words_overflow"); return; }
    text.value = next;
    text.dispatchEvent(new Event("input", { bubbles:true }));
    destination.value = topic;
    name.value = "";
    topicControls();
    if (index < 0 || includeEpisode) {
      const active = picker.read();
      picker.reset({ ...active, topics: [...active.topics, topic] });
    }
    text.focus();
    const start = index < 0 ? next.length : lines.slice(0, index).reduce((n, line) => n + line.length + 1, 0);
    text.setSelectionRange(start, start);
    text.scrollTop = index < 0 ? text.scrollHeight : index * parseFloat(getComputedStyle(text).lineHeight);
    if (includeEpisode) status.textContent = t("topic_words_copied");
  }
  destination.onchange = topicControls;
  create.onclick = () => editTopic(false);
  copy.onclick = () => editTopic(true);
  name.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); editTopic(false); }
  };
  picker.words.addEventListener("input", () => { status.textContent = ""; topicControls(); });
  function busy(value) {
    manager.inert = value;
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
  async function open(field, draft = null) {
    const token = ++loading;
    if (!field) await mediaChanged();
    if (token !== loading) return;
    target = field;
    group.hidden = true;
    group.value = "";
    scope.hidden = manager.hidden = !!target;
    destination.value = name.value = "";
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
    if (!target) {
      picker.reset(draft?.scope ?? linked?.hotwordScope);
      $("episodeBinding").textContent = episode
        ? t("topic_words_bound").replace("{name}", baseName(episode.mediaPath)) : t("topic_words_unbound");
    }
    dialog.showModal();
    dialog.querySelector(".global-words-content").scrollTop = 0;
    const result = draft?.library ?? await bridge("get_hotwords");
    if (!dialog.open || token !== loading) return;
    if (!result.ok) { status.textContent = t("global_words_error"); return; }
    revision = result.revision;
    text.value = result.text;
    if (target) selectedWords();
    else { picker.refresh(); topics(); }
    busy(false);
    if (draft) {
      status.textContent = t("terms_draft");
      picker.words.focus();
    } else if (target || !text.value) text.focus();
  }
  $("topicWordsOpen").onclick = () => open(null);
  for (const button of document.querySelectorAll("[data-global-words]")) {
    button.addEventListener("click", () => open($(button.dataset.globalWords)));
  }
  text.oninput = () => {
    status.textContent = "";
    example.hidden = !!text.value.trim();
    if (target) selectedWords();
    else topics();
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
  clear.onclick = async () => {
    saving = true;
    busy(true);
    const ok = await saveEpisode(episode, "");
    saving = false;
    busy(false);
    if (ok) { link(null); sharedCount = 0; dialog.close(); }
  };
  use.onclick = async () => {
    if (!target) {
      const active = picker.read();
      const cache = episode;
      if (!await persist()) return;
      saving = true;
      busy(true);
      const ok = await saveEpisode(cache, active.words);
      saving = false;
      busy(false);
      if (!ok || cache !== episode) return;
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
    reviewEpisode: (library, scope) => open(null, { library, scope }),
    mediaChanged,
    async forTask(batch, path) {
      await mediaChanged();
      if (!linked) return {};
      if (episode?.text && (batch || path !== episode.mediaPath)) {
        const shared = { ...linked.hotwordScope, words: "" };
        return shared.include_global || shared.topics.length
          ? { link: { ...linked, hotwordScope: shared } } : {};
      }
      if (!episode?.text || !linked.hotwordScope.words) return { link: linked };
      const cache = { ...episode }, link = linked;
      const stored = await bridge("get_episode_words", { mediaPath: cache.mediaPath });
      if (!stored.ok || stored.revision !== cache.revision || linked !== link) {
        if (stored.ok && stored.revision !== cache.revision && media === cache.mediaPath) media = null;
        return { error: t(stored.ok ? "topic_words_cache_stale" : "topic_words_cache_error") };
      }
      return { link, cache };
    },
    async admitted(snapshot, cache) {
      if (!snapshot.hotwordScope.words) return;
      if (linked === snapshot) {
        clearWords();
        picker.words.value = "";
      }
      if (!cache) return;
      const previous = cache.revision;
      if (!await saveEpisode(cache, "")) setStatus(status.textContent);
      else if (episode?.mediaPath === cache.mediaPath && episode.revision === previous) {
        Object.assign(episode, cache);
        if (linked?.hotwordScope.words === snapshot.hotwordScope.words) clearWords();
      }
    },
  };
}
